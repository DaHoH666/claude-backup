'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {
  safeRelativePath,
  isPlainObject,
  isValidItemName,
  isValidCommandName,
  isAbsoluteProjectPath,
  foldName,
  describeValue,
  NAME_RE,
  MAX_NAME_LENGTH,
} = require('./manifest');
const { readFileLimited } = require('./scanner');

const BUILTIN_MARKETPLACE = 'anthropic-plugin-directory';
const MAX_JSON_READ_BYTES = 16 * 1024 * 1024;
const MAX_PROJECT_MCP_READ_BYTES = 1024 * 1024;
const BENIGN_PATTERNS = {
  install: /already installed|уже установлен/i,
  'marketplace-add': /already exists|already added|already installed|уже существует|уже добавлен/i,
  enable: /already enabled|уже включ/i,
  disable: /already disabled|уже (выключ|отключ)/i,
  'mcp-add': /already exists|уже существует/i,
  'mcp-remove': /not found|no .*mcp server|не найден|не существует/i,
};

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = canonicalize(value[key]);
    return out;
  }
  return value;
}

function deepEqual(a, b) {
  return JSON.stringify(canonicalize(a)) === JSON.stringify(canonicalize(b));
}

function readJsonSafe(file, maxBytes = MAX_JSON_READ_BYTES) {
  if (typeof file !== 'string' || file === '') return null;
  const res = readFileLimited(file, maxBytes);
  if (!res.ok) return null;
  try {
    const parsed = JSON.parse(res.buffer.toString('utf8'));
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function readProjectMcpJson(projectPath) {
  const file = path.join(projectPath, '.mcp.json');
  let st;
  try {
    st = fs.lstatSync(file);
  } catch {
    return null;
  }
  if (st.isSymbolicLink() || !st.isFile()) return null;
  return readJsonSafe(file, MAX_PROJECT_MCP_READ_BYTES);
}

function lstatOrNull(fsImpl, target) {
  try {
    return fsImpl.lstatSync(target);
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) return null;
    throw err;
  }
}

// Walks every existing component of relPath under root with lstat. Any symlink
// or junction (including a symlinked section directory) is reported as the
// offending relative path; missing components are fine.
function findSymlinkComponent(fsImpl, root, relPath) {
  const parts = String(relPath).split('/').filter(Boolean);
  let cur = root;
  let relSoFar = '';
  for (const part of parts) {
    cur = path.join(cur, part);
    relSoFar = relSoFar ? relSoFar + '/' + part : part;
    let st;
    try {
      st = fsImpl.lstatSync(cur);
    } catch (err) {
      if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) return null;
      return relSoFar;
    }
    if (st.isSymbolicLink()) return relSoFar;
  }
  return null;
}

function ensureRootDirectory(fsImpl, root) {
  let st = lstatOrNull(fsImpl, root);
  if (st === null) {
    fsImpl.mkdirSync(root, { recursive: true });
    st = lstatOrNull(fsImpl, root);
  }
  if (!st) throw new Error('Не удалось создать каталог ~/.claude');
  let target = st;
  if (st.isSymbolicLink()) {
    // The ~/.claude directory itself may be a dotfiles symlink; only paths
    // inside it are checked for symlink escapes.
    try {
      target = fsImpl.statSync(root);
    } catch {
      throw new Error('Каталог ~/.claude недоступен');
    }
  }
  if (!target.isDirectory()) throw new Error('Каталог ~/.claude не является каталогом');
}

// Creates relDir under root one component at a time and refuses to traverse an
// existing symlink/junction. On return the real path is verified to stay inside
// the real root.
function ensureDirSafe(fsImpl, root, relDir) {
  ensureRootDirectory(fsImpl, root);
  const segs = relDir ? String(relDir).split('/').filter(Boolean) : [];
  let cur = root;
  let relSoFar = '';
  for (const seg of segs) {
    cur = path.join(cur, seg);
    relSoFar = relSoFar ? relSoFar + '/' + seg : seg;
    let st = lstatOrNull(fsImpl, cur);
    if (st === null) {
      try {
        fsImpl.mkdirSync(cur);
      } catch (err) {
        if (!err || err.code !== 'EEXIST') throw err;
      }
      st = lstatOrNull(fsImpl, cur);
    }
    if (st === null) throw new Error('Не удалось создать каталог: ' + describeValue(relSoFar, 200));
    if (st.isSymbolicLink()) {
      throw new Error('Путь содержит симлинк или junction: ' + describeValue(relSoFar, 200));
    }
    if (!st.isDirectory()) throw new Error('Путь занят файлом: ' + describeValue(relSoFar, 200));
  }
  let realRoot;
  let realCur;
  try {
    realRoot = fsImpl.realpathSync(root);
    realCur = fsImpl.realpathSync(cur);
  } catch {
    throw new Error('Не удалось проверить путь: ' + describeValue(relSoFar || '.', 200));
  }
  if (realCur !== realRoot && !realCur.startsWith(realRoot + path.sep)) {
    throw new Error('Путь выходит за пределы ~/.claude: ' + describeValue(relSoFar || '.', 200));
  }
  return cur;
}

function isSafeRegularFile(fsImpl, root, rel) {
  if (findSymlinkComponent(fsImpl, root, rel) !== null) return { ok: false, reason: 'symlink' };
  const dest = path.resolve(root, rel);
  let st;
  try {
    st = fsImpl.lstatSync(dest);
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) return { ok: false, reason: 'missing' };
    return { ok: false, reason: 'error' };
  }
  if (st.isSymbolicLink()) return { ok: false, reason: 'symlink' };
  if (!st.isFile()) return { ok: false, reason: 'not-file' };
  return { ok: true, dest };
}

