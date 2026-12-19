'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {
  NAME_RE,
  PLUGIN_ID_RE,
  BUILTIN_MARKETPLACE,
  MAX_NAME_LENGTH,
  MAX_REL_PATH_LENGTH,
  MAX_SKILLS_BYTES,
  MAX_MCP_SERVER_BYTES,
  isValidMarketplaceSource,
  isAbsoluteProjectPath,
  safeRelativePath,
  isValidItemName,
  isValidCommandName,
  isValidMcpServerDef,
} = require('./manifest');

const MAX_CONFIG_BYTES = 4 * 1024 * 1024;
const MAX_CLAUDE_JSON_BYTES = 16 * 1024 * 1024;
const MAX_MCP_JSON_BYTES = 1024 * 1024;
const READ_CHUNK_BYTES = 64 * 1024;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function byString(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

// Reads at most maxBytes from a regular file. Never buffers more than the limit:
// a hostile or runaway file is rejected as soon as it grows past it.
function readFileLimited(file, maxBytes) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return { ok: false, kind: 'error' };
    const limit = Math.max(0, maxBytes) + 1;
    if (st.size > limit - 1) return { ok: false, kind: 'limit' };
    const chunks = [];
    let total = 0;
    const buf = Buffer.allocUnsafe(Math.min(READ_CHUNK_BYTES, Math.max(limit, 1)));
    while (total < limit) {
      const want = Math.min(buf.length, limit - total);
      const n = fs.readSync(fd, buf, 0, want, total);
      if (n <= 0) break;
      chunks.push(Buffer.from(buf.subarray(0, n)));
      total += n;
    }
    if (total > maxBytes) return { ok: false, kind: 'limit' };
    return { ok: true, buffer: Buffer.concat(chunks, total) };
  } catch (err) {
    const code = err && err.code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return { ok: false, kind: 'missing' };
    return { ok: false, kind: 'error' };
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

function createReadBudget(maxBytes) {
  let remaining = maxBytes;
  return {
    remaining() { return remaining; },
    read(file) {
      const res = readFileLimited(file, remaining);
      if (res.ok) remaining -= res.buffer.length;
      return res;
    },
  };
}

function readJsonFile(file, warnings, maxBytes = MAX_CONFIG_BYTES) {
  const res = readFileLimited(file, maxBytes);
  if (!res.ok) {
    if (res.kind === 'missing') return { ok: false };
    if (res.kind === 'limit') warnings.push('Не удалось прочитать ' + file + ': файл слишком большой');
    else warnings.push('Не удалось прочитать ' + file);
    return { ok: false };
  }
  try {
    return { ok: true, value: JSON.parse(res.buffer.toString('utf8')) };
  } catch {
    warnings.push('Не удалось прочитать ' + file);
    return { ok: false };
  }
}

function scanClaude(claudeDir, options = {}) {
  const warnings = [];
  const claudeJsonPath = options.claudeJsonPath || path.join(path.dirname(claudeDir), '.claude.json');
  const budget = createReadBudget(MAX_SKILLS_BYTES);

  function readJson(file, maxBytes = MAX_CONFIG_BYTES) {
    return readJsonFile(file, warnings, maxBytes);
  }

  const settingsResult = readJson(path.join(claudeDir, 'settings.json'));
  const userSettings = settingsResult.ok && isPlainObject(settingsResult.value) ? settingsResult.value : {};

  // --- Скиллы ---
  const skills = [];
  const skillsDir = path.join(claudeDir, 'skills');
  let skillEntries = [];
  try {
    skillEntries = fs.readdirSync(skillsDir, { withFileTypes: true });
  } catch (err) {
    if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') {
      warnings.push('Не удалось прочитать ' + skillsDir);
    }
  }
  skillEntries.sort((a, b) => byString(a.name, b.name));
  for (const dirent of skillEntries) {
    const name = dirent.name;
    if (dirent.isSymbolicLink()) {
      warnings.push('Скилл ' + name + ': пропущен симлинк ' + name);
      continue;
    }
    if (!dirent.isDirectory()) continue;
    if (!isValidItemName(name)) {
      warnings.push('Скилл ' + name + ': пропущено некорректное имя');
      continue;
    }
    const skillDir = path.join(skillsDir, name);
    const skillMdPath = path.join(skillDir, 'SKILL.md');
    let st;
    try {
      st = fs.lstatSync(skillMdPath);
    } catch (err) {
      if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) continue;
      warnings.push('Скилл ' + name + ': не удалось проверить SKILL.md');
      continue;
    }
    if (st.isSymbolicLink()) {
      warnings.push('Скилл ' + name + ': пропущен симлинк SKILL.md');
      continue;
    }
    if (!st.isFile()) {
      warnings.push('Скилл ' + name + ': SKILL.md не является файлом');
      continue;
    }
    const files = [];
    const walkRes = walkSkillDir(skillDir, '', name, files, warnings, budget);
    if (walkRes.limitHit) {
      warnings.push('Скилл ' + name + ': превышен общий лимит размера бэкапа');
    }
    const hasSkillMd = files.some((f) => !f.path.includes('/') && f.path.toLowerCase() === 'skill.md');
    if (!hasSkillMd) {
      if (!walkRes.limitHit && !walkRes.readError) {
        warnings.push('Скилл ' + name + ': не удалось прочитать SKILL.md');
      }
      continue;
    }
    files.sort((a, b) => byString(a.path, b.path));
    skills.push({ name, files });
  }
  skills.sort((a, b) => byString(a.name, b.name));

  // --- Плагины ---
  const plugins = [];
  const installed = readJson(path.join(claudeDir, 'plugins', 'installed_plugins.json'));
  const installedPlugins =
    installed.ok && isPlainObject(installed.value) && isPlainObject(installed.value.plugins)
      ? installed.value.plugins
      : {};
  const userEnabled = isPlainObject(userSettings.enabledPlugins) ? userSettings.enabledPlugins : {};
  const projectFileCache = new Map();
  function readProjectSettings(file) {
    if (!projectFileCache.has(file)) projectFileCache.set(file, readJson(file));
    return projectFileCache.get(file);
  }
  function isProjectEnabled(id, projectPath) {
    if (typeof projectPath !== 'string' || !isAbsoluteProjectPath(projectPath)) return false;
    const localFile = path.join(projectPath, '.claude', 'settings.local.json');
    const local = readProjectSettings(localFile);
    if (
      local.ok &&
      isPlainObject(local.value) &&
      isPlainObject(local.value.enabledPlugins) &&
      Object.prototype.hasOwnProperty.call(local.value.enabledPlugins, id)
    ) {
      return local.value.enabledPlugins[id] === true;
    }
    const projFile = path.join(projectPath, '.claude', 'settings.json');
    const proj = readProjectSettings(projFile);
    if (proj.ok && isPlainObject(proj.value) && isPlainObject(proj.value.enabledPlugins)) {
      return proj.value.enabledPlugins[id] === true;
    }
    return false;
  }

  for (const id of Object.keys(installedPlugins)) {
    const entries = Array.isArray(installedPlugins[id])
      ? installedPlugins[id].filter(isPlainObject)
      : [];
    if (entries.length === 0) continue;
    const at = id.lastIndexOf('@');
    const name = at === -1 ? id : id.slice(0, at);
    const marketplace = at === -1 ? '' : id.slice(at + 1);
    if (
      id.length > MAX_NAME_LENGTH * 2 + 1 ||
      !PLUGIN_ID_RE.test(id) ||
      name.length > MAX_NAME_LENGTH ||
      marketplace.length > MAX_NAME_LENGTH
    ) {
      warnings.push('Плагин ' + id + ': пропущено некорректное имя');
      continue;
    }
    let entry = entries.find((e) => e.scope === 'user');
    if (!entry) {
      const sorted = entries.slice().sort((a, b) => {
        const ap = typeof a.projectPath === 'string' ? a.projectPath : null;
        const bp = typeof b.projectPath === 'string' ? b.projectPath : null;
        if (ap === bp) return 0;
        if (ap === null) return 1;
        if (bp === null) return -1;
        return byString(ap, bp);
      });
      entry = sorted[0];
    }
    const scope = typeof entry.scope === 'string' ? entry.scope : 'user';
    const rawProjectPath =
      scope === 'user' ? null : typeof entry.projectPath === 'string' ? entry.projectPath : null;
    // Network/device paths never reach the filesystem and are not written to backups.
    const projectPath = rawProjectPath && isAbsoluteProjectPath(rawProjectPath) ? rawProjectPath : null;
    const version = typeof entry.version === 'string' && entry.version.length <= MAX_NAME_LENGTH ? entry.version : '';
    const enabled =
      scope === 'user' ? userEnabled[id] === true : isProjectEnabled(id, projectPath);
    plugins.push({ id, name, marketplace, version, scope, projectPath, enabled });
  }
  plugins.sort((a, b) => byString(a.id, b.id));

  // --- Маркетплейсы ---
  const known = readJson(path.join(claudeDir, 'plugins', 'known_marketplaces.json'));
  const knownMap = known.ok && isPlainObject(known.value) ? known.value : {};
  const extraMap = isPlainObject(userSettings.extraKnownMarketplaces)
    ? userSettings.extraKnownMarketplaces
    : {};
  const names = new Set([...Object.keys(knownMap), ...Object.keys(extraMap)]);
  const marketplaces = [];
  for (const name of names) {
    if (name === BUILTIN_MARKETPLACE) continue;
    if (!NAME_RE.test(name) || name.length > MAX_NAME_LENGTH) {
      warnings.push('Маркетплейс ' + name + ': пропущено некорректное имя');
      continue;
    }
    const fromKnown = Object.prototype.hasOwnProperty.call(knownMap, name) ? knownMap[name] : null;
    const fromExtra = Object.prototype.hasOwnProperty.call(extraMap, name) ? extraMap[name] : null;
    const record = fromKnown !== null ? fromKnown : fromExtra;
    if (!isPlainObject(record) || !isPlainObject(record.source)) continue;
    if (!isValidMarketplaceSource(record.source)) {
      warnings.push('Маркетплейс ' + name + ': некорректный источник');
      continue;
    }
    marketplaces.push({ name, source: record.source });
  }
  marketplaces.sort((a, b) => byString(a.name, b.name));

  // --- MCP ---
  const claudeJson = readJson(claudeJsonPath, MAX_CLAUDE_JSON_BYTES);
  const claudeJsonValue = claudeJson.ok && isPlainObject(claudeJson.value) ? claudeJson.value : {};
  const rawMcp = isPlainObject(claudeJsonValue.mcpServers) ? claudeJsonValue.mcpServers : {};
  const mcpServers = filterMcpMap(rawMcp, warnings);

  // --- Агенты ---
  const agents = scanNamedMarkdownDir(path.join(claudeDir, 'agents'), 'Агент', warnings, budget);

  // --- Команды (могут быть вложенными: git/commit.md) ---
  const commands = scanCommandsDir(path.join(claudeDir, 'commands'), warnings, budget);

  // --- Стили вывода ---
  const outputStyles = scanNamedMarkdownDir(path.join(claudeDir, 'output-styles'), 'Стиль вывода', warnings, budget);

  // --- Глобальный CLAUDE.md ---
  let claudeMd = null;
  const claudeMdPath = path.join(claudeDir, 'CLAUDE.md');
  try {
    const st = fs.lstatSync(claudeMdPath);
    if (st.isSymbolicLink()) {
      warnings.push('CLAUDE.md: пропущен симлинк');
    } else if (st.isFile()) {
      const res = budget.read(claudeMdPath);
      if (res.ok) {
        claudeMd = {
          personal: true,
          files: [{ path: 'CLAUDE.md', encoding: 'base64', data: res.buffer.toString('base64') }],
        };
      } else if (res.kind === 'limit') {
        warnings.push('CLAUDE.md: превышен общий лимит размера бэкапа');
      } else if (res.kind !== 'missing') {
        warnings.push('CLAUDE.md: не удалось прочитать');
      }
    }
  } catch (err) {
    if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') {
      warnings.push('CLAUDE.md: не удалось прочитать');
    }
  }

  // --- Проектные MCP ---
  const projectMcpServers = [];
  const candidateProjects = new Set();
  const rawProjects = isPlainObject(claudeJsonValue.projects) ? claudeJsonValue.projects : {};
  for (const p of Object.keys(rawProjects)) {
    if (isAbsoluteProjectPath(p)) candidateProjects.add(p);
  }
  for (const p of plugins) {
    if (p.projectPath && isAbsoluteProjectPath(p.projectPath)) candidateProjects.add(p.projectPath);
  }
  const sortedProjects = Array.from(candidateProjects).sort(byString);
  for (const projectPath of sortedProjects) {
    const projectRecord = isPlainObject(rawProjects[projectPath]) ? rawProjects[projectPath] : null;
    if (projectRecord && isPlainObject(projectRecord.mcpServers)) {
      const servers = filterMcpMap(projectRecord.mcpServers, warnings);
      if (Object.keys(servers).length > 0) {
        projectMcpServers.push({ projectPath, source: 'claude-json', servers });
      }
    }
    const mcpJsonPath = path.join(projectPath, '.mcp.json');
    let st;
    try {
      st = fs.lstatSync(mcpJsonPath);
    } catch {
      st = null;
    }
    if (!st) continue;
    if (st.isSymbolicLink()) {
      warnings.push('Проектный MCP ' + projectPath + ': пропущен симлинк .mcp.json');
      continue;
    }
    if (!st.isFile()) continue;
    if (st.size > MAX_MCP_JSON_BYTES) {
      warnings.push('Проектный MCP ' + projectPath + ': .mcp.json слишком большой');
      continue;
    }
    const mcpJson = readJsonFile(mcpJsonPath, warnings, MAX_MCP_JSON_BYTES);
    if (!mcpJson.ok || !isPlainObject(mcpJson.value) || !isPlainObject(mcpJson.value.mcpServers)) continue;
    const servers = filterMcpMap(mcpJson.value.mcpServers, warnings);
    if (Object.keys(servers).length > 0) {
      projectMcpServers.push({ projectPath, source: 'mcp-json', servers });
    }
  }
  projectMcpServers.sort((a, b) => byString(a.projectPath, b.projectPath) || byString(a.source, b.source));

  return {
    skills,
    plugins,
    marketplaces,
    mcpServers,
    agents,
    commands,
    outputStyles,
    claudeMd,
    projectMcpServers,
    warnings,
  };
}

