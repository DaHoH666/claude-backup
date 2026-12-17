'use strict';

const FORMAT_NAME = 'claude-backup';
const FORMAT_VERSION = 1;
const MAX_SKILLS_BYTES = 50 * 1024 * 1024;
// 50 MB of decoded skills become ~67 MB of base64 inside the JSON file; the cap
// leaves headroom for plugins, marketplaces and MCP servers while keeping the
// renderer from being handed an unbounded file.
const MAX_BACKUP_BYTES = 96 * 1024 * 1024;
const BUILTIN_MARKETPLACE = 'anthropic-plugin-directory';

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const PLUGIN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*@[A-Za-z0-9][A-Za-z0-9._-]*$/;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;
// Windows maps these names to devices no matter the extension, and silently
// strips trailing dots/spaces, so such a skill file could not be written safely.
const WINDOWS_RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function safeRelativePath(rel) {
  if (typeof rel !== 'string' || rel === '') return null;
  const p = rel.replace(/\\/g, '/');
  if (
    p.includes('\0') ||
    p.includes(':') ||
    p.startsWith('/') ||
    p.startsWith('-') ||
    p.includes('//') ||
    p.endsWith('/')
  ) {
    return null;
  }
  for (const seg of p.split('/')) {
    if (seg === '' || seg === '.' || seg === '..') return null;
    if (seg.endsWith('.') || seg.endsWith(' ')) return null;
    if (WINDOWS_RESERVED_RE.test(seg)) return null;
  }
  return p;
}