// Плоские md-разделы: один элемент = один файл `<section>/<name>.md`.
function planFlatFileSection(section, items, claudeDir, overwriteKeys, fsImpl = fs) {
  const steps = [];
  const root = path.resolve(claudeDir, section);
  for (const item of items) {
    const rawName = item && item.name;
    const safeName = typeof rawName === 'string' ? rawName : describeValue(rawName);
    const key = section + ':' + safeName;
    const label = sectionLabel(section, describeValue(rawName, 200));
    if (!isPlainObject(item) || !isValidItemName(rawName)) {
      steps.push({ action: 'fail', key, label, reason: 'некорректное имя: ' + describeValue(rawName, 200) });
      continue;
    }
    const rel = safeRelativePath(rawName + '.md');
    const itemFiles = Array.isArray(item.files) ? item.files : [];
    const file = itemFiles.length === 1 ? itemFiles[0] : null;
    if (rel === null || !isPlainObject(file) || safeRelativePath(file.path) !== rel) {
      steps.push({
        action: 'fail',
        key,
        label,
        reason: 'файл не соответствует имени ' + describeValue(file && file.path, 120),
      });
      continue;
    }
    const badPath = findSymlinkComponent(fsImpl, claudeDir, section + '/' + rel);
    if (badPath !== null) {
      steps.push({ action: 'fail', key, label, reason: 'путь содержит симлинк или junction: ' + describeValue(badPath, 200) });
      continue;
    }
    const dest = path.resolve(root, rel);
    let destStat = null;
    try {
      destStat = lstatOrNull(fsImpl, dest);
    } catch {
      steps.push({ action: 'fail', key, label, reason: 'не удалось проверить путь назначения' });
      continue;
    }
    if (destStat !== null && !destStat.isFile()) {
      steps.push({ action: 'fail', key, label, reason: 'путь назначения занят каталогом или не является файлом' });
      continue;
    }
    const exists = destStat !== null;
    const overwrite = overwriteKeys.has(key);
    if (exists && !overwrite) {
      steps.push({
        action: 'skip',
        key,
        label,
        reason: sectionAlreadyReason(section),
        exists: true,
        overwritable: true,
      });
      continue;
    }
    const files = [
      {
        path: rel,
        dest: section + '/' + rel,
        encoding: file.encoding,
        data: file.data,
      },
    ];
    steps.push({ action: 'write', key, label, overwrite, exists, files });
  }
  return steps;
}

function sectionLabel(section, name) {
  if (section === 'agents') return 'Агент ' + name;
  if (section === 'commands') return 'Команда ' + name;
  if (section === 'output-styles') return 'Стиль вывода ' + name;
  return name;
}

function sectionAlreadyReason(section) {
  if (section === 'agents') return 'агент уже есть';
  if (section === 'commands') return 'команда уже есть';
  if (section === 'output-styles') return 'стиль вывода уже есть';
  return 'файл уже есть';
}

function findSkillOnDisk(claudeDir, name, fsImpl = fs) {
  const skillsDir = path.join(claudeDir, 'skills');
  let entries;
  try {
    entries = fsImpl.readdirSync(skillsDir, { withFileTypes: true });
  } catch {
    return null;
  }
  const folded = foldName(name);
  for (const e of entries) {
    if (foldName(e.name) === folded) return e.name;
  }
  return null;
}

