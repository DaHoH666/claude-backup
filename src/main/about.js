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
  if (typeof value !== 'string') return null;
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
    let text = '';
    if (res && typeof res.text === 'function') text = String(await res.text());
    if (!res || !res.ok) {
      const status = res && res.status;
      if (status === 404) return { ok: false, error: 'Релизы ещё не опубликованы' };
      if (status === 403 || status === 429) return { ok: false, error: 'GitHub ограничил частоту запросов, попробуйте позже' };
      return { ok: false, error: 'GitHub вернул ошибку' + (status ? ' ' + status : '') };
    }
    if (text.length > MAX_RESPONSE_CHARS) return { ok: false, error: 'Слишком большой ответ GitHub' };
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      return { ok: false, error: 'Некорректный ответ GitHub' };
    }
    if (!data || typeof data.tag_name !== 'string' || !parseSemver(data.tag_name)) {
      return { ok: false, error: 'Некорректный ответ GitHub: нет номера версии' };
    }
    const latest = data.tag_name.replace(/^v/, '');
    const checkedUrl =
      typeof data.html_url === 'string' ? isAllowedExternalUrl(data.html_url, { owner, repo }) : null;
    let releaseUrl = canonicalReleaseUrl(data.tag_name);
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
      tag: data.tag_name,
      hasUpdate: isNewerVersion(latest, String(currentVersion || '')),
      url: releaseUrl,
      publishedAt: typeof data.published_at === 'string' ? data.published_at : null,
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
  if (typeof homeDir !== 'string' || homeDir.length < 3) return text;
  const escaped = homeDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return text.replace(new RegExp(escaped, process.platform === 'win32' ? 'gi' : 'g'), '~');
}

function buildDiagnostics(info) {
  const i = info || {};
  const lines = [];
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
    lines.push('Последняя ошибка: ' + (i.lastError.code || 'ERROR') + (i.lastError.status ? ' (HTTP ' + i.lastError.status + ')' : '') + (i.lastError.route ? ' · ' + i.lastError.route : ''));
    if (i.lastError.message) lines.push('Текст ошибки: ' + String(i.lastError.message).slice(0, 300));
  } else if (typeof i.lastError === 'string' && i.lastError) {
    lines.push('Последняя ошибка: ' + i.lastError.slice(0, 300));
  } else {
    lines.push('Последняя ошибка: нет');
  }
  lines.push('Ключи и содержимое MCP-серверов в диагностику не включаются.');
  return lines.map((l) => maskHome(l, i.homeDir)).join('\n');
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
  buildDiagnostics,
};
