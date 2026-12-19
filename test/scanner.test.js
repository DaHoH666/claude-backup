'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { scanClaude, readFileLimited } = require('../src/main/scanner');

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-backup-scan-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}
function makeLink(target, link, type) {
  try {
    fs.symlinkSync(target, link, type);
    return true;
  } catch {
    return false;
  }
}
function scanFile(file, maxBytes) {
  const r = readFileLimited(file, maxBytes);
  if (r.ok) return { ok: true, size: r.buffer.length };
  return { ok: false, kind: r.kind };
}

test('пустая папка .claude — пустой инвентарь без ошибок', (t) => {
  const claudeDir = path.join(tmp(t), '.claude');
  fs.mkdirSync(claudeDir);
  assert.deepEqual(scanClaude(claudeDir), {
    skills: [], plugins: [], marketplaces: [], mcpServers: {}, agents: [], commands: [],
    outputStyles: [], claudeMd: null, projectMcpServers: [], warnings: [],
  });
});

test('сканирует скиллы с файлами в base64 и игнорирует папки без SKILL.md', (t) => {
  const claudeDir = path.join(tmp(t), '.claude');
  write(path.join(claudeDir, 'skills', 'docx', 'SKILL.md'), 'hi');
  write(path.join(claudeDir, 'skills', 'docx', 'scripts', 'run.py'), Buffer.from([0, 255, 1]));
  write(path.join(claudeDir, 'skills', 'not-a-skill', 'readme.txt'), 'x');
  const inv = scanClaude(claudeDir);
  assert.equal(inv.skills.length, 1);
  assert.equal(inv.skills[0].name, 'docx');
  assert.deepEqual(inv.skills[0].files, [
    { path: 'SKILL.md', encoding: 'base64', data: Buffer.from('hi').toString('base64') },
    { path: 'scripts/run.py', encoding: 'base64', data: Buffer.from([0, 255, 1]).toString('base64') },
  ]);
});

test('enabled для user-scope плагинов берётся из settings.json', (t) => {
  const claudeDir = path.join(tmp(t), '.claude');
  write(path.join(claudeDir, 'plugins', 'installed_plugins.json'), JSON.stringify({
    version: 2,
    plugins: {
      'a@m1': [{ scope: 'user', version: '1.0.0' }],
      'b@m1': [{ scope: 'user', version: '2.0.0' }],
    },
  }));
  write(path.join(claudeDir, 'settings.json'), JSON.stringify({
    enabledPlugins: { 'a@m1': true, 'b@m1': false },
  }));
  const inv = scanClaude(claudeDir);
  assert.deepEqual(inv.plugins, [
    { id: 'a@m1', name: 'a', marketplace: 'm1', version: '1.0.0', scope: 'user', projectPath: null, enabled: true },
    { id: 'b@m1', name: 'b', marketplace: 'm1', version: '2.0.0', scope: 'user', projectPath: null, enabled: false },
  ]);
});