function filterMcpMap(raw, warnings) {
  const out = {};
  for (const name of Object.keys(raw)) {
    if (!NAME_RE.test(name) || name.length > MAX_NAME_LENGTH) {
      warnings.push('MCP-сервер ' + name + ': пропущено некорректное имя');
      continue;
    }
    if (!isPlainObject(raw[name]) || !isValidMcpServerDef(raw[name])) {
      warnings.push('MCP-сервер ' + name + ': некорректное определение');
      continue;
    }
    out[name] = raw[name];
  }
  return out;
}

// Плоский каталог с md-файлами (агенты, стили вывода): один файл = один элемент.
function scanNamedMarkdownDir(dir, kindLabel, warnings, budget) {
  const items = [];
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') {
      warnings.push('Не удалось прочитать ' + dir);
    }
    return items;
  }
  entries.sort((a, b) => byString(a.name, b.name));
  for (const e of entries) {
    if (!e.name.toLowerCase().endsWith('.md')) continue;
    if (e.isSymbolicLink()) {
      warnings.push(kindLabel + ' ' + e.name + ': пропущен симлинк ' + e.name);
      continue;
    }
    if (!e.isFile()) continue;
    const name = e.name.slice(0, -3);
    if (!isValidItemName(name)) {
      warnings.push(kindLabel + ' ' + name + ': пропущено некорректное имя');
      continue;
    }
    const res = budget.read(path.join(dir, e.name));
    if (res.ok) {
      items.push({ name, files: [{ path: e.name, encoding: 'base64', data: res.buffer.toString('base64') }] });
    } else if (res.kind === 'limit') {
      warnings.push(kindLabel + ' ' + name + ': превышен общий лимит размера бэкапа');
    } else if (res.kind !== 'missing') {
      warnings.push(kindLabel + ' ' + name + ': не удалось прочитать ' + e.name);
    }
  }
  items.sort((a, b) => byString(a.name, b.name));
  return items;
}

