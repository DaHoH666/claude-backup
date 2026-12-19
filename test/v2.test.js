'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  createManifest,
  serializeManifest,
  parseManifest,
  validateManifest,
  computeIntegrity,
} = require('../src/main/manifest');
const { scanClaude } = require('../src/main/scanner');
const { planRestore, executePlan, writeRestoreFiles } = require('../src/main/restorer');
const { createService } = require('../src/main/service');

const CLI_OK = { found: true, path: 'C:/fake/claude.exe', kind: 'exe', version: '2.1.351', supported: true, minSupported: '2.1.351' };
const CLI_NONE = { found: false, path: null, kind: null, version: null, supported: false, minSupported: '2.1.351' };
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');

function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}
function tmpRoot(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function emptyInventory() {
  return {
    skills: [],
    plugins: [],
    marketplaces: [],
    mcpServers: {},
    agents: [],
    commands: [],
    outputStyles: [],
    claudeMd: null,
    projectMcpServers: [],
    warnings: [],
  };
}
function fileEntry(name, text) {
  return { name, files: [{ path: name + '.md', encoding: 'base64', data: b64(text) }] };
}
function makeInventory(projPath) {
  const inv = emptyInventory();
  inv.skills = [{ name: 'docx', files: [{ path: 'SKILL.md', encoding: 'base64', data: b64('# docx') }] }];
  inv.mcpServers = { ctx: { type: 'http', url: 'https://ctx.example/mcp' } };
  inv.agents = [fileEntry('reviewer', '# reviewer')];
  inv.commands = [
    { name: 'git/commit', files: [{ path: 'git/commit.md', encoding: 'base64', data: b64('# commit') }] },
    fileEntry('deploy', '# deploy'),
  ];
  inv.outputStyles = [fileEntry('concise', '# concise')];
  inv.claudeMd = { personal: true, files: [{ path: 'CLAUDE.md', encoding: 'base64', data: b64('# global rules') }] };
  inv.projectMcpServers = [
    { projectPath: projPath, source: 'claude-json', servers: { pm: { command: 'node', args: ['pm.js'] } } },
    { projectPath: projPath, source: 'mcp-json', servers: { pj: { command: 'node', args: ['pj.js'] } } },
  ];
  return inv;
}
const FULL_SELECTION = {
  skillNames: ['docx'],
  pluginIds: [],
  mcpNames: ['ctx'],
  agentNames: ['reviewer'],
  commandNames: ['git/commit', 'deploy'],
  outputStyleNames: ['concise'],
  includeClaudeMd: true,
  projectMcpPaths: [],
};
function makeManifest(projPath, selection = FULL_SELECTION) {
  return createManifest(makeInventory(projPath), selection, {
    appVersion: '1.2.0',
    hostname: 'PC-TEST',
    platform: 'win32',
    claudeVersion: '2.1.351',
    now: new Date('2026-12-18T10:00:00.000Z'),
  });
}
function baseObj(extra) {
  return Object.assign(
    {
      format: 'claude-backup',
      formatVersion: 2,
      createdAt: '2026-12-18T10:00:00.000Z',
      skills: [],
      plugins: [],
      marketplaces: [],
      mcpServers: {},
    },
    extra
  );
}

// ---------- Манифест v2 ----------

test('createManifest v2 включает новые разделы и контрольную сумму', () => {
  const m = makeManifest('C:\\proj');
  assert.equal(m.formatVersion, 2);
  assert.equal(m.integrity.algorithm, 'sha256');
  assert.match(m.integrity.digest, /^[a-f0-9]{64}$/);
  assert.deepEqual(m.agents.map((a) => a.name), ['reviewer']);
  assert.deepEqual(m.commands.map((c) => c.name), ['git/commit', 'deploy']);
  assert.deepEqual(m.commands.map((c) => c.name).sort(), ['deploy', 'git/commit']);
  assert.deepEqual(m.outputStyles.map((o) => o.name), ['concise']);
  assert.equal(m.claudeMd.personal, true);
  assert.equal(m.claudeMd.files[0].path, 'CLAUDE.md');
  assert.equal(m.projectMcpServers.length, 0);
  const sel = { ...FULL_SELECTION, includeClaudeMd: false, projectMcpPaths: ['C:\\proj'] };
  const m2 = makeManifest('C:\\proj', sel);
  assert.equal(m2.claudeMd, null);
  assert.equal(m2.projectMcpServers.length, 2);
  assert.equal(computeIntegrity(m2), m2.integrity.digest);
});

test('parseManifest v2: валидная контрольная сумма, подделка и отсутствие', () => {
  const text = serializeManifest(makeManifest('C:\\proj'));
  const ok = parseManifest(text);
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.warnings, []);
  assert.equal(ok.integrity.present, true);
  assert.equal(ok.integrity.valid, true);
  assert.equal(ok.integrity.expected, ok.integrity.actual);

  const edited = JSON.parse(text);
  edited.skills[0].files[0].data = b64('# evil');
  const r1 = parseManifest(JSON.stringify(edited));
  assert.equal(r1.ok, true);
  assert.equal(r1.integrity.present, true);
  assert.equal(r1.integrity.valid, false);
  assert.notEqual(r1.integrity.expected, r1.integrity.actual);
  assert.deepEqual(r1.warnings, ['Контрольная сумма не совпадает: файл мог быть изменён или повреждён']);

  const badDigest = JSON.parse(text);
  badDigest.integrity.digest = '0'.repeat(64);
  const r2 = parseManifest(JSON.stringify(badDigest));
  assert.equal(r2.integrity.valid, false);
  assert.equal(r2.warnings.length, 1);

  const noIntegrity = JSON.parse(text);
  delete noIntegrity.integrity;
  const r3 = parseManifest(JSON.stringify(noIntegrity));
  assert.equal(r3.ok, true);
  assert.equal(r3.integrity.present, false);
  assert.equal(r3.integrity.valid, null);
  assert.deepEqual(r3.warnings, ['Контрольная сумма отсутствует: целостность файла не подтверждена']);

  const v1 = JSON.parse(text);
  delete v1.integrity;
  v1.formatVersion = 1;
  const r4 = parseManifest(JSON.stringify(v1));
  assert.equal(r4.ok, true);
  assert.equal(r4.integrity.present, false);
  assert.deepEqual(r4.warnings, []);

  const badIntegrity = JSON.parse(text);
  badIntegrity.integrity = { algorithm: 'md5', digest: 'abc' };
  const r5 = parseManifest(JSON.stringify(badIntegrity));
  assert.equal(r5.ok, false);
  assert.match(r5.error, /Некорректная контрольная сумма/);
});