function planRestore(manifest, target, options = {}) {
  const cli = target && target.cli;
  if (!cli || !cli.found) {
    return { ok: false, error: 'Claude Code CLI не найден. Установите Claude Code и перезапустите приложение.' };
  }

  const warnings = [];
  if (!cli.supported) {
    warnings.push('Версия Claude Code CLI ниже проверенной (2.1.351) — восстановление может работать некорректно');
  }

  const inventory = (target && target.inventory) || {};
  const claudeDir = target && target.claudeDir ? target.claudeDir : null;
  const claudeJsonPath = target && target.claudeJsonPath ? target.claudeJsonPath : null;
  const invMarketplaces = Array.isArray(inventory.marketplaces) ? inventory.marketplaces : [];
  const invPlugins = Array.isArray(inventory.plugins) ? inventory.plugins : [];
  const invSkills = Array.isArray(inventory.skills) ? inventory.skills : [];
  const invMcp = isPlainObject(inventory.mcpServers) ? inventory.mcpServers : {};
  const overwriteSkills = Boolean(options && options.overwriteSkills);
  const overwriteKeys = new Set(
    Array.isArray(options && options.overwriteKeys) ? options.overwriteKeys : []
  );
  const replaceMcpKeys = new Set(
    Array.isArray(options && options.replaceMcpKeys) ? options.replaceMcpKeys : []
  );
  const restoreProjectMcp = Boolean(options && options.restoreProjectMcp);
  const steps = [];

  for (const mk of manifest.marketplaces || []) {
    const name = mk.name;
    if (name === BUILTIN_MARKETPLACE) continue;
    const key = 'marketplace:' + name;
    const label = 'Маркетплейс ' + name;
    const existing = invMarketplaces.find((m) => m && m.name === name);
    if (existing) {
      if (deepEqual(existing.source, mk.source)) {
        steps.push({ action: 'skip', key, label, reason: 'маркетплейс уже добавлен' });
      } else {
        steps.push({ action: 'fail', key, label, reason: 'маркетплейс с таким именем уже есть, но с другим источником' });
      }
      continue;
    }
    const sourceArg = mk.source.source === 'github' ? mk.source.repo : (mk.source.url ?? mk.source.path ?? mk.source.repo);
    steps.push({
      action: 'run',
      op: 'marketplace-add',
      key,
      label,
      args: ['plugin', 'marketplace', 'add', sourceArg, '--scope', 'user', '--json'],
    });
  }

  for (const p of manifest.plugins || []) {
    const id = p.id;
    const existing = invPlugins.find((x) => x && x.id === id && x.scope === 'user');
    const op = p.enabled ? 'enable' : 'disable';
    const enableLabel = (p.enabled ? 'Включить ' : 'Выключить ') + id;
    if (existing) {
      steps.push({ action: 'skip', key: 'plugin:' + id, label: 'Плагин ' + id, reason: 'уже установлен' });
      if (existing.enabled === p.enabled) {
        steps.push({ action: 'skip', key: 'enable:' + id, label: enableLabel, reason: 'состояние включения уже совпадает' });
      } else {
        steps.push({ action: 'run', op, key: 'enable:' + id, label: enableLabel, args: ['plugin', op, id, '--scope', 'user', '--json'] });
      }
    } else {
      steps.push({
        action: 'run',
        op: 'install',
        key: 'plugin:' + id,
        label: 'Плагин ' + id,
        args: ['plugin', 'install', id, '--scope', 'user', '-y', '--json'],
      });
      steps.push({ action: 'run', op, key: 'enable:' + id, label: enableLabel, args: ['plugin', op, id, '--scope', 'user', '--json'] });
    }
  }

  for (const s of manifest.skills || []) {
    const rawName = s && s.name;
    const name = typeof rawName === 'string' ? rawName : '';
    const key = 'skill:' + (typeof rawName === 'string' ? rawName : describeValue(rawName));
    const label = 'Скилл ' + describeValue(rawName, 200);
    if (!isPlainObject(s) || !isValidItemName(rawName)) {
      steps.push({ action: 'fail', key, label, reason: 'некорректное имя: ' + describeValue(rawName, 200) });
      continue;
    }
    if (claudeDir) {
      const badPath = findSymlinkComponent(fs, claudeDir, 'skills/' + name);
      if (badPath !== null) {
        steps.push({ action: 'fail', key, label, reason: 'путь содержит симлинк или junction: ' + describeValue(badPath, 200) });
        continue;
      }
    }
    const invExists = invSkills.some((x) => x && typeof x.name === 'string' && foldName(x.name) === foldName(name));
    const diskExists = claudeDir ? findSkillOnDisk(claudeDir, name) !== null : false;
    const exists = invExists || diskExists;
    const overwrite = overwriteSkills || overwriteKeys.has(key);
    if (exists && !overwrite) {
      steps.push({
        action: 'skip',
        key,
        label,
        reason: 'скилл уже установлен',
        exists: true,
        overwritable: true,
      });
    } else {
      steps.push({ action: 'skill', key, label, name, overwrite, exists, files: s.files });
    }
  }

  if (claudeDir) {
    steps.push(...planFlatFileSection('agents', manifest.agents || [], claudeDir, overwriteKeys));
    steps.push(...planCommandsSection(manifest.commands || [], claudeDir, overwriteKeys));
    steps.push(...planFlatFileSection('output-styles', manifest.outputStyles || [], claudeDir, overwriteKeys));

    if (manifest.claudeMd && Array.isArray(manifest.claudeMd.files) && manifest.claudeMd.files.length > 0) {
      const key = 'claudeMd';
      const mdFiles = manifest.claudeMd.files;
      const file = mdFiles.length === 1 ? mdFiles[0] : null;
      if (!isPlainObject(file) || safeRelativePath(file.path) !== 'CLAUDE.md') {
        steps.push({ action: 'fail', key, label: 'CLAUDE.md', reason: 'некорректные данные CLAUDE.md' });
      } else {
        const badPath = findSymlinkComponent(fs, claudeDir, 'CLAUDE.md');
        if (badPath !== null) {
          steps.push({ action: 'fail', key, label: 'CLAUDE.md', reason: 'путь содержит симлинк или junction: ' + describeValue(badPath, 200) });
        } else {
          const dest = path.resolve(claudeDir, 'CLAUDE.md');
          let destStat = null;
          try {
            destStat = lstatOrNull(fs, dest);
          } catch {
            destStat = null;
          }
          if (destStat !== null && !destStat.isFile()) {
            steps.push({ action: 'fail', key, label: 'CLAUDE.md', reason: 'путь назначения занят каталогом или не является файлом' });
          } else {
            const exists = destStat !== null;
            const overwrite = overwriteKeys.has(key);
            if (exists && !overwrite) {
              steps.push({
                action: 'skip',
                key,
                label: 'CLAUDE.md',
                reason: 'CLAUDE.md уже есть',
                exists: true,
                overwritable: true,
              });
            } else {
              const files = [
                {
                  path: 'CLAUDE.md',
                  dest: 'CLAUDE.md',
                  encoding: file.encoding,
                  data: file.data,
                },
              ];
              steps.push({ action: 'write', key, label: 'CLAUDE.md', overwrite, exists, files });
            }
          }
        }
      }
    }
  }

  for (const name of Object.keys(manifest.mcpServers || {})) {
    const key = 'mcp:' + name;
    const def = manifest.mcpServers[name];
    if (Object.prototype.hasOwnProperty.call(invMcp, name)) {
      if (deepEqual(invMcp[name], def)) {
        steps.push({ action: 'skip', key, label: 'MCP-сервер ' + name, reason: 'MCP-сервер уже настроен', exists: true });
      } else if (replaceMcpKeys.has(key)) {
        steps.push({
          action: 'run',
          op: 'mcp-replace',
          key,
          label: 'Заменить MCP-сервер ' + name,
          replaces: true,
          args: ['mcp', 'remove', name, '--scope', 'user'],
          then: {
            args: ['mcp', 'add-json', name, '-', '--scope', 'user'],
            stdin: JSON.stringify(def),
            logArgs: ['mcp', 'add-json', name, '<...>', '--scope', 'user'],
          },
          logArgs: ['mcp', 'remove', name, '--scope', 'user'],
        });
      } else {
        steps.push({
          action: 'fail',
          key,
          label: 'MCP-сервер ' + name,
          reason: 'MCP-сервер с таким именем уже настроен с другим определением',
          exists: true,
          replaceable: true,
          name,
        });
      }
      continue;
    }
    steps.push({
      action: 'run',
      op: 'mcp-add',
      key,
      label: 'MCP-сервер ' + name,
      args: ['mcp', 'add-json', name, '-', '--scope', 'user'],
      stdin: JSON.stringify(def),
      logArgs: ['mcp', 'add-json', name, '<...>', '--scope', 'user'],
    });
  }

  if (restoreProjectMcp) {
    steps.push(...planProjectMcpSteps(manifest.projectMcpServers || [], claudeJsonPath));
  }

  return { ok: true, steps, warnings };
}

