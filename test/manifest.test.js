'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const m = require('../src/main/manifest');

const b64 = (s) => Buffer.from(s).toString('base64');

function sampleInventory() {
  return {
    skills: [{ name: 'docx', files: [{ path: 'SKILL.md', encoding: 'base64', data: b64('# docx') }] }],
    plugins: [
      { id: 'superpowers@anthropic-plugin-directory', name: 'superpowers', marketplace: 'anthropic-plugin-directory', version: '7.1.0', scope: 'user', projectPath: null, enabled: true },
      { id: 'agent-skills@addy-agent-skills', name: 'agent-skills', marketplace: 'addy-agent-skills', version: '0.6.19', scope: 'user', projectPath: null, enabled: true },
      { id: 'excel-analyst-pro@claude-code-plugins-plus', name: 'excel-analyst-pro', marketplace: 'claude-code-plugins-plus', version: '1.23.0', scope: 'user', projectPath: null, enabled: true },
    ],
    marketplaces: [
      { name: 'addy-agent-skills', source: { source: 'github', repo: 'addyosmani/agent-skills' } },
      { name: 'claude-code-plugins-plus', source: { source: 'github', repo: 'jeremylongshore/tons-of-skills-marketplace' } },
      { name: 'unused-marketplace', source: { source: 'github', repo: 'x/y' } },
    ],
    mcpServers: { context7: { type: 'http', url: 'https://mcp.context7.com/mcp' } },
    warnings: [],
  };
}
const META = {
  hostname: 'PC', platform: 'win32', claudeVersion: '2.1.351', appVersion: '1.0.0',
  now: new Date('2026-12-17T10:00:00.000Z'),
};
const ALL = {
  skillNames: ['docx'],
  pluginIds: ['superpowers@anthropic-plugin-directory', 'agent-skills@addy-agent-skills', 'excel-analyst-pro@claude-code-plugins-plus'],
  mcpNames: ['context7'],
};

function validManifest() {
  return m.createManifest(sampleInventory(), ALL, META);
}
function withSkillFile(file) {
  const mm = validManifest();
  mm.skills[0].files = [file];
  return mm;
}

test('createManifest выбирает отмеченное и только нужные маркетплейсы', () => {
  const selection = {
    skillNames: ['docx'],
    pluginIds: ['superpowers@anthropic-plugin-directory', 'agent-skills@addy-agent-skills'],
    mcpNames: [],
  };
  const mm = m.createManifest(sampleInventory(), selection, META);
  assert.equal(mm.format, 'claude-backup');
  assert.equal(mm.formatVersion, 2);
  assert.equal(mm.createdAt, '2026-12-17T10:00:00.000Z');
  assert.deepEqual(mm.app, { name: 'Claude Backup', version: '1.0.0' });
  assert.deepEqual(mm.source, { hostname: 'PC', platform: 'win32', claudeVersion: '2.1.351' });
  assert.deepEqual(mm.plugins.map((p) => p.id), ['superpowers@anthropic-plugin-directory', 'agent-skills@addy-agent-skills']);
  assert.equal(mm.skills.length, 1);
  assert.deepEqual(mm.marketplaces, [{ name: 'addy-agent-skills', source: { source: 'github', repo: 'addyosmani/agent-skills' } }]);
  assert.deepEqual(mm.mcpServers, {});
});

test('serialize -> parse замыкается без потерь', () => {
  const mm = validManifest();
  const res = m.parseManifest(m.serializeManifest(mm));
  assert.equal(res.ok, true);
  assert.deepEqual(res.manifest, mm);
});

test('parseManifest отклоняет не-JSON, чужой формат и чужую версию', () => {
  const badJson = m.parseManifest('{oops');
  assert.equal(badJson.ok, false);
  assert.match(badJson.error, /Не удалось прочитать файл/);
  const wrongFormat = m.parseManifest(JSON.stringify({ format: 'other' }));
  assert.match(wrongFormat.error, /не файл бэкапа/i);
  const wrongVersion = m.parseManifest(JSON.stringify({ format: 'claude-backup', formatVersion: 3 }));
  assert.match(wrongVersion.error, /версия формата/i);
});