test('validateManifest v2 проверяет имена команд, агентов, стилей и проектных MCP', () => {
  const file = [{ path: 'a.md', encoding: 'base64', data: 'eA==' }];
  assert.equal(validateManifest(baseObj({ commands: [{ name: 'git/commit', files: [{ path: 'git/commit.md', encoding: 'base64', data: 'eA==' }] }] })).ok, true);
  for (const bad of ['../x', 'a/../b', '/abs', 'CON', 'nul.txt', 'a//b', 'a/./b', 'x:y', '-start']) {
    const r = validateManifest(baseObj({ commands: [{ name: bad, files: file }] }));
    assert.equal(r.ok, false, bad);
    assert.match(r.error, /Некорректное имя команды/);
  }
  assert.match(validateManifest(baseObj({ agents: [{ name: 'bad name', files: file }] })).error, /Некорректное имя агента/);
  assert.match(validateManifest(baseObj({ outputStyles: [{ name: 'x/y', files: file }] })).error, /Некорректное имя стиля вывода/);
  const dupFile = [{ path: 'dup.md', encoding: 'base64', data: 'eA==' }];
  assert.match(validateManifest(baseObj({ agents: [{ name: 'dup', files: dupFile }, { name: 'dup', files: dupFile }] })).error, /Повторяющийся элемент/);

  assert.equal(
    validateManifest(baseObj({ claudeMd: { personal: true, files: [{ path: 'CLAUDE.md', encoding: 'base64', data: 'eA==' }] } })).ok,
    true
  );
  assert.match(
    validateManifest(baseObj({ claudeMd: { personal: true, files: [{ path: 'other.md', encoding: 'base64', data: 'eA==' }] } })).error,
    /Недопустимый путь файла CLAUDE\.md/
  );
  assert.match(validateManifest(baseObj({ claudeMd: { personal: true, files: [] } })).error, /некорректный раздел claudeMd/);

  const goodProject = {
    projectMcpServers: [{ projectPath: 'C:\\proj', source: 'claude-json', servers: { pm: { command: 'node' } } }],
  };
  assert.equal(validateManifest(baseObj(goodProject)).ok, true);
  const posixProject = validateManifest(baseObj({ projectMcpServers: [{ projectPath: '/home/u/proj', servers: {} }] }));
  if (process.platform === 'win32') {
    assert.equal(posixProject.ok, false);
    assert.match(posixProject.error, /Некорректный путь проекта/);
  } else {
    assert.equal(posixProject.ok, true);
  }
  assert.match(validateManifest(baseObj({ projectMcpServers: [{ projectPath: 'relative/proj', servers: {} }] })).error, /Некорректный путь проекта/);
  assert.match(validateManifest(baseObj({ projectMcpServers: [{ projectPath: 'C:\\proj', source: 'evil', servers: {} }] })).error, /Некорректный источник проектного MCP/);
  assert.match(validateManifest(baseObj({ projectMcpServers: [{ projectPath: 'C:\\proj', servers: { 'bad name': {} } }] })).error, /Некорректный MCP-сервер/);
  assert.match(validateManifest(baseObj({ projectMcpServers: [{ projectPath: 'C:\\proj', servers: { ok: 'str' } }] })).error, /Некорректный MCP-сервер/);
  assert.match(
    validateManifest(baseObj({ projectMcpServers: [goodProject.projectMcpServers[0], goodProject.projectMcpServers[0]] })).error,
    /Повторяющийся проектный MCP/
  );
});

// ---------- Сканер v2 ----------