function planCommandsSection(commands, claudeDir, overwriteKeys) {
  const steps = [];
  const root = path.resolve(claudeDir, 'commands');
  for (const item of commands) {
    const rawName = item && item.name;
    const safeName = typeof rawName === 'string' ? rawName : describeValue(rawName);
    const key = 'commands:' + safeName;
    const label = 'Команда ' + describeValue(rawName, 200);
    if (!isPlainObject(item) || !isValidCommandName(rawName)) {
      steps.push({ action: 'fail', key, label, reason: 'некорректное имя: ' + describeValue(rawName, 200) });
      continue;
    }
    const relName = safeRelativePath(rawName + '.md');
    const itemFiles = Array.isArray(item.files) ? item.files : [];
    const file = itemFiles.length === 1 ? itemFiles[0] : null;
    if (relName === null || !isPlainObject(file) || safeRelativePath(file.path) !== relName) {
      steps.push({
        action: 'fail',
        key,
        label,
        reason: 'файл не соответствует имени ' + describeValue(file && file.path, 120),
      });
      continue;
    }
    const badPath = findSymlinkComponent(fs, claudeDir, 'commands/' + relName);
    if (badPath !== null) {
      steps.push({ action: 'fail', key, label, reason: 'путь содержит симлинк или junction: ' + describeValue(badPath, 200) });
      continue;
    }
    const dest = path.resolve(root, relName);
    let destStat = null;
    try {
      destStat = lstatOrNull(fs, dest);
    } catch {
      steps.push({ action: 'fail', key, label, reason: 'не удалось проверить путь назначения' });
      continue;
    }
    if (destStat !== null && !destStat.isFile()) {
      steps.push({ action: 'fail', key, label, reason: 'путь назначения занят каталогом или не является файлом' });
      continue;
    }
    const exists = destStat !== null;
    const overwrite = overwriteKeys.has(key);
    if (exists && !overwrite) {
      steps.push({
        action: 'skip',
        key,
        label,
        reason: 'команда уже есть',
        exists: true,
        overwritable: true,
      });
      continue;
    }
    const files = [
      {
        path: relName,
        dest: 'commands/' + relName,
        encoding: file.encoding,
        data: file.data,
      },
    ];
    steps.push({ action: 'write', key, label, overwrite, exists, files });
  }
  return steps;
}

function planProjectMcpSteps(entries, claudeJsonPath) {
  const steps = [];
  const claudeJson = claudeJsonPath ? readJsonSafe(claudeJsonPath) : null;
  for (const entry of entries) {
    if (!isPlainObject(entry)) continue;
    const projectPath = entry.projectPath;
    const source = entry.source === 'mcp-json' ? 'mcp-json' : 'claude-json';
    const servers = isPlainObject(entry.servers) ? entry.servers : {};
    const names = Object.keys(servers);
    // Entries without servers emit no steps and must not touch the filesystem.
    if (names.length === 0) continue;
    const keyProject = typeof projectPath === 'string' ? projectPath : describeValue(projectPath, 1024);
    const labelProject = describeValue(projectPath, 1024);
    const localOk = isAbsoluteProjectPath(projectPath);
    let projectOk = false;
    if (localOk) {
      try {
        projectOk = fs.statSync(projectPath).isDirectory();
      } catch {
        projectOk = false;
      }
    }
    for (const name of names) {
      const def = servers[name];
      const key = 'project-mcp:' + source + ':' + keyProject + ':' + (typeof name === 'string' ? name : describeValue(name));
      const label = 'Проектный MCP ' + describeValue(name, 200) + ' (' + labelProject + ')';
      if (typeof name !== 'string' || name.length > MAX_NAME_LENGTH || !NAME_RE.test(name)) {
        steps.push({ action: 'fail', key, label, reason: 'некорректное имя MCP-сервера' });
        continue;
      }
      if (!localOk) {
        steps.push({
          action: 'skip',
          key,
          label,
          reason: 'недопустимый путь проекта',
          projectMissing: true,
        });
        continue;
      }
      if (!projectOk) {
        steps.push({
          action: 'skip',
          key,
          label,
          reason: 'папка проекта не найдена',
          projectMissing: true,
        });
        continue;
      }
      let existing;
      if (source === 'claude-json') {
        const proj = claudeJson && isPlainObject(claudeJson.projects) ? claudeJson.projects[projectPath] : null;
        existing =
          proj && isPlainObject(proj.mcpServers) && Object.prototype.hasOwnProperty.call(proj.mcpServers, name)
            ? proj.mcpServers[name]
            : undefined;
      } else {
        const mcpJson = readProjectMcpJson(projectPath);
        existing =
          mcpJson && isPlainObject(mcpJson.mcpServers) && Object.prototype.hasOwnProperty.call(mcpJson.mcpServers, name)
            ? mcpJson.mcpServers[name]
            : undefined;
      }
      if (existing !== undefined) {
        if (deepEqual(existing, def)) {
          steps.push({ action: 'skip', key, label, reason: 'проектный MCP-сервер уже настроен', exists: true });
        } else {
          steps.push({
            action: 'fail',
            key,
            label,
            reason: 'проектный MCP-сервер с таким именем уже настроен с другим определением',
            exists: true,
          });
        }
        continue;
      }
      steps.push({
        action: 'run',
        op: 'mcp-add-project',
        key,
        label,
        cwd: projectPath,
        args: ['mcp', 'add-json', name, '-', '--scope', source === 'mcp-json' ? 'project' : 'local'],
        stdin: JSON.stringify(def),
        logArgs: ['mcp', 'add-json', name, '<...>', '--scope', source === 'mcp-json' ? 'project' : 'local'],
      });
    }
  }
  return steps;
}

