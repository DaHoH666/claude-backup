'use strict';

const OWNER = 'DaHoH666';
const REPO = 'claude-backup';
const REPO_URL = 'https://github.com/' + OWNER + '/' + REPO;
const RELEASES_URL = REPO_URL + '/releases';
const ISSUES_URL = REPO_URL + '/issues';
const API_LATEST_URL = 'https://api.github.com/repos/' + OWNER + '/' + REPO + '/releases/latest';
const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const MAX_RELEASE_BODY = 6000;
const MAX_RESPONSE_CHARS = 300000;

function parseSemver(value) {
  if (typeof value !== 'string' || value.length > 100) return null;
  const m = SEMVER_RE.exec(value.trim());
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] ? m[4].split('.') : [],
  };
}

function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;
  for (const key of ['major', 'minor', 'patch']) {
    if (pa[key] < pb[key]) return -1;
    if (pa[key] > pb[key]) return 1;
  }
  if (pa.prerelease.length === 0 && pb.prerelease.length === 0) return 0;
  if (pa.prerelease.length === 0) return 1;
  if (pb.prerelease.length === 0) return -1;
  const len = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < len; i++) {
    const x = pa.prerelease[i];
    const y = pb.prerelease[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    const nx = /^\d+$/.test(x);
    const ny = /^\d+$/.test(y);
    if (nx && ny) return Number(x) < Number(y) ? -1 : 1;
    if (nx !== ny) return nx ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

function isNewerVersion(latest, current) {
  if (!parseSemver(latest) || !parseSemver(current)) return false;
  return compareSemver(latest, current) > 0;
}

function canonicalReleaseUrl(tag) {
  return RELEASES_URL + '/tag/' + encodeURIComponent(tag);
}

async function checkForUpdates({ fetchImpl, currentVersion, timeoutMs = 10000, owner = OWNER, repo = REPO } = {}) {
  if (typeof fetchImpl !== 'function') {
    return { ok: false, error: 'Проверка обновлений недоступна' };
  }
  const url = 'https://api.github.com/repos/' + owner + '/' + repo + '/releases/latest';
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const headers = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'Claude-Backup/' + String(currentVersion || '0.0.0'),
    };
    if (controller) headers['X-GitHub-Api-Version'] = '2022-11-28';
    const res = await fetchImpl(url, { method: 'GET', headers, signal: controller ? controller.signal : undefined });
    if (!res || !res.ok) {
      const status = res && res.status;
      if (status === 404) return { ok: false, error: 'Релизы ещё не опубликованы' };
      if (status === 403 || status === 429) return { ok: false, error: 'GitHub ограничил частоту запросов, попробуйте позже' };
      return { ok: false, error: 'GitHub вернул ошибку' + (status ? ' ' + status : '') };
    }
    let text = '';
    const body = res.body;
    if (body && typeof body.getReader === 'function') {
      const reader = body.getReader();
      const decoder = typeof TextDecoder === 'function' ? new TextDecoder('utf-8') : null;
      let totalBytes = 0;
      try {
        for (;;) {
          const chunk = await reader.read();
          if (!chunk || chunk.done) break;
          const value = chunk.value;
          const bytes = value && typeof value.byteLength === 'number' ? value.byteLength : 0;
          totalBytes += bytes;
          if (totalBytes > MAX_RESPONSE_CHARS * 4) {
            try { await reader.cancel(); } catch {}
            return { ok: false, error: 'Слишком большой ответ GitHub' };
          }
          text += decoder && value instanceof Uint8Array ? decoder.decode(value, { stream: true }) : String(value || '');
          if (text.length > MAX_RESPONSE_CHARS) {
            try { await reader.cancel(); } catch {}
            return { ok: false, error: 'Слишком большой ответ GitHub' };
          }
        }
        if (decoder) text += decoder.decode();
      } finally {
        try { reader.releaseLock(); } catch {}
      }
    } else if (typeof res.text === 'function') {
      text = String(await res.text());
    }
    if (text.length > MAX_RESPONSE_CHARS) return { ok: false, error: 'Слишком большой ответ GitHub' };
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      return { ok: false, error: 'Некорректный ответ GitHub' };
    }
    const tagName = typeof data && typeof data.tag_name === 'string' ? data.tag_name.trim() : '';
    if (!tagName || !parseSemver(tagName)) {
      return { ok: false, error: 'Некорректный ответ GitHub: нет номера версии' };
    }
    const latest = tagName.replace(/^v/, '');
    const checkedUrl =
      typeof data.html_url === 'string' ? isAllowedExternalUrl(data.html_url, { owner, repo }) : null;
    let releaseUrl = canonicalReleaseUrl(tagName);
    if (checkedUrl) {
      try {
        if (new URL(checkedUrl).pathname.startsWith('/' + owner + '/' + repo + '/releases/')) {
          releaseUrl = checkedUrl;
        }
      } catch {
        // остаётся каноническая ссылка
      }
    }
    const notes = typeof data.body === 'string' ? data.body.slice(0, MAX_RELEASE_BODY) : '';
    return {
      ok: true,
      current: String(currentVersion || ''),
      latest,
      tag: tagName,
      hasUpdate: isNewerVersion(latest, String(currentVersion || '')),
      url: releaseUrl,
      publishedAt: typeof data.published_at === 'string' ? data.published_at.slice(0, 64) : null,
      notes,
    };
  } catch (err) {
    const name = err && err.name;
    if (name === 'AbortError' || name === 'TimeoutError') {
      return { ok: false, error: 'Истекло время ожидания ответа GitHub' };
    }
    return { ok: false, error: 'Не удалось связаться с GitHub' };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function isAllowedExternalUrl(url, { owner = OWNER, repo = REPO } = {}) {
  if (typeof url !== 'string' || url.length > 2048) return null;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (parsed.hostname.toLowerCase() !== 'github.com') return null;
  if (parsed.port !== '') return null;
  if (parsed.username || parsed.password) return null;
  const prefix = '/' + owner + '/' + repo;
  const p = parsed.pathname;
  if (p !== prefix && !p.startsWith(prefix + '/')) return null;
  parsed.hash = '';
  return parsed.toString();
}

function maskHome(text, homeDir) {
  if (typeof text !== 'string') return '';
  if (typeof homeDir !== 'string') return text;
  const trimmed = homeDir.replace(/[\\/]+$/, '');
  if (trimmed.length < 3) return text;
  // Скрывает домашний каталог в любом написании: C:\Users\X, C:/Users/X,
  // c:\users\x (Windows) и экранированный вариант из JSON (C:\\Users\\X).
  const parts = trimmed.split(/[\\/]+/).filter(Boolean);
  const escaped = parts.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('(?:[\\\\/]|\\\\\\\\|\\\\/)+');
  return text.replace(new RegExp(escaped, process.platform === 'win32' ? 'gi' : 'g'), '~');
}

/**
 * Маскирует похожие на ключи строки (sk-..., Bearer ..., KEY=...), чтобы они
 * не попали в диагностику даже через текст ошибки CLI или IPC.
 */
function maskSecrets(text) {
  if (typeof text !== 'string' || text.length === 0) return '';
  return text
    .replace(/\bsk-[A-Za-z0-9._-]{6,}/g, 'sk-••••')
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/-]{6,}=*/gi, '$1••••')
    .replace(/\b((?:ANTHROPIC|OPENAI|TOKENROUTER|LITELLM|GITHUB)_[A-Z0-9_]*(?:KEY|TOKEN|SECRET))\s*[:=]\s*\S+/gi, '$1=••••')
    // Токены в URL и параметрах: ?token=..., api_key=..., "secret": "...".
    .replace(/\b([A-Za-z0-9_.-]*(?:token|secret|password|passwd|api[_-]?key|apikey|key))\s*[:=]\s*[^\s&"']+/gi, '$1=••••')
    .replace(/(https?:\/\/)[^/\s:@]+:[^/\s@]+@/gi, '$1••••@');
}

function stripControls(text) {
  return typeof text === 'string' ? text.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ') : '';
}

function buildDiagnostics(info) {
  const i = info || {};
  const lines = [];
  const errCode = (v) => stripControls(String(v || 'ERROR')).slice(0, 80);
  const errRoute = (v) => stripControls(String(v || '')).slice(0, 120);
  // Домашний каталог и секреты маскируются до обрезки текста ошибки,
  // иначе путь может быть обрезан посередине и не совпадёт с шаблоном.
  const maskText = (v) => maskSecrets(maskHome(String(v), i.homeDir));
  lines.push('Claude Backup: ' + (i.appVersion || 'неизвестно'));
  lines.push('ОС: ' + (i.platform || process.platform) + ' ' + (i.osRelease || '') + ' (' + (i.arch || process.arch) + ')');
  if (i.electronVersion) lines.push('Electron: ' + i.electronVersion);
  if (i.chromeVersion) lines.push('Chromium: ' + i.chromeVersion);
  if (i.nodeVersion) lines.push('Node.js: ' + i.nodeVersion);
  lines.push('Режим: ' + (i.isPackaged ? 'установленная сборка' : 'запуск из исходников'));
  const cli = i.cli || {};
  if (cli.found) {
    lines.push('Claude Code CLI: найден, версия ' + (cli.version || 'не определена') + (cli.supported ? '' : ' (ниже минимальной ' + (cli.minSupported || '?') + ')'));
    lines.push('CLI путь: ' + (cli.path || ''));
  } else {
    lines.push('Claude Code CLI: не найден');
  }
  if (i.claudeDir) lines.push('Каталог настроек: ' + i.claudeDir);
  if (i.claudeJsonPath) lines.push('Файл MCP: ' + i.claudeJsonPath);
  if (i.backupFormatVersion) lines.push('Формат бэкапа: v' + i.backupFormatVersion);
  if (i.manifestVersion) lines.push('Открытый бэкап: формат v' + i.manifestVersion);
  if (i.lastError && typeof i.lastError === 'object') {
    lines.push('Последняя ошибка: ' + errCode(i.lastError.code) + (i.lastError.status ? ' (HTTP ' + errCode(i.lastError.status) + ')' : '') + (i.lastError.route ? ' · ' + errRoute(i.lastError.route) : ''));
    if (i.lastError.message) lines.push('Текст ошибки: ' + stripControls(maskText(i.lastError.message)).slice(0, 300));
  } else if (typeof i.lastError === 'string' && i.lastError) {
    lines.push('Последняя ошибка: ' + stripControls(maskText(i.lastError)).slice(0, 300));
  } else {
    lines.push('Последняя ошибка: нет');
  }
  lines.push('Ключи и содержимое MCP-серверов в диагностику не включаются.');
  return lines.map((l) => maskSecrets(maskHome(l, i.homeDir))).join('\n');
}

module.exports = {
  OWNER,
  REPO,
  REPO_URL,
  RELEASES_URL,
  ISSUES_URL,
  API_LATEST_URL,
  parseSemver,
  compareSemver,
  isNewerVersion,
  checkForUpdates,
  isAllowedExternalUrl,
  maskHome,
  maskSecrets,
  buildDiagnostics,
};
