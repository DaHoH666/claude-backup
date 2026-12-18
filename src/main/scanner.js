'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { NAME_RE, PLUGIN_ID_RE, isValidMarketplaceSource, isAbsoluteProjectPath, safeRelativePath } = require('./manifest');

const BUILTIN_MARKETPLACE = 'anthropic-plugin-directory';
const MAX_PROJECT_SCAN = 200;
const MAX_MCP_JSON_BYTES = 1024 * 1024;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function byString(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function readJsonFile(file, warnings) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') {
      warnings.push('Не удалось прочитать ' + file);
    }
    return { ok: false };
  }
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    warnings.push('Не удалось прочитать ' + file);
    return { ok: false };
  }
}

function scanClaude(claudeDir, options = {}) {
  const warnings = [];
  const claudeJsonPath = options.claudeJsonPath || path.join(path.dirname(claudeDir), '.claude.json');

  function readJson(file) {
    return readJsonFile(file, warnings);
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
    if (!NAME_RE.test(name)) {
      warnings.push('Скилл ' + name + ': пропущено некорректное имя');
      continue;
    }
    const skillDir = path.join(skillsDir, name);
    let st;
    try {
      st = fs.lstatSync(path.join(skillDir, 'SKILL.md'));
    } catch {
      continue;
    }
    if (!st.isFile()) continue;
    const files = [];
    walkSkillDir(skillDir, '', name, files, warnings);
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
    if (typeof projectPath !== 'string' || projectPath === '') return false;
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
    if (!PLUGIN_ID_RE.test(id)) {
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
    const at = id.lastIndexOf('@');
    const name = at === -1 ? id : id.slice(0, at);
    const marketplace = at === -1 ? '' : id.slice(at + 1);
    const projectPath =
      scope === 'user' ? null : typeof entry.projectPath === 'string' ? entry.projectPath : null;
    const version = typeof entry.version === 'string' ? entry.version : '';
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
    if (!NAME_RE.test(name)) {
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
  const claudeJson = readJson(claudeJsonPath);
  const claudeJsonValue = claudeJson.ok && isPlainObject(claudeJson.value) ? claudeJson.value : {};
  const rawMcp = isPlainObject(claudeJsonValue.mcpServers) ? claudeJsonValue.mcpServers : {};
  const mcpServers = {};
  for (const name of Object.keys(rawMcp)) {
    if (!NAME_RE.test(name)) {
      warnings.push('MCP-сервер ' + name + ': пропущено некорректное имя');
      continue;
    }
    if (!isPlainObject(rawMcp[name])) {
      warnings.push('MCP-сервер ' + name + ': некорректное определение');
      continue;
    }
    mcpServers[name] = rawMcp[name];
  }

  // --- Агенты ---
  const agents = scanNamedMarkdownDir(path.join(claudeDir, 'agents'), 'Агент', warnings);

  // --- Команды (могут быть вложенными: git/commit.md) ---
  const commands = scanCommandsDir(path.join(claudeDir, 'commands'), warnings);

  // --- Стили вывода ---
  const outputStyles = scanNamedMarkdownDir(path.join(claudeDir, 'output-styles'), 'Стиль вывода', warnings);

  // --- Глобальный CLAUDE.md ---
  let claudeMd = null;
  const claudeMdPath = path.join(claudeDir, 'CLAUDE.md');
  try {
    const st = fs.lstatSync(claudeMdPath);
    if (st.isSymbolicLink()) {
      warnings.push('CLAUDE.md: пропущен симлинк');
    } else if (st.isFile()) {
      const buf = fs.readFileSync(claudeMdPath);
      claudeMd = {
        personal: true,
        files: [{ path: 'CLAUDE.md', encoding: 'base64', data: buf.toString('base64') }],
      };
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
  const sortedProjects = Array.from(candidateProjects).sort(byString).slice(0, MAX_PROJECT_SCAN);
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
    const mcpJson = readJsonFile(mcpJsonPath, warnings);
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
    if (!NAME_RE.test(name)) {
      warnings.push('MCP-сервер ' + name + ': пропущено некорректное имя');
      continue;
    }
    if (!isPlainObject(raw[name])) {
      warnings.push('MCP-сервер ' + name + ': некорректное определение');
      continue;
    }
    out[name] = raw[name];
  }
  return out;
}

// Плоский каталог с md-файлами (агенты, стили вывода): один файл = один элемент.
function scanNamedMarkdownDir(dir, kindLabel, warnings) {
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
    if (!NAME_RE.test(name)) {
      warnings.push(kindLabel + ' ' + name + ': пропущено некорректное имя');
      continue;
    }
    try {
      const buf = fs.readFileSync(path.join(dir, e.name));
      items.push({ name, files: [{ path: e.name, encoding: 'base64', data: buf.toString('base64') }] });
    } catch {
      warnings.push(kindLabel + ' ' + name + ': не удалось прочитать ' + e.name);
    }
  }
  items.sort((a, b) => byString(a.name, b.name));
  return items;
}

// Каталог команд: .md-файлы могут лежать во вложенных подкаталогах (git/commit.md).
function scanCommandsDir(dir, warnings) {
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
      if (e.isSymbolicLink()) {
        warnings.push('Команда ' + relPath + ': пропущен симлинк');
        continue;
      }
      if (e.isDirectory()) {
        walk(path.join(currentDir, e.name), relPath);
        continue;
      }
      if (!e.isFile() || !e.name.toLowerCase().endsWith('.md')) continue;
      const name = relPath.slice(0, -3);
      if (name === '' || safeRelativePath(relPath) === null) {
        warnings.push('Команда ' + relPath + ': пропущено некорректное имя');
        continue;
      }
      try {
        const buf = fs.readFileSync(path.join(currentDir, e.name));
        items.push({ name, files: [{ path: relPath, encoding: 'base64', data: buf.toString('base64') }] });
      } catch {
        warnings.push('Команда ' + name + ': не удалось прочитать ' + relPath);
      }
    }
  }
  walk(dir, '');
  items.sort((a, b) => byString(a.name, b.name));
  return items;
}

function walkSkillDir(dir, rel, skillName, files, warnings) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    warnings.push('Скилл ' + skillName + ': не удалось прочитать ' + (rel || '.'));
    return;
  }
  entries.sort((a, b) => byString(a.name, b.name));
  for (const e of entries) {
    const relPath = rel ? rel + '/' + e.name : e.name;
    if (e.isSymbolicLink()) {
      warnings.push('Скилл ' + skillName + ': пропущен симлинк ' + relPath);
      continue;
    }
    if (e.isDirectory()) {
      walkSkillDir(path.join(dir, e.name), relPath, skillName, files, warnings);
      continue;
    }
    if (!e.isFile()) continue;
    try {
      const buf = fs.readFileSync(path.join(dir, e.name));
      files.push({ path: relPath, encoding: 'base64', data: buf.toString('base64') });
    } catch {
      warnings.push('Скилл ' + skillName + ': не удалось прочитать ' + relPath);
    }
  }
}

module.exports = { scanClaude };