function writeSkill(claudeDir, step, fsImpl = fs) {
  if (!claudeDir) throw new Error('Не задан каталог ~/.claude');
  const name = step && step.name;
  if (typeof name !== 'string' || !isValidItemName(name)) {
    throw new Error('Некорректное имя скилла: ' + describeValue(name, 200));
  }
  const root = path.resolve(claudeDir);
  const skillsRoot = path.resolve(root, 'skills');
  const files = Array.isArray(step.files) ? step.files : [];
  if (files.length === 0) throw new Error('Нет файлов для записи');
  const targets = [];
  const seen = new Set();
  let hasSkillMd = false;
  for (const file of files) {
    const rel = safeRelativePath(file && file.path);
    if (rel === null) throw new Error('Недопустимый путь файла скилла: ' + describeValue(file && file.path, 200));
    if (file.encoding !== 'base64' || typeof file.data !== 'string') {
      throw new Error('Некорректные данные файла скилла: ' + describeValue(file.path, 200));
    }
    if (seen.has(rel)) throw new Error('Дублирующийся файл скилла: ' + describeValue(rel, 200));
    seen.add(rel);
    if (rel.toLowerCase() === 'skill.md') hasSkillMd = true;
    targets.push({ rel, data: Buffer.from(file.data, 'base64') });
  }
  if (!hasSkillMd) throw new Error('В скилле отсутствует SKILL.md');

  ensureDirSafe(fsImpl, root, 'skills');

  // На регистронезависимой ФС (Windows) и на регистрозависимой с уже
  // существующей папкой другого регистра заменяем именно её, а не создаём
  // рядом второй скилл с тем же именем (итоговая папка — с именем из манифеста).
  const existingName = findSkillOnDisk(root, name, fsImpl);
  const skillDir = path.resolve(skillsRoot, name);
  const existingDir = existingName ? path.resolve(skillsRoot, existingName) : skillDir;
  if (!skillDir.startsWith(skillsRoot + path.sep)) {
    throw new Error('Недопустимый путь скилла: ' + describeValue(name, 200));
  }
  for (const t of targets) {
    const dest = path.resolve(skillDir, t.rel);
    if (!dest.startsWith(skillDir + path.sep)) {
      throw new Error('Недопустимый путь файла скилла: ' + describeValue(t.rel, 200));
    }
  }

  const initial = lstatOrNull(fsImpl, existingDir);
  if (initial) {
    if (initial.isSymbolicLink()) {
      throw new Error('Каталог скилла является симлинком или junction: ' + describeValue(name, 200));
    }
    if (!initial.isDirectory()) {
      throw new Error('Путь скилла занят файлом: ' + describeValue(name, 200));
    }
    if (!step.overwrite) {
      throw new Error('скилл уже установлен, перезапись не разрешена');
    }
  }

  const suffix = process.pid + '-' + crypto.randomBytes(6).toString('hex');
  const tmp = path.join(skillsRoot, '.tmp-' + name + '-' + suffix);
  try {
    fsImpl.mkdirSync(tmp);
    for (const t of targets) {
      const dest = path.resolve(tmp, t.rel);
      if (!dest.startsWith(tmp + path.sep)) {
        throw new Error('Недопустимый путь файла скилла: ' + describeValue(t.rel, 200));
      }
      fsImpl.mkdirSync(path.dirname(dest), { recursive: true });
      fsImpl.writeFileSync(dest, t.data);
    }
  } catch (err) {
    try { fsImpl.rmSync(tmp, { recursive: true, force: true }); } catch {}
    throw err;
  }

  let backup = null;
  try {
    const current = lstatOrNull(fsImpl, existingDir);
    if (current) {
      if (current.isSymbolicLink()) {
        throw new Error('Каталог скилла является симлинком или junction: ' + describeValue(name, 200));
      }
      if (!current.isDirectory()) {
        throw new Error('Путь скилла занят файлом: ' + describeValue(name, 200));
      }
      if (!step.overwrite) {
        throw new Error('скилл уже установлен, перезапись не разрешена');
      }
      backup = path.join(skillsRoot, '.bak-' + name + '-' + suffix);
      fsImpl.renameSync(existingDir, backup);
    }
    try {
      fsImpl.renameSync(tmp, skillDir);
    } catch (err) {
      if (backup) {
        try {
          fsImpl.renameSync(backup, existingDir);
          backup = null;
        } catch {}
      }
      throw err;
    }
  } catch (err) {
    try { fsImpl.rmSync(tmp, { recursive: true, force: true }); } catch {}
    throw err;
  }
  if (backup) {
    try { fsImpl.rmSync(backup, { recursive: true, force: true }); } catch {}
  }
  return { status: 'ok', message: '' };
}