// Каталог команд: .md-файлы могут лежать во вложенных подкаталогах (git/commit.md).
function scanCommandsDir(dir, warnings, budget) {
  const items = [];
  function walk(currentDir, relDir) {
    let entries;
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch (err) {
      if (relDir === '' && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) return;
      warnings.push('Команда ' + (relDir || '.') + ': не удалось прочитать каталог');
      return;
    }
    entries.sort((a, b) => byString(a.name, b.name));
    for (const e of entries) {
      const relPath = relDir ? relDir + '/' + e.name : e.name;
      if (relPath.length > MAX_REL_PATH_LENGTH + 4) continue;
      if (e.isSymbolicLink()) {
        warnings.push('Команда ' + relPath + ': пропущен симлинк');
        continue;
      }
      if (e.isDirectory()) {
        if (safeRelativePath(relPath + '/x') === null) continue;
        walk(path.join(currentDir, e.name), relPath);
        continue;
      }
      if (!e.isFile() || !e.name.toLowerCase().endsWith('.md')) continue;
      const name = relPath.slice(0, -3);
      if (name === '' || !isValidCommandName(name)) {
        warnings.push('Команда ' + relPath + ': пропущено некорректное имя');
        continue;
      }
      const res = budget.read(path.join(currentDir, e.name));
      if (res.ok) {
        items.push({ name, files: [{ path: relPath, encoding: 'base64', data: res.buffer.toString('base64') }] });
      } else if (res.kind === 'limit') {
        warnings.push('Команда ' + name + ': превышен общий лимит размера бэкапа');
      } else if (res.kind !== 'missing') {
        warnings.push('Команда ' + name + ': не удалось прочитать ' + relPath);
      }
    }
  }
  walk(dir, '');
  items.sort((a, b) => byString(a.name, b.name));
  return items;
}

