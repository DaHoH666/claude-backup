'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { planRestore, executePlan, deepEqual, writeRestoreFiles, writeSkill } = require('../src/main/restorer');

const b64 = (s) => Buffer.from(s).toString('base64');
const CLI_OK = { found: true, path: 'C:/fake/claude.exe', kind: 'exe', version: '2.1.351', supported: true };

function makeManifest(overrides = {}) {
  return {
    format: 'claude-backup',
    formatVersion: 1,
    createdAt: '2026-12-17T10:00:00.000Z',
    app: { name: 'Claude Backup', version: '1.0.0' },
    source: { hostname: 'PC', platform: 'win32', claudeVersion: '2.1.351' },
    marketplaces: [
      { name: 'addy-agent-skills', source: { source: 'github', repo: 'addyosmani/agent-skills' } },
    ],
    plugins: [
      { id: 'superpowers@anthropic-plugin-directory', name: 'superpowers', marketplace: 'anthropic-plugin-directory', version: '7.1.0', scope: 'user', projectPath: null, enabled: true },
      { id: 'agent-skills@addy-agent-skills', name: 'agent-skills', marketplace: 'addy-agent-skills', version: '0.6.19', scope: 'user', projectPath: null, enabled: true },
    ],
    skills: [
      { name: 'docx', files: [{ path: 'SKILL.md', encoding: 'base64', data: b64('# docx') }] },
    ],
    mcpServers: {
      context7: { type: 'http', url: 'https://mcp.context7.com/mcp' },
    },
    ...overrides,
  };
}
function emptyInventory() {
  return { skills: [], plugins: [], marketplaces: [], mcpServers: {}, warnings: [] };
}
function planFor(manifest, inventory, opts = {}) {
  return planRestore(manifest, { inventory, cli: CLI_OK }, { overwriteSkills: false, ...opts });
}
function byKey(plan) {
  return Object.fromEntries(plan.steps.map((s) => [s.key, s]));
}

test('CLI не найден — ok:false, шагов нет', () => {
  const res = planRestore(makeManifest(), { inventory: emptyInventory(), cli: { found: false } }, { overwriteSkills: false });
  assert.equal(res.ok, false);
  assert.match(res.error, /CLI не найден/);
  assert.equal(res.steps, undefined);
});

test('старая версия CLI — предупреждение, план строится', () => {
  const res = planRestore(makeManifest(), { inventory: emptyInventory(), cli: { ...CLI_OK, supported: false } }, { overwriteSkills: false });
  assert.equal(res.ok, true);
  assert.ok(res.warnings.some((w) => /2\.1\.351/.test(w)));
});

test('полный план на пустом ПК: порядок, аргументы, project->user, disabled', () => {
  const manifest = makeManifest({
    plugins: [
      { id: 'superpowers@anthropic-plugin-directory', name: 'superpowers', marketplace: 'anthropic-plugin-directory', version: '7.1.0', scope: 'user', projectPath: null, enabled: true },
      { id: 'agent-skills@addy-agent-skills', name: 'agent-skills', marketplace: 'addy-agent-skills', version: '0.6.19', scope: 'user', projectPath: null, enabled: true },
      { id: 'vectorlab-ui-ux-skills@anthropic-plugin-directory', name: 'vectorlab-ui-ux-skills', marketplace: 'anthropic-plugin-directory', version: '1.0.0', scope: 'project', projectPath: 'C:\\Windows\\System32', enabled: false },
    ],
  });
  const plan = planFor(manifest, emptyInventory());
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.steps.map((s) => s.key), [
    'marketplace:addy-agent-skills',
    'plugin:superpowers@anthropic-plugin-directory',
    'enable:superpowers@anthropic-plugin-directory',
    'plugin:agent-skills@addy-agent-skills',
    'enable:agent-skills@addy-agent-skills',
    'plugin:vectorlab-ui-ux-skills@anthropic-plugin-directory',
    'enable:vectorlab-ui-ux-skills@anthropic-plugin-directory',
    'skill:docx',
    'mcp:context7',
  ]);
  const mk = plan.steps[0];
  assert.equal(mk.action, 'run');
  assert.equal(mk.op, 'marketplace-add');
  assert.deepEqual(mk.args, ['plugin', 'marketplace', 'add', 'addyosmani/agent-skills', '--scope', 'user', '--json']);
  const install = byKey(plan)['plugin:superpowers@anthropic-plugin-directory'];
  assert.equal(install.op, 'install');
  assert.deepEqual(install.args, ['plugin', 'install', 'superpowers@anthropic-plugin-directory', '--scope', 'user', '-y', '--json']);
  const enable = byKey(plan)['enable:superpowers@anthropic-plugin-directory'];
  assert.equal(enable.op, 'enable');
  assert.deepEqual(enable.args, ['plugin', 'enable', 'superpowers@anthropic-plugin-directory', '--scope', 'user', '--json']);
  const vecInstall = byKey(plan)['plugin:vectorlab-ui-ux-skills@anthropic-plugin-directory'];
  assert.equal(vecInstall.op, 'install');
  assert.ok(vecInstall.args.includes('--scope') && vecInstall.args.includes('user'));
  const vecDisable = byKey(plan)['enable:vectorlab-ui-ux-skills@anthropic-plugin-directory'];
  assert.equal(vecDisable.op, 'disable');
  assert.deepEqual(vecDisable.args, ['plugin', 'disable', 'vectorlab-ui-ux-skills@anthropic-plugin-directory', '--scope', 'user', '--json']);
  const skill = byKey(plan)['skill:docx'];
  assert.equal(skill.action, 'skill');
  assert.equal(skill.overwrite, false);
  assert.deepEqual(skill.files, manifest.skills[0].files);
  const mcp = byKey(plan)['mcp:context7'];
  assert.equal(mcp.op, 'mcp-add');
  assert.deepEqual(mcp.args, ['mcp', 'add-json', 'context7', '-', '--scope', 'user']);
  assert.equal(mcp.stdin, JSON.stringify({ type: 'http', url: 'https://mcp.context7.com/mcp' }));
  assert.deepEqual(mcp.logArgs, ['mcp', 'add-json', 'context7', '<...>', '--scope', 'user']);
  assert.ok(!plan.steps.some((s) => s.key === 'marketplace:anthropic-plugin-directory'));
});

test('уже установленное пропускается; расхождение enabled даёт enable/disable', () => {
  const inv = emptyInventory();
  inv.marketplaces = [{ name: 'addy-agent-skills', source: { source: 'github', repo: 'addyosmani/agent-skills' } }];
  inv.plugins = [
    { id: 'superpowers@anthropic-plugin-directory', name: 'superpowers', marketplace: 'anthropic-plugin-directory', version: '7.1.0', scope: 'user', projectPath: null, enabled: true },
    { id: 'agent-skills@addy-agent-skills', name: 'agent-skills', marketplace: 'addy-agent-skills', version: '0.6.19', scope: 'user', projectPath: null, enabled: true },
  ];
  inv.skills = [{ name: 'docx', files: [] }];
  inv.mcpServers = { context7: { type: 'http', url: 'https://mcp.context7.com/mcp' } };
  const manifest = makeManifest({
    plugins: [
      { id: 'superpowers@anthropic-plugin-directory', name: 'superpowers', marketplace: 'anthropic-plugin-directory', version: '7.1.0', scope: 'user', projectPath: null, enabled: true },
      { id: 'agent-skills@addy-agent-skills', name: 'agent-skills', marketplace: 'addy-agent-skills', version: '0.6.19', scope: 'user', projectPath: null, enabled: false },
    ],
  });
  const plan = planFor(manifest, inv);
  const runs = plan.steps.filter((s) => s.action === 'run');
  assert.equal(runs.length, 1);
  assert.equal(runs[0].key, 'enable:agent-skills@addy-agent-skills');
  assert.equal(runs[0].op, 'disable');
  const k = byKey(plan);
  assert.equal(k['marketplace:addy-agent-skills'].action, 'skip');
  assert.equal(k['plugin:superpowers@anthropic-plugin-directory'].action, 'skip');
  assert.equal(k['enable:superpowers@anthropic-plugin-directory'].action, 'skip');
  assert.equal(k['plugin:agent-skills@addy-agent-skills'].action, 'skip');
  assert.equal(k['skill:docx'].action, 'skip');
  assert.equal(k['mcp:context7'].action, 'skip');
});