function writeRestoreFiles(claudeDir, step, fsImpl = fs) {
  if (!claudeDir) throw new Error('Не задан каталог ~/.claude');
  const root = path.resolve(claudeDir);
  const files = Array.isArray(step && step.files) ? step.files : [];
  if (files.length === 0) throw new Error('Нет файлов для записи');
  const targets = [];
  const seen = new Set();
  for (const file of files) {
    const rel = safeRelativePath(file && file.dest);
    if (rel === null) throw new Error('Недопустимый путь файла: ' + describeValue(file && file.dest, 200));
    const dest = path.resolve(root, rel);
    if (!dest.startsWith(root + path.sep)) {
      throw new Error('Недопустимый путь файла: ' + describeValue(file.dest, 200));
    }
    if (file.encoding !== 'base64' || typeof file.data !== 'string') {
      throw new Error('Некорректные данные файла: ' + describeValue(file.dest, 200));
    }
    if (seen.has(rel)) throw new Error('Дублирующийся файл: ' + describeValue(rel, 200));
    seen.add(rel);
    targets.push({ rel, dest, data: Buffer.from(file.data, 'base64'), tmp: null });
  }

  ensureRootDirectory(fsImpl, root);

  // Pre-validate every target before touching anything on disk.
  let existed = false;
  for (const t of targets) {
    const dirRel = path.posix.dirname(t.rel);
    if (dirRel !== '.') ensureDirSafe(fsImpl, root, dirRel);
    const check = isSafeRegularFile(fsImpl, root, t.rel);
    if (!check.ok) {
      if (check.reason === 'missing') continue;
      if (check.reason === 'symlink') {
        throw new Error('Файл или путь является симлинком или junction: ' + describeValue(t.rel, 200));
      }
      if (check.reason === 'not-file') {
        throw new Error('Путь занят каталогом или не является файлом: ' + describeValue(t.rel, 200));
      }
      throw new Error('Не удалось проверить путь файла: ' + describeValue(t.rel, 200));
    }
    existed = true;
  }
  if (existed && !step.overwrite) {
    throw new Error('файл уже существует, перезапись не разрешена');
  }

  const suffix = process.pid + '-' + crypto.randomBytes(6).toString('hex');
  try {
    for (const t of targets) {
      t.tmp = t.dest + '.tmp-' + suffix;
      fsImpl.writeFileSync(t.tmp, t.data);
    }
  } catch (err) {
    for (const t of targets) {
      if (t.tmp) { try { fsImpl.rmSync(t.tmp, { force: true }); } catch {} }
    }
    throw err;
  }

  const committed = [];
  try {
    for (const t of targets) {
      const cur = lstatOrNull(fsImpl, t.dest);
      if (cur) {
        if (cur.isSymbolicLink()) {
          throw new Error('Файл или путь является симлинком или junction: ' + describeValue(t.rel, 200));
        }
        if (!cur.isFile()) {
          throw new Error('Путь занят каталогом или не является файлом: ' + describeValue(t.rel, 200));
        }
        if (!step.overwrite) {
          throw new Error('файл уже существует, перезапись не разрешена');
        }
      }
      let backup = null;
      if (cur) {
        backup = t.dest + '.bak-' + suffix;
        fsImpl.renameSync(t.dest, backup);
      }
      try {
        fsImpl.renameSync(t.tmp, t.dest);
      } catch (err) {
        if (backup) {
          try { fsImpl.renameSync(backup, t.dest); } catch {}
        }
        throw err;
      }
      committed.push({ dest: t.dest, backup });
    }
  } catch (err) {
    for (const c of committed.reverse()) {
      try { fsImpl.rmSync(c.dest, { force: true }); } catch {}
      if (c.backup) {
        try { fsImpl.renameSync(c.backup, c.dest); } catch {}
      }
    }
    for (const t of targets) {
      if (t.tmp) { try { fsImpl.rmSync(t.tmp, { force: true }); } catch {} }
    }
    throw err;
  }
  for (const c of committed) {
    if (c.backup) { try { fsImpl.rmSync(c.backup, { force: true }); } catch {} }
  }
  return { status: 'ok', message: '' };
}

function trimMessage(res) {
  const text = String((res && (res.stderr || res.stdout)) || '').trim().slice(0, 500);
  return text || ('код возврата ' + (res && res.code));
}

function verifyFileMatches(root, rel, file) {
  if (typeof rel !== 'string' || rel === '') return false;
  if (!isPlainObject(file) || file.encoding !== 'base64' || typeof file.data !== 'string') return false;
  const expected = Buffer.from(file.data, 'base64');
  const base = path.resolve(root);
  if (findSymlinkComponent(fs, base, rel) !== null) return false;
  const dest = path.resolve(base, rel);
  if (!dest.startsWith(base + path.sep)) return false;
  let st;
  try {
    st = fs.lstatSync(dest);
  } catch {
    return false;
  }
  if (st.isSymbolicLink() || !st.isFile()) return false;
  const res = readFileLimited(dest, expected.length);
  if (!res.ok) return false;
  return res.buffer.length === expected.length && res.buffer.equals(expected);
}