test('scanClaude собирает агентов, команды, стили, CLAUDE.md и проектные MCP', (t) => {
  const root = tmpRoot(t, 'cb-scan-v2-');
  const claudeDir = path.join(root, '.claude');
  const claudeJsonPath = path.join(root, '.claude.json');
  const proj = path.join(root, 'proj');

  write(path.join(claudeDir, 'agents', 'reviewer.md'), '# reviewer');
  write(path.join(claudeDir, 'agents', 'bad name.md'), 'x');
  write(path.join(claudeDir, 'agents', 'notes.txt'), 'ignored');
  write(path.join(claudeDir, 'commands', 'deploy.md'), '# deploy');
  write(path.join(claudeDir, 'commands', 'git', 'commit.md'), '# commit');
  write(path.join(claudeDir, 'commands', 'CON.md'), 'x');
  write(path.join(claudeDir, 'output-styles', 'concise.md'), '# concise');
  write(path.join(claudeDir, 'CLAUDE.md'), '# global rules');
  write(path.join(proj, '.mcp.json'), JSON.stringify({ mcpServers: { pj: { command: 'node', args: ['pj.js'] } } }));
  write(
    claudeJsonPath,
    JSON.stringify({
      mcpServers: { global1: { command: 'g' } },
      projects: { [proj]: { mcpServers: { pm: { command: 'node', args: ['pm.js'] } } } },
    })
  );

  const inv = scanClaude(claudeDir, { claudeJsonPath });
  assert.deepEqual(inv.agents, [{ name: 'reviewer', files: [{ path: 'reviewer.md', encoding: 'base64', data: b64('# reviewer') }] }]);
  assert.deepEqual(inv.commands.map((c) => c.name), ['deploy', 'git/commit']);
  assert.deepEqual(inv.commands[1].files, [{ path: 'git/commit.md', encoding: 'base64', data: b64('# commit') }]);
  assert.deepEqual(inv.outputStyles.map((o) => o.name), ['concise']);
  assert.deepEqual(inv.claudeMd, {
    personal: true,
    files: [{ path: 'CLAUDE.md', encoding: 'base64', data: b64('# global rules') }],
  });
  assert.deepEqual(inv.mcpServers, { global1: { command: 'g' } });
  assert.deepEqual(inv.projectMcpServers, [
    { projectPath: proj, source: 'claude-json', servers: { pm: { command: 'node', args: ['pm.js'] } } },
    { projectPath: proj, source: 'mcp-json', servers: { pj: { command: 'node', args: ['pj.js'] } } },
  ]);
  assert.ok(inv.warnings.includes('Агент bad name: пропущено некорректное имя'));
  assert.ok(inv.warnings.includes('Команда CON.md: пропущено некорректное имя'));

  const manifest = createManifest(inv, FULL_SELECTION, {
    appVersion: '1.2.0',
    hostname: 'H',
    platform: 'win32',
    claudeVersion: null,
    now: new Date('2026-12-18T10:00:00.000Z'),
  });
  const parsed = parseManifest(serializeManifest(manifest));
  assert.equal(parsed.ok, true, parsed.error);
  assert.equal(parsed.integrity.valid, true);
});

test('scanClaude пропускает симлинки в новых разделах и не падает без каталогов', (t) => {
  const root = tmpRoot(t, 'cb-scan-v2-link-');
  const claudeDir = path.join(root, '.claude');
  const real = path.join(root, 'real.md');
  write(real, '# real');
  fs.mkdirSync(path.join(claudeDir, 'agents'), { recursive: true });
  fs.mkdirSync(path.join(claudeDir, 'commands'), { recursive: true });
  let linked = true;
  try {
    fs.symlinkSync(real, path.join(claudeDir, 'agents', 'link.md'), 'file');
    fs.symlinkSync(real, path.join(claudeDir, 'commands', 'link.md'), 'file');
    fs.symlinkSync(real, path.join(claudeDir, 'CLAUDE.md'), 'file');
  } catch {
    linked = false;
  }
  if (!linked) {
    t.skip('нет прав на создание симлинков');
    return;
  }
  const inv = scanClaude(claudeDir, { claudeJsonPath: path.join(root, '.claude.json') });
  assert.deepEqual(inv.agents, []);
  assert.deepEqual(inv.commands, []);
  assert.equal(inv.claudeMd, null);
  assert.ok(inv.warnings.includes('Агент link.md: пропущен симлинк link.md'));
  assert.ok(inv.warnings.includes('Команда link.md: пропущен симлинк'));
  assert.ok(inv.warnings.includes('CLAUDE.md: пропущен симлинк'));
});

test('scanClaude не падает без каталогов и файлов настроек', (t) => {
  const root = tmpRoot(t, 'cb-scan-missing-');
  const empty = scanClaude(path.join(root, 'no-such-dir'), { claudeJsonPath: path.join(root, 'none.json') });
  assert.deepEqual(empty.skills, []);
  assert.deepEqual(empty.plugins, []);
  assert.deepEqual(empty.marketplaces, []);
  assert.deepEqual(empty.mcpServers, {});
  assert.deepEqual(empty.agents, []);
  assert.deepEqual(empty.commands, []);
  assert.deepEqual(empty.outputStyles, []);
  assert.equal(empty.claudeMd, null);
  assert.deepEqual(empty.projectMcpServers, []);
});

// ---------- Восстановление v2: план ----------