test('validateManifest: path traversal и абсолютные пути отклоняются', () => {
  for (const bad of ['../evil.txt', 'a/../../b', '/abs.txt', 'C:/x.txt', 'c:x', 'a\\..\\b', 'a//b', './a']) {
    const res = m.validateManifest(withSkillFile({ path: bad, encoding: 'base64', data: b64('x') }));
    assert.equal(res.ok, false, `должен отклонить ${bad}`);
    assert.match(res.error, /Недопустимый путь/);
  }
  assert.equal(m.safeRelativePath('scripts/run.py'), 'scripts/run.py');
  assert.equal(m.safeRelativePath('a\\b.txt'), 'a/b.txt');
  assert.equal(m.safeRelativePath('../x'), null);
  assert.equal(m.safeRelativePath('/x'), null);
  assert.equal(m.safeRelativePath('C:x'), null);
});

test('validateManifest: зарезервированные имена Windows и хвостовые точки/пробелы отклоняются', () => {
  for (const bad of ['CON', 'con.txt', 'dir/aux', 'nul.md', 'COM1', 'LPT9.log', 'a./b', 'a /b', 'x. ']) {
    assert.equal(m.safeRelativePath(bad), null, `должен отклонить ${bad}`);
    const res = m.validateManifest(withSkillFile({ path: bad, encoding: 'base64', data: b64('x') }));
    assert.equal(res.ok, false, bad);
    assert.match(res.error, /Недопустимый путь/);
  }
  for (const good of ['console.md', 'aux-info.md', 'com10.txt', 'lpt0.log', 'nullable.md', 'notes.v1.md']) {
    assert.equal(m.safeRelativePath(good), good);
  }
});

test('parseManifest отклоняет слишком большой текст бэкапа', () => {
  assert.equal(m.MAX_BACKUP_BYTES, 96 * 1024 * 1024);
  const text = JSON.stringify(validManifest());
  const res = m.parseManifest(text, { maxBytes: 10 });
  assert.equal(res.ok, false);
  assert.match(res.error, /слишком больш/i);
  const notString = m.parseManifest(null);
  assert.equal(notString.ok, false);
  assert.equal(m.parseManifest(text, { maxBytes: Buffer.byteLength(text) }).ok, true);
});

test('validateManifest: битый base64 и превышение лимита размера отклоняются', () => {
  const badData = m.validateManifest(withSkillFile({ path: 'SKILL.md', encoding: 'base64', data: '!!!' }));
  assert.equal(badData.ok, false);
  assert.match(badData.error, /Некорректные данные/);
  const over = m.validateManifest(withSkillFile({ path: 'SKILL.md', encoding: 'base64', data: b64('0123456789abcdefghij') }), { maxSkillsBytes: 10 });
  assert.equal(over.ok, false);
  assert.match(over.error, /больше допустимого/);
});

test('validateManifest: плохие id, источники, дубликаты', () => {
  const badId = validManifest();
  badId.plugins[0].id = 'bad id!@m';
  assert.match(m.validateManifest(badId).error, /идентификатор плагина/i);
  const badRepo = validManifest();
  badRepo.marketplaces[0].source = { source: 'github', repo: 'not-a-repo' };
  assert.match(m.validateManifest(badRepo).error, /маркетплейс/i);
  const badUrl = validManifest();
  badUrl.marketplaces.push({ name: 'm', source: { source: 'url', url: '--evil' } });
  assert.match(m.validateManifest(badUrl).error, /источник маркетплейса/i);
  const okUrl = validManifest();
  okUrl.marketplaces.push({ name: 'm', source: { source: 'url', url: 'https://example.com/m.json' } });
  assert.equal(m.validateManifest(okUrl).ok, true);
  const dupPlugin = validManifest();
  dupPlugin.plugins.push({ ...dupPlugin.plugins[0] });
  assert.equal(m.validateManifest(dupPlugin).ok, false);
  const dupSkill = validManifest();
  dupSkill.skills.push({ ...dupSkill.skills[0] });
  assert.equal(m.validateManifest(dupSkill).ok, false);
});

test('validateManifest принимает манифест из createManifest', () => {
  assert.deepEqual(m.validateManifest(validManifest()), { ok: true });
  assert.equal(m.FORMAT_NAME, 'claude-backup');
  assert.equal(m.FORMAT_VERSION, 2);
  assert.equal(m.MAX_SKILLS_BYTES, 50 * 1024 * 1024);
});