function verifySkill(claudeDir, skill) {
  if (!isPlainObject(skill) || !isValidItemName(skill.name)) return false;
  const files = Array.isArray(skill.files) ? skill.files : [];
  if (files.length === 0) return false;
  let hasSkillMd = false;
  for (const f of files) {
    if (!isPlainObject(f)) return false;
    const rel = safeRelativePath(f.path);
    if (rel === null) return false;
    if (rel.toLowerCase() === 'skill.md') hasSkillMd = true;
    if (!verifyFileMatches(claudeDir, 'skills/' + skill.name + '/' + rel, f)) return false;
  }
  return hasSkillMd;
}

async function verifyRestore(manifest, deps) {
  const { runClaude, claudeDir, claudeJsonPath } = deps;
  const verification = [];

  const plugins = Array.isArray(manifest.plugins) ? manifest.plugins : [];
  if (plugins.length > 0) {
    let list = null;
    let errText = '';
    let res = null;
    try {
      res = await runClaude(['plugin', 'list', '--json']);
      if (res && res.code === 0) {
        const stdout = String(res.stdout || '').trim();
        try {
          list = JSON.parse(stdout);
        } catch {
          const lines = stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
          const last = lines[lines.length - 1];
          try { list = last ? JSON.parse(last) : null; } catch { list = null; }
        }
      }
    } catch (err) {
      errText = err && err.message ? err.message : String(err);
    }
    if (!Array.isArray(list)) {
      const detail = errText || (res && res.code !== 0 ? trimMessage(res) : 'не удалось разобрать ответ plugin list');
      for (const p of plugins) {
        verification.push({ label: 'Проверка плагина ' + p.id, ok: false, detail });
      }
    } else {
      for (const p of plugins) {
        const entry = list.find((e) => e && e.id === p.id && e.scope === 'user');
        if (!entry) {
          verification.push({ label: 'Проверка плагина ' + p.id, ok: false, detail: 'плагин не найден в user-scope' });
        } else if (entry.enabled !== p.enabled) {
          verification.push({ label: 'Проверка плагина ' + p.id, ok: false, detail: 'ожидалось enabled=' + p.enabled + ', получено ' + entry.enabled });
        } else {
          verification.push({ label: 'Проверка плагина ' + p.id, ok: true, detail: 'установлен, enabled=' + entry.enabled });
        }
      }
    }
  }

  const skills = Array.isArray(manifest.skills) ? manifest.skills : [];
  for (const s of skills) {
    const present = claudeDir ? verifySkill(claudeDir, s) : false;
    verification.push({
      label: 'Проверка скилла ' + describeValue(s && s.name, 200),
      ok: present,
      detail: present ? 'SKILL.md на месте' : 'SKILL.md не найден или содержимое отличается',
    });
  }

  if (claudeDir) {
    const fileChecks = [
      ['agents', 'Агент', 'agents', isValidItemName],
      ['outputStyles', 'Стиль вывода', 'output-styles', isValidItemName],
      ['commands', 'Команда', 'commands', isValidCommandName],
    ];
    for (const [section, kindLabel, dirName, nameCheck] of fileChecks) {
      const items = Array.isArray(manifest[section]) ? manifest[section] : [];
      for (const item of items) {
        if (!isPlainObject(item)) continue;
        const name = item.name;
        const rel = nameCheck(name) ? safeRelativePath(name + '.md') : null;
        const file = Array.isArray(item.files) && item.files.length === 1 ? item.files[0] : null;
        const fileMatchesName = rel !== null && isPlainObject(file) && safeRelativePath(file.path) === rel;
        const present = fileMatchesName && verifyFileMatches(claudeDir, dirName + '/' + rel, file);
        verification.push({
          label: 'Проверка: ' + kindLabel + ' ' + describeValue(name, 200),
          ok: present,
          detail: present ? 'файл на месте' : 'файл не найден или содержимое отличается',
        });
      }
    }

    if (manifest.claudeMd && Array.isArray(manifest.claudeMd.files) && manifest.claudeMd.files.length > 0) {
      const files = manifest.claudeMd.files;
      const file = files.length === 1 ? files[0] : null;
      const valid = isPlainObject(file) && safeRelativePath(file.path) === 'CLAUDE.md';
      const present = valid && verifyFileMatches(claudeDir, 'CLAUDE.md', file);
      verification.push({
        label: 'Проверка CLAUDE.md',
        ok: present,
        detail: present ? 'файл на месте' : 'файл не найден или содержимое отличается',
      });
    }
  }

  const mcp = isPlainObject(manifest.mcpServers) ? manifest.mcpServers : {};
  const mcpNames = Object.keys(mcp);
  if (mcpNames.length > 0) {
    const file = claudeJsonPath ? readJsonSafe(claudeJsonPath) : null;
    for (const name of mcpNames) {
      const actual = file && file.mcpServers && typeof file.mcpServers === 'object' ? file.mcpServers[name] : undefined;
      const same = actual !== undefined && deepEqual(actual, mcp[name]);
      verification.push({ label: 'Проверка MCP ' + describeValue(name, 200), ok: same, detail: same ? 'определение совпадает' : 'MCP-сервер не найден или определение отличается' });
    }
  }

  if (deps.restoreProjectMcp) {
    const entries = Array.isArray(manifest.projectMcpServers) ? manifest.projectMcpServers : [];
    const claudeJson = claudeJsonPath ? readJsonSafe(claudeJsonPath) : null;
    for (const entry of entries) {
      if (!isPlainObject(entry)) continue;
      const source = entry.source === 'mcp-json' ? 'mcp-json' : 'claude-json';
      const servers = isPlainObject(entry.servers) ? entry.servers : {};
      const names = Object.keys(servers);
      if (names.length === 0) continue;
      const projectPath = entry.projectPath;
      const localOk = isAbsoluteProjectPath(projectPath);
      let projectOk = false;
      if (localOk) {
        try {
          projectOk = fs.statSync(projectPath).isDirectory();
        } catch {
          projectOk = false;
        }
      }
      for (const name of names) {
        const label = 'Проверка проектного MCP ' + describeValue(name, 200) + ' (' + describeValue(projectPath, 1024) + ')';
        if (!localOk) {
          verification.push({ label, ok: true, detail: 'пропущено: недопустимый путь проекта' });
          continue;
        }
        if (!projectOk) {
          verification.push({ label, ok: true, detail: 'пропущено: папка проекта не найдена' });
          continue;
        }
        let actual;
        if (source === 'claude-json') {
          const proj = claudeJson && isPlainObject(claudeJson.projects) ? claudeJson.projects[projectPath] : null;
          actual = proj && isPlainObject(proj.mcpServers) ? proj.mcpServers[name] : undefined;
        } else {
          const mcpJson = readProjectMcpJson(projectPath);
          actual = mcpJson && isPlainObject(mcpJson.mcpServers) ? mcpJson.mcpServers[name] : undefined;
        }
        const same = actual !== undefined && deepEqual(actual, servers[name]);
        verification.push({
          label,
          ok: same,
          detail: same ? 'определение совпадает' : 'MCP-сервер не найден или определение отличается',
        });
      }
    }
  }

  return verification;
}