test('конфликты: другой источник маркетплейса и другое определение MCP -> fail', () => {
  const inv = emptyInventory();
  inv.marketplaces = [{ name: 'addy-agent-skills', source: { source: 'github', repo: 'other/repo' } }];
  inv.mcpServers = { context7: { type: 'http', url: 'https://other.example/mcp' } };
  const plan = planFor(makeManifest({ plugins: [], skills: [] }), inv);
  const k = byKey(plan);
  assert.equal(k['marketplace:addy-agent-skills'].action, 'fail');
  assert.match(k['marketplace:addy-agent-skills'].reason, /другим источником/);
  assert.equal(k['mcp:context7'].action, 'fail');
  assert.match(k['mcp:context7'].reason, /другим определением/);
  assert.ok(!plan.steps.some((s) => s.action === 'run' && s.key.startsWith('marketplace:')));
});

test('скиллы: существующий пропускается без overwriteSkills и заменяется с ним', () => {
  const inv = emptyInventory();
  inv.skills = [{ name: 'docx', files: [] }];
  const manifest = makeManifest({ plugins: [], marketplaces: [], mcpServers: {} });
  const skip = byKey(planFor(manifest, inv, { overwriteSkills: false }))['skill:docx'];
  assert.equal(skip.action, 'skip');
  const over = byKey(planFor(manifest, inv, { overwriteSkills: true }))['skill:docx'];
  assert.equal(over.action, 'skill');
  assert.equal(over.overwrite, true);
});

test('плагин только в project-scope целевого ПК ставится в user-scope', () => {
  const inv = emptyInventory();
  inv.plugins = [{ id: 'playwright@anthropic-plugin-directory', name: 'playwright', marketplace: 'anthropic-plugin-directory', version: '1', scope: 'project', projectPath: 'C:\\Windows\\System32', enabled: true }];
  const manifest = makeManifest({
    marketplaces: [],
    plugins: [{ id: 'playwright@anthropic-plugin-directory', name: 'playwright', marketplace: 'anthropic-plugin-directory', version: '1', scope: 'project', projectPath: 'C:\\Windows\\System32', enabled: true }],
    skills: [],
    mcpServers: {},
  });
  const plan = planFor(manifest, inv);
  assert.deepEqual(plan.steps.map((s) => [s.key, s.action, s.op]), [
    ['plugin:playwright@anthropic-plugin-directory', 'run', 'install'],
    ['enable:playwright@anthropic-plugin-directory', 'run', 'enable'],
  ]);
  assert.ok(plan.steps[0].args.includes('--scope') && plan.steps[0].args.includes('user'));
});

test('deepEqual не зависит от порядка ключей', () => {
  assert.equal(deepEqual({ a: 1, b: { c: 2, d: 3 } }, { b: { d: 3, c: 2 }, a: 1 }), true);
  assert.equal(deepEqual({ a: 1 }, { a: 2 }), false);
  assert.equal(deepEqual(null, {}), false);
  assert.equal(deepEqual('x', 'x'), true);
});

function tmpDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-backup-exec-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function statefulRunner(claudeJsonPath) {
  const calls = [];
  const state = { plugins: {} };
  const runner = async (args, opts = {}) => {
    calls.push({ args, opts });
    const [cmd, sub] = args;
    if (cmd === 'plugin' && sub === 'marketplace' && args[2] === 'add') return { code: 0, stdout: 'ok', stderr: '' };
    if (cmd === 'plugin' && sub === 'install') {
      state.plugins[args[2]] = { id: args[2], scope: 'user', enabled: true };
      return { code: 0, stdout: 'installed', stderr: '' };
    }
    if (cmd === 'plugin' && sub === 'enable') { state.plugins[args[2]].enabled = true; return { code: 0, stdout: 'ok', stderr: '' }; }
    if (cmd === 'plugin' && sub === 'disable') { state.plugins[args[2]].enabled = false; return { code: 0, stdout: 'ok', stderr: '' }; }
    if (cmd === 'plugin' && sub === 'list') return { code: 0, stdout: JSON.stringify(Object.values(state.plugins)), stderr: '' };
    if (cmd === 'mcp' && sub === 'add-json') {
      let j = {};
      try { j = JSON.parse(fs.readFileSync(claudeJsonPath, 'utf8')); } catch {}
      j.mcpServers = j.mcpServers || {};
      j.mcpServers[args[2]] = JSON.parse(opts.stdin);
      fs.writeFileSync(claudeJsonPath, JSON.stringify(j));
      return { code: 0, stdout: 'ok', stderr: '' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };
  return { runner, calls, state };
}

test('executePlan выполняет шаги по порядку, пишет скиллы, собирает отчёт и события', async (t) => {
  const root = tmpDir(t);
  const claudeDir = path.join(root, '.claude');
  const claudeJsonPath = path.join(root, '.claude.json');
  fs.mkdirSync(claudeDir);
  const manifest = makeManifest();
  const plan = planFor(manifest, emptyInventory());
  const { runner, calls } = statefulRunner(claudeJsonPath);
  const events = [];
  const report = await executePlan(plan, manifest, { runClaude: runner, claudeDir, claudeJsonPath, onEvent: (e) => events.push(e) });
  assert.equal(report.ok, true);
  assert.deepEqual(report.summary, { ok: 7, skipped: 0, failed: 0, cancelled: 0 });
  assert.equal(fs.readFileSync(path.join(claudeDir, 'skills', 'docx', 'SKILL.md'), 'utf8'), '# docx');
  assert.ok(calls.some((c) => c.args[0] === 'plugin' && c.args[1] === 'install' && c.args[2] === 'superpowers@anthropic-plugin-directory'));
  assert.equal(report.verification.length, 4);
  assert.ok(report.verification.every((v) => v.ok));
  assert.ok(events.some((e) => e.type === 'log' && e.text.includes('claude plugin install superpowers@anthropic-plugin-directory')));
  assert.ok(events.some((e) => e.type === 'log' && e.text.includes('claude mcp add-json context7 <...> --scope user')));
  assert.ok(!events.some((e) => e.type === 'log' && e.text.includes('mcp.context7.com')));
  assert.ok(events.some((e) => e.type === 'verify'));
});

test('benign-ошибки CLI -> skipped, настоящие -> failed, выполнение продолжается', async (t) => {
  const root = tmpDir(t);
  const claudeDir = path.join(root, '.claude');
  const claudeJsonPath = path.join(root, '.claude.json');
  fs.mkdirSync(claudeDir);
  const manifest = makeManifest({
    marketplaces: [],
    skills: [],
    mcpServers: {},
    plugins: [
      { id: 'a@m', name: 'a', marketplace: 'm', version: '1', scope: 'user', projectPath: null, enabled: true },
      { id: 'b@m', name: 'b', marketplace: 'm', version: '1', scope: 'user', projectPath: null, enabled: true },
    ],
  });
  const plan = planFor(manifest, emptyInventory());
  const list = [{ id: 'a@m', scope: 'user', enabled: true }];
  const runner = async (args) => {
    if (args[0] === 'plugin' && args[1] === 'install' && args[2] === 'a@m') return { code: 1, stdout: '', stderr: 'Error: plugin already installed' };
    if (args[0] === 'plugin' && args[1] === 'install' && args[2] === 'b@m') return { code: 1, stdout: '', stderr: 'network error' };
    if (args[0] === 'plugin' && args[1] === 'list') return { code: 0, stdout: JSON.stringify(list), stderr: '' };
    return { code: 0, stdout: 'ok', stderr: '' };
  };
  const report = await executePlan(plan, manifest, { runClaude: runner, claudeDir, claudeJsonPath });
  const st = Object.fromEntries(report.items.map((i) => [i.key, i.status]));
  assert.equal(st['plugin:a@m'], 'skipped');
  assert.equal(st['enable:a@m'], 'ok');
  assert.equal(st['plugin:b@m'], 'failed');
  assert.match(report.items.find((i) => i.key === 'plugin:b@m').message, /network error/);
  assert.equal(st['enable:b@m'], 'ok');
  assert.equal(report.ok, false);
  const vb = report.verification.find((v) => v.label.includes('b@m'));
  assert.equal(vb.ok, false);
});

test('скилл: существующая папка не перезаписывается без флага и заменяется с флагом', async (t) => {
  const root = tmpDir(t);
  const claudeDir = path.join(root, '.claude');
  const claudeJsonPath = path.join(root, '.claude.json');
  fs.mkdirSync(path.join(claudeDir, 'skills', 'docx'), { recursive: true });
  fs.writeFileSync(path.join(claudeDir, 'skills', 'docx', 'SKILL.md'), 'old');
  const manifest = makeManifest({ plugins: [], marketplaces: [], mcpServers: {} });
  const step = (overwrite) => ({ action: 'skill', key: 'skill:docx', label: 'Скилл docx', name: 'docx', overwrite, files: manifest.skills[0].files });
  const noRun = async () => ({ code: 0, stdout: '', stderr: '' });
  const r1 = await executePlan({ ok: true, steps: [step(false)], warnings: [] }, manifest, { runClaude: noRun, claudeDir, claudeJsonPath });
  assert.equal(r1.items[0].status, 'failed');
  assert.match(r1.items[0].message, /перезапись не разрешена/);
  assert.equal(fs.readFileSync(path.join(claudeDir, 'skills', 'docx', 'SKILL.md'), 'utf8'), 'old');
  const r2 = await executePlan({ ok: true, steps: [step(true)], warnings: [] }, manifest, { runClaude: noRun, claudeDir, claudeJsonPath });
  assert.equal(r2.items[0].status, 'ok');
  assert.equal(fs.readFileSync(path.join(claudeDir, 'skills', 'docx', 'SKILL.md'), 'utf8'), '# docx');
});

test('executePlan отклоняет небезопасный путь из шага скилла (defense in depth)', async (t) => {
  const root = tmpDir(t);
  const claudeDir = path.join(root, '.claude');
  const claudeJsonPath = path.join(root, '.claude.json');
  fs.mkdirSync(claudeDir);
  const manifest = makeManifest({ plugins: [], marketplaces: [], mcpServers: {}, skills: [] });
  const plan = {
    ok: true, warnings: [],
    steps: [{ action: 'skill', key: 'skill:evil', label: 'Скилл evil', name: 'evil', overwrite: true, files: [{ path: '../escape.txt', encoding: 'base64', data: b64('x') }] }],
  };
  const noRun = async () => ({ code: 0, stdout: '', stderr: '' });
  const report = await executePlan(plan, manifest, { runClaude: noRun, claudeDir, claudeJsonPath });
  assert.equal(report.items[0].status, 'failed');
  assert.equal(fs.existsSync(path.join(root, 'escape.txt')), false);
  assert.equal(report.ok, false);
});

test('верификация ловит несовпадение enabled и отсутствующий скилл', async (t) => {
  const root = tmpDir(t);
  const claudeDir = path.join(root, '.claude');
  const claudeJsonPath = path.join(root, '.claude.json');
  fs.mkdirSync(claudeDir);
  const manifest = makeManifest({
    marketplaces: [],
    mcpServers: {},
    plugins: [{ id: 'p1@m', name: 'p1', marketplace: 'm', version: '1', scope: 'user', projectPath: null, enabled: true }],
    skills: [{ name: 'docx', files: [{ path: 'SKILL.md', encoding: 'base64', data: b64('x') }] }],
  });
  const runner = async (args) => args[0] === 'plugin' && args[1] === 'list'
    ? { code: 0, stdout: JSON.stringify([{ id: 'p1@m', scope: 'user', enabled: false }]), stderr: '' }
    : { code: 0, stdout: '', stderr: '' };
  const report = await executePlan({ ok: true, steps: [], warnings: [] }, manifest, { runClaude: runner, claudeDir, claudeJsonPath });
  assert.equal(report.summary.failed, 0);
  assert.equal(report.verification.length, 2);
  assert.ok(report.verification.every((v) => v.ok === false));
  assert.equal(report.ok, false);
});

test('skip- и fail-шаги плана не запускают CLI', async (t) => {
  const root = tmpDir(t);
  const claudeDir = path.join(root, '.claude');
  const claudeJsonPath = path.join(root, '.claude.json');
  fs.mkdirSync(claudeDir);
  const manifest = makeManifest({ plugins: [], marketplaces: [], mcpServers: {}, skills: [] });
  const plan = {
    ok: true, warnings: [],
    steps: [
      { action: 'skip', key: 'k1', label: 'L1', reason: 'уже есть' },
      { action: 'fail', key: 'k2', label: 'L2', reason: 'конфликт' },
    ],
  };
  let called = 0;
  const spy = async () => { called++; return { code: 0, stdout: '', stderr: '' }; };
  const report = await executePlan(plan, manifest, { runClaude: spy, claudeDir, claudeJsonPath });
  assert.equal(called, 0);
  assert.deepEqual(report.items.map((i) => i.status), ['skipped', 'failed']);
  assert.deepEqual(report.summary, { ok: 0, skipped: 1, failed: 1, cancelled: 0 });
  assert.equal(report.ok, false);
});

function makeJunction(targetDir, linkPath) {
  try {
    fs.symlinkSync(targetDir, linkPath, 'junction');
  } catch {
    return false;
  }
  try {
    return fs.lstatSync(linkPath).isSymbolicLink();
  } catch {
    return false;
  }
}
function failingFs(overrides) {
  return new Proxy(fs, {
    get(target, prop) {
      if (Object.prototype.hasOwnProperty.call(overrides, prop)) return overrides[prop];
      const value = target[prop];
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
function listFilesRecursive(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    out.push(full);
    if (entry.isDirectory()) out.push(...listFilesRecursive(full));
  }
  return out;
}
function minimalManifest(overrides = {}) {
  return makeManifest({ marketplaces: [], plugins: [], skills: [], mcpServers: {}, ...overrides });
}
function planForDir(manifest, claudeDir, claudeJsonPath, options = {}) {
  return planRestore(
    manifest,
    { inventory: emptyInventory(), cli: CLI_OK, claudeDir, claudeJsonPath },
    { overwriteSkills: false, ...options }
  );
}

test('имя файла команды/агента/стиля должно совпадать с именем элемента (CB-01)', async (t) => {
  const root = tmpDir(t);
  const claudeDir = path.join(root, '.claude');
  const claudeJsonPath = path.join(root, '.claude.json');
  fs.mkdirSync(path.join(claudeDir, 'commands'), { recursive: true });
  fs.writeFileSync(path.join(claudeDir, 'commands', 'foo.md'), 'OLD-FOO');
  fs.writeFileSync(path.join(claudeDir, 'commands', 'bar.md'), 'OLD-BAR');

  const manifest = minimalManifest({
    commands: [{ name: 'foo', files: [{ path: 'bar.md', encoding: 'base64', data: b64('NEW-BAR') }] }],
    agents: [{ name: 'helper', files: [{ path: 'other.md', encoding: 'base64', data: b64('A') }] }],
    outputStyles: [{ name: 'concise', files: [{ path: 'different.md', encoding: 'base64', data: b64('S') }] }],
  });
  const plan = planForDir(manifest, claudeDir, claudeJsonPath);
  const k = byKey(plan);
  assert.equal(k['commands:foo'].action, 'fail');
  assert.match(k['commands:foo'].reason, /файл не соответствует имени/);
  assert.equal(k['agents:helper'].action, 'fail');
  assert.match(k['agents:helper'].reason, /файл не соответствует имени/);
  assert.equal(k['output-styles:concise'].action, 'fail');
  assert.match(k['output-styles:concise'].reason, /файл не соответствует имени/);
  assert.ok(!plan.steps.some((s) => s.action === 'write'));

  const noRun = async () => ({ code: 0, stdout: '', stderr: '' });
  const report = await executePlan(plan, manifest, { runClaude: noRun, claudeDir, claudeJsonPath });
  assert.equal(report.ok, false);
  assert.equal(report.summary.failed, 3);
  assert.equal(fs.readFileSync(path.join(claudeDir, 'commands', 'foo.md'), 'utf8'), 'OLD-FOO');
  assert.equal(fs.readFileSync(path.join(claudeDir, 'commands', 'bar.md'), 'utf8'), 'OLD-BAR');
  assert.equal(fs.existsSync(path.join(claudeDir, 'agents', 'helper.md')), false);

  // Совпадающее имя файла — обычный write и успешная верификация.
  const good = minimalManifest({
    commands: [{ name: 'foo', files: [{ path: 'foo.md', encoding: 'base64', data: b64('NEW-FOO') }] }],
  });
  const goodPlan = planForDir(good, claudeDir, claudeJsonPath, { overwriteKeys: ['commands:foo'] });
  assert.equal(byKey(goodPlan)['commands:foo'].action, 'write');
  const goodReport = await executePlan(goodPlan, good, { runClaude: noRun, claudeDir, claudeJsonPath });
  assert.equal(goodReport.ok, true);
  assert.equal(fs.readFileSync(path.join(claudeDir, 'commands', 'foo.md'), 'utf8'), 'NEW-FOO');
  assert.ok(goodReport.verification.every((v) => v.ok));
});

test('некорректные и зарезервированные имена дают видимый fail-шаг (CB-01)', (t) => {
  const root = tmpDir(t);
  const claudeDir = path.join(root, '.claude');
  const claudeJsonPath = path.join(root, '.claude.json');
  fs.mkdirSync(claudeDir, { recursive: true });
  const manifest = minimalManifest({
    agents: [
      { name: 'con', files: [{ path: 'con.md', encoding: 'base64', data: b64('x') }] },
      { name: 'bad name', files: [{ path: 'bad name.md', encoding: 'base64', data: b64('x') }] },
      { name: 'trailing.', files: [{ path: 'trailing..md', encoding: 'base64', data: b64('x') }] },
    ],
    commands: [
      { name: 'nul/x', files: [{ path: 'nul/x.md', encoding: 'base64', data: b64('x') }] },
      { name: '../escape', files: [{ path: '../escape.md', encoding: 'base64', data: b64('x') }] },
    ],
    skills: [
      { name: 'com1', files: [{ path: 'SKILL.md', encoding: 'base64', data: b64('x') }] },
    ],
  });
  const plan = planForDir(manifest, claudeDir, claudeJsonPath);
  const k = byKey(plan);
  for (const key of ['agents:con', 'agents:bad name', 'agents:trailing.', 'commands:nul/x', 'commands:../escape', 'skill:com1']) {
    assert.equal(k[key] && k[key].action, 'fail', key);
    assert.match(k[key].reason, /некорректное имя/, key);
  }
  assert.ok(!plan.steps.some((s) => s.action === 'write' || s.action === 'skill'));
});

test('скилл: существующая папка другого регистра и пустая папка (CB-02)', async (t) => {
  const root = tmpDir(t);
  const claudeDir = path.join(root, '.claude');
  const claudeJsonPath = path.join(root, '.claude.json');
  fs.mkdirSync(path.join(claudeDir, 'skills', 'Docx'), { recursive: true });
  fs.writeFileSync(path.join(claudeDir, 'skills', 'Docx', 'SKILL.md'), 'OLD');
  fs.mkdirSync(path.join(claudeDir, 'skills', 'broken'), { recursive: true });

  const manifest = minimalManifest({
    skills: [{ name: 'docx', files: [{ path: 'SKILL.md', encoding: 'base64', data: b64('NEW') }] }],
  });
  const skip = byKey(planForDir(manifest, claudeDir, claudeJsonPath))['skill:docx'];
  assert.equal(skip.action, 'skip');
  assert.equal(skip.exists, true);
  assert.equal(skip.overwritable, true);

  const over = byKey(planForDir(manifest, claudeDir, claudeJsonPath, { overwriteKeys: ['skill:docx'] }))['skill:docx'];
  assert.equal(over.action, 'skill');
  assert.equal(over.overwrite, true);
  assert.equal(over.exists, true);

  const noRun = async () => ({ code: 0, stdout: '', stderr: '' });
  const report = await executePlan(
    planForDir(manifest, claudeDir, claudeJsonPath, { overwriteKeys: ['skill:docx'] }),
    manifest,
    { runClaude: noRun, claudeDir, claudeJsonPath }
  );
  assert.equal(report.ok, true);
  assert.equal(report.items[0].status, 'ok');
  const entries = fs.readdirSync(path.join(claudeDir, 'skills'));
  assert.equal(entries.filter((e) => e.toLowerCase() === 'docx').length, 1);
  assert.equal(entries.includes('Docx') && entries.includes('docx'), false);
  assert.equal(fs.readFileSync(path.join(claudeDir, 'skills', 'docx', 'SKILL.md'), 'utf8'), 'NEW');
  assert.ok(report.verification.every((v) => v.ok));

  // Существующая пустая папка скилла тоже считается установленным скиллом.
  const brokenManifest = minimalManifest({
    skills: [{ name: 'broken', files: [{ path: 'SKILL.md', encoding: 'base64', data: b64('BROKEN-NEW') }] }],
  });
  const brokenPlan = planForDir(brokenManifest, claudeDir, claudeJsonPath);
  assert.equal(byKey(brokenPlan)['skill:broken'].action, 'skip');
  assert.equal(byKey(brokenPlan)['skill:broken'].exists, true);
  assert.throws(
    () => writeSkill(claudeDir, { name: 'broken', overwrite: false, files: brokenManifest.skills[0].files }),
    /перезапись не разрешена/
  );
  const overPlan = planForDir(brokenManifest, claudeDir, claudeJsonPath, { overwriteSkills: true });
  assert.equal(byKey(overPlan)['skill:broken'].action, 'skill');
  assert.equal(byKey(overPlan)['skill:broken'].overwrite, true);
  const overReport = await executePlan(overPlan, brokenManifest, { runClaude: noRun, claudeDir, claudeJsonPath });
  assert.equal(overReport.ok, true);
  assert.equal(fs.readFileSync(path.join(claudeDir, 'skills', 'broken', 'SKILL.md'), 'utf8'), 'BROKEN-NEW');
});

test('writeSkill сам находит существующую папку скилла в другом регистре', (t) => {
  const root = tmpDir(t);
  const claudeDir = path.join(root, '.claude');
  fs.mkdirSync(path.join(claudeDir, 'skills', 'Docx'), { recursive: true });
  fs.writeFileSync(path.join(claudeDir, 'skills', 'Docx', 'SKILL.md'), 'OLD');
  const res = writeSkill(claudeDir, {
    name: 'docx',
    overwrite: true,
    files: [{ path: 'SKILL.md', encoding: 'base64', data: b64('NEW') }],
  });
  assert.equal(res.status, 'ok');
  const entries = fs.readdirSync(path.join(claudeDir, 'skills'));
  assert.deepEqual(entries.map((e) => e.toLowerCase()), ['docx']);
  assert.equal(fs.readFileSync(path.join(claudeDir, 'skills', entries[0], 'SKILL.md'), 'utf8'), 'NEW');
});

test('проектные MCP: нелокальные пути не трогают ФС, большие и симлинк .mcp.json игнорируются (CB-04)', async (t) => {
  const root = tmpDir(t);
  const claudeDir = path.join(root, '.claude');
  const claudeJsonPath = path.join(root, '.claude.json');
  fs.mkdirSync(claudeDir, { recursive: true });
  const def = { type: 'stdio', command: 'npx', args: ['-y', 'pkg'] };
  const badPaths = ['\\\\attacker.invalid\\share\\proj', 'C:\\proj\\..\\escape', '/tmp/../etc', 'relative/proj'];
  const entries = badPaths.map((projectPath, i) => ({
    projectPath,
    source: 'mcp-json',
    servers: i === badPaths.length - 1 ? {} : { srv: def },
  }));
  const manifest = minimalManifest({ projectMcpServers: entries });

  const realStat = fs.statSync;
  let statCalls = 0;
  fs.statSync = (...args) => {
    statCalls += 1;
    return realStat.apply(fs, args);
  };
  let plan;
  try {
    plan = planForDir(manifest, claudeDir, claudeJsonPath, { restoreProjectMcp: true });
  } finally {
    fs.statSync = realStat;
  }
  assert.equal(statCalls, 0);
  const withServers = entries.filter((e) => Object.keys(e.servers).length > 0);
  assert.equal(plan.steps.length, withServers.length);
  for (const step of plan.steps) {
    assert.equal(step.action, 'skip');
    assert.equal(step.reason, 'недопустимый путь проекта');
    assert.equal(step.projectMissing, true);
  }
  assert.ok(!plan.steps.some((s) => s.label.includes('relative/proj')));

  // .mcp.json больше лимита не читается и не считается настроенным.
  const bigProj = path.join(root, 'big-proj');
  fs.mkdirSync(bigProj, { recursive: true });
  const bigJson = JSON.stringify({ mcpServers: { bigsrv: def }, pad: 'a'.repeat(1024 * 1024 + 100) });
  fs.writeFileSync(path.join(bigProj, '.mcp.json'), bigJson);
  assert.ok(bigJson.length > 1024 * 1024);
  const bigManifest = minimalManifest({
    projectMcpServers: [{ projectPath: bigProj, source: 'mcp-json', servers: { bigsrv: def } }],
  });
  const bigPlan = planForDir(bigManifest, claudeDir, claudeJsonPath, { restoreProjectMcp: true });
  assert.equal(bigPlan.steps.length, 1);
  assert.equal(bigPlan.steps[0].action, 'run');
  assert.equal(bigPlan.steps[0].op, 'mcp-add-project');
  assert.equal(bigPlan.steps[0].cwd, bigProj);
  assert.ok(bigPlan.steps[0].args.includes('--scope') && bigPlan.steps[0].args.includes('project'));

  // Симлинк .mcp.json игнорируется (если платформа позволяет создать симлинк).
  const linkProj = path.join(root, 'link-proj');
  fs.mkdirSync(linkProj, { recursive: true });
  const realMcp = path.join(root, 'real-mcp.json');
  fs.writeFileSync(realMcp, JSON.stringify({ mcpServers: { linksrv: def } }));
  let linked = false;
  try {
    fs.symlinkSync(realMcp, path.join(linkProj, '.mcp.json'), 'file');
    linked = fs.lstatSync(path.join(linkProj, '.mcp.json')).isSymbolicLink();
  } catch {
    linked = false;
  }
  if (linked) {
    const linkManifest = minimalManifest({
      projectMcpServers: [{ projectPath: linkProj, source: 'mcp-json', servers: { linksrv: def } }],
    });
    const linkPlan = planForDir(linkManifest, claudeDir, claudeJsonPath, { restoreProjectMcp: true });
    assert.equal(linkPlan.steps[0].action, 'run');
  }

  // source=claude-json: существующее совпадение -> skip, расхождение -> fail.
  const cjProj = path.join(root, 'cj-proj');
  fs.mkdirSync(cjProj, { recursive: true });
  fs.writeFileSync(claudeJsonPath, JSON.stringify({ projects: { [cjProj]: { mcpServers: { cjsrv: def } } } }));
  const sameManifest = minimalManifest({
    projectMcpServers: [{ projectPath: cjProj, source: 'claude-json', servers: { cjsrv: def } }],
  });
  const samePlan = planForDir(sameManifest, claudeDir, claudeJsonPath, { restoreProjectMcp: true });
  assert.equal(samePlan.steps[0].action, 'skip');
  assert.equal(samePlan.steps[0].exists, true);
  const diffManifest = minimalManifest({
    projectMcpServers: [{ projectPath: cjProj, source: 'claude-json', servers: { cjsrv: { type: 'http', url: 'https://other.example/mcp' } } }],
  });
  const diffPlan = planForDir(diffManifest, claudeDir, claudeJsonPath, { restoreProjectMcp: true });
  assert.equal(diffPlan.steps[0].action, 'fail');
  assert.match(diffPlan.steps[0].reason, /другим определением/);
  const noRun = async () => ({ code: 0, stdout: '', stderr: '' });
  const diffReport = await executePlan(diffPlan, diffManifest, {
    runClaude: noRun, claudeDir, claudeJsonPath, restoreProjectMcp: true,
  });
  assert.equal(diffReport.ok, false);
  assert.equal(diffReport.verification[0].ok, false);
});

test('проектный MCP mcp-json: executePlan передаёт cwd и scope=project, верификация читает .mcp.json', async (t) => {
  const root = tmpDir(t);
  const claudeDir = path.join(root, '.claude');
  const claudeJsonPath = path.join(root, '.claude.json');
  const proj = path.join(root, 'proj-mcp');
  fs.mkdirSync(claudeDir, { recursive: true });
  fs.mkdirSync(proj, { recursive: true });
  const def = { type: 'http', url: 'https://mcp.example/p' };
  const manifest = minimalManifest({
    projectMcpServers: [{ projectPath: proj, source: 'mcp-json', servers: { psrv: def } }],
  });
  const plan = planForDir(manifest, claudeDir, claudeJsonPath, { restoreProjectMcp: true });
  assert.equal(plan.steps.length, 1);
  assert.equal(plan.steps[0].args.includes('project'), true);
  const calls = [];
  const runner = async (args, opts = {}) => {
    calls.push({ args, opts });
    if (args[0] === 'mcp' && args[1] === 'add-json') {
      let j = {};
      try { j = JSON.parse(fs.readFileSync(path.join(opts.cwd, '.mcp.json'), 'utf8')); } catch {}
      j.mcpServers = j.mcpServers || {};
      j.mcpServers[args[2]] = JSON.parse(opts.stdin);
      fs.writeFileSync(path.join(opts.cwd, '.mcp.json'), JSON.stringify(j));
    }
    return { code: 0, stdout: 'ok', stderr: '' };
  };
  const report = await executePlan(plan, manifest, {
    runClaude: runner, claudeDir, claudeJsonPath, restoreProjectMcp: true,
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].opts.cwd, proj);
  assert.deepEqual(calls[0].args, ['mcp', 'add-json', 'psrv', '-', '--scope', 'project']);
  assert.equal(report.ok, true);
  assert.equal(report.items[0].status, 'ok');
  assert.equal(report.verification.length, 1);
  assert.equal(report.verification[0].ok, true);
  assert.equal(report.verification[0].detail, 'определение совпадает');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(proj, '.mcp.json'), 'utf8')).mcpServers.psrv, def);
});

test('junction-побег блокируется планом и записью (CB-05)', (t) => {
  const root = tmpDir(t);
  const claudeDir = path.join(root, '.claude');
  const claudeJsonPath = path.join(root, '.claude.json');
  const outside = path.join(root, 'outside');
  fs.mkdirSync(path.join(claudeDir, 'commands'), { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  if (!makeJunction(outside, path.join(claudeDir, 'commands', 'linked'))) {
    t.skip('junction не поддерживается платформой');
    return;
  }
  const commandManifest = minimalManifest({
    commands: [{ name: 'linked/evil', files: [{ path: 'linked/evil.md', encoding: 'base64', data: b64('PWNED') }] }],
  });
  const commandPlan = planForDir(commandManifest, claudeDir, claudeJsonPath);
  assert.equal(commandPlan.steps[0].action, 'fail');
  assert.match(commandPlan.steps[0].reason, /симлинк или junction/);
  assert.match(commandPlan.steps[0].reason, /commands\/linked/);
  assert.throws(
    () => writeRestoreFiles(claudeDir, {
      overwrite: true,
      files: [{ dest: 'commands/linked/evil.md', encoding: 'base64', data: b64('PWNED') }],
    }),
    /симлинк или junction/
  );
  assert.equal(fs.existsSync(path.join(outside, 'evil.md')), false);
  assert.deepEqual(fs.readdirSync(outside), []);

  // Junction на каталоге агентов.
  const claudeDir2 = path.join(root, '.claude2');
  const outside2 = path.join(root, 'outside2');
  fs.mkdirSync(claudeDir2, { recursive: true });
  fs.mkdirSync(outside2, { recursive: true });
  assert.equal(makeJunction(outside2, path.join(claudeDir2, 'agents')), true);
  const agentManifest = minimalManifest({
    agents: [{ name: 'helper', files: [{ path: 'helper.md', encoding: 'base64', data: b64('PWNED') }] }],
  });
  const agentPlan = planForDir(agentManifest, claudeDir2, claudeJsonPath);
  assert.equal(agentPlan.steps[0].action, 'fail');
  assert.match(agentPlan.steps[0].reason, /agents/);
  assert.throws(
    () => writeRestoreFiles(claudeDir2, {
      overwrite: true,
      files: [{ dest: 'agents/helper.md', encoding: 'base64', data: b64('PWNED') }],
    }),
    /симлинк или junction/
  );
  assert.equal(fs.existsSync(path.join(outside2, 'helper.md')), false);

  // Junction на папке конкретного скилла.
  const claudeDir3 = path.join(root, '.claude3');
  const outside3 = path.join(root, 'outside3');
  fs.mkdirSync(path.join(claudeDir3, 'skills'), { recursive: true });
  fs.mkdirSync(outside3, { recursive: true });
  assert.equal(makeJunction(outside3, path.join(claudeDir3, 'skills', 'evil')), true);
  const skillManifest = minimalManifest({
    skills: [{ name: 'evil', files: [{ path: 'SKILL.md', encoding: 'base64', data: b64('PWNED') }] }],
  });
  const skillPlan = planForDir(skillManifest, claudeDir3, claudeJsonPath);
  assert.equal(skillPlan.steps[0].action, 'fail');
  assert.match(skillPlan.steps[0].reason, /skills\/evil/);
  assert.throws(
    () => writeSkill(claudeDir3, {
      name: 'evil', overwrite: true, files: [{ path: 'SKILL.md', encoding: 'base64', data: b64('PWNED') }],
    }),
    /Каталог скилла является симлинком или junction/
  );
  assert.equal(fs.existsSync(path.join(outside3, 'SKILL.md')), false);

  // Junction на самом каталоге skills.
  const claudeDir4 = path.join(root, '.claude4');
  const outside4 = path.join(root, 'outside4');
  fs.mkdirSync(claudeDir4, { recursive: true });
  fs.mkdirSync(outside4, { recursive: true });
  assert.equal(makeJunction(outside4, path.join(claudeDir4, 'skills')), true);
  const docxManifest = minimalManifest({
    skills: [{ name: 'docx', files: [{ path: 'SKILL.md', encoding: 'base64', data: b64('PWNED') }] }],
  });
  const docxPlan = planForDir(docxManifest, claudeDir4, claudeJsonPath);
  assert.equal(docxPlan.steps[0].action, 'fail');
  assert.match(docxPlan.steps[0].reason, /skills/);
  assert.throws(
    () => writeSkill(claudeDir4, {
      name: 'docx', overwrite: true, files: [{ path: 'SKILL.md', encoding: 'base64', data: b64('PWNED') }],
    }),
    /Путь содержит симлинк или junction: skills/
  );
  assert.deepEqual(fs.readdirSync(outside4), []);

  // Сам ~/.claude может быть junction (dotfiles) — запись внутрь работает.
  const realClaude = path.join(root, 'real-claude');
  const linkedClaude = path.join(root, '.claude-link');
  fs.mkdirSync(realClaude, { recursive: true });
  assert.equal(makeJunction(realClaude, linkedClaude), true);
  const res = writeRestoreFiles(linkedClaude, {
    overwrite: false,
    files: [{ dest: 'nested/CLAUDE.md', encoding: 'base64', data: b64('ROOT-LINK-OK') }],
  });
  assert.equal(res.status, 'ok');
  assert.equal(fs.readFileSync(path.join(realClaude, 'nested', 'CLAUDE.md'), 'utf8'), 'ROOT-LINK-OK');
});

test('отсутствующая или нелокальная папка проекта: skip и успешная верификация (CB-06)', async (t) => {
  const root = tmpDir(t);
  const claudeDir = path.join(root, '.claude');
  const claudeJsonPath = path.join(root, '.claude.json');
  fs.mkdirSync(claudeDir, { recursive: true });
  const missing = path.join(root, 'missing-proj');
  const unc = '\\\\attacker.invalid\\share\\proj';
  const def = { type: 'stdio', command: 'x' };
  const manifest = minimalManifest({
    projectMcpServers: [
      { projectPath: missing, source: 'claude-json', servers: { msrv: def } },
      { projectPath: unc, source: 'claude-json', servers: { usrv: def } },
    ],
  });
  const plan = planForDir(manifest, claudeDir, claudeJsonPath, { restoreProjectMcp: true });
  const byReason = Object.fromEntries(plan.steps.map((s) => [s.reason, s]));
  assert.equal(byReason['папка проекта не найдена'].action, 'skip');
  assert.equal(byReason['папка проекта не найдена'].projectMissing, true);
  assert.equal(byReason['недопустимый путь проекта'].action, 'skip');
  assert.equal(byReason['недопустимый путь проекта'].projectMissing, true);

  const noRun = async () => { throw new Error('CLI не должен запускаться'); };
  const report = await executePlan(plan, manifest, {
    runClaude: noRun, claudeDir, claudeJsonPath, restoreProjectMcp: true,
  });
  assert.equal(report.ok, true);
  assert.deepEqual(report.summary, { ok: 0, skipped: 2, failed: 0, cancelled: 0 });
  assert.equal(report.items.every((i) => i.status === 'skipped'), true);
  assert.equal(report.verification.length, 2);
  const details = report.verification.map((v) => v.detail).sort();
  assert.deepEqual(details, ['пропущено: недопустимый путь проекта', 'пропущено: папка проекта не найдена']);
  assert.ok(report.verification.every((v) => v.ok === true));
});

test('атомарная запись: предпроверка и откат при сбое, без временных файлов (CB-09)', (t) => {
  const root = tmpDir(t);
  const claudeDir = path.join(root, '.claude');
  const claudeJsonPath = path.join(root, '.claude.json');
  fs.mkdirSync(path.join(claudeDir, 'commands'), { recursive: true });
  fs.mkdirSync(path.join(claudeDir, 'commands', 'sub'));
  fs.writeFileSync(path.join(claudeDir, 'commands', 'sub', 'keep.txt'), 'keep');

  // Второй путь заблокирован файлом — первый файл не должен записаться.
  fs.writeFileSync(path.join(claudeDir, 'commands', 'blocker'), 'block');
  assert.throws(
    () => writeRestoreFiles(claudeDir, {
      overwrite: true,
      files: [
        { dest: 'commands/foo.md', encoding: 'base64', data: b64('NEW-FOO') },
        { dest: 'commands/blocker/x.md', encoding: 'base64', data: b64('X') },
      ],
    }),
    /Путь занят файлом: commands\/blocker/
  );
  assert.equal(fs.existsSync(path.join(claudeDir, 'commands', 'foo.md')), false);
  assert.equal(fs.readFileSync(path.join(claudeDir, 'commands', 'blocker'), 'utf8'), 'block');
  assert.deepEqual(fs.readdirSync(path.join(claudeDir, 'commands')).sort(), ['blocker', 'sub']);
  fs.rmSync(path.join(claudeDir, 'commands', 'blocker'));

  // Файл уже существует, а overwrite=false.
  fs.writeFileSync(path.join(claudeDir, 'commands', 'foo.md'), 'OLD-FOO');
  assert.throws(
    () => writeRestoreFiles(claudeDir, {
      overwrite: false,
      files: [{ dest: 'commands/foo.md', encoding: 'base64', data: b64('NEW-FOO') }],
    }),
    /перезапись не разрешена/
  );
  assert.equal(fs.readFileSync(path.join(claudeDir, 'commands', 'foo.md'), 'utf8'), 'OLD-FOO');

  // Сбой записи временного файла второго таргета: существующий файл не тронут.
  const failWrite = failingFs({
    writeFileSync(src, data) {
      if (String(src).includes('bar.md.tmp-')) throw new Error('disk full');
      return fs.writeFileSync(src, data);
    },
  });
  assert.throws(
    () => writeRestoreFiles(claudeDir, {
      overwrite: true,
      files: [
        { dest: 'commands/foo.md', encoding: 'base64', data: b64('NEW-FOO') },
        { dest: 'commands/bar.md', encoding: 'base64', data: b64('BAR') },
      ],
    }, failWrite),
    /disk full/
  );
  assert.equal(fs.readFileSync(path.join(claudeDir, 'commands', 'foo.md'), 'utf8'), 'OLD-FOO');
  assert.equal(fs.existsSync(path.join(claudeDir, 'commands', 'bar.md')), false);
  assert.deepEqual(fs.readdirSync(path.join(claudeDir, 'commands')).sort(), ['foo.md', 'sub']);

  // Сбой rename при коммите второго файла: первый откатывается к старому содержимому.
  const failCommit = failingFs({
    renameSync(src, dst) {
      if (String(src).includes('bar.md.tmp-')) throw new Error('commit boom');
      return fs.renameSync(src, dst);
    },
  });
  assert.throws(
    () => writeRestoreFiles(claudeDir, {
      overwrite: true,
      files: [
        { dest: 'commands/foo.md', encoding: 'base64', data: b64('NEW-FOO') },
        { dest: 'commands/bar.md', encoding: 'base64', data: b64('BAR') },
      ],
    }, failCommit),
    /commit boom/
  );
  assert.equal(fs.readFileSync(path.join(claudeDir, 'commands', 'foo.md'), 'utf8'), 'OLD-FOO');
  assert.equal(fs.existsSync(path.join(claudeDir, 'commands', 'bar.md')), false);
  assert.deepEqual(fs.readdirSync(path.join(claudeDir, 'commands')).sort(), ['foo.md', 'sub']);
  const leftovers = listFilesRecursive(claudeDir).filter((f) => /\.(tmp|bak)-/.test(path.basename(f)));
  assert.deepEqual(leftovers, []);

  // Каталог на месте файла: план и запись отказывают.
  const claudeDir2 = path.join(root, '.claude-dir-conflict');
  fs.mkdirSync(path.join(claudeDir2, 'commands', 'foo.md'), { recursive: true });
  fs.mkdirSync(path.join(claudeDir2, 'CLAUDE.md'), { recursive: true });
  const conflictManifest = minimalManifest({
    commands: [{ name: 'foo', files: [{ path: 'foo.md', encoding: 'base64', data: b64('X') }] }],
    claudeMd: { files: [{ path: 'CLAUDE.md', encoding: 'base64', data: b64('MD') }] },
  });
  const conflictPlan = planForDir(conflictManifest, claudeDir2, claudeJsonPath, { overwriteKeys: ['commands:foo', 'claudeMd'] });
  assert.equal(byKey(conflictPlan)['commands:foo'].action, 'fail');
  assert.match(byKey(conflictPlan)['commands:foo'].reason, /занят каталогом/);
  assert.equal(byKey(conflictPlan).claudeMd.action, 'fail');
  assert.match(byKey(conflictPlan).claudeMd.reason, /занят каталогом/);
  assert.throws(
    () => writeRestoreFiles(claudeDir2, {
      overwrite: true,
      files: [{ dest: 'CLAUDE.md', encoding: 'base64', data: b64('MD') }],
    }),
    /Путь занят каталогом или не является файлом: CLAUDE\.md/
  );

  // Небезопасные пути и дубли отклоняются до записи.
  assert.throws(
    () => writeRestoreFiles(claudeDir, {
      overwrite: true,
      files: [
        { dest: 'commands/dup.md', encoding: 'base64', data: b64('1') },
        { dest: 'commands/dup.md', encoding: 'base64', data: b64('2') },
      ],
    }),
    /Дублирующийся файл/
  );
  assert.throws(
    () => writeRestoreFiles(claudeDir, {
      overwrite: true,
      files: [{ dest: '../escape.md', encoding: 'base64', data: b64('1') }],
    }),
    /Недопустимый путь файла/
  );
  assert.equal(fs.existsSync(path.join(root, 'escape.md')), false);
});

test('writeSkill: откат при сбое замены и при сбое записи временных файлов (CB-09)', (t) => {
  const root = tmpDir(t);
  const claudeDir = path.join(root, '.claude');
  const skillsDir = path.join(claudeDir, 'skills');
  const skillDir = path.join(skillsDir, 'docx');
  fs.mkdirSync(skillDir, { recursive: true });
  fs.writeFileSync(path.join(skillDir, 'SKILL.md'), 'OLD');
  fs.writeFileSync(path.join(skillDir, 'extra.txt'), 'OLD-EXTRA');

  const files = [
    { path: 'SKILL.md', encoding: 'base64', data: b64('NEW') },
    { path: 'extra.txt', encoding: 'base64', data: b64('NEW-EXTRA') },
  ];

  // Сбой rename временной папки на место скилла — старый скилл восстановлен.
  const failSwap = failingFs({
    renameSync(src, dst) {
      if (path.basename(String(src)).startsWith('.tmp-docx-') && dst === skillDir) {
        throw new Error('swap boom');
      }
      return fs.renameSync(src, dst);
    },
  });
  assert.throws(() => writeSkill(claudeDir, { name: 'docx', overwrite: true, files }, failSwap), /swap boom/);
  assert.equal(fs.readFileSync(path.join(skillDir, 'SKILL.md'), 'utf8'), 'OLD');
  assert.equal(fs.readFileSync(path.join(skillDir, 'extra.txt'), 'utf8'), 'OLD-EXTRA');
  assert.deepEqual(fs.readdirSync(skillsDir), ['docx']);
  assert.deepEqual(listFilesRecursive(skillsDir).filter((f) => /\.(tmp|bak)-/.test(path.basename(f))), []);

  // Сбой записи второго файла во временную папку — старый скилл не тронут, tmp удалён.
  const failWrite = failingFs({
    writeFileSync(src, data) {
      if (String(src).endsWith('extra.txt') && String(src).includes('.tmp-docx-')) {
        throw new Error('tmp write boom');
      }
      return fs.writeFileSync(src, data);
    },
  });
  assert.throws(() => writeSkill(claudeDir, { name: 'docx', overwrite: true, files }, failWrite), /tmp write boom/);
  assert.equal(fs.readFileSync(path.join(skillDir, 'SKILL.md'), 'utf8'), 'OLD');
  assert.equal(fs.readFileSync(path.join(skillDir, 'extra.txt'), 'utf8'), 'OLD-EXTRA');
  assert.deepEqual(fs.readdirSync(skillsDir), ['docx']);
  assert.deepEqual(listFilesRecursive(skillsDir).filter((f) => /\.(tmp|bak)-/.test(path.basename(f))), []);

  // Некорректные данные скилла отклоняются до любых изменений на диске.
  assert.throws(
    () => writeSkill(claudeDir, { name: 'docx', overwrite: true, files: [{ path: 'readme.md', encoding: 'base64', data: b64('x') }] }),
    /отсутствует SKILL\.md/
  );
  assert.throws(
    () => writeSkill(claudeDir, { name: '../evil', overwrite: true, files }),
    /Некорректное имя скилла/
  );
  assert.throws(
    () => writeSkill(claudeDir, {
      name: 'docx', overwrite: true,
      files: [{ path: '../x/SKILL.md', encoding: 'base64', data: b64('x') }],
    }),
    /Недопустимый путь файла скилла/
  );
  assert.throws(
    () => writeSkill(claudeDir, {
      name: 'docx', overwrite: true,
      files: [{ path: 'SKILL.md', encoding: 'utf8', data: 'x' }],
    }),
    /Некорректные данные файла скилла/
  );
  assert.throws(
    () => writeSkill(claudeDir, {
      name: 'docx', overwrite: true,
      files: [
        { path: 'SKILL.md', encoding: 'base64', data: b64('1') },
        { path: 'a.txt', encoding: 'base64', data: b64('2') },
        { path: 'a.txt', encoding: 'base64', data: b64('3') },
      ],
    }),
    /Дублирующийся файл скилла/
  );
  assert.equal(fs.readFileSync(path.join(skillDir, 'SKILL.md'), 'utf8'), 'OLD');
  assert.deepEqual(fs.readdirSync(skillsDir), ['docx']);
});

test('верификация файлов: совпадение, подмена содержимого и junction-путь', async (t) => {
  const root = tmpDir(t);
  const claudeDir = path.join(root, '.claude');
  const claudeJsonPath = path.join(root, '.claude.json');
  fs.mkdirSync(claudeDir, { recursive: true });
  const def = { type: 'http', url: 'https://mcp.example/verify' };
  fs.writeFileSync(claudeJsonPath, JSON.stringify({ mcpServers: { ctx: def } }));
  const manifest = makeManifest({
    marketplaces: [],
    plugins: [],
    skills: [{ name: 'docx', files: [{ path: 'SKILL.md', encoding: 'base64', data: b64('DOC') }] }],
    mcpServers: { ctx: def },
    agents: [{ name: 'helper', files: [{ path: 'helper.md', encoding: 'base64', data: b64('AGENT') }] }],
    commands: [{ name: 'ops/deploy', files: [{ path: 'ops/deploy.md', encoding: 'base64', data: b64('CMD') }] }],
    outputStyles: [{ name: 'concise', files: [{ path: 'concise.md', encoding: 'base64', data: b64('STYLE') }] }],
    claudeMd: { files: [{ path: 'CLAUDE.md', encoding: 'base64', data: b64('MD') }] },
  });
  const noRun = async () => ({ code: 0, stdout: '', stderr: '' });
  const plan = planForDir(manifest, claudeDir, claudeJsonPath);
  const report = await executePlan(plan, manifest, { runClaude: noRun, claudeDir, claudeJsonPath });
  assert.equal(report.ok, true);
  assert.equal(report.verification.length, 6);
  assert.ok(report.verification.every((v) => v.ok), JSON.stringify(report.verification));
  assert.equal(fs.readFileSync(path.join(claudeDir, 'agents', 'helper.md'), 'utf8'), 'AGENT');
  assert.equal(fs.readFileSync(path.join(claudeDir, 'commands', 'ops', 'deploy.md'), 'utf8'), 'CMD');
  assert.equal(fs.readFileSync(path.join(claudeDir, 'output-styles', 'concise.md'), 'utf8'), 'STYLE');
  assert.equal(fs.readFileSync(path.join(claudeDir, 'CLAUDE.md'), 'utf8'), 'MD');

  // Подмена содержимого после восстановления ловится верификацией.
  fs.writeFileSync(path.join(claudeDir, 'agents', 'helper.md'), 'TAMPERED');
  const emptyPlan = { ok: true, steps: [], warnings: [] };
  const tampered = await executePlan(emptyPlan, manifest, { runClaude: noRun, claudeDir, claudeJsonPath });
  assert.equal(tampered.ok, false);
  const agentCheck = tampered.verification.find((v) => v.label.includes('Агент helper'));
  assert.equal(agentCheck.ok, false);
  assert.equal(tampered.verification.find((v) => v.label.includes('CLAUDE.md')).ok, true);

  // Манифест с несовпадающим именем файла не проходит верификацию даже при совпадении байтов.
  const mismatchManifest = minimalManifest({
    commands: [{ name: 'foo', files: [{ path: 'bar.md', encoding: 'base64', data: b64('SAME') }] }],
  });
  const claudeDir3 = path.join(root, '.claude3');
  fs.mkdirSync(path.join(claudeDir3, 'commands'), { recursive: true });
  fs.writeFileSync(path.join(claudeDir3, 'commands', 'foo.md'), 'SAME');
  const mismatchReport = await executePlan(emptyPlan, mismatchManifest, { runClaude: noRun, claudeDir: claudeDir3, claudeJsonPath });
  assert.equal(mismatchReport.verification[0].ok, false);
  assert.equal(mismatchReport.ok, false);

  // Файл, доступный через junction-каталог, верификация не принимает.
  const outside = path.join(root, 'outside-verify');
  const claudeDir2 = path.join(root, '.claude2');
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(outside, 'deploy.md'), 'CMD');
  fs.mkdirSync(path.join(claudeDir2, 'commands'), { recursive: true });
  if (makeJunction(outside, path.join(claudeDir2, 'commands', 'ops'))) {
    const junctionManifest = minimalManifest({
      commands: [{ name: 'ops/deploy', files: [{ path: 'ops/deploy.md', encoding: 'base64', data: b64('CMD') }] }],
    });
    const junctionReport = await executePlan(emptyPlan, junctionManifest, {
      runClaude: noRun, claudeDir: claudeDir2, claudeJsonPath,
    });
    assert.equal(junctionReport.verification[0].ok, false);
    assert.equal(junctionReport.ok, false);
  }
});