test('validateManifest отклоняет источник маркетплейса с метасимволами cmd.exe', () => {
  const payloads = [
    '%CMDCMDLINE%&calc',
    '%PATH%',
    'https://example.com/a&calc',
    'https://example.com/a|b',
    'https://example.com/a(b)',
    'https://example.com/a%20b',
  ];
  for (const url of payloads) {
    const bad = validManifest();
    bad.marketplaces.push({ name: 'm', source: { source: 'url', url } });
    const res = m.validateManifest(bad);
    assert.equal(res.ok, false, url);
    assert.match(res.error, /источник маркетплейса/i);
  }
  const badPath = validManifest();
  badPath.marketplaces.push({ name: 'm', source: { source: 'local', path: 'C:\\%APPDATA%\\mk' } });
  assert.match(m.validateManifest(badPath).error, /источник маркетплейса/i);
});

test('validateManifest: лимиты имён, путей и общее число записей', () => {
  assert.equal(m.MAX_NAME_LENGTH, 200);
  assert.equal(m.MAX_COMMAND_NAME_LENGTH, 512);
  assert.equal(m.MAX_SEGMENT_LENGTH, 255);
  assert.equal(m.MAX_REL_PATH_LENGTH, 1024);
  assert.equal(m.MAX_FILES_PER_SKILL, 500);
  assert.equal(m.MAX_MCP_SERVERS, 1000);
  assert.equal(m.MAX_JSON_DEPTH, 64);

  const longName = 'a'.repeat(201);
  const badSkill = validManifest();
  badSkill.skills[0].name = longName;
  assert.equal(m.validateManifest(badSkill).ok, false);
  assert.equal(m.isValidItemName(longName), false);
  assert.equal(m.isValidItemName('a'.repeat(200)), true);

  const longCmd = validManifest();
  longCmd.commands = [{ name: 'a'.repeat(513), files: [{ path: 'a'.repeat(513) + '.md', encoding: 'base64', data: b64('x') }] }];
  assert.match(m.validateManifest(longCmd).error, /Некорректное имя команды/);
  assert.equal(m.isValidCommandName('a'.repeat(513)), false);
  assert.equal(m.isValidCommandName('a'.repeat(252)), true);
  assert.equal(m.isValidCommandName('a'.repeat(253)), false);
  assert.equal(m.isValidCommandName('a'.repeat(250) + '/' + 'b'.repeat(250)), true);

  const longSeg = validManifest();
  longSeg.skills[0].files.push({ path: 'a'.repeat(256) + '.txt', encoding: 'base64', data: b64('x') });
  assert.equal(m.validateManifest(longSeg).ok, false);
  assert.equal(m.safeRelativePath('a'.repeat(1025)), null);

  const tooManySkills = validManifest();
  tooManySkills.skills = Array.from({ length: 2001 }, (_, i) => ({
    name: 'skill-' + i,
    files: [{ path: 'SKILL.md', encoding: 'base64', data: b64('x') }],
  }));
  assert.match(m.validateManifest(tooManySkills).error, /слишком много записей/);

  const tooManyMcp = validManifest();
  for (let i = 0; i < 1001; i += 1) tooManyMcp.mcpServers['s' + i] = { command: 'x' };
  assert.match(m.validateManifest(tooManyMcp).error, /слишком много серверов/);

  const bigMcp = validManifest();
  bigMcp.mcpServers.context7 = { command: 'x', args: ['a'.repeat(m.MAX_MCP_SERVER_BYTES + 1)] };
  assert.match(m.validateManifest(bigMcp).error, /MCP-сервер/);
});

test('validateManifest: неизвестные разделы и опасные ключи отклоняются', () => {
  const unknown = validManifest();
  unknown.extra = { a: 1 };
  assert.match(m.validateManifest(unknown).error, /неизвестный раздел/);
  for (const key of ['__proto__', 'constructor', 'prototype']) {
    const parsed = JSON.parse(JSON.stringify(validManifest()));
    const def = {};
    Object.defineProperty(def, key, { value: { polluted: true }, enumerable: true, configurable: true, writable: true });
    parsed.mcpServers.context7 = def;
    assert.equal(m.isValidMcpServerDef(def), false, key);
    assert.equal(m.validateManifest(parsed).ok, false, key);
  }
  assert.equal(m.isValidMcpServerDef({ command: 'npx', args: ['-y', 'pkg'] }), true);
});