async function executePlan(plan, manifest, deps) {
  const { runClaude, claudeDir, claudeJsonPath, onEvent, shouldCancel } = deps;
  const emit = (event) => { if (typeof onEvent === 'function') onEvent(event); };
  const items = [];
  const steps = Array.isArray(plan && plan.steps) ? plan.steps : [];
  let cancelled = false;

  for (const step of steps) {
    if (!cancelled && typeof shouldCancel === 'function' && shouldCancel()) {
      cancelled = true;
      emit({ type: 'cancelled' });
    }
    if (cancelled) {
      emit({ type: 'step-end', key: step.key, status: 'cancelled', message: 'отменено пользователем' });
      items.push({ key: step.key, label: step.label, status: 'cancelled', message: 'отменено пользователем' });
      continue;
    }
    emit({ type: 'step-start', key: step.key, label: step.label });
    let status;
    let message = '';
    if (step.action === 'fail') {
      status = 'failed';
      message = step.reason || '';
    } else if (step.action === 'skip') {
      status = 'skipped';
      message = step.reason || '';
    } else if (step.action === 'skill') {
      try {
        const r = writeSkill(claudeDir, step);
        status = r.status;
        message = r.message;
      } catch (err) {
        status = 'failed';
        message = err && err.message ? err.message : String(err);
      }
    } else if (step.action === 'write') {
      try {
        const r = writeRestoreFiles(claudeDir, step);
        status = r.status;
        message = r.message;
      } catch (err) {
        status = 'failed';
        message = err && err.message ? err.message : String(err);
      }
    } else if (step.action === 'run') {
      emit({ type: 'log', text: 'claude ' + (step.logArgs ?? step.args).join(' ') });
      try {
        const runOpts = {};
        if (step.stdin !== undefined) runOpts.stdin = step.stdin;
        if (step.cwd !== undefined) runOpts.cwd = step.cwd;
        const res = await runClaude(step.args, runOpts);
        if (res && res.code === 0) {
          status = 'ok';
        } else {
          const out = String((res && res.stderr) || '') + '\n' + String((res && res.stdout) || '');
          const pattern = BENIGN_PATTERNS[step.op === 'mcp-replace' ? 'mcp-remove' : step.op];
          if (pattern && pattern.test(out)) {
            status = 'skipped';
            message = '';
          } else {
            status = 'failed';
            message = trimMessage(res);
          }
        }
        if (step.then && (status === 'ok' || status === 'skipped')) {
          const then = step.then;
          emit({ type: 'log', text: 'claude ' + (then.logArgs ?? then.args).join(' ') });
          const runOpts2 = {};
          if (then.stdin !== undefined) runOpts2.stdin = then.stdin;
          if (step.cwd !== undefined) runOpts2.cwd = step.cwd;
          const res2 = await runClaude(then.args, runOpts2);
          if (res2 && res2.code === 0) {
            status = 'ok';
            message = '';
          } else {
            const out2 = String((res2 && res2.stderr) || '') + '\n' + String((res2 && res2.stdout) || '');
            const pattern2 = BENIGN_PATTERNS[step.op === 'mcp-replace' ? 'mcp-add' : step.op];
            if (pattern2 && pattern2.test(out2)) {
              status = 'skipped';
              message = '';
            } else {
              status = 'failed';
              message = trimMessage(res2);
            }
          }
        }
      } catch (err) {
        status = 'failed';
        message = err && err.message ? err.message : String(err);
      }
    } else {
      status = 'failed';
      message = 'Неизвестное действие шага: ' + step.action;
    }
    emit({ type: 'step-end', key: step.key, status, message });
    items.push({ key: step.key, label: step.label, status, message });
  }

  let verification = [];
  if (!cancelled) {
    verification = await verifyRestore(manifest, { ...deps, restoreProjectMcp: Boolean(deps.restoreProjectMcp) });
  }
  emit({ type: 'verify', verification, cancelled });

  const summary = { ok: 0, skipped: 0, failed: 0, cancelled: 0 };
  for (const item of items) {
    if (Object.prototype.hasOwnProperty.call(summary, item.status)) summary[item.status] += 1;
  }
  const ok = !cancelled && summary.failed === 0 && verification.every((v) => v.ok);
  return { ok, summary, items, verification, cancelled };
}

module.exports = { planRestore, executePlan, deepEqual, writeRestoreFiles, writeSkill };