function isSafeCliArg(value) {
  if (typeof value !== 'string' || value === '' || value.startsWith('-')) return false;
  // cmd.exe expands %VAR% even inside double quotes; the rest are metacharacters
  // rejected as defense in depth so no argument can break out of the .cmd quoting.
  return !/[\s"'`%^&|<>()!\x00-\x1f\x7f]/.test(value);
}

function isValidMarketplaceSource(src) {
  if (!isPlainObject(src) || typeof src.source !== 'string' || src.source === '') return false;
  if (src.source === 'github') {
    return typeof src.repo === 'string' && REPO_RE.test(src.repo);
  }
  const arg = src.url !== undefined ? src.url : src.path !== undefined ? src.path : src.repo;
  return isSafeCliArg(arg);
}

function createManifest(inventory, selection, meta) {
  const skillNames = new Set(Array.isArray(selection.skillNames) ? selection.skillNames : []);
  const pluginIds = new Set(Array.isArray(selection.pluginIds) ? selection.pluginIds : []);
  const mcpNames = Array.isArray(selection.mcpNames) ? selection.mcpNames : [];
  const now = meta.now instanceof Date ? meta.now : new Date();

  const skills = (inventory.skills || [])
    .filter((s) => skillNames.has(s.name))
    .map((s) => structuredClone(s));
  const plugins = (inventory.plugins || [])
    .filter((p) => pluginIds.has(p.id))
    .map((p) => structuredClone(p));
  const usedMarketplaces = new Set(plugins.map((p) => p.marketplace));
  const marketplaces = (inventory.marketplaces || [])
    .filter((mk) => usedMarketplaces.has(mk.name))
    .map((mk) => structuredClone(mk));

  const mcpServers = {};
  const invMcp = isPlainObject(inventory.mcpServers) ? inventory.mcpServers : {};
  for (const name of mcpNames) {
    if (Object.prototype.hasOwnProperty.call(invMcp, name)) {
      mcpServers[name] = structuredClone(invMcp[name]);
    }
  }

  return {
    format: FORMAT_NAME,
    formatVersion: FORMAT_VERSION,
    createdAt: now.toISOString(),
    app: { name: 'Claude Backup', version: meta.appVersion },
    source: { hostname: meta.hostname, platform: meta.platform, claudeVersion: meta.claudeVersion },
    marketplaces,
    plugins,
    skills,
    mcpServers,
  };
}

function serializeManifest(manifest) {
  return JSON.stringify(manifest, null, 2) + '\n';
}

function validateManifest(obj, options = {}) {
  const maxSkillsBytes =
    options && options.maxSkillsBytes !== undefined ? options.maxSkillsBytes : MAX_SKILLS_BYTES;
  const fail = (error) => ({ ok: false, error });

  if (!isPlainObject(obj)) return fail('Файл бэкапа повреждён');
  if (obj.format !== FORMAT_NAME) return fail('Это не файл бэкапа Claude Backup');
  if (obj.formatVersion !== FORMAT_VERSION) {
    return fail('Неподдерживаемая версия формата: ' + obj.formatVersion);
  }
  if (!Array.isArray(obj.skills)) return fail('Файл бэкапа повреждён: отсутствует раздел skills');
  if (!Array.isArray(obj.plugins)) return fail('Файл бэкапа повреждён: отсутствует раздел plugins');
  if (!Array.isArray(obj.marketplaces)) {
    return fail('Файл бэкапа повреждён: отсутствует раздел marketplaces');
  }
  if (!isPlainObject(obj.mcpServers)) return fail('Файл бэкапа повреждён: отсутствует раздел mcpServers');

  const seenPlugins = new Set();
  for (const p of obj.plugins) {
    if (!isPlainObject(p)) return fail('Файл бэкапа повреждён: некорректная запись плагина');
    const id = p.id;
    if (typeof id !== 'string' || !PLUGIN_ID_RE.test(id)) {
      return fail('Некорректный идентификатор плагина: ' + id);
    }
    if (seenPlugins.has(id)) return fail('Повторяющийся плагин: ' + id);
    seenPlugins.add(id);
    if (typeof p.enabled !== 'boolean') return fail('Некорректный плагин: ' + id);
    if (!['user', 'project', 'local'].includes(p.scope)) return fail('Некорректный плагин: ' + id);
    if (p.projectPath !== undefined && p.projectPath !== null && typeof p.projectPath !== 'string') {
      return fail('Некорректный плагин: ' + id);
    }
    if (p.version !== undefined && typeof p.version !== 'string') {
      return fail('Некорректный плагин: ' + id);
    }
  }

  const seenMarketplaces = new Set();
  for (const mk of obj.marketplaces) {
    if (!isPlainObject(mk)) return fail('Некорректный источник маркетплейса: ' + (mk && mk.name));
    const name = mk.name;
    if (typeof name !== 'string' || !NAME_RE.test(name) || name === BUILTIN_MARKETPLACE) {
      return fail('Некорректный источник маркетплейса: ' + name);
    }
    if (seenMarketplaces.has(name)) return fail('Повторяющийся маркетплейс: ' + name);
    seenMarketplaces.add(name);
    const src = mk.source;
    if (!isValidMarketplaceSource(src)) {
      return fail('Некорректный источник маркетплейса: ' + name);
    }
  }

  const seenSkills = new Set();
  let totalBytes = 0;
  for (const s of obj.skills) {
    if (!isPlainObject(s) || typeof s.name !== 'string' || !NAME_RE.test(s.name)) {
      return fail('Некорректное имя скилла: ' + (s && s.name));
    }
    if (seenSkills.has(s.name)) return fail('Повторяющийся скилл: ' + s.name);
    seenSkills.add(s.name);
    if (!Array.isArray(s.files) || s.files.length === 0) {
      return fail('Скилл ' + s.name + ': отсутствуют файлы');
    }
    const seenPaths = new Set();
    for (const f of s.files) {
      if (!isPlainObject(f)) return fail('Файл бэкапа повреждён: некорректная запись файла скилла');
      const rawPath = f.path;
      const normalized = safeRelativePath(rawPath);
      if (normalized === null) return fail('Недопустимый путь файла скилла: ' + rawPath);
      if (seenPaths.has(normalized)) return fail('Недопустимый путь файла скилла: ' + rawPath);
      seenPaths.add(normalized);
      if (f.encoding !== 'base64') {
        return fail('Неподдерживаемая кодировка файла: ' + f.encoding);
      }
      if (typeof f.data !== 'string' || !BASE64_RE.test(f.data) || f.data.length % 4 !== 0) {
        return fail('Некорректные данные файла скилла: ' + rawPath);
      }
      totalBytes += Math.floor((f.data.length * 3) / 4);
      if (totalBytes > maxSkillsBytes) {
        return fail('Скиллы больше допустимого размера (' + maxSkillsBytes + ' байт)');
      }
    }
  }

  for (const name of Object.keys(obj.mcpServers)) {
    if (!NAME_RE.test(name)) return fail('Некорректный MCP-сервер: ' + name);
    if (!isPlainObject(obj.mcpServers[name])) return fail('Некорректный MCP-сервер: ' + name);
  }

  return { ok: true };
}

function parseManifest(text, options = {}) {
  const maxBytes =
    options && options.maxBytes !== undefined ? options.maxBytes : MAX_BACKUP_BYTES;
  if (typeof text !== 'string') {
    return { ok: false, error: 'Не удалось прочитать файл: ожидался текст JSON' };
  }
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    return { ok: false, error: 'Файл бэкапа слишком большой (лимит ' + maxBytes + ' байт)' };
  }
  let obj;
  try {
    obj = JSON.parse(text);
  } catch (err) {
    return { ok: false, error: 'Не удалось прочитать файл: ' + err.message };
  }
  const res = validateManifest(obj);
  if (!res.ok) return { ok: false, error: res.error };
  return { ok: true, manifest: obj };
}

module.exports = {
  createManifest,
  serializeManifest,
  parseManifest,
  validateManifest,
  safeRelativePath,
  isSafeCliArg,
  isValidMarketplaceSource,
  NAME_RE,
  PLUGIN_ID_RE,
  REPO_RE,
  FORMAT_NAME,
  FORMAT_VERSION,
  MAX_SKILLS_BYTES,
  MAX_BACKUP_BYTES,
};
