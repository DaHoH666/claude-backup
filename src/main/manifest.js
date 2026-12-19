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

// Structural limits keep a hostile backup from turning into an unbounded
// amount of UI rows, plan steps or file writes.
const MAX_NAME_LENGTH = 200;
const MAX_COMMAND_NAME_LENGTH = 512;
const MAX_SEGMENT_LENGTH = 255;
const MAX_REL_PATH_LENGTH = 1024;
const MAX_ITEMS = 2000;
const MAX_TOTAL_ITEMS = 8000;
const MAX_FILES_PER_SKILL = 500;
const MAX_TOTAL_FILES = 10000;
const MAX_MCP_SERVERS = 1000;
const MAX_MCP_SERVER_BYTES = 1024 * 1024;
const MAX_JSON_DEPTH = 64;
const MAX_JSON_NODES = 300000;
// Per-file accounting overhead (path, encoding, JSON syntax) so that thousands
// of empty files cannot slip past the decoded-payload limit.
const FILE_OVERHEAD_BYTES = 64;

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const PLUGIN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*@[A-Za-z0-9][A-Za-z0-9._-]*$/;
// Both segments must start with an alphanumeric character: this rejects
// option-like values ("--x"), relative paths ("." / "..") and empty parts.
const REPO_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}\/[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/;
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
// Windows maps these names to devices no matter the extension, and silently
// strips trailing dots/spaces, so such a skill file could not be written safely.
const WINDOWS_RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const ALLOWED_TOP_LEVEL_KEYS = new Set([
  'format',
  'formatVersion',
  'createdAt',
  'app',
  'source',
  'marketplaces',
  'plugins',
  'skills',
  'mcpServers',
  'agents',
  'commands',
  'outputStyles',
  'claudeMd',
  'projectMcpServers',
  'integrity',
]);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function foldName(name) {
  return typeof name === 'string' ? name.toLowerCase() : '';
}

function foldProjectPath(projectPath) {
  const normalized = typeof projectPath === 'string' ? projectPath.replace(/\//g, '\\') : '';
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

// Untrusted values echoed into error strings are cut and stripped of control
// characters so they cannot flood the UI or forge terminal escape sequences.
function describeValue(value, max = 80) {
  if (typeof value === 'string') {
    const clean = value.replace(/[\u0000-\u001f\u007f]/g, '?');
    return clean.length > max ? clean.slice(0, max) + '…' : clean;
  }
  if (value === null || value === undefined || typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return '[' + (Array.isArray(value) ? 'array' : typeof value) + ']';
}

function safeRelativePath(rel) {
  if (typeof rel !== 'string' || rel === '') return null;
  if (rel.length > MAX_REL_PATH_LENGTH) return null;
  if (/[\u0000-\u001f\u007f]/.test(rel)) return null;
  const p = rel.replace(/\\/g, '/');
  if (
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
    if (seg.length > MAX_SEGMENT_LENGTH) return null;
    if (seg.endsWith('.') || seg.endsWith(' ')) return null;
    if (WINDOWS_RESERVED_RE.test(seg)) return null;
  }
  return p;
}

function isSafeCliArg(value) {
  if (typeof value !== 'string' || value === '' || value.length > 2048) return false;
  if (value.startsWith('-')) return false;
  // cmd.exe expands %VAR% even inside double quotes; the rest are metacharacters
  // rejected as defense in depth so no argument can break out of the .cmd quoting.
  return !/[\s"'`%^&|<>()!\x00-\x1f\x7f]/.test(value);
}

function isValidMarketplaceSource(src) {
  if (!isPlainObject(src) || typeof src.source !== 'string' || src.source === '') return false;
  if (src.source === 'github') {
    return typeof src.repo === 'string' && REPO_RE.test(src.repo) && isSafeCliArg(src.repo);
  }
  const arg = src.url !== undefined ? src.url : src.path !== undefined ? src.path : src.repo;
  return isSafeCliArg(arg);
}

// Project paths are only accepted in the native absolute form of the current
// platform: on Windows a drive-letter path (no UNC, no device namespace, no
// `..`), elsewhere a single-slash POSIX path. This prevents a backup from
// pointing the restore at an SMB share or a device.
function isAbsoluteProjectPath(value, platform = process.platform) {
  if (typeof value !== 'string') return false;
  if (value.length === 0 || value.length > 1024) return false;
  if (/[\u0000-\u001f\u007f]/.test(value)) return false;
  if (platform === 'win32') {
    if (!/^[A-Za-z]:[\\/][^\\/]/.test(value)) return false;
    if (/[\\/]$/.test(value)) return false;
    if (/(^|[\\/])\.\.?([\\/]|$)/.test(value)) return false;
    return true;
  }
  if (!value.startsWith('/') || value.startsWith('//')) return false;
  if (value.length > 1 && value.endsWith('/')) return false;
  if (/(^|\/)\.\.?(\/|$)/.test(value)) return false;
  return true;
}

function isValidItemName(name) {
  return (
    typeof name === 'string' &&
    name.length > 0 &&
    name.length <= MAX_NAME_LENGTH &&
    NAME_RE.test(name) &&
    safeRelativePath(name) !== null
  );
}

function isValidCommandName(name) {
  // The bare name must also be a sane relative path: without this a name like
  // "foo/.." or "a/b/" would become a harmless-looking "foo/...md" or "a/b/.md"
  // after appending the extension.
  return (
    typeof name === 'string' &&
    name.length > 0 &&
    name.length <= MAX_COMMAND_NAME_LENGTH &&
    safeRelativePath(name) !== null &&
    safeRelativePath(name + '.md') !== null
  );
}

// Iterative JSON-tree inspection: enforces depth/node budgets and, when asked,
// rejects prototype-pollution keys anywhere in the tree.
function inspectJsonTree(root, options = {}) {
  const maxDepth = options.maxDepth ?? MAX_JSON_DEPTH;
  const maxNodes = options.maxNodes ?? MAX_JSON_NODES;
  const rejectDangerousKeys = options.rejectDangerousKeys === true;
  let nodes = 0;
  const stack = [{ value: root, depth: 0 }];
  while (stack.length > 0) {
    const { value, depth } = stack.pop();
    nodes += 1;
    if (nodes > maxNodes) return { ok: false, reason: 'nodes' };
    if (depth > maxDepth) return { ok: false, reason: 'depth' };
    if (Array.isArray(value)) {
      for (let i = value.length - 1; i >= 0; i -= 1) {
        stack.push({ value: value[i], depth: depth + 1 });
      }
    } else if (isPlainObject(value)) {
      for (const key of Object.keys(value)) {
        if (rejectDangerousKeys && DANGEROUS_KEYS.has(key)) return { ok: false, reason: 'key' };
        stack.push({ value: value[key], depth: depth + 1 });
      }
    } else if (typeof value === 'number' && !Number.isFinite(value)) {
      return { ok: false, reason: 'number' };
    } else if (typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint') {
      return { ok: false, reason: 'type' };
    }
  }
  return { ok: true };
}

function isValidMcpServerDef(def) {
  if (!isPlainObject(def)) return false;
  if (!inspectJsonTree(def, { rejectDangerousKeys: true }).ok) return false;
  let json;
  try {
    json = JSON.stringify(def);
  } catch {
    return false;
  }
  if (typeof json !== 'string') return false;
  return Buffer.byteLength(json, 'utf8') <= MAX_MCP_SERVER_BYTES;
}

function canonicalJson(value, depth = 0) {
  if (depth > MAX_JSON_DEPTH) throw new RangeError('JSON is nested too deeply');
  if (Array.isArray(value)) {
    if (value.length > MAX_JSON_NODES) throw new RangeError('JSON has too many elements');
    return '[' + value.map((item) => canonicalJson(item, depth + 1)).join(',') + ']';
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value).sort();
    return (
      '{' +
      keys
        .map((key) => JSON.stringify(key) + ':' + canonicalJson(value[key], depth + 1))
        .join(',') +
      '}'
    );
  }
  return JSON.stringify(value);
}

function copyWithoutIntegrity(manifest) {
  const copy = {};
  for (const key of Object.keys(manifest || {})) {
    if (key === 'integrity') continue;
    // defineProperty keeps keys like "__proto__" as ordinary own data
    // properties instead of invoking the prototype setter.
    Object.defineProperty(copy, key, {
      value: manifest[key],
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return copy;
}

function computeIntegrity(manifest) {
  return crypto.createHash('sha256').update(canonicalJson(copyWithoutIntegrity(manifest)), 'utf8').digest('hex');
}

function withIntegrity(manifest) {
  const copy = copyWithoutIntegrity(manifest);
  Object.defineProperty(copy, 'integrity', {
    value: { algorithm: 'sha256', digest: computeIntegrity(manifest) },
    enumerable: true,
    writable: true,
    configurable: true,
  });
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
    if (typeof name !== 'string' || DANGEROUS_KEYS.has(name)) continue;
    if (Object.prototype.hasOwnProperty.call(invMcp, name)) {
      Object.defineProperty(mcpServers, name, {
        value: structuredClone(invMcp[name]),
        enumerable: true,
        writable: true,
        configurable: true,
      });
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
    return fail('Неподдерживаемая версия формата: ' + describeValue(obj.formatVersion));
  }
  for (const key of Object.keys(obj)) {
    if (!ALLOWED_TOP_LEVEL_KEYS.has(key) || DANGEROUS_KEYS.has(key)) {
      return fail('Файл бэкапа повреждён: неизвестный раздел ' + describeValue(key));
    }
  }
  const tree = inspectJsonTree(obj);
  if (!tree.ok) return fail('Файл бэкапа повреждён: недопустимая структура данных');
  if (!Array.isArray(obj.skills)) return fail('Файл бэкапа повреждён: отсутствует раздел skills');
  if (!Array.isArray(obj.plugins)) return fail('Файл бэкапа повреждён: отсутствует раздел plugins');
  if (!Array.isArray(obj.marketplaces)) {
    return fail('Файл бэкапа повреждён: отсутствует раздел marketplaces');
  }
  if (!isPlainObject(obj.mcpServers)) return fail('Файл бэкапа повреждён: отсутствует раздел mcpServers');

  let totalItems = 0;
  for (const section of ['skills', 'plugins', 'marketplaces', 'agents', 'commands', 'outputStyles', 'projectMcpServers']) {
    const list = obj[section];
    if (!Array.isArray(list)) continue;
    if (list.length > MAX_ITEMS) {
      return fail('Файл бэкапа повреждён: слишком много записей в разделе ' + section);
    }
    totalItems += list.length;
  }
  if (totalItems > MAX_TOTAL_ITEMS) {
    return fail('Файл бэкапа повреждён: слишком много записей в бэкапе');
  }

  const seenPlugins = new Set();
  for (const p of obj.plugins) {
    if (!isPlainObject(p)) return fail('Файл бэкапа повреждён: некорректная запись плагина');
    const id = p.id;
    if (typeof id !== 'string' || id.length > MAX_NAME_LENGTH * 2 + 1 || !PLUGIN_ID_RE.test(id)) {
      return fail('Некорректный идентификатор плагина: ' + describeValue(id));
    }
    const idKey = foldName(id);
    if (seenPlugins.has(idKey)) return fail('Повторяющийся плагин: ' + describeValue(id));
    seenPlugins.add(idKey);
    if (typeof p.enabled !== 'boolean') return fail('Некорректный плагин: ' + describeValue(id));
    if (!['user', 'project', 'local'].includes(p.scope)) return fail('Некорректный плагин: ' + describeValue(id));
    if (p.projectPath !== undefined && p.projectPath !== null && !isAbsoluteProjectPath(p.projectPath)) {
      return fail('Некорректный плагин: ' + describeValue(id));
    }
    if (p.version !== undefined && (typeof p.version !== 'string' || p.version.length > MAX_NAME_LENGTH)) {
      return fail('Некорректный плагин: ' + describeValue(id));
    }
    if (p.name !== undefined && (typeof p.name !== 'string' || p.name.length > MAX_COMMAND_NAME_LENGTH)) {
      return fail('Некорректный плагин: ' + describeValue(id));
    }
    if (p.marketplace !== undefined) {
      if (typeof p.marketplace !== 'string' || p.marketplace.length > MAX_NAME_LENGTH || !NAME_RE.test(p.marketplace)) {
        return fail('Некорректный плагин: ' + describeValue(id));
      }
    }
  }

  const seenMarketplaces = new Set();
  for (const mk of obj.marketplaces) {
    if (!isPlainObject(mk)) return fail('Некорректный источник маркетплейса: ' + describeValue(mk && mk.name));
    const name = mk.name;
    if (typeof name !== 'string' || name.length > MAX_NAME_LENGTH || !NAME_RE.test(name) || name === BUILTIN_MARKETPLACE) {
      return fail('Некорректный источник маркетплейса: ' + describeValue(name));
    }
    const mkKey = foldName(name);
    if (seenMarketplaces.has(mkKey)) return fail('Повторяющийся маркетплейс: ' + describeValue(name));
    seenMarketplaces.add(mkKey);
    const src = mk.source;
    if (!isValidMarketplaceSource(src)) {
      return fail('Некорректный источник маркетплейса: ' + describeValue(name));
    }
  }

  const state = { totalBytes: 0, maxBytes: maxSkillsBytes, totalFiles: 0 };

  function checkFile(f, seenPaths, label) {
    if (!isPlainObject(f)) return 'Файл бэкапа повреждён: некорректная запись файла ' + label;
    const rawPath = f.path;
    const normalized = safeRelativePath(rawPath);
    if (normalized === null) return 'Недопустимый путь файла ' + label + ': ' + describeValue(rawPath);
    const pathKey = foldName(normalized);
    if (seenPaths.has(pathKey)) return 'Недопустимый путь файла ' + label + ': ' + describeValue(rawPath);
    seenPaths.add(pathKey);
    if (state.totalFiles + 1 > MAX_TOTAL_FILES) {
      return 'Файл бэкапа повреждён: слишком много файлов';
    }
    state.totalFiles += 1;
    if (f.encoding !== 'base64') return 'Неподдерживаемая кодировка файла: ' + describeValue(f.encoding);
    if (typeof f.data !== 'string' || !BASE64_RE.test(f.data) || f.data.length % 4 !== 0) {
      return 'Некорректные данные файла ' + label + ': ' + describeValue(rawPath);
    }
    state.totalBytes += Math.floor((f.data.length * 3) / 4) + FILE_OVERHEAD_BYTES;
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
    if (!isPlainObject(s) || !isValidItemName(s.name)) {
      return fail('Некорректное имя скилла: ' + describeValue(s && s.name));
    }
    const skillKey = foldName(s.name);
    if (seenSkills.has(skillKey)) return fail('Повторяющийся скилл: ' + describeValue(s.name));
    seenSkills.add(skillKey);
    if (!Array.isArray(s.files) || s.files.length === 0) {
      return fail('Скилл ' + describeValue(s.name) + ': отсутствуют файлы');
    }
    if (s.files.length > MAX_FILES_PER_SKILL) {
      return fail('Скилл ' + describeValue(s.name) + ': слишком много файлов');
    }
    const seenPaths = new Set();
    for (const f of s.files) {
      const err = checkFile(f, seenPaths, 'скилла');
      if (err) return fail(err);
    }
    const hasSkillMd = s.files.some(
      (f) => isPlainObject(f) && typeof f.path === 'string' && foldName(safeRelativePath(f.path) || '') === 'skill.md'
    );
    if (!hasSkillMd) return fail('Скилл ' + describeValue(s.name) + ': отсутствует SKILL.md');
  }

  function validateNamedFiles(section, label, errorLabel, nameCheck) {
    if (obj[section] === undefined) return null;
    if (!Array.isArray(obj[section])) {
      return 'Файл бэкапа повреждён: некорректный раздел ' + section;
    }
    const seen = new Set();
    for (const item of obj[section]) {
      if (!isPlainObject(item) || typeof item.name !== 'string' || !nameCheck(item.name)) {
        return 'Некорректное имя ' + errorLabel + ': ' + describeValue(item && item.name);
      }
      const itemKey = foldName(item.name);
      if (seen.has(itemKey)) return 'Повторяющийся элемент: ' + describeValue(item.name);
      seen.add(itemKey);
      if (!Array.isArray(item.files) || item.files.length === 0) {
        return label + ' ' + describeValue(item.name) + ': отсутствуют файлы';
      }
      const expectedRel = safeRelativePath(item.name + '.md');
      // A flat item writes exactly <name>.md: coupling the stored file path to
      // the item name stops one approval from overwriting an unrelated file.
      const only = item.files.length === 1 ? item.files[0] : null;
      if (!only || !isPlainObject(only) || safeRelativePath(only.path) !== expectedRel) {
        return label + ' ' + describeValue(item.name) + ': файл должен называться ' + expectedRel;
      }
      const seenPaths = new Set();
      for (const f of item.files) {
        const err = checkFile(f, seenPaths, label);
        if (err) return err;
      }
    }
    return null;
  }

  const simpleName = (name) => isValidItemName(name);
  const commandName = (name) => isValidCommandName(name);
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
      return fail('Недопустимый путь файла CLAUDE.md: ' + describeValue(file && file.path));
    }
    const err = checkFile(file, new Set(), 'CLAUDE.md');
    if (err) return fail(err);
  }

  function validateServerMap(servers, where) {
    if (!isPlainObject(servers)) return 'Некорректный ' + where;
    const names = Object.keys(servers);
    if (names.length > MAX_MCP_SERVERS) return 'Некорректный ' + where + ': слишком много серверов';
    const seen = new Set();
    for (const name of names) {
      if (typeof name !== 'string' || name.length > MAX_NAME_LENGTH || !NAME_RE.test(name)) {
        return 'Некорректный MCP-сервер: ' + describeValue(name);
      }
      const nameKey = foldName(name);
      if (seen.has(nameKey)) return 'Повторяющийся MCP-сервер: ' + describeValue(name);
      seen.add(nameKey);
      if (!isValidMcpServerDef(servers[name])) return 'Некорректный MCP-сервер: ' + describeValue(name);
    }
    return null;
  }

  if (obj.projectMcpServers !== undefined) {
    if (!Array.isArray(obj.projectMcpServers)) {
      return fail('Файл бэкапа повреждён: некорректный раздел projectMcpServers');
    }
    const seenProjects = new Set();
    for (const entry of obj.projectMcpServers) {
      if (!isPlainObject(entry) || !isAbsoluteProjectPath(entry.projectPath)) {
        return fail('Некорректный путь проекта в projectMcpServers: ' + describeValue(entry && entry.projectPath));
      }
      const source = entry.source === undefined ? 'claude-json' : entry.source;
      if (source !== 'claude-json' && source !== 'mcp-json') {
        return fail('Некорректный источник проектного MCP: ' + describeValue(source));
      }
      const dedupeKey = foldProjectPath(entry.projectPath) + '|' + source;
      if (seenProjects.has(dedupeKey)) {
        return fail('Повторяющийся проектный MCP: ' + describeValue(entry.projectPath));
      }
      seenProjects.add(dedupeKey);
      if (!isPlainObject(entry.servers)) {
        return fail('Некорректный проектный MCP: ' + describeValue(entry.projectPath));
      }
      const err = validateServerMap(entry.servers, 'проектный MCP: ' + describeValue(entry.projectPath));
      if (err) {
        if (err.startsWith('Некорректный проектный MCP')) return fail(err);
        return fail(err);
      }
    }
  }

  const mcpErr = validateServerMap(obj.mcpServers, 'MCP-сервер');
  if (mcpErr) return fail(mcpErr);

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
  } catch {
    // The parser message can quote fragments of the file; keep it out of the UI.
    return { ok: false, error: 'Не удалось прочитать файл: повреждённый JSON' };
  }
  if (isPlainObject(obj) && obj.format === ENCRYPTED_FORMAT) {
    return { ok: false, encrypted: true, error: 'Файл бэкапа зашифрован паролем' };
  }
  let res;
  try {
    res = validateManifest(obj);
  } catch {
    return { ok: false, error: 'Файл бэкапа повреждён: недопустимая структура данных' };
  }
  if (!res.ok) return { ok: false, error: res.error };

  const warnings = [];
  let integrity = { present: false, valid: null, expected: null, actual: null };
  if (isPlainObject(obj.integrity)) {
    let actual;
    try {
      actual = computeIntegrity(obj);
    } catch {
      return { ok: false, error: 'Файл бэкапа повреждён: не удалось проверить контрольную сумму' };
    }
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
  isValidItemName,
  isValidCommandName,
  isValidMcpServerDef,
  inspectJsonTree,
  foldName,
  foldProjectPath,
  describeValue,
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
  MAX_NAME_LENGTH,
  MAX_COMMAND_NAME_LENGTH,
  MAX_SEGMENT_LENGTH,
  MAX_REL_PATH_LENGTH,
  MAX_ITEMS,
  MAX_TOTAL_ITEMS,
  MAX_FILES_PER_SKILL,
  MAX_TOTAL_FILES,
  MAX_MCP_SERVERS,
  MAX_MCP_SERVER_BYTES,
  MAX_JSON_DEPTH,
  MAX_JSON_NODES,
  FILE_OVERHEAD_BYTES,
  BUILTIN_MARKETPLACE,
};