test('planRestore v2: новые файловые разделы и CLAUDE.md планируются как запись', (t) => {
  const root = tmpRoot(t, 'cb-plan-v2-');
  const claudeDir = path.join(root, '.claude');
  const proj = path.join(root, 'proj');
  fs.mkdirSync(claudeDir, { recursive: true });
  fs.mkdirSync(proj, { recursive: true });
  const manifest = makeManifest(proj);
  const plan = planRestore(manifest, { cli: CLI_OK, inventory: emptyInventory(), claudeDir, claudeJsonPath: path.join(root, '.claude.json') }, {});
  assert.equal(plan.ok, true);
  const byKey = Object.fromEntries(plan.steps.map((s) => [s.key, s]));
  assert.equal(byKey['agents:reviewer'].action, 'write');
  assert.deepEqual(byKey['agents:reviewer'].files, [{ path: 'reviewer.md', dest: 'agents/reviewer.md', encoding: 'base64', data: b64('# reviewer') }]);
  assert.equal(byKey['commands:git/commit'].action, 'write');
  assert.equal(byKey['commands:git/commit'].files[0].dest, 'commands/git/commit.md');
  assert.equal(byKey['commands:deploy'].files[0].dest, 'commands/deploy.md');
  assert.equal(byKey['output-styles:concise'].action, 'write');
  assert.equal(byKey['output-styles:concise'].files[0].dest, 'output-styles/concise.md');
  assert.equal(byKey['claudeMd'].action, 'write');
  assert.equal(byKey['claudeMd'].files[0].dest, 'CLAUDE.md');
  assert.equal(byKey['mcp:ctx'].op, 'mcp-add');
  assert.equal(plan.steps.some((s) => s.key.startsWith('project-mcp:')), false);

  // Существующие файлы без перезаписи — пропуск с признаком overwritable.
  write(path.join(claudeDir, 'agents', 'reviewer.md'), 'old');
  write(path.join(claudeDir, 'commands', 'git', 'commit.md'), 'old');
  write(path.join(claudeDir, 'output-styles', 'concise.md'), 'old');
  write(path.join(claudeDir, 'CLAUDE.md'), 'old');
  const plan2 = planRestore(manifest, { cli: CLI_OK, inventory: emptyInventory(), claudeDir, claudeJsonPath: path.join(root, '.claude.json') }, {});
  const by2 = Object.fromEntries(plan2.steps.map((s) => [s.key, s]));
  for (const [key, reason] of [
    ['agents:reviewer', 'агент уже есть'],
    ['commands:git/commit', 'команда уже есть'],
    ['output-styles:concise', 'стиль вывода уже есть'],
    ['claudeMd', 'CLAUDE.md уже есть'],
  ]) {
    assert.equal(by2[key].action, 'skip', key);
    assert.equal(by2[key].exists, true, key);
    assert.equal(by2[key].overwritable, true, key);
    assert.equal(by2[key].reason, reason, key);
  }

  const plan3 = planRestore(
    manifest,
    { cli: CLI_OK, inventory: emptyInventory(), claudeDir, claudeJsonPath: path.join(root, '.claude.json') },
    { overwriteKeys: ['agents:reviewer', 'claudeMd'] }
  );
  const by3 = Object.fromEntries(plan3.steps.map((s) => [s.key, s]));
  assert.equal(by3['agents:reviewer'].action, 'write');
  assert.equal(by3['agents:reviewer'].overwrite, true);
  assert.equal(by3['claudeMd'].action, 'write');
  assert.equal(by3['claudeMd'].overwrite, true);
  assert.equal(by3['commands:git/commit'].action, 'skip');
});

test('planRestore v2: проектные MCP — установка, пропуск отсутствующего проекта, конфликт', (t) => {
  const root = tmpRoot(t, 'cb-plan-proj-');
  const claudeDir = path.join(root, '.claude');
  const proj = path.join(root, 'proj');
  const missing = path.join(root, 'missing');
  fs.mkdirSync(claudeDir, { recursive: true });
  fs.mkdirSync(proj, { recursive: true });
  const inv = makeInventory(proj);
  inv.projectMcpServers.push({ projectPath: missing, source: 'claude-json', servers: { mm: { command: 'x' } } });
  const manifest = createManifest(inv, { ...FULL_SELECTION, projectMcpPaths: [proj, missing] }, {
    appVersion: '1.2.0', hostname: 'H', platform: 'win32', claudeVersion: null,
    now: new Date('2026-12-18T10:00:00.000Z'),
  });
  assert.equal(manifest.projectMcpServers.length, 3);
  const target = { cli: CLI_OK, inventory: emptyInventory(), claudeDir, claudeJsonPath: path.join(root, '.claude.json') };

  const plan = planRestore(manifest, target, { restoreProjectMcp: true });
  const byKey = Object.fromEntries(plan.steps.map((s) => [s.key, s]));
  const localKey = 'project-mcp:claude-json:' + proj + ':pm';
  const projectKey = 'project-mcp:mcp-json:' + proj + ':pj';
  assert.equal(byKey[localKey].action, 'run');
  assert.equal(byKey[localKey].op, 'mcp-add-project');
  assert.deepEqual(byKey[localKey].args, ['mcp', 'add-json', 'pm', '-', '--scope', 'local']);
  assert.equal(byKey[localKey].cwd, proj);
  assert.equal(byKey[localKey].stdin, JSON.stringify({ command: 'node', args: ['pm.js'] }));
  assert.deepEqual(byKey[localKey].logArgs, ['mcp', 'add-json', 'pm', '<...>', '--scope', 'local']);
  assert.deepEqual(byKey[projectKey].args, ['mcp', 'add-json', 'pj', '-', '--scope', 'project']);
  const missingKey = 'project-mcp:claude-json:' + missing + ':mm';
  assert.equal(byKey[missingKey].action, 'skip');
  assert.equal(byKey[missingKey].projectMissing, true);
  assert.equal(byKey[missingKey].reason, 'папка проекта не найдена');

  // Конфликт с другим определением в ~/.claude.json
  const claudeJsonPath = path.join(root, '.claude.json');
  write(claudeJsonPath, JSON.stringify({ projects: { [proj]: { mcpServers: { pm: { command: 'other' } } } } }));
  const plan2 = planRestore(manifest, { ...target, claudeJsonPath }, { restoreProjectMcp: true });
  const c = plan2.steps.find((s) => s.key === localKey);
  assert.equal(c.action, 'fail');
  assert.equal(c.exists, true);
  assert.match(c.reason, /другим определением/);

  // Совпадение — пропуск
  write(claudeJsonPath, JSON.stringify({ projects: { [proj]: { mcpServers: { pm: { command: 'node', args: ['pm.js'] } } } } }));
  const plan3 = planRestore(manifest, { ...target, claudeJsonPath }, { restoreProjectMcp: true });
  const s3 = plan3.steps.find((s) => s.key === localKey);
  assert.equal(s3.action, 'skip');
  assert.equal(s3.exists, true);
  assert.equal(s3.reason, 'проектный MCP-сервер уже настроен');
});

