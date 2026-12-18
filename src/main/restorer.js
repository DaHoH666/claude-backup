'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { safeRelativePath, isPlainObject } = require('./manifest');

const BUILTIN_MARKETPLACE = 'anthropic-plugin-directory';
const SKILL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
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

function readJsonSafe(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

// Плоские md-разделы: один элемент = один файл `<section>/<name>.md`.
function planFlatFileSection(section, items, claudeDir, overwriteKeys) {
  const steps = [];
  const root = path.resolve(claudeDir, section);
  for (const item of items) {
    const rel = safeRelativePath(item.name + '.md');
    if (rel === null) continue;
    const key = section + ':' + item.name;
    const label = sectionLabel(section, item.name);
    const dest = path.resolve(root, rel);
    const exists = fs.existsSync(dest);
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
    const files = (Array.isArray(item.files) ? item.files : []).map((f) => ({
      path: rel,
      dest: section + '/' + rel,
      encoding: f.encoding,
      data: f.data,
    }));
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
    const existing = invMarketplaces.find((m) => m.name === name);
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
    const existing = invPlugins.find((x) => x.id === id && x.scope === 'user');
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
    const name = s.name;
    const key = 'skill:' + name;
    const label = 'Скилл ' + name;
    const exists = invSkills.some((x) => x.name === name);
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
      const dest = path.resolve(claudeDir, 'CLAUDE.md');
      const exists = fs.existsSync(dest);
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
        const files = manifest.claudeMd.files.map((f) => ({
          path: 'CLAUDE.md',
          dest: 'CLAUDE.md',
          encoding: f.encoding,
          data: f.data,
        }));
        steps.push({ action: 'write', key, label: 'CLAUDE.md', overwrite, exists, files });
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
    const relName = safeRelativePath(item.name + '.md');
    if (relName === null) continue;
    const key = 'commands:' + item.name;
    const label = 'Команда ' + item.name;
    const dest = path.resolve(root, relName);
    const exists = fs.existsSync(dest);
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
    const files = (Array.isArray(item.files) ? item.files : []).map((f) => {
      const rel = safeRelativePath(f.path);
      return {
        path: rel || f.path,
        dest: rel ? 'commands/' + rel : 'commands/' + f.path,
        encoding: f.encoding,
        data: f.data,
      };
    });
    steps.push({ action: 'write', key, label, overwrite, exists, files });
  }
  return steps;
}

function planProjectMcpSteps(entries, claudeJsonPath) {
  const steps = [];
  const claudeJson = claudeJsonPath ? readJsonSafe(claudeJsonPath) : null;
  for (const entry of entries) {
    const projectPath = entry.projectPath;
    const source = entry.source === 'mcp-json' ? 'mcp-json' : 'claude-json';
    let projectOk = false;
    try {
      projectOk = fs.statSync(projectPath).isDirectory();
    } catch {
      projectOk = false;
    }
    for (const name of Object.keys(entry.servers || {})) {
      const def = entry.servers[name];
      const key = 'project-mcp:' + source + ':' + projectPath + ':' + name;
      const label = 'Проектный MCP ' + name + ' (' + projectPath + ')';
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
        const mcpJson = readJsonSafe(path.join(projectPath, '.mcp.json'));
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

function writeSkill(claudeDir, step) {
  if (typeof step.name !== 'string' || !SKILL_NAME_RE.test(step.name)) {
    throw new Error('Некорректное имя скилла: ' + step.name);
  }
  const skillsRoot = path.resolve(claudeDir, 'skills');
  const skillDir = path.resolve(skillsRoot, step.name);
  if (!skillDir.startsWith(skillsRoot + path.sep)) {
    throw new Error('Недопустимый путь скилла: ' + step.name);
  }
  const files = Array.isArray(step.files) ? step.files : [];
  const targets = [];
  for (const file of files) {
    const rel = safeRelativePath(file && file.path);
    if (rel === null) throw new Error('Недопустимый путь файла скилла: ' + (file && file.path));
    const dest = path.resolve(skillDir, rel);
    if (!dest.startsWith(skillDir + path.sep)) throw new Error('Недопустимый путь файла скилла: ' + file.path);
    if (file.encoding !== 'base64' || typeof file.data !== 'string') {
      throw new Error('Некорректные данные файла скилла: ' + file.path);
    }
    targets.push({ rel, data: Buffer.from(file.data, 'base64') });
  }
  const existed = fs.existsSync(skillDir);
  if (existed && !step.overwrite) return { status: 'skipped', message: 'скилл уже установлен' };
  fs.mkdirSync(skillsRoot, { recursive: true });
  const tmp = path.join(skillsRoot, '.tmp-' + step.name + '-' + process.pid + '-' + Date.now());
  try {
    fs.mkdirSync(tmp, { recursive: true });
    for (const t of targets) {
      const dest = path.resolve(tmp, t.rel);
      if (!dest.startsWith(tmp + path.sep)) throw new Error('Недопустимый путь файла скилла: ' + t.rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, t.data);
    }
    if (existed) fs.rmSync(skillDir, { recursive: true, force: true });
    fs.renameSync(tmp, skillDir);
  } catch (err) {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
    throw err;
  }
  return { status: 'ok', message: '' };
}

function writeRestoreFiles(claudeDir, step) {
  if (!claudeDir) throw new Error('Не задан каталог ~/.claude');
  const root = path.resolve(claudeDir);
  const files = Array.isArray(step.files) ? step.files : [];
  if (files.length === 0) throw new Error('Нет файлов для записи');
  const targets = [];
  for (const file of files) {
    const rel = safeRelativePath(file && file.dest);
    if (rel === null) throw new Error('Недопустимый путь файла: ' + (file && file.dest));
    const dest = path.resolve(root, rel);
    if (!dest.startsWith(root + path.sep)) throw new Error('Недопустимый путь файла: ' + file.dest);
    if (file.encoding !== 'base64' || typeof file.data !== 'string') {
      throw new Error('Некорректные данные файла: ' + file.dest);
    }
    targets.push({ rel, dest, data: Buffer.from(file.data, 'base64') });
  }
  const existed = targets.some((t) => fs.existsSync(t.dest));
  if (existed && !step.overwrite) return { status: 'skipped', message: 'файл уже существует' };
  for (const t of targets) {
    fs.mkdirSync(path.dirname(t.dest), { recursive: true });
    const tmp = t.dest + '.tmp-' + process.pid + '-' + Date.now();
    try {
      fs.writeFileSync(tmp, t.data);
      fs.renameSync(tmp, t.dest);
    } catch (err) {
      try { fs.rmSync(tmp, { force: true }); } catch {}
      throw err;
    }
  }
  return { status: 'ok', message: '' };
}

function trimMessage(res) {
  const text = String((res && (res.stderr || res.stdout)) || '').trim().slice(0, 500);
  return text || ('код возврата ' + (res && res.code));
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
    const present = fs.existsSync(path.join(claudeDir, 'skills', s.name, 'SKILL.md'));
    verification.push({ label: 'Проверка скилла ' + s.name, ok: present, detail: present ? 'SKILL.md на месте' : 'SKILL.md не найден' });
  }

  const fileChecks = [
    ['agents', 'Агент', (a) => 'agents/' + a.name + '.md'],
    ['outputStyles', 'Стиль вывода', (o) => 'output-styles/' + o.name + '.md'],
    ['commands', 'Команда', (c) => 'commands/' + c.name + '.md'],
  ];
  for (const [section, kindLabel, relOf] of fileChecks) {
    const items = Array.isArray(manifest[section]) ? manifest[section] : [];
    for (const item of items) {
      const rel = safeRelativePath(relOf(item));
      const present = rel !== null && fs.existsSync(path.resolve(claudeDir, rel));
      verification.push({
        label: 'Проверка: ' + kindLabel + ' ' + item.name,
        ok: present,
        detail: present ? 'файл на месте' : 'файл не найден',
      });
    }
  }

  if (manifest.claudeMd && Array.isArray(manifest.claudeMd.files) && manifest.claudeMd.files.length > 0) {
    const present = fs.existsSync(path.join(claudeDir, 'CLAUDE.md'));
    verification.push({
      label: 'Проверка CLAUDE.md',
      ok: present,
      detail: present ? 'файл на месте' : 'файл не найден',
    });
  }

  const mcp = isPlainObject(manifest.mcpServers) ? manifest.mcpServers : {};
  const mcpNames = Object.keys(mcp);
  if (mcpNames.length > 0) {
    const file = claudeJsonPath ? readJsonSafe(claudeJsonPath) : null;
    for (const name of mcpNames) {
      const actual = file && file.mcpServers && typeof file.mcpServers === 'object' ? file.mcpServers[name] : undefined;
      const same = actual !== undefined && deepEqual(actual, mcp[name]);
      verification.push({ label: 'Проверка MCP ' + name, ok: same, detail: same ? 'определение совпадает' : 'MCP-сервер не найден или определение отличается' });
    }
  }

  if (deps.restoreProjectMcp) {
    const entries = Array.isArray(manifest.projectMcpServers) ? manifest.projectMcpServers : [];
    const claudeJson = claudeJsonPath ? readJsonSafe(claudeJsonPath) : null;
    for (const entry of entries) {
      const source = entry.source === 'mcp-json' ? 'mcp-json' : 'claude-json';
      let projectOk = false;
      try {
        projectOk = fs.statSync(entry.projectPath).isDirectory();
      } catch {
        projectOk = false;
      }
      for (const name of Object.keys(entry.servers || {})) {
        if (!projectOk) {
          verification.push({ label: 'Проверка проектного MCP ' + name + ' (' + entry.projectPath + ')', ok: false, detail: 'папка проекта не найдена' });
          continue;
        }
        let actual;
        if (source === 'claude-json') {
          const proj = claudeJson && isPlainObject(claudeJson.projects) ? claudeJson.projects[entry.projectPath] : null;
          actual = proj && isPlainObject(proj.mcpServers) ? proj.mcpServers[name] : undefined;
        } else {
          const mcpJson = readJsonSafe(path.join(entry.projectPath, '.mcp.json'));
          actual = mcpJson && isPlainObject(mcpJson.mcpServers) ? mcpJson.mcpServers[name] : undefined;
        }
        const same = actual !== undefined && deepEqual(actual, entry.servers[name]);
        verification.push({
          label: 'Проверка проектного MCP ' + name + ' (' + entry.projectPath + ')',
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

module.exports = { planRestore, executePlan, deepEqual, writeRestoreFiles };