test('validateManifest: вложенный JSON ограничен по глубине и не содержит NaN/функций', () => {
  let deep = { command: 'x' };
  let cursor = deep;
  for (let i = 0; i < 70; i += 1) {
    cursor.args = [{}];
    cursor = cursor.args[0];
  }
  assert.deepEqual(m.inspectJsonTree(deep), { ok: false, reason: 'depth' });
  assert.equal(m.isValidMcpServerDef(deep), false);
  assert.equal(m.inspectJsonTree({ a: [1, { b: 2 }] }).ok, true);
  assert.equal(m.inspectJsonTree({ a: NaN }).ok, false);
  assert.equal(m.inspectJsonTree({ a: () => 1 }).ok, false);
  assert.equal(m.inspectJsonTree({ a: 1n }).ok, false);
  assert.equal(m.inspectJsonTree({ a: 1 }, { maxNodes: 1 }).ok, false);
  const deepButValid = (() => {
    const root = {};
    let c = root;
    for (let i = 0; i < 60; i += 1) { c.a = {}; c = c.a; }
    return root;
  })();
  assert.equal(m.inspectJsonTree(deepButValid).ok, true);
});

test('validateManifest: дубликаты имён и путей без учёта регистра', () => {
  const dupSkillCase = validManifest();
  dupSkillCase.skills.push({ name: 'DOCX', files: [{ path: 'SKILL.md', encoding: 'base64', data: b64('x') }] });
  assert.match(m.validateManifest(dupSkillCase).error, /Повторяющийся скилл/);

  const dupFileCase = validManifest();
  dupFileCase.skills[0].files.push({ path: 'skill.MD', encoding: 'base64', data: b64('x') });
  assert.match(m.validateManifest(dupFileCase).error, /Недопустимый путь/);

  const dupMcpCase = validManifest();
  dupMcpCase.mcpServers.Context7 = { command: 'x' };
  assert.match(m.validateManifest(dupMcpCase).error, /Повторяющийся MCP-сервер/);
});

test('validateManifest: скилл без SKILL.md отклоняется', () => {
  const noSkillMd = validManifest();
  noSkillMd.skills[0].files = [{ path: 'README.md', encoding: 'base64', data: b64('x') }];
  assert.match(m.validateManifest(noSkillMd).error, /отсутствует SKILL\.md/);
});

test('validateManifest: имя команды/агента/стиля привязано к имени файла', () => {
  for (const section of ['agents', 'commands', 'outputStyles']) {
    const wrongPath = validManifest();
    wrongPath[section] = [{ name: 'helper', files: [{ path: 'other.md', encoding: 'base64', data: b64('x') }] }];
    const res = m.validateManifest(wrongPath);
    assert.equal(res.ok, false, section);
    assert.match(res.error, /файл должен называться helper\.md/, section);

    const extraFile = validManifest();
    extraFile[section] = [
      { name: 'helper', files: [
        { path: 'helper.md', encoding: 'base64', data: b64('x') },
        { path: 'evil.md', encoding: 'base64', data: b64('y') },
      ] },
    ];
    assert.equal(m.validateManifest(extraFile).ok, false, section);

    const good = validManifest();
    good[section] = [{ name: 'helper', files: [{ path: 'helper.md', encoding: 'base64', data: b64('x') }] }];
    assert.deepEqual(m.validateManifest(good), { ok: true }, section);
  }
});

test('validateManifest: имена с option-like префиксом и зарезервированные отклоняются', () => {
  for (const bad of ['-x', '--help', 'CON', 'x'.repeat(201), '']) {
    assert.equal(m.isValidItemName(bad), false, bad);
    const mm = validManifest();
    mm.skills[0].name = bad;
    assert.equal(m.validateManifest(mm).ok, false, bad);
  }
  for (const bad of ['-x', '--help', 'CON', 'x'.repeat(513), '', '.', '..', '-', '--']) {
    assert.equal(m.isValidCommandName(bad), false, bad);
  }
  for (const bad of ['a/b', 'a\\b', '.', '..', 'foo bar']) {
    assert.equal(m.isValidItemName(bad), false, bad);
  }
  assert.equal(m.isValidCommandName('foo bar'), true);
  assert.equal(m.isValidItemName('my-skill_1.2'), true);
  assert.equal(m.isValidCommandName('ns/helper'), true);
  assert.equal(m.isValidCommandName('ns/-helper'), true);
  // v1.2.0 accepted spaces and "&" inside command file names; such backups
  // must stay restorable (names are only ever used as file paths).
  assert.equal(m.isValidCommandName('a b/c'), true);
  assert.equal(m.isValidCommandName('a/b&c'), true);
  for (const bad of ['-x/y', '--help/x', '../foo', 'foo/..', './x', 'x/.', 'a//b', 'a\\..\\b', 'C:/x', '/abs/x', 'a/b/', 'a/b.', 'a /b']) {
    assert.equal(m.safeRelativePath(bad), null, bad);
    assert.equal(m.isValidCommandName(bad), false, bad);
  }
  assert.equal(m.isValidCommandName('x/-y'), true);
  assert.equal(m.isValidCommandName('ns/helper.md'), true);
  assert.equal(m.isValidCommandName('ns/CON'), false);
});