test('planRestore: конфликт MCP и явная замена через remove + add-json', () => {
  const inv = {
    agents: [], commands: [], outputStyles: [], claudeMd: null, projectMcpServers: [],
    marketplaces: [], plugins: [], skills: [],
    mcpServers: { ctx: { type: 'http', url: 'https://other.example/mcp' } },
  };
  const manifest = makeManifest('C:\\proj');
  const target = { cli: CLI_OK, inventory: inv, claudeDir: null, claudeJsonPath: null };
  const plan = planRestore(manifest, target, {});
  const conflict = plan.steps.find((s) => s.key === 'mcp:ctx');
  assert.equal(conflict.action, 'fail');
  assert.equal(conflict.replaceable, true);
  assert.equal(conflict.name, 'ctx');
  assert.match(conflict.reason, /другим определением/);

  const plan2 = planRestore(manifest, target, { replaceMcpKeys: ['mcp:ctx'] });
  const replace = plan2.steps.find((s) => s.key === 'mcp:ctx');
  assert.equal(replace.action, 'run');
  assert.equal(replace.op, 'mcp-replace');
  assert.equal(replace.replaces, true);
  assert.deepEqual(replace.args, ['mcp', 'remove', 'ctx', '--scope', 'user']);
  assert.deepEqual(replace.then.args, ['mcp', 'add-json', 'ctx', '-', '--scope', 'user']);
  assert.equal(replace.then.stdin, JSON.stringify({ type: 'http', url: 'https://ctx.example/mcp' }));
  assert.deepEqual(replace.logArgs, ['mcp', 'remove', 'ctx', '--scope', 'user']);
  assert.deepEqual(replace.then.logArgs, ['mcp', 'add-json', 'ctx', '<...>', '--scope', 'user']);
  assert.equal(JSON.stringify(replace.logArgs).includes('https://'), false);
  assert.equal(JSON.stringify(replace.then.logArgs).includes('https://'), false);

  const same = { ...inv, mcpServers: { ctx: { type: 'http', url: 'https://ctx.example/mcp' } } };
  const plan3 = planRestore(manifest, { ...target, inventory: same }, {});
  const skip = plan3.steps.find((s) => s.key === 'mcp:ctx');
  assert.equal(skip.action, 'skip');
  assert.equal(skip.exists, true);
  assert.equal(skip.reason, 'MCP-сервер уже настроен');
});

// ---------- Восстановление v2: выполнение ----------

test('executePlan v2 записывает агентов, команды, стили, CLAUDE.md и проверяет их', async (t) => {
  const root = tmpRoot(t, 'cb-exec-v2-');
  const claudeDir = path.join(root, '.claude');
  const claudeJsonPath = path.join(root, '.claude.json');
  fs.mkdirSync(claudeDir, { recursive: true });
  const manifest = makeManifest(path.join(root, 'proj'));
  const plan = planRestore(manifest, { cli: CLI_OK, inventory: emptyInventory(), claudeDir, claudeJsonPath }, {});
  const calls = [];
  const runClaude = async (args, opts = {}) => {
    calls.push({ args, opts });
    if (args[0] === 'mcp' && args[1] === 'add-json') {
      let j = {};
      try { j = JSON.parse(fs.readFileSync(claudeJsonPath, 'utf8')); } catch {}
      j.mcpServers = j.mcpServers || {};
      j.mcpServers[args[2]] = JSON.parse(opts.stdin);
      write(claudeJsonPath, JSON.stringify(j));
    }
    return { code: 0, stdout: '', stderr: '' };
  };
  const report = await executePlan(plan, manifest, { runClaude, claudeDir, claudeJsonPath, restoreProjectMcp: false });
  assert.equal(report.ok, true, JSON.stringify(report.items));
  assert.equal(report.cancelled, false);
  assert.equal(report.summary.failed, 0);
  assert.equal(fs.readFileSync(path.join(claudeDir, 'agents', 'reviewer.md'), 'utf8'), '# reviewer');
  assert.equal(fs.readFileSync(path.join(claudeDir, 'commands', 'git', 'commit.md'), 'utf8'), '# commit');
  assert.equal(fs.readFileSync(path.join(claudeDir, 'commands', 'deploy.md'), 'utf8'), '# deploy');
  assert.equal(fs.readFileSync(path.join(claudeDir, 'output-styles', 'concise.md'), 'utf8'), '# concise');
  assert.equal(fs.readFileSync(path.join(claudeDir, 'CLAUDE.md'), 'utf8'), '# global rules');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].args[0], 'mcp');
  const vlabels = Object.fromEntries(report.verification.map((v) => [v.label, v.ok]));
  assert.equal(vlabels['Проверка: Агент reviewer'], true);
  assert.equal(vlabels['Проверка: Команда git/commit'], true);
  assert.equal(vlabels['Проверка: Команда deploy'], true);
  assert.equal(vlabels['Проверка: Стиль вывода concise'], true);
  assert.equal(vlabels['Проверка CLAUDE.md'], true);
  assert.equal(vlabels['Проверка MCP ctx'], true);
  assert.ok(report.verification.every((v) => v.ok));
});

