'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { planRestore, executePlan, deepEqual } = require('../src/main/restorer');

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
  assert.equal(r1.items[0].status, 'skipped');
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
