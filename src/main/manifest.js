'use strict';

const crypto = require('node:crypto');

const FORMAT_NAME = 'claude-backup';
const FORMAT_VERSION = 2;
const MIN_FORMAT_VERSION = 1;
const SUPPORTED_FORMAT_VERSIONS = [1, 2];
const ENCRYPTED_FORMAT = 'claude-backup-encrypted';
const MAX_SKILLS_BYTES = 50 * 1024 * 1024;
// 50 MB of decoded files become ~67 MB of base64 inside the JSON file; the cap
// leaves headroom for plugins, marketplaces and MCP servers while keeping the
// renderer from being handed an unbounded file.
const MAX_BACKUP_BYTES = 96 * 1024 * 1024;
const BUILTIN_MARKETPLACE = 'anthropic-plugin-directory';

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const PLUGIN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*@[A-Za-z0-9][A-Za-z0-9._-]*$/;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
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

function isAbsoluteProjectPath(value) {
  if (typeof value !== 'string') return false;
  if (value.length === 0 || value.length > 1024) return false;
  if (/[\u0000-\u001f\u007f]/.test(value)) return false;
  if (/^[A-Za-z]:[\\/]/.test(value)) return true;
  if (/^\\\\[^\\]+\\[^\\]+/.test(value)) return true;
  return value.startsWith('/');
}

function canonicalJson(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (isPlainObject(value)) {
    return (
      '{' +
      Object.keys(value)
        .sort()
        .map((key) => JSON.stringify(key) + ':' + canonicalJson(value[key]))
        .join(',') +
      '}'
    );
  }
  return JSON.stringify(value);
}

function computeIntegrity(manifest) {
  const copy = {};
  for (const key of Object.keys(manifest || {})) {
    if (key !== 'integrity') copy[key] = manifest[key];
  }
  return crypto.createHash('sha256').update(canonicalJson(copy), 'utf8').digest('hex');
}

function withIntegrity(manifest) {
  const copy = {};
  for (const key of Object.keys(manifest || {})) {
    if (key !== 'integrity') copy[key] = manifest[key];
  }
  copy.integrity = { algorithm: 'sha256', digest: computeIntegrity(manifest) };
  return copy;
}

function createManifest(inventory, selection, meta) {
  const sel = isPlainObject(selection) ? selection : {};
  const skillNames = new Set(Array.isArray(sel.skillNames) ? sel.skillNames : []);
  const pluginIds = new Set(Array.isArray(sel.pluginIds) ? sel.pluginIds : []);
  const mcpNames = Array.isArray(sel.mcpNames) ? sel.mcpNames : [];
  const agentNames = new Set(Array.isArray(sel.agentNames) ? sel.agentNames : []);
  const commandNames = new Set(Array.isArray(sel.commandNames) ? sel.commandNames : []);
  const outputStyleNames = new Set(Array.isArray(sel.outputStyleNames) ? sel.outputStyleNames : []);
  const projectMcpPaths = new Set(Array.isArray(sel.projectMcpPaths) ? sel.projectMcpPaths : []);
  const includeClaudeMd = sel.includeClaudeMd === true;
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

  const agents = (inventory.agents || [])
    .filter((a) => agentNames.has(a.name))
    .map((a) => structuredClone(a));
  const commands = (inventory.commands || [])
    .filter((c) => commandNames.has(c.name))
    .map((c) => structuredClone(c));
  const outputStyles = (inventory.outputStyles || [])
    .filter((o) => outputStyleNames.has(o.name))
    .map((o) => structuredClone(o));
  const claudeMd =
    includeClaudeMd && isPlainObject(inventory.claudeMd) && Array.isArray(inventory.claudeMd.files)
      ? { personal: true, files: structuredClone(inventory.claudeMd.files) }
      : null;
  const projectMcpServers = (inventory.projectMcpServers || [])
    .filter((entry) => projectMcpPaths.has(entry.projectPath))
    .map((entry) => structuredClone(entry));

  const base = {
    format: FORMAT_NAME,
    formatVersion: FORMAT_VERSION,
    createdAt: now.toISOString(),
    app: { name: 'Claude Backup', version: meta.appVersion },
    source: { hostname: meta.hostname, platform: meta.platform, claudeVersion: meta.claudeVersion },
    marketplaces,
    plugins,
    skills,
    mcpServers,
    agents,
    commands,
    outputStyles,
    claudeMd,
    projectMcpServers,
  };
  return withIntegrity(base);
}

