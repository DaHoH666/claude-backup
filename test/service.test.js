'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createService, normalizeRestoreOptions, MAX_RESTORE_KEY_ITEMS, MAX_RESTORE_KEY_LENGTH } = require('../src/main/service');

const CLI_OK = { found: true, path: 'C:/fake/claude.exe', kind: 'exe', version: '2.1.351', supported: true, minSupported: '2.1.351' };
const CLI_NONE = { found: false, path: null, kind: null, version: null, supported: false, minSupported: '2.1.351' };

function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}
function tmpRoot(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeSource(t) {
  const root = tmpRoot(t, 'cb-source-');
  const claudeDir = path.join(root, '.claude');
  const claudeJsonPath = path.join(root, '.claude.json');
  const proj = path.join(root, 'proj');
  write(path.join(proj, '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { 'playwright@anthropic-plugin-directory': true } }));
  write(path.join(claudeDir, 'skills', 'docx', 'SKILL.md'), '# docx');
  write(path.join(claudeDir, 'skills', 'docx', 'scripts', 'run.py'), 'print(1)');
  write(path.join(claudeDir, 'plugins', 'installed_plugins.json'), JSON.stringify({
    version: 2,
    plugins: {
      'superpowers@anthropic-plugin-directory': [{ scope: 'user', version: '7.1.0' }],
      'agent-skills@addy-agent-skills': [{ scope: 'user', version: '0.6.19' }],
      'playwright@anthropic-plugin-directory': [{ scope: 'project', version: '7d7d', projectPath: proj }],
    },
  }));
  write(path.join(claudeDir, 'settings.json'), JSON.stringify({
    enabledPlugins: {
      'superpowers@anthropic-plugin-directory': true,
      'agent-skills@addy-agent-skills': true,
    },
  }));
  write(path.join(claudeDir, 'plugins', 'known_marketplaces.json'), JSON.stringify({
    'anthropic-plugin-directory': { source: { source: 'builtin' } },
    'addy-agent-skills': { source: { source: 'github', repo: 'addyosmani/agent-skills' } },
  }));
  write(claudeJsonPath, JSON.stringify({ mcpServers: { context7: { type: 'http', url: 'https://mcp.context7.com/mcp' } } }));
  return { claudeDir, claudeJsonPath };
}
const SELECTION = {
  skillNames: ['docx'],
  pluginIds: ['superpowers@anthropic-plugin-directory', 'agent-skills@addy-agent-skills', 'playwright@anthropic-plugin-directory'],
  mcpNames: ['context7'],
};

function fakeCliRunner(targetClaudeDir, targetClaudeJsonPath) {
  const state = { installed: {}, enabled: {}, marketplaces: {} };
  return async (args, opts = {}) => {
    const [cmd, sub] = args;
    if (cmd === 'plugin' && sub === 'marketplace' && args[2] === 'add') {
      state.marketplaces['addy-agent-skills'] = { source: { source: 'github', repo: args[3] } };
      write(path.join(targetClaudeDir, 'plugins', 'known_marketplaces.json'), JSON.stringify(state.marketplaces));
      return { code: 0, stdout: 'ok', stderr: '' };
    }
    if (cmd === 'plugin' && sub === 'install') {
      state.installed[args[2]] = { id: args[2], scope: 'user', version: '1.0.0', enabled: true };
      state.enabled[args[2]] = true;
      write(path.join(targetClaudeDir, 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: Object.fromEntries(Object.keys(state.installed).map((id) => [id, [{ scope: 'user', version: '1.0.0' }]])) }));
      write(path.join(targetClaudeDir, 'settings.json'), JSON.stringify({ enabledPlugins: state.enabled }));
      return { code: 0, stdout: 'installed', stderr: '' };
    }
    if (cmd === 'plugin' && (sub === 'enable' || sub === 'disable')) {
      state.enabled[args[2]] = sub === 'enable';
      write(path.join(targetClaudeDir, 'settings.json'), JSON.stringify({ enabledPlugins: state.enabled }));
      return { code: 0, stdout: 'ok', stderr: '' };
    }
    if (cmd === 'plugin' && sub === 'list') {
      return { code: 0, stdout: JSON.stringify(Object.values(state.installed).map((p) => ({ id: p.id, scope: 'user', enabled: state.enabled[p.id] }))), stderr: '' };
    }
    if (cmd === 'mcp' && sub === 'add-json') {
      let j = {};
      try { j = JSON.parse(fs.readFileSync(targetClaudeJsonPath, 'utf8')); } catch {}
      j.mcpServers = j.mcpServers || {};
      j.mcpServers[args[2]] = JSON.parse(opts.stdin);
      write(targetClaudeJsonPath, JSON.stringify(j));
      return { code: 0, stdout: 'ok', stderr: '' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };
}

test('createBackupText собирает манифест и имя файла по дате', async (t) => {
  const src = makeSource(t);
  const service = createService({
    ...src, appVersion: '1.0.0', hostname: 'PC-TEST',
    detectCli: async () => CLI_OK,
    createRunner: () => async () => ({ code: 0, stdout: '', stderr: '' }),
    now: () => new Date('2026-12-17T10:00:00.000Z'),
  });
  const { text, fileName } = await service.createBackupText(SELECTION);
  assert.equal(fileName, 'claude-backup-2026-12-17.json');
  const parsed = service.openBackup(text);
  assert.equal(parsed.ok, true);
  const mm = parsed.manifest;
  assert.equal(mm.plugins.length, 3);
  assert.deepEqual(mm.plugins.map((p) => p.id), ['agent-skills@addy-agent-skills', 'playwright@anthropic-plugin-directory', 'superpowers@anthropic-plugin-directory']);
  const pw = mm.plugins.find((p) => p.name === 'playwright');
  assert.equal(pw.scope, 'project');
  assert.equal(pw.enabled, true);
  assert.equal(mm.marketplaces.length, 1);
  assert.equal(mm.marketplaces[0].name, 'addy-agent-skills');
  assert.equal(mm.skills[0].files.length, 2);
  assert.equal(mm.source.claudeVersion, '2.1.351');
  assert.deepEqual(mm.mcpServers, { context7: { type: 'http', url: 'https://mcp.context7.com/mcp' } });

  const offline = createService({
    ...src, appVersion: '1.0.0', hostname: 'PC-TEST',
    detectCli: async () => CLI_NONE,
    createRunner: () => async () => ({ code: 0, stdout: '', stderr: '' }),
    now: () => new Date('2026-12-17T10:00:00.000Z'),
  });
  const noCli = await offline.createBackupText(SELECTION);
  assert.equal(offline.openBackup(noCli.text).manifest.source.claudeVersion, null);
});

test('openBackup возвращает ошибку для мусора', (t) => {
  const src = makeSource(t);
  const service = createService({ ...src, appVersion: '1.0.0', hostname: 'PC', detectCli: async () => CLI_OK, createRunner: () => async () => ({ code: 0, stdout: '', stderr: '' }) });
  const res = service.openBackup('nope');
  assert.equal(res.ok, false);
  assert.match(res.error, /Не удалось прочитать файл/);
});

test('restore на пустом целевом ПК: сквозной сценарий и идемпотентность', async (t) => {
  const src = makeSource(t);
  const source = createService({
    ...src, appVersion: '1.0.0', hostname: 'PC-SRC', detectCli: async () => CLI_OK,
    createRunner: () => async () => ({ code: 0, stdout: '', stderr: '' }),
    now: () => new Date('2026-12-17T10:00:00.000Z'),
  });
  const { text } = await source.createBackupText(SELECTION);
  const manifest = source.openBackup(text).manifest;

  const targetRoot = tmpRoot(t, 'cb-target-');
  const targetClaudeDir = path.join(targetRoot, '.claude');
  const targetClaudeJsonPath = path.join(targetRoot, '.claude.json');
  fs.mkdirSync(targetClaudeDir);
  const target = createService({
    claudeDir: targetClaudeDir, claudeJsonPath: targetClaudeJsonPath, appVersion: '1.0.0', hostname: 'PC-TARGET',
    detectCli: async () => CLI_OK,
    createRunner: () => fakeCliRunner(targetClaudeDir, targetClaudeJsonPath),
  });
  const events = [];
  const report = await target.restore(manifest, { overwriteSkills: false }, (e) => events.push(e));
  assert.equal(report.ok, true);
  assert.equal(report.summary.failed, 0);
  assert.equal(fs.readFileSync(path.join(targetClaudeDir, 'skills', 'docx', 'SKILL.md'), 'utf8'), '# docx');
  assert.equal(fs.readFileSync(path.join(targetClaudeDir, 'skills', 'docx', 'scripts', 'run.py'), 'utf8'), 'print(1)');
  const settings = JSON.parse(fs.readFileSync(path.join(targetClaudeDir, 'settings.json'), 'utf8'));
  assert.deepEqual(settings.enabledPlugins, {
    'superpowers@anthropic-plugin-directory': true,
    'agent-skills@addy-agent-skills': true,
    'playwright@anthropic-plugin-directory': true,
  });
  const installed = JSON.parse(fs.readFileSync(path.join(targetClaudeDir, 'plugins', 'installed_plugins.json'), 'utf8'));
  assert.deepEqual(Object.keys(installed.plugins).sort(), ['agent-skills@addy-agent-skills', 'playwright@anthropic-plugin-directory', 'superpowers@anthropic-plugin-directory']);
  for (const entries of Object.values(installed.plugins)) assert.equal(entries[0].scope, 'user');
  const cj = JSON.parse(fs.readFileSync(targetClaudeJsonPath, 'utf8'));
  assert.deepEqual(cj.mcpServers.context7, { type: 'http', url: 'https://mcp.context7.com/mcp' });
  assert.ok(report.verification.every((v) => v.ok));
  assert.ok(events.length > 0);

  const second = await target.restore(manifest, { overwriteSkills: false });
  assert.equal(second.ok, true);
  assert.ok(second.items.every((i) => i.status === 'skipped'), JSON.stringify(second.items));
  assert.equal(second.summary.failed, 0);
});

test('restore без CLI возвращает ошибку и ничего не меняет', async (t) => {
  const src = makeSource(t);
  const source = createService({ ...src, appVersion: '1.0.0', hostname: 'PC', detectCli: async () => CLI_OK, createRunner: () => async () => ({ code: 0, stdout: '', stderr: '' }) });
  const manifest = source.openBackup((await source.createBackupText(SELECTION)).text).manifest;
  const targetRoot = tmpRoot(t, 'cb-target-');
  const targetClaudeDir = path.join(targetRoot, '.claude');
  fs.mkdirSync(targetClaudeDir);
  let called = 0;
  const target = createService({
    claudeDir: targetClaudeDir, claudeJsonPath: path.join(targetRoot, '.claude.json'), appVersion: '1.0.0', hostname: 'T',
    detectCli: async () => CLI_NONE,
    createRunner: () => async () => { called++; return { code: 0, stdout: '', stderr: '' }; },
  });
  const report = await target.restore(manifest, { overwriteSkills: false });
  assert.equal(report.ok, false);
  assert.match(report.error, /CLI не найден/);
  assert.equal(called, 0);
  assert.deepEqual(fs.readdirSync(targetClaudeDir), []);
});

test('createBackupText не падает из-за временных или некорректных папок скиллов', async (t) => {
  const src = makeSource(t);
  write(path.join(src.claudeDir, 'skills', '.tmp-docx-999-1', 'SKILL.md'), 'leftover');
  write(path.join(src.claudeDir, 'skills', 'bad name', 'SKILL.md'), 'x');
  const service = createService({
    ...src, appVersion: '1.0.0', hostname: 'PC-TEST',
    detectCli: async () => CLI_OK,
    createRunner: () => async () => ({ code: 0, stdout: '', stderr: '' }),
    now: () => new Date('2026-12-17T10:00:00.000Z'),
  });
  const { text } = await service.createBackupText({
    ...SELECTION,
    skillNames: ['docx', '.tmp-docx-999-1', 'bad name'],
  });
  const parsed = service.openBackup(text);
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.manifest.skills.map((s) => s.name), ['docx']);
});

test('restore отклоняет невалидный манифест до запуска CLI', async (t) => {
  const targetRoot = tmpRoot(t, 'cb-target-');
  const targetClaudeDir = path.join(targetRoot, '.claude');
  fs.mkdirSync(targetClaudeDir);
  let called = 0;
  const target = createService({
    claudeDir: targetClaudeDir, claudeJsonPath: path.join(targetRoot, '.claude.json'), appVersion: '1.0.0', hostname: 'T',
    detectCli: async () => CLI_OK,
    createRunner: () => async () => { called++; return { code: 0, stdout: '', stderr: '' }; },
  });
  const bad = {
    format: 'claude-backup', formatVersion: 1,
    marketplaces: [], plugins: [], mcpServers: {},
    skills: [{ name: 'x', files: [{ path: '../a', encoding: 'base64', data: 'eA==' }] }],
  };
  const report = await target.restore(bad, { overwriteSkills: false });
  assert.equal(report.ok, false);
  assert.match(report.error, /Недопустимый путь/);
  assert.equal(called, 0);
});

test('normalizeRestoreOptions: строгие типы, границы длины и количества ключей', () => {
  assert.deepEqual(normalizeRestoreOptions(null), {
    overwriteSkills: false,
    overwriteKeys: [],
    replaceMcpKeys: [],
    restoreProjectMcp: false,
  });
  assert.deepEqual(normalizeRestoreOptions({ overwriteSkills: 'true', overwriteKeys: 'x', restoreProjectMcp: 1 }), {
    overwriteSkills: false,
    overwriteKeys: [],
    replaceMcpKeys: [],
    restoreProjectMcp: false,
  });
  const len = MAX_RESTORE_KEY_LENGTH;
  assert.ok(len >= 2048);
  const atLimit = 'k'.repeat(len);
  const tooLong = 'k'.repeat(len + 1);
  const opts = normalizeRestoreOptions({
    overwriteSkills: true,
    overwriteKeys: ['', 42, null, atLimit, tooLong, 'commands:foo'],
    replaceMcpKeys: [atLimit, tooLong],
    restoreProjectMcp: true,
  });
  assert.equal(opts.overwriteSkills, true);
  assert.equal(opts.restoreProjectMcp, true);
  assert.deepEqual(opts.overwriteKeys, [atLimit, 'commands:foo']);
  assert.deepEqual(opts.replaceMcpKeys, [atLimit]);

  // 600 длинных ключей и список до MAX_RESTORE_KEY_ITEMS не обрезаются.
  const many = Array.from({ length: 600 }, (_, i) => 'mcp:' + 'a'.repeat(590) + i);
  const parsed = normalizeRestoreOptions({ overwriteKeys: many });
  assert.equal(parsed.overwriteKeys.length, 600);
  assert.deepEqual(parsed.overwriteKeys, many);

  const huge = Array.from({ length: MAX_RESTORE_KEY_ITEMS + 5 }, (_, i) => 'k' + i);
  const normalizedHuge = normalizeRestoreOptions({ overwriteKeys: huge });
  assert.equal(normalizedHuge.overwriteKeys.length, MAX_RESTORE_KEY_ITEMS);
  assert.equal(normalizedHuge.overwriteKeys[0], 'k0');
  assert.equal(normalizedHuge.overwriteKeys[MAX_RESTORE_KEY_ITEMS - 1], 'k' + (MAX_RESTORE_KEY_ITEMS - 1));
});

test('ключи восстановления для проектных MCP максимальной длины не теряются (CB-03)', async (t) => {
  const src = makeSource(t);
  const source = createService({ ...src, appVersion: '1.0.0', hostname: 'PC', detectCli: async () => CLI_OK, createRunner: () => async () => ({ code: 0, stdout: '', stderr: '' }) });
  const manifest = source.openBackup((await source.createBackupText(SELECTION)).text).manifest;

  const targetRoot = tmpRoot(t, 'cb-target-');
  const targetClaudeDir = path.join(targetRoot, '.claude');
  fs.mkdirSync(targetClaudeDir, { recursive: true });
  const proj = path.join(targetRoot, 'proj');
  fs.mkdirSync(proj, { recursive: true });
  const serverName = 's'.repeat(200);
  manifest.projectMcpServers = [
    { projectPath: proj, source: 'mcp-json', servers: { [serverName]: { type: 'http', url: 'https://mcp.example/long' } } },
    { projectPath: proj, source: 'claude-json', servers: { [serverName]: { type: 'stdio', command: 'x' } } },
  ];
  const target = createService({
    claudeDir: targetClaudeDir, claudeJsonPath: path.join(targetRoot, '.claude.json'), appVersion: '1.0.0', hostname: 'T',
    detectCli: async () => CLI_OK,
    createRunner: () => async () => ({ code: 0, stdout: '', stderr: '' }),
  });
  const preview = await target.previewRestore(manifest, { restoreProjectMcp: true });
  assert.equal(preview.ok, true, preview.error);
  const projectSteps = preview.steps.filter((s) => s.kind === 'project-mcp');
  assert.equal(projectSteps.length, 2);
  for (const step of projectSteps) {
    assert.ok(step.key.length > 0 && step.key.length <= MAX_RESTORE_KEY_LENGTH, String(step.key.length));
    // Ключ переживает normalizeRestoreOptions без обрезки.
    const normalized = normalizeRestoreOptions({ overwriteKeys: [step.key] });
    assert.deepEqual(normalized.overwriteKeys, [step.key]);
  }
  assert.ok(projectSteps.every((s) => s.action === 'run' || s.status === 'install'));
});