test('project-scope: settings.local.json перекрывает settings.json проекта', (t) => {
  const root = tmp(t);
  const claudeDir = path.join(root, '.claude');
  const proj1 = path.join(root, 'p1');
  const proj2 = path.join(root, 'p2');
  const proj3 = path.join(root, 'p3');
  write(path.join(proj1, '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { 'p1@m': true } }));
  write(path.join(proj1, '.claude', 'settings.local.json'), JSON.stringify({ enabledPlugins: { 'p1@m': false } }));
  write(path.join(proj2, '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { 'p2@m': true } }));
  fs.mkdirSync(proj3, { recursive: true });
  write(path.join(claudeDir, 'plugins', 'installed_plugins.json'), JSON.stringify({
    version: 2,
    plugins: {
      'p1@m': [{ scope: 'project', version: '1.0.0', projectPath: proj1 }],
      'p2@m': [{ scope: 'project', version: '1.0.0', projectPath: proj2 }],
      'p3@m': [{ scope: 'project', version: '1.0.0', projectPath: proj3 }],
    },
  }));
  const byId = Object.fromEntries(scanClaude(claudeDir).plugins.map((p) => [p.id, p]));
  assert.equal(byId['p1@m'].enabled, false);
  assert.equal(byId['p2@m'].enabled, true);
  assert.equal(byId['p3@m'].enabled, false);
  assert.equal(byId['p2@m'].projectPath, proj2);
});

test('один id в двух scope — остаётся user-запись', (t) => {
  const root = tmp(t);
  const claudeDir = path.join(root, '.claude');
  write(path.join(claudeDir, 'plugins', 'installed_plugins.json'), JSON.stringify({
    version: 2,
    plugins: {
      'x@m': [
        { scope: 'project', version: '1.0.0', projectPath: path.join(root, 'proj') },
        { scope: 'user', version: '2.0.0' },
      ],
    },
  }));
  write(path.join(claudeDir, 'settings.json'), JSON.stringify({ enabledPlugins: { 'x@m': true } }));
  const inv = scanClaude(claudeDir);
  assert.deepEqual(inv.plugins, [
    { id: 'x@m', name: 'x', marketplace: 'm', version: '2.0.0', scope: 'user', projectPath: null, enabled: true },
  ]);
});

test('маркетплейсы: known + extra, встроенный исключён, known приоритетнее', (t) => {
  const claudeDir = path.join(tmp(t), '.claude');
  write(path.join(claudeDir, 'plugins', 'known_marketplaces.json'), JSON.stringify({
    'anthropic-plugin-directory': { source: { source: 'builtin' } },
    'mk-known': { source: { source: 'github', repo: 'o/r' } },
  }));
  write(path.join(claudeDir, 'settings.json'), JSON.stringify({
    extraKnownMarketplaces: {
      'mk-known': { source: { source: 'github', repo: 'other/other' } },
      'mk-extra': { source: { source: 'github', repo: 'a/b' } },
    },
  }));
  assert.deepEqual(scanClaude(claudeDir).marketplaces, [
    { name: 'mk-extra', source: { source: 'github', repo: 'a/b' } },
    { name: 'mk-known', source: { source: 'github', repo: 'o/r' } },
  ]);
});

test('MCP из ~/.claude.json; битый файл не роняет сканирование', (t) => {
  const root = tmp(t);
  const claudeDir = path.join(root, '.claude');
  fs.mkdirSync(claudeDir);
  const claudeJsonPath = path.join(root, '.claude.json');
  write(claudeJsonPath, JSON.stringify({ mcpServers: { context7: { type: 'http', url: 'https://mcp.context7.com/mcp' } } }));
  assert.deepEqual(scanClaude(claudeDir).mcpServers, { context7: { type: 'http', url: 'https://mcp.context7.com/mcp' } });
  fs.writeFileSync(claudeJsonPath, '{not json');
  const inv = scanClaude(claudeDir);
  assert.deepEqual(inv.mcpServers, {});
  assert.ok(inv.warnings.length >= 1);
});

test('симлинк в папке скилла пропускается с предупреждением', (t) => {
  const claudeDir = path.join(tmp(t), '.claude');
  write(path.join(claudeDir, 'skills', 's', 'SKILL.md'), 'x');
  write(path.join(claudeDir, 'target.txt'), 'target');
  const targetDir = path.join(claudeDir, 'target-dir');
  write(path.join(targetDir, 'inside.txt'), 'inside');
  const link = path.join(claudeDir, 'skills', 's', 'link.txt');
  // На Windows junction создаётся без прав администратора и тоже считается симлинком.
  if (!makeLink(targetDir, link, 'junction')) {
    if (!makeLink(path.join(claudeDir, 'target.txt'), link, 'file')) {
      t.skip('нет прав на создание симлинков');
      return;
    }
  }
  const inv = scanClaude(claudeDir);
  assert.deepEqual(inv.skills[0].files.map((f) => f.path), ['SKILL.md']);
  assert.ok(inv.warnings.some((w) => /симлинк/i.test(w)));
});

test('симлинк SKILL.md и симлинк-каталог скилла пропускаются с предупреждением', (t) => {
  const root = tmp(t);
  const claudeDir = path.join(root, '.claude');
  const targetDir = path.join(root, 'shared-skill');
  write(path.join(targetDir, 'SKILL.md'), '# shared');
  write(path.join(root, 'shared.md'), '# shared md');
  fs.mkdirSync(path.join(claudeDir, 'skills'), { recursive: true });
  const linkedDir = path.join(claudeDir, 'skills', 'linked-skill');
  const linkedSkillMd = path.join(claudeDir, 'skills', 'linked-md', 'SKILL.md');
  fs.mkdirSync(path.dirname(linkedSkillMd), { recursive: true });
  const okDir = makeLink(targetDir, linkedDir, 'junction') || makeLink(targetDir, linkedDir, 'dir');
  const okMd = makeLink(targetDir, linkedSkillMd, 'junction') || makeLink(path.join(root, 'shared.md'), linkedSkillMd, 'file');
  if (!okDir || !okMd) {
    t.skip('нет прав на создание симлинков/junction');
    return;
  }
  const inv = scanClaude(claudeDir);
  assert.deepEqual(inv.skills, []);
  assert.ok(inv.warnings.some((w) => w.includes('Скилл linked-skill: пропущен симлинк')));
  assert.ok(inv.warnings.some((w) => w.includes('Скилл linked-md: пропущен симлинк SKILL.md')));
});

test('readFileLimited соблюдает лимит и тип файла', (t) => {
  const dir = tmp(t);
  const file = path.join(dir, 'data.json');
  fs.writeFileSync(file, '0123456789');
  assert.deepEqual(scanFile(file, 100), { ok: true, size: 10 });
  assert.deepEqual(scanFile(file, 10), { ok: true, size: 10 });
  assert.deepEqual(scanFile(file, 9), { ok: false, kind: 'limit' });
  assert.deepEqual(scanFile(path.join(dir, 'missing'), 10), { ok: false, kind: 'missing' });
  assert.deepEqual(scanFile(dir, 10), { ok: false, kind: 'error' });
});

test('сканер предупреждает о слишком больших конфигах и не читает их целиком', (t) => {
  const claudeDir = path.join(tmp(t), '.claude');
  fs.mkdirSync(claudeDir, { recursive: true });
  // Файл больше 4 МБ: чтение должно остановиться на лимите и выдать предупреждение.
  fs.writeFileSync(path.join(claudeDir, 'settings.json'), JSON.stringify({ pad: 'x'.repeat(4 * 1024 * 1024 + 10) }));
  const inv = scanClaude(claudeDir);
  assert.deepEqual(inv.skills, []);
  assert.ok(inv.warnings.some((w) => /слишком большой/.test(w)));
});

test('сканер не обрезает список проектов на 200', (t) => {
  const root = tmp(t);
  const claudeDir = path.join(root, '.claude');
  fs.mkdirSync(claudeDir, { recursive: true });
  const projects = {};
  for (let i = 0; i < 205; i += 1) {
    const p = path.join(root, 'proj-' + String(i).padStart(3, '0'));
    projects[p] = { mcpServers: { ['srv' + i]: { command: 'node', args: ['s.js'] } } };
  }
  fs.writeFileSync(path.join(root, '.claude.json'), JSON.stringify({ projects }));
  const inv = scanClaude(claudeDir);
  assert.equal(inv.projectMcpServers.length, 205);
  assert.equal(inv.projectMcpServers[0].projectPath, path.join(root, 'proj-000'));
  assert.equal(inv.projectMcpServers[204].projectPath, path.join(root, 'proj-204'));
});

test('скиллы с временными и некорректными именами пропускаются с предупреждением', (t) => {
  const claudeDir = path.join(tmp(t), '.claude');
  write(path.join(claudeDir, 'skills', 'docx', 'SKILL.md'), 'ok');
  write(path.join(claudeDir, 'skills', '.tmp-docx-123-456', 'SKILL.md'), 'leftover');
  write(path.join(claudeDir, 'skills', 'bad name', 'SKILL.md'), 'x');
  const inv = scanClaude(claudeDir);
  assert.deepEqual(inv.skills.map((s) => s.name), ['docx']);
  assert.ok(inv.warnings.some((w) => w.includes('.tmp-docx-123-456')));
  assert.ok(inv.warnings.some((w) => w.includes('bad name')));
});

test('некорректные имена плагинов, маркетплейсов и MCP пропускаются с предупреждением', (t) => {
  const root = tmp(t);
  const claudeDir = path.join(root, '.claude');
  write(path.join(claudeDir, 'plugins', 'installed_plugins.json'), JSON.stringify({
    version: 2,
    plugins: {
      'good@m': [{ scope: 'user', version: '1.0.0' }],
      'bad id@m': [{ scope: 'user', version: '1.0.0' }],
      'good@bad market': [{ scope: 'user', version: '1.0.0' }],
    },
  }));
  write(path.join(claudeDir, 'plugins', 'known_marketplaces.json'), JSON.stringify({
    m: { source: { source: 'github', repo: 'o/r' } },
    'bad mk': { source: { source: 'github', repo: 'o/r' } },
    'bad-src': { source: { source: 'github', repo: 'not-a-repo' } },
  }));
  write(path.join(root, '.claude.json'), JSON.stringify({
    mcpServers: {
      ok: { type: 'http', url: 'https://example.com/mcp' },
      'bad name': { type: 'http', url: 'https://example.com/mcp' },
      baddef: 'oops',
    },
  }));
  const inv = scanClaude(claudeDir);
  assert.deepEqual(inv.plugins.map((p) => p.id), ['good@m']);
  assert.deepEqual(inv.marketplaces.map((mk) => mk.name), ['m']);
  assert.deepEqual(Object.keys(inv.mcpServers), ['ok']);
  assert.ok(inv.warnings.some((w) => w.includes('bad id@m')));
  assert.ok(inv.warnings.some((w) => w.includes('good@bad market')));
  assert.ok(inv.warnings.some((w) => w.includes('bad mk')));
  assert.ok(inv.warnings.some((w) => w.includes('bad-src')));
  assert.ok(inv.warnings.some((w) => w.includes('bad name')));
  assert.ok(inv.warnings.some((w) => w.includes('baddef')));
});