function serializeManifest(manifest) {
  return JSON.stringify(withIntegrity(manifest), null, 2) + '\n';
}

function validateManifest(obj, options = {}) {
  const maxSkillsBytes =
    options && options.maxSkillsBytes !== undefined ? options.maxSkillsBytes : MAX_SKILLS_BYTES;
  const fail = (error) => ({ ok: false, error });

  if (!isPlainObject(obj)) return fail('Файл бэкапа повреждён');
  if (obj.format !== FORMAT_NAME) return fail('Это не файл бэкапа Claude Backup');
  if (!SUPPORTED_FORMAT_VERSIONS.includes(obj.formatVersion)) {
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

  const state = { totalBytes: 0, maxBytes: maxSkillsBytes };

  function checkFile(f, seenPaths, label) {
    if (!isPlainObject(f)) return 'Файл бэкапа повреждён: некорректная запись файла ' + label;
    const rawPath = f.path;
    const normalized = safeRelativePath(rawPath);
    if (normalized === null) return 'Недопустимый путь файла ' + label + ': ' + rawPath;
    if (seenPaths.has(normalized)) return 'Недопустимый путь файла ' + label + ': ' + rawPath;
    seenPaths.add(normalized);
    if (f.encoding !== 'base64') return 'Неподдерживаемая кодировка файла: ' + f.encoding;
    if (typeof f.data !== 'string' || !BASE64_RE.test(f.data) || f.data.length % 4 !== 0) {
      return 'Некорректные данные файла ' + label + ': ' + rawPath;
    }
    state.totalBytes += Math.floor((f.data.length * 3) / 4);
    if (state.totalBytes > state.maxBytes) {
      if (label === 'скилла') {
        return 'Скиллы больше допустимого размера (' + state.maxBytes + ' байт)';
      }
      return 'Файлы бэкапа больше допустимого размера (' + state.maxBytes + ' байт)';
    }
    return null;
  }

  const seenSkills = new Set();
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
      const err = checkFile(f, seenPaths, 'скилла');
      if (err) return fail(err);
    }
  }

  function validateNamedFiles(section, label, errorLabel, nameCheck) {
    if (obj[section] === undefined) return null;
    if (!Array.isArray(obj[section])) {
      return 'Файл бэкапа повреждён: некорректный раздел ' + section;
    }
    const seen = new Set();
    for (const item of obj[section]) {
      if (!isPlainObject(item) || typeof item.name !== 'string' || !nameCheck(item.name)) {
        return 'Некорректное имя ' + errorLabel + ': ' + (item && item.name);
      }
      if (seen.has(item.name)) return 'Повторяющийся элемент: ' + item.name;
      seen.add(item.name);
      if (!Array.isArray(item.files) || item.files.length === 0) {
        return label + ' ' + item.name + ': отсутствуют файлы';
      }
      const seenPaths = new Set();
      for (const f of item.files) {
        const err = checkFile(f, seenPaths, label);
        if (err) return err;
      }
    }
    return null;
  }

  const simpleName = (name) => NAME_RE.test(name);
  const commandName = (name) =>
    name.length > 0 && name.length <= 512 && safeRelativePath(name + '.md') !== null;
  for (const [section, label, errorLabel, nameCheck] of [
    ['agents', 'агента', 'агента', simpleName],
    ['commands', 'команды', 'команды', commandName],
    ['outputStyles', 'стиля вывода', 'стиля вывода', simpleName],
  ]) {
    const err = validateNamedFiles(section, label, errorLabel, nameCheck);
    if (err) return fail(err);
  }

  if (obj.claudeMd !== undefined && obj.claudeMd !== null) {
    if (!isPlainObject(obj.claudeMd) || !Array.isArray(obj.claudeMd.files) || obj.claudeMd.files.length !== 1) {
      return fail('Файл бэкапа повреждён: некорректный раздел claudeMd');
    }
    const file = obj.claudeMd.files[0];
    if (!isPlainObject(file) || safeRelativePath(file.path) !== 'CLAUDE.md') {
      return fail('Недопустимый путь файла CLAUDE.md: ' + (file && file.path));
    }
    const err = checkFile(file, new Set(), 'CLAUDE.md');
    if (err) return fail(err);
  }

  if (obj.projectMcpServers !== undefined) {
    if (!Array.isArray(obj.projectMcpServers)) {
      return fail('Файл бэкапа повреждён: некорректный раздел projectMcpServers');
    }
    const seenProjects = new Set();
    for (const entry of obj.projectMcpServers) {
      if (!isPlainObject(entry) || !isAbsoluteProjectPath(entry.projectPath)) {
        return fail('Некорректный путь проекта в projectMcpServers: ' + (entry && entry.projectPath));
      }
      const source = entry.source === undefined ? 'claude-json' : entry.source;
      if (source !== 'claude-json' && source !== 'mcp-json') {
        return fail('Некорректный источник проектного MCP: ' + source);
      }
      const dedupeKey = entry.projectPath + '|' + source;
      if (seenProjects.has(dedupeKey)) {
        return fail('Повторяющийся проектный MCP: ' + entry.projectPath);
      }
      seenProjects.add(dedupeKey);
      if (!isPlainObject(entry.servers)) {
        return fail('Некорректный проектный MCP: ' + entry.projectPath);
      }
      for (const name of Object.keys(entry.servers)) {
        if (!NAME_RE.test(name)) return fail('Некорректный MCP-сервер: ' + name);
        if (!isPlainObject(entry.servers[name])) return fail('Некорректный MCP-сервер: ' + name);
      }
    }
  }

  for (const name of Object.keys(obj.mcpServers)) {
    if (!NAME_RE.test(name)) return fail('Некорректный MCP-сервер: ' + name);
    if (!isPlainObject(obj.mcpServers[name])) return fail('Некорректный MCP-сервер: ' + name);
  }

  if (obj.integrity !== undefined) {
    if (
      !isPlainObject(obj.integrity) ||
      obj.integrity.algorithm !== 'sha256' ||
      typeof obj.integrity.digest !== 'string' ||
      !SHA256_RE.test(obj.integrity.digest)
    ) {
      return fail('Некорректная контрольная сумма бэкапа');
    }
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
  if (isPlainObject(obj) && obj.format === ENCRYPTED_FORMAT) {
    return { ok: false, encrypted: true, error: 'Файл бэкапа зашифрован паролем' };
  }
  const res = validateManifest(obj);
  if (!res.ok) return { ok: false, error: res.error };

  const warnings = [];
  let integrity = { present: false, valid: null, expected: null, actual: null };
  if (isPlainObject(obj.integrity)) {
    const actual = computeIntegrity(obj);
    const valid = actual === obj.integrity.digest;
    integrity = { present: true, valid, expected: obj.integrity.digest, actual };
    if (!valid) {
      warnings.push('Контрольная сумма не совпадает: файл мог быть изменён или повреждён');
    }
  } else if (obj.formatVersion >= 2) {
    warnings.push('Контрольная сумма отсутствует: целостность файла не подтверждена');
  }
  return { ok: true, manifest: obj, warnings, integrity };
}

module.exports = {
  createManifest,
  serializeManifest,
  parseManifest,
  validateManifest,
  canonicalJson,
  computeIntegrity,
  withIntegrity,
  safeRelativePath,
  isSafeCliArg,
  isValidMarketplaceSource,
  isAbsoluteProjectPath,
  isPlainObject,
  NAME_RE,
  PLUGIN_ID_RE,
  REPO_RE,
  FORMAT_NAME,
  FORMAT_VERSION,
  MIN_FORMAT_VERSION,
  SUPPORTED_FORMAT_VERSIONS,
  ENCRYPTED_FORMAT,
  MAX_SKILLS_BYTES,
  MAX_BACKUP_BYTES,
};