test('executePlan: замена MCP выполняет remove, затем add-json и не светит URL в логе', async (t) => {
  const root = tmpRoot(t, 'cb-exec-replace-');
  const claudeDir = path.join(root, '.claude');
  const claudeJsonPath = path.join(root, '.claude.json');
  fs.mkdirSync(claudeDir, { recursive: true });
  const inv = {
    agents: [], commands: [], outputStyles: [], claudeMd: null, projectMcpServers: [],
    marketplaces: [], plugins: [], skills: [],
    mcpServers: { ctx: { type: 'http', url: 'https://other.example/mcp' } },
  };
  const manifest = makeManifest('C:\\proj');
  const plan = planRestore(manifest, { cli: CLI_OK, inventory: inv, claudeDir, claudeJsonPath }, { replaceMcpKeys: ['mcp:ctx'] });
  const calls = [];
  const events = [];
  const runClaude = async (args, opts = {}) => {
    calls.push({ args: [...args], opts });
    if (args[0] === 'mcp' && args[1] === 'remove') return { code: 0, stdout: 'removed', stderr: '' };
    if (args[0] === 'mcp' && args[1] === 'add-json') {
      let j = {};
      try { j = JSON.parse(fs.readFileSync(claudeJsonPath, 'utf8')); } catch {}
      j.mcpServers = j.mcpServers || {};
      j.mcpServers[args[2]] = JSON.parse(opts.stdin);
      write(claudeJsonPath, JSON.stringify(j));
      return { code: 0, stdout: 'ok', stderr: '' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };
  const report = await executePlan(plan, manifest, {
    runClaude, claudeDir, claudeJsonPath, restoreProjectMcp: false, onEvent: (e) => events.push(e),
  });
  assert.equal(report.ok, true, JSON.stringify(report.items));
  assert.deepEqual(calls[0].args, ['mcp', 'remove', 'ctx', '--scope', 'user']);
  assert.deepEqual(calls[1].args, ['mcp', 'add-json', 'ctx', '-', '--scope', 'user']);
  assert.equal(calls[1].opts.stdin, JSON.stringify({ type: 'http', url: 'https://ctx.example/mcp' }));
  const logs = events.filter((e) => e.type === 'log').map((e) => e.text);
  assert.deepEqual(logs, ['claude mcp remove ctx --scope user', 'claude mcp add-json ctx <...> --scope user']);
  assert.equal(JSON.stringify(events).includes('ctx.example'), false);
  const mcpItem = report.items.find((i) => i.key === 'mcp:ctx');
  assert.equal(mcpItem.status, 'ok');
});

test('executePlan: benign-ответы remove и add-json считаются успешным ходом', async (t) => {
  const root = tmpRoot(t, 'cb-exec-benign-');
  const claudeDir = path.join(root, '.claude');
  const claudeJsonPath = path.join(root, '.claude.json');
  fs.mkdirSync(claudeDir, { recursive: true });
  const inv = {
    agents: [], commands: [], outputStyles: [], claudeMd: null, projectMcpServers: [],
    marketplaces: [], plugins: [], skills: [],
    mcpServers: { ctx: { type: 'http', url: 'https://other.example/mcp' } },
  };
  const manifest = makeManifest('C:\\proj');
  const plan = planRestore(manifest, { cli: CLI_OK, inventory: inv, claudeDir, claudeJsonPath }, { replaceMcpKeys: ['mcp:ctx'] });
  const calls = [];
  // remove сообщает «не найден», add-json — «уже существует», но определение в файле уже нужное.
  const runClaude = async (args, opts = {}) => {
    calls.push(args);
    if (args[1] === 'remove') return { code: 1, stdout: '', stderr: 'No MCP server found with name: ctx' };
    write(claudeJsonPath, JSON.stringify({ mcpServers: { ctx: JSON.parse(opts.stdin) } }));
    return { code: 1, stdout: 'MCP server ctx already exists in user scope', stderr: '' };
  };
  const report = await executePlan(plan, manifest, { runClaude, claudeDir, claudeJsonPath, restoreProjectMcp: false });
  assert.equal(calls.length, 2);
  const mcpItem = report.items.find((i) => i.key === 'mcp:ctx');
  assert.equal(mcpItem.status, 'skipped');
  assert.equal(mcpItem.message, '');
  assert.equal(report.ok, true, JSON.stringify(report));
});

test('executePlan: проектный MCP ставится с cwd проекта и проверяется', async (t) => {
  const root = tmpRoot(t, 'cb-exec-proj-');
  const claudeDir = path.join(root, '.claude');
  const claudeJsonPath = path.join(root, '.claude.json');
  const proj = path.join(root, 'proj');
  fs.mkdirSync(claudeDir, { recursive: true });
  fs.mkdirSync(proj, { recursive: true });
  const manifest = makeManifest(proj, { ...FULL_SELECTION, projectMcpPaths: [proj] });
  const plan = planRestore(manifest, { cli: CLI_OK, inventory: emptyInventory(), claudeDir, claudeJsonPath }, { restoreProjectMcp: true });
  const calls = [];
  const runClaude = async (args, opts = {}) => {
    calls.push({ args, opts });
    if (args[0] === 'mcp' && args[1] === 'add-json') {
      let j = {};
      try { j = JSON.parse(fs.readFileSync(claudeJsonPath, 'utf8')); } catch {}
      if (opts.cwd) {
        j.projects = j.projects || {};
        j.projects[opts.cwd] = j.projects[opts.cwd] || {};
        j.projects[opts.cwd].mcpServers = j.projects[opts.cwd].mcpServers || {};
        j.projects[opts.cwd].mcpServers[args[2]] = JSON.parse(opts.stdin);
      } else {
        j.mcpServers = j.mcpServers || {};
        j.mcpServers[args[2]] = JSON.parse(opts.stdin);
      }
      write(claudeJsonPath, JSON.stringify(j));
    }
    return { code: 0, stdout: '', stderr: '' };
  };
  const report = await executePlan(plan, manifest, { runClaude, claudeDir, claudeJsonPath, restoreProjectMcp: true });
  const projectCalls = calls.filter((c) => c.opts.cwd === proj);
  assert.equal(projectCalls.length, 2);
  const pmCall = projectCalls.find((c) => c.args[2] === 'pm');
  const pjCall = projectCalls.find((c) => c.args[2] === 'pj');
  assert.deepEqual(pmCall.args, ['mcp', 'add-json', 'pm', '-', '--scope', 'local']);
  assert.deepEqual(pjCall.args, ['mcp', 'add-json', 'pj', '-', '--scope', 'project']);
  const labels = report.verification.map((v) => [v.label, v.ok]);
  assert.deepEqual(labels.find(([l]) => l === 'Проверка проектного MCP pm (' + proj + ')'), ['Проверка проектного MCP pm (' + proj + ')', true]);
  // mcp-json scope=project: .mcp.json в этом тесте нет, поэтому проверка честно не проходит.
  assert.deepEqual(labels.find(([l]) => l === 'Проверка проектного MCP pj (' + proj + ')'), ['Проверка проектного MCP pj (' + proj + ')', false]);
  assert.equal(report.ok, false);
});

test('executePlan: отмена между шагами помечает оставшиеся шаги и пропускает проверку', async (t) => {
  const root = tmpRoot(t, 'cb-exec-cancel-');
  const claudeDir = path.join(root, '.claude');
  const claudeJsonPath = path.join(root, '.claude.json');
  fs.mkdirSync(claudeDir, { recursive: true });
  const manifest = makeManifest(path.join(root, 'proj'));
  const plan = planRestore(
    manifest,
    { cli: CLI_OK, inventory: emptyInventory(), claudeDir, claudeJsonPath },
    {}
  );
  let completed = 0;
  const events = [];
  const report = await executePlan(plan, manifest, {
    runClaude: async () => ({ code: 0, stdout: '', stderr: '' }),
    claudeDir,
    claudeJsonPath,
    restoreProjectMcp: false,
    shouldCancel: () => completed >= 1,
    onEvent: (e) => {
      events.push(e);
      if (e.type === 'step-end' && e.status !== 'cancelled') completed += 1;
    },
  });
  assert.equal(report.cancelled, true);
  assert.equal(report.ok, false);
  assert.equal(report.items[0].status, 'ok');
  const rest = report.items.slice(1);
  assert.ok(rest.length > 0);
  assert.ok(rest.every((i) => i.status === 'cancelled' && i.message === 'отменено пользователем'));
  assert.equal(report.summary.cancelled, rest.length);
  assert.deepEqual(report.verification, []);
  const cancelEvent = events.find((e) => e.type === 'cancelled');
  assert.ok(cancelEvent);
  const verifyEvent = events.find((e) => e.type === 'verify');
  assert.deepEqual(verifyEvent, { type: 'verify', verification: [], cancelled: true });
});

test('writeRestoreFiles отклоняет выход за пределы ~/.claude и пустой список файлов', (t) => {
  const root = tmpRoot(t, 'cb-write-safe-');
  assert.throws(
    () => writeRestoreFiles(root, { files: [{ dest: '../evil.md', encoding: 'base64', data: 'eA==' }], overwrite: true }),
    /Недопустимый путь файла/
  );
  assert.throws(
    () => writeRestoreFiles(root, { files: [{ dest: 'sub/../../evil.md', encoding: 'base64', data: 'eA==' }], overwrite: true }),
    /Недопустимый путь файла/
  );
  assert.throws(
    () => writeRestoreFiles(root, { files: [{ dest: 'C:\\evil.md', encoding: 'base64', data: 'eA==' }], overwrite: true }),
    /Недопустимый путь файла/
  );
  assert.throws(() => writeRestoreFiles(root, { files: [], overwrite: true }), /Нет файлов для записи/);
  assert.throws(() => writeRestoreFiles(null, { files: [{ dest: 'a.md', encoding: 'base64', data: 'eA==' }] }), /Не задан каталог/);
  assert.equal(fs.existsSync(path.join(path.dirname(root), 'evil.md')), false);
});

// ---------- Сервис v2 ----------

test('previewRestore не раскрывает содержимое файлов, args и stdin', async (t) => {
  const root = tmpRoot(t, 'cb-preview-');
  const claudeDir = path.join(root, '.claude');
  const claudeJsonPath = path.join(root, '.claude.json');
  const proj = path.join(root, 'proj');
  fs.mkdirSync(claudeDir, { recursive: true });
  fs.mkdirSync(proj, { recursive: true });
  const manifest = makeManifest(proj);
  const service = createService({
    claudeDir, claudeJsonPath, appVersion: '1.2.0', hostname: 'T',
    detectCli: async () => CLI_OK,
    createRunner: () => async () => ({ code: 0, stdout: '', stderr: '' }),
  });
  const res = await service.previewRestore(manifest, { restoreProjectMcp: false });
  assert.equal(res.ok, true);
  assert.equal(Array.isArray(res.steps), true);
  const byKey = Object.fromEntries(res.steps.map((s) => [s.key, s]));
  assert.equal(byKey['skill:docx'].action, 'skill');
  assert.equal(byKey['skill:docx'].status, 'install');
  for (const [key, action, label] of [
    ['agents:reviewer', 'write', 'Агент reviewer'],
    ['commands:git/commit', 'write', 'Команда git/commit'],
    ['output-styles:concise', 'write', 'Стиль вывода concise'],
    ['claudeMd', 'write', 'CLAUDE.md'],
  ]) {
    assert.equal(byKey[key].action, action, key);
    assert.equal(byKey[key].label, label, key);
    assert.equal(byKey[key].status, 'install', key);
  }
  assert.equal(byKey['mcp:ctx'].action, 'run');
  assert.equal(byKey['mcp:ctx'].op, 'mcp-add');
  assert.equal(byKey['mcp:ctx'].status, 'install');
  assert.equal(byKey['mcp:ctx'].kind, 'mcp');
  const serialized = JSON.stringify(res.steps);
  const secrets = [
    b64('# docx'), b64('# reviewer'), b64('# commit'), b64('# concise'), b64('# global rules'),
    '# docx', '# reviewer', '# commit', '# concise', '# global rules',
    'ctx.example', 'https://ctx.example/mcp', 'pm.js', 'pj.js',
    'stdin', '"args"', '"files"', '"data"', '"command"', 'base64',
  ];
  for (const secret of secrets) {
    assert.equal(serialized.includes(secret), false, secret);
  }

  // Занятые скилл и файл помечаются как skip с exists/overwritable.
  write(path.join(claudeDir, 'skills', 'docx', 'SKILL.md'), '# old docx');
  write(path.join(claudeDir, 'agents', 'reviewer.md'), 'old');
  const res2 = await service.previewRestore(manifest, { restoreProjectMcp: false });
  const by2 = Object.fromEntries(res2.steps.map((s) => [s.key, s]));
  assert.equal(by2['skill:docx'].status, 'skip');
  assert.equal(by2['skill:docx'].exists, true);
  assert.equal(by2['skill:docx'].overwritable, true);
  assert.equal(by2['agents:reviewer'].status, 'skip');
  assert.equal(by2['agents:reviewer'].overwritable, true);

  const noCli = createService({
    claudeDir, claudeJsonPath, appVersion: '1.2.0', hostname: 'T',
    detectCli: async () => CLI_NONE,
    createRunner: () => async () => ({ code: 0, stdout: '', stderr: '' }),
  });
  const res3 = await noCli.previewRestore(manifest, {});
  assert.equal(res3.ok, false);
  assert.match(res3.error, /CLI не найден/);

  const bad = await service.previewRestore({ format: 'nope' }, {});
  assert.equal(bad.ok, false);
  assert.match(bad.error, /Это не файл бэкапа/);
});

test('service.restore: отмена и restoreProjectMcp пробрасываются в план и выполнение', async (t) => {
  const root = tmpRoot(t, 'cb-svc-v2-');
  const claudeDir = path.join(root, '.claude');
  const claudeJsonPath = path.join(root, '.claude.json');
  const proj = path.join(root, 'proj');
  fs.mkdirSync(claudeDir, { recursive: true });
  fs.mkdirSync(proj, { recursive: true });
  const manifest = makeManifest(proj, { ...FULL_SELECTION, projectMcpPaths: [proj] });
  const calls = [];
  const runner = async (args, opts = {}) => {
    calls.push({ args, opts });
    if (args[0] === 'mcp' && args[1] === 'add-json') {
      let j = {};
      try { j = JSON.parse(fs.readFileSync(claudeJsonPath, 'utf8')); } catch {}
      if (opts.cwd) {
        j.projects = j.projects || {};
        j.projects[opts.cwd] = j.projects[opts.cwd] || {};
        j.projects[opts.cwd].mcpServers = j.projects[opts.cwd].mcpServers || {};
        j.projects[opts.cwd].mcpServers[args[2]] = JSON.parse(opts.stdin);
      } else {
        j.mcpServers = j.mcpServers || {};
        j.mcpServers[args[2]] = JSON.parse(opts.stdin);
      }
      write(claudeJsonPath, JSON.stringify(j));
    }
    return { code: 0, stdout: '', stderr: '' };
  };
  const service = createService({
    claudeDir, claudeJsonPath, appVersion: '1.2.0', hostname: 'T',
    detectCli: async () => CLI_OK,
    createRunner: () => runner,
  });

  // Без restoreProjectMcp проектные шаги не выполняются.
  const report1 = await service.restore(manifest, { restoreProjectMcp: false });
  assert.equal(report1.ok, true, JSON.stringify(report1.items));
  assert.equal(report1.items.some((i) => i.key.startsWith('project-mcp:')), false);
  assert.equal(calls.some((c) => c.opts.cwd === proj), false);

  // Отмена сразу: ни один шаг не выполняется.
  let cancelledReport = null;
  const events = [];
  cancelledReport = await service.restore(
    manifest,
    { restoreProjectMcp: false },
    (e) => events.push(e),
    { shouldCancel: () => true }
  );
  assert.equal(cancelledReport.cancelled, true);
  assert.equal(cancelledReport.ok, false);
  assert.ok(cancelledReport.items.every((i) => i.status === 'cancelled'));
  assert.ok(events.some((e) => e.type === 'cancelled'));

  // С restoreProjectMcp проектный MCP от claude-json ставится с cwd проекта.
  const callsBefore = calls.length;
  const report2 = await service.restore(manifest, { restoreProjectMcp: true });
  const newCalls = calls.slice(callsBefore);
  const projCall = newCalls.find((c) => c.opts.cwd === proj);
  assert.ok(projCall, 'ожидался вызов CLI с cwd проекта');
  assert.deepEqual(projCall.args, ['mcp', 'add-json', 'pm', '-', '--scope', 'local']);
  const projItem = report2.items.find((i) => i.key.startsWith('project-mcp:claude-json:'));
  assert.equal(projItem.status, 'ok');
});
