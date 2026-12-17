'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { safeRelativePath } = require('./manifest');

const BUILTIN_MARKETPLACE = 'anthropic-plugin-directory';
const SKILL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const BENIGN_PATTERNS = {
  install: /already installed|уже установлен/i,
  'marketplace-add': /already exists|already added|already installed|уже существует|уже добавлен/i,
  enable: /already enabled|уже включ/i,
  disable: /already disabled|уже (выключ|отключ)/i,
  'mcp-add': /already exists|уже существует/i,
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
  const invMarketplaces = Array.isArray(inventory.marketplaces) ? inventory.marketplaces : [];
  const invPlugins = Array.isArray(inventory.plugins) ? inventory.plugins : [];
  const invSkills = Array.isArray(inventory.skills) ? inventory.skills : [];
  const invMcp = inventory.mcpServers && typeof inventory.mcpServers === 'object' ? inventory.mcpServers : {};
  const overwriteSkills = Boolean(options && options.overwriteSkills);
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
    if (exists && !overwriteSkills) {
      steps.push({ action: 'skip', key, label, reason: 'скилл уже установлен' });
    } else {
      steps.push({ action: 'skill', key, label, name, overwrite: overwriteSkills, files: s.files });
    }
  }

  for (const name of Object.keys(manifest.mcpServers || {})) {
    const key = 'mcp:' + name;
    const label = 'MCP-сервер ' + name;
    const def = manifest.mcpServers[name];
    if (Object.prototype.hasOwnProperty.call(invMcp, name)) {
      if (deepEqual(invMcp[name], def)) {
        steps.push({ action: 'skip', key, label, reason: 'MCP-сервер уже настроен' });
      } else {
        steps.push({ action: 'fail', key, label, reason: 'MCP-сервер с таким именем уже настроен с другим определением' });
      }
      continue;
    }
    steps.push({
      action: 'run',
      op: 'mcp-add',
      key,
      label,
      args: ['mcp', 'add-json', name, '-', '--scope', 'user'],
      stdin: JSON.stringify(def),
      logArgs: ['mcp', 'add-json', name, '<...>', '--scope', 'user'],
    });
  }

  return { ok: true, steps, warnings };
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

  const mcp = manifest.mcpServers && typeof manifest.mcpServers === 'object' ? manifest.mcpServers : {};
  const mcpNames = Object.keys(mcp);
  if (mcpNames.length > 0) {
    let file = null;
    try {
      file = JSON.parse(fs.readFileSync(claudeJsonPath, 'utf8'));
    } catch {
      file = null;
    }
    for (const name of mcpNames) {
      const actual = file && file.mcpServers && typeof file.mcpServers === 'object' ? file.mcpServers[name] : undefined;
      const same = actual !== undefined && deepEqual(actual, mcp[name]);
      verification.push({ label: 'Проверка MCP ' + name, ok: same, detail: same ? 'определение совпадает' : 'MCP-сервер не найден или определение отличается' });
    }
  }

  return verification;
}

async function executePlan(plan, manifest, deps) {
  const { runClaude, claudeDir, claudeJsonPath, onEvent } = deps;
  const emit = (event) => { if (typeof onEvent === 'function') onEvent(event); };
  const items = [];
  const steps = Array.isArray(plan && plan.steps) ? plan.steps : [];

  for (const step of steps) {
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
    } else if (step.action === 'run') {
      emit({ type: 'log', text: 'claude ' + (step.logArgs ?? step.args).join(' ') });
      try {
        const res = await runClaude(step.args, step.stdin !== undefined ? { stdin: step.stdin } : {});
        if (res && res.code === 0) {
          status = 'ok';
        } else {
          const out = String((res && res.stderr) || '') + '\n' + String((res && res.stdout) || '');
          const pattern = BENIGN_PATTERNS[step.op];
          if (pattern && pattern.test(out)) {
            status = 'skipped';
            message = '';
          } else {
            status = 'failed';
            message = trimMessage(res);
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

  const verification = await verifyRestore(manifest, deps);
  emit({ type: 'verify', verification });

  const summary = { ok: 0, skipped: 0, failed: 0 };
  for (const item of items) summary[item.status] += 1;
  const ok = summary.failed === 0 && verification.every((v) => v.ok);
  return { ok, summary, items, verification };
}

module.exports = { planRestore, executePlan, deepEqual };
