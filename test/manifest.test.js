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
  assert.equal(mm.formatVersion, 1);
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
  const wrongVersion = m.parseManifest(JSON.stringify({ format: 'claude-backup', formatVersion: 2 }));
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
  assert.equal(m.FORMAT_VERSION, 1);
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