function walkSkillDir(dir, rel, skillName, files, warnings, budget) {
  const result = { limitHit: false, readError: false };
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    warnings.push('Скилл ' + skillName + ': не удалось прочитать ' + (rel || '.'));
    result.readError = true;
    return result;
  }
  entries.sort((a, b) => byString(a.name, b.name));
  for (const e of entries) {
    const relPath = rel ? rel + '/' + e.name : e.name;
    if (e.isSymbolicLink()) {
      warnings.push('Скилл ' + skillName + ': пропущен симлинк ' + relPath);
      continue;
    }
    if (e.isDirectory()) {
      if (safeRelativePath(relPath + '/x') === null) continue;
      const nested = walkSkillDir(path.join(dir, e.name), relPath, skillName, files, warnings, budget);
      if (nested.limitHit) result.limitHit = true;
      if (nested.readError) result.readError = true;
      continue;
    }
    if (!e.isFile()) continue;
    if (safeRelativePath(relPath) === null) {
      warnings.push('Скилл ' + skillName + ': пропущен файл с некорректным путём ' + relPath);
      continue;
    }
    const res = budget.read(path.join(dir, e.name));
    if (res.ok) {
      files.push({ path: relPath, encoding: 'base64', data: res.buffer.toString('base64') });
    } else if (res.kind === 'limit') {
      result.limitHit = true;
    } else if (res.kind !== 'missing') {
      warnings.push('Скилл ' + skillName + ': не удалось прочитать ' + relPath);
      if (relPath === 'SKILL.md') result.readError = true;
    }
  }
  return result;
}

module.exports = { scanClaude, readFileLimited };