test('validateManifest: source маркетплейса repo защищён от option-like значений', () => {
  for (const repo of ['-x/y', 'x/-y', '--help/x', 'a/b/c', 'a', 'a/b&c', '%PATH%/x', 'a b/c']) {
    assert.equal(m.isValidMarketplaceSource({ source: 'github', repo }), false, repo);
  }
  assert.equal(m.isValidMarketplaceSource({ source: 'github', repo: 'owner/repo_1.2-x' }), true);
  assert.equal(m.isSafeCliArg('-x'), false);
  assert.equal(m.isSafeCliArg('a b'), false);
  assert.equal(m.isSafeCliArg('a"b'), false);
});

test('validateManifest: projectMcpServers и projectPath плагинов только локальные абсолютные', () => {
  const ok = validManifest();
  const proj = process.platform === 'win32' ? 'C:\\Users\\dev\\project' : '/home/dev/project';
  const otherPlatformPath = process.platform === 'win32' ? '/home/dev/project' : 'C:\\Users\\dev\\project';
  ok.projectMcpServers = [{ projectPath: proj, source: 'mcp-json', servers: { ctx: { command: 'npx' } } }];
  assert.deepEqual(m.validateManifest(ok), { ok: true });

  const bad = validManifest();
  bad.projectMcpServers = [{ projectPath: otherPlatformPath, servers: {} }];
  assert.match(m.validateManifest(bad).error, /Некорректный путь проекта/);

  for (const p of ['\\\\server\\share\\proj', '\\\\?\\C:\\proj', 'C:relative', 'C:\\a\\..\\b', 'C:\\a\\.\\b', 'C:\\a\\b\\', 'relative/path', '', 'C:\\' + 'a'.repeat(1100)]) {
    if (process.platform !== 'win32') break;
    assert.equal(m.isAbsoluteProjectPath(p, 'win32'), false, p);
  }
  for (const p of ['//server/share', '/a/../b', '/a/./b', '/a/', 'relative', '']) {
    assert.equal(m.isAbsoluteProjectPath(p, 'linux'), false, p);
  }
  assert.equal(m.isAbsoluteProjectPath('/home/u/proj', 'linux'), true);
  assert.equal(m.isAbsoluteProjectPath('/', 'linux'), true);
  assert.equal(m.isAbsoluteProjectPath('C:\\proj', 'win32'), true);

  const badPlugin = validManifest();
  badPlugin.plugins[0].projectPath = otherPlatformPath;
  assert.equal(m.validateManifest(badPlugin).ok, false);

  const badSource = validManifest();
  badSource.projectMcpServers = [{ projectPath: proj, source: 'other', servers: {} }];
  assert.match(m.validateManifest(badSource).error, /Некорректный источник проектного MCP/);

  const dup = validManifest();
  dup.projectMcpServers = [
    { projectPath: proj, source: 'mcp-json', servers: {} },
    { projectPath: proj, source: 'mcp-json', servers: {} },
  ];
  assert.equal(m.validateManifest(dup).ok, false);
});

test('withIntegrity устойчив к ключу __proto__ и не мутирует исходник', () => {
  const base = validManifest();
  const withProto = JSON.parse(JSON.stringify(base));
  Object.defineProperty(withProto, '__proto__', { value: { polluted: true }, enumerable: true, configurable: true, writable: true });
  const signed = m.withIntegrity(withProto);
  assert.equal(Object.getPrototypeOf(signed), Object.prototype);
  assert.equal(Object.prototype.hasOwnProperty.call(signed, '__proto__'), true);
  assert.equal(typeof signed.integrity.digest, 'string');
  assert.equal(signed.integrity.digest, m.computeIntegrity(withProto));
  assert.equal(base.integrity.digest, m.computeIntegrity(base));
  assert.equal(JSON.parse(JSON.stringify(signed)).integrity.digest, signed.integrity.digest);
  const reparsed = m.parseManifest(JSON.stringify(signed));
  assert.equal(reparsed.ok, false, 'ключ __proto__ в манифесте должен отклоняться');
});
