'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseHeadlessArgs, runHeadless, buildSelection, summarizeManifest, HELP_TEXT } = require('../src/main/headless');
const { createManifest, serializeManifest, parseManifest, MAX_BACKUP_BYTES } = require('../src/main/manifest');

const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');

function tmpRoot(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function sampleInventory() {
  return {
    skills: [{ name: 'docx', files: [{ path: 'SKILL.md', encoding: 'base64', data: b64('# docx') }] }],
    plugins: [{ id: 'superpowers@anthropic-plugin-directory', name: 'superpowers', marketplace: 'anthropic-plugin-directory', version: '7.1.0', scope: 'user', projectPath: null, enabled: true }],
    marketplaces: [],
    mcpServers: { ctx: { type: 'http', url: 'https://ctx.example/mcp' } },
    agents: [{ name: 'reviewer', files: [{ path: 'reviewer.md', encoding: 'base64', data: b64('# reviewer') }] }],
    commands: [{ name: 'git/commit', files: [{ path: 'git/commit.md', encoding: 'base64', data: b64('# commit') }] }],
    outputStyles: [{ name: 'concise', files: [{ path: 'concise.md', encoding: 'base64', data: b64('# concise') }] }],
    claudeMd: { personal: true, files: [{ path: 'CLAUDE.md', encoding: 'base64', data: b64('# global rules') }] },
    projectMcpServers: [
      { projectPath: 'C:\\proj', source: 'claude-json', servers: { pm: { command: 'node' } } },
      { projectPath: 'C:\\proj', source: 'mcp-json', servers: { pj: { command: 'node' } } },
    ],
    warnings: [],
  };
}

function sampleManifest() {
  return createManifest(sampleInventory(), {
    skillNames: ['docx'],
    pluginIds: ['superpowers@anthropic-plugin-directory'],
    mcpNames: ['ctx'],
    agentNames: ['reviewer'],
    commandNames: ['git/commit'],
    outputStyleNames: ['concise'],
    includeClaudeMd: true,
    projectMcpPaths: ['C:\\proj'],
  }, {
    appVersion: '1.2.0',
    hostname: 'PC-TEST',
    platform: 'win32',
    claudeVersion: '2.1.351',
    now: new Date('2026-12-18T10:00:00.000Z'),
  });
}

test('parseHeadlessArgs разбирает режимы, файл и флаги', () => {
  assert.deepEqual(parseHeadlessArgs(['--backup', 'a.json']), { mode: 'backup', file: 'a.json', all: false, force: false });
  assert.deepEqual(parseHeadlessArgs(['--backup=a.json']), { mode: 'backup', file: 'a.json', all: false, force: false });
  assert.deepEqual(parseHeadlessArgs(['--backup', 'a.json', '--all']), { mode: 'backup', file: 'a.json', all: true, force: false });
  assert.deepEqual(parseHeadlessArgs(['--all', '--backup=a.json']), { mode: 'backup', file: 'a.json', all: true, force: false });
  assert.deepEqual(parseHeadlessArgs(['--backup', 'a.json', '--force']), { mode: 'backup', file: 'a.json', all: false, force: true });
  assert.deepEqual(parseHeadlessArgs(['--verify', 'b.json']), { mode: 'verify', file: 'b.json', all: false, force: false });
  assert.deepEqual(parseHeadlessArgs(['--verify=b.json']), { mode: 'verify', file: 'b.json', all: false, force: false });
  assert.deepEqual(parseHeadlessArgs(['--help']), { mode: 'help' });
  assert.deepEqual(parseHeadlessArgs(['-h']), { mode: 'help' });
  assert.deepEqual(parseHeadlessArgs(['/?']), { mode: 'help' });
  assert.deepEqual(parseHeadlessArgs([]), { mode: 'none' });
});

test('parseHeadlessArgs возвращает понятные ошибки', () => {
  const err = (argv) => parseHeadlessArgs(argv);
  assert.deepEqual(err(['--all']), { mode: 'error', error: 'Флаг --all используется только вместе с --backup' });
  assert.deepEqual(err(['--force']), { mode: 'error', error: 'Флаг --force используется только вместе с --backup' });
  assert.deepEqual(err(['--backup']), { mode: 'error', error: 'Не указан путь к файлу для --backup' });
  assert.deepEqual(err(['--backup', '--all']), { mode: 'error', error: 'Не указан путь к файлу для --backup' });
  assert.deepEqual(err(['--verify']), { mode: 'error', error: 'Не указан путь к файлу для --verify' });
  assert.deepEqual(err(['--verify=']), { mode: 'error', error: 'Не указан путь к файлу для --verify' });
  assert.deepEqual(err(['--backup', 'a.json', '--verify', 'b.json']), { mode: 'error', error: 'Укажите только один режим: --backup или --verify' });
  assert.deepEqual(err(['--verify', 'b.json', '--all']), { mode: 'error', error: 'Флаг --all используется только с --backup' });
  assert.deepEqual(err(['--verify', 'b.json', '--force']), { mode: 'error', error: 'Флаг --force используется только с --backup' });
  assert.deepEqual(err(['--wat']), { mode: 'error', error: 'Неизвестный аргумент: --wat' });
  // Управляющие символы в неизвестном аргументе не попадают в вывод.
  assert.equal(err(['--bad\u001b[31m\nline']).error.includes('\n'), false);
});

test('buildSelection: без --all только базовые разделы, с --all — все', () => {
  const inv = sampleInventory();
  const base = buildSelection(inv, false);
  assert.deepEqual(base, {
    skillNames: ['docx'],
    pluginIds: ['superpowers@anthropic-plugin-directory'],
    mcpNames: ['ctx'],
    agentNames: [],
    commandNames: [],
    outputStyleNames: [],
    includeClaudeMd: false,
    projectMcpPaths: [],
  });
  const all = buildSelection(inv, true);
  assert.deepEqual(all.agentNames, ['reviewer']);
  assert.deepEqual(all.commandNames, ['git/commit']);
  assert.deepEqual(all.outputStyleNames, ['concise']);
  assert.equal(all.includeClaudeMd, true);
  assert.deepEqual(all.projectMcpPaths, ['C:\\proj']);
  assert.equal(buildSelection({}, true).includeClaudeMd, false);
});

test('summarizeManifest считает разделы', () => {
  assert.deepEqual(summarizeManifest(sampleManifest()), {
    skills: 1,
    plugins: 1,
    marketplaces: 0,
    mcpServers: 1,
    agents: 1,
    commands: 1,
    outputStyles: 1,
    claudeMd: 1,
    projectMcpServers: 2,
  });
});

test('runHeadless: без аргументов — noop, --help и ошибки аргументов', async () => {
  assert.deepEqual(await runHeadless([], {}), { exitCode: 0, output: [], noop: true });
  const help = await runHeadless(['--help'], {});
  assert.equal(help.exitCode, 0);
  assert.equal(help.output[0], HELP_TEXT);
  assert.ok(help.output[0].includes('--backup <файл> [--all]'));
  assert.ok(help.output[0].includes('--verify <файл>'));
  const bad = await runHeadless(['--wat'], {});
  assert.equal(bad.exitCode, 2);
  assert.equal(bad.output[0], 'Ошибка: Неизвестный аргумент: --wat');
  assert.equal(bad.output[1], HELP_TEXT);
});

test('runHeadless --backup --all создаёт бэкап через сервис и печатает состав', async (t) => {
  const dir = tmpRoot(t, 'cb-headless-backup-');
  const target = path.join(dir, 'out.json');
  const inv = sampleInventory();
  let capturedSelection = null;
  let capturedWrite = null;
  const service = {
    scan: () => inv,
    createBackupText: async (selection) => {
      capturedSelection = selection;
      const manifest = createManifest(inv, selection, {
        appVersion: '1.2.0', hostname: 'H', platform: 'win32', claudeVersion: null,
        now: new Date('2026-12-18T10:00:00.000Z'),
      });
      return { text: serializeManifest(manifest) };
    },
  };
  const fsImpl = {
    writeFileSync: (p, text, enc) => { capturedWrite = { p, text, enc }; },
  };
  const res = await runHeadless(['--backup', target, '--all'], { service, fsImpl });
  assert.equal(res.exitCode, 0, JSON.stringify(res.output));
  assert.equal(capturedWrite.p, target);
  assert.equal(capturedWrite.enc, 'utf8');
  assert.match(res.output[0], /^Бэкап сохранён: .*out\.json \(\d+ байт\)$/);
  assert.equal(res.output[1], 'Состав: скиллов: 1, плагинов: 1, маркетплейсов: 0, MCP-серверов: 1, агентов: 1, команд: 1, стилей вывода: 1, CLAUDE.md: да, проектных MCP: 2');
  assert.equal(capturedSelection.includeClaudeMd, true);
  assert.deepEqual(capturedSelection.agentNames, ['reviewer']);
  const parsedBack = parseManifest(capturedWrite.text);
  assert.equal(parsedBack.ok, true);
  assert.equal(parsedBack.integrity.valid, true);

  // Без --all и с предупреждениями сканирования
  inv.warnings = ['Скилл x: пропущен симлинк y'];
  const res2 = await runHeadless(['--backup', path.join(dir, 'out2.json')], { service, fsImpl });
  assert.equal(res2.exitCode, 0);
  assert.equal(capturedSelection.includeClaudeMd, false);
  assert.deepEqual(capturedSelection.agentNames, []);
  assert.equal(res2.output.at(-2), 'Предупреждения сканирования:');
  assert.equal(res2.output.at(-1), '  - Скилл x: пропущен симлинк y');

  const failing = {
    scan: () => ({ ...sampleInventory() }),
    createBackupText: async () => { throw new Error('boom'); },
  };
  const res3 = await runHeadless(['--backup', path.join(dir, 'out3.json')], { service: failing, fsImpl });
  assert.equal(res3.exitCode, 1);
  assert.equal(res3.output[0], 'Ошибка: не удалось создать бэкап: boom');
});

test('runHeadless --verify: валидный, подделанный, v1 и зашифрованный файлы', async (t) => {
  const dir = tmpRoot(t, 'cb-headless-verify-');
  const service = { openBackup: parseManifest };
  const goodPath = path.join(dir, 'good.json');
  const goodText = serializeManifest(sampleManifest());
  fs.writeFileSync(goodPath, goodText, 'utf8');

  const ok = await runHeadless(['--verify', goodPath], { service });
  assert.equal(ok.exitCode, 0, JSON.stringify(ok.output));
  assert.equal(ok.output[0], 'Файл: ' + goodPath);
  assert.equal(ok.output[1], 'Формат: v2, создан 2026-12-18T10:00:00.000Z');
  assert.match(ok.output[2], /^Состав: /);
  assert.ok(ok.output.includes('Контрольная сумма SHA-256: совпадает'));
  assert.equal(ok.output.at(-1), 'Проверка пройдена');

  const tampered = JSON.parse(goodText);
  tampered.skills[0].files[0].data = b64('# evil');
  const badPath = path.join(dir, 'bad.json');
  fs.writeFileSync(badPath, JSON.stringify(tampered), 'utf8');
  const bad = await runHeadless(['--verify', badPath], { service });
  assert.equal(bad.exitCode, 1);
  assert.ok(bad.output.some((l) => l.includes('Контрольная сумма SHA-256: НЕ СОВПАДАЕТ')));
  assert.ok(bad.output.some((l) => l.startsWith('  ожидалось: ')));
  assert.ok(bad.output.some((l) => l.startsWith('  получено:  ')));
  assert.equal(bad.output.at(-1), 'Проверка не пройдена');

  const v1 = JSON.parse(goodText);
  v1.formatVersion = 1;
  delete v1.integrity;
  const v1Path = path.join(dir, 'v1.json');
  fs.writeFileSync(v1Path, JSON.stringify(v1), 'utf8');
  const r1 = await runHeadless(['--verify', v1Path], { service });
  assert.equal(r1.exitCode, 0);
  assert.ok(r1.output.some((l) => l.includes('Контрольная сумма: отсутствует (файл формата v1 или создан сторонним инструментом)')));
  assert.equal(r1.output.at(-1), 'Проверка пройдена');

  const encPath = path.join(dir, 'enc.json');
  fs.writeFileSync(encPath, JSON.stringify({ format: 'claude-backup-encrypted', formatVersion: 1 }), 'utf8');
  const enc = await runHeadless(['--verify', encPath], { service });
  assert.equal(enc.exitCode, 1);
  assert.match(enc.output[0], /зашифрован паролем/);

  const garbagePath = path.join(dir, 'garbage.json');
  fs.writeFileSync(garbagePath, 'not json', 'utf8');
  const garbage = await runHeadless(['--verify', garbagePath], { service });
  assert.equal(garbage.exitCode, 1);
  assert.match(garbage.output[0], /^Ошибка: не удалось прочитать файл/);

  const notBackupPath = path.join(dir, 'other.json');
  fs.writeFileSync(notBackupPath, JSON.stringify({ hello: 'world' }), 'utf8');
  const notBackup = await runHeadless(['--verify', notBackupPath], { service });
  assert.equal(notBackup.exitCode, 1);
  assert.match(notBackup.output[0], /^Ошибка: Это не файл бэкапа/);
});

test('runHeadless --verify: отсутствующий файл, каталог, слишком большой файл и плохой путь', async (t) => {
  const dir = tmpRoot(t, 'cb-headless-verify-err-');
  const service = { openBackup: parseManifest };

  const missing = await runHeadless(['--verify', path.join(dir, 'nope.json')], { service });
  assert.equal(missing.exitCode, 1);
  assert.match(missing.output[0], /^Ошибка: не удалось прочитать файл/);

  const isDir = await runHeadless(['--verify', dir], { service });
  assert.equal(isDir.exitCode, 1);
  assert.equal(isDir.output[0], 'Ошибка: это не файл бэкапа');

  const bigFs = {
    statSync: () => ({ isFile: () => true, size: MAX_BACKUP_BYTES + 1 }),
    readFileSync: () => { throw new Error('не должен вызываться'); },
  };
  const big = await runHeadless(['--verify', path.join(dir, 'big.json')], { service, fsImpl: bigFs });
  assert.equal(big.exitCode, 1);
  assert.equal(big.output[0], 'Ошибка: файл бэкапа слишком большой (лимит ' + MAX_BACKUP_BYTES + ' байт)');

  const badPath = await runHeadless(['--verify', 'bad\u0000file.json'], { service });
  assert.equal(badPath.exitCode, 2);
  assert.equal(badPath.output[0], 'Ошибка: некорректный путь к файлу');
});

test('runHeadless --backup: не перезаписывает существующий файл без --force и пишет атомарно', async (t) => {
  const dir = tmpRoot(t, 'cb-headless-force-');
  const target = path.join(dir, 'out.json');
  fs.writeFileSync(target, 'OLD', 'utf8');
  const inv = sampleInventory();
  const service = {
    scan: () => inv,
    createBackupText: async () => ({ text: '{"new":true}' }),
  };

  const refused = await runHeadless(['--backup', target], { service });
  assert.equal(refused.exitCode, 1);
  assert.match(refused.output[0], /уже существует/);
  assert.match(refused.output[1], /--force/);
  assert.equal(fs.readFileSync(target, 'utf8'), 'OLD');

  const forced = await runHeadless(['--backup', target, '--force'], { service });
  assert.equal(forced.exitCode, 0, JSON.stringify(forced.output));
  assert.equal(fs.readFileSync(target, 'utf8'), '{"new":true}');
  const leftovers = fs.readdirSync(dir).filter((n) => n !== 'out.json');
  assert.deepEqual(leftovers, []);

  // Ошибка записи не оставляет временных файлов и не портит старый файл.
  const failingFs = Object.create(fs);
  failingFs.renameSync = () => { throw new Error('rename failed'); };
  const res = await runHeadless(['--backup', target, '--force'], { service, fsImpl: failingFs });
  assert.equal(res.exitCode, 1);
  assert.match(res.output[0], /не удалось создать бэкап/);
  assert.equal(fs.readFileSync(target, 'utf8'), '{"new":true}');
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n !== 'out.json'), []);
});

test('runHeadless --backup: лимит размера и ошибка BACKUP_TOO_LARGE', async (t) => {
  const dir = tmpRoot(t, 'cb-headless-limit-');
  const big = { scan: () => sampleInventory(), createBackupText: async () => ({ text: 'x'.repeat(MAX_BACKUP_BYTES + 1) }) };
  const res = await runHeadless(['--backup', path.join(dir, 'big.json')], { service: big, fsImpl: fs });
  assert.equal(res.exitCode, 1);
  assert.match(res.output[0], /бэкап слишком большой/);
  assert.equal(fs.existsSync(path.join(dir, 'big.json')), false);

  const coded = Object.assign(new Error('Бэкап слишком большой: файл 100 байт превышает лимит'), { code: 'BACKUP_TOO_LARGE' });
  const svc = { scan: () => sampleInventory(), createBackupText: async () => { throw coded; } };
  const res2 = await runHeadless(['--backup', path.join(dir, 'x.json')], { service: svc, fsImpl: fs });
  assert.equal(res2.exitCode, 1);
  assert.match(res2.output[0], /^Ошибка: Бэкап слишком большой/);
});

test('runHeadless --verify: v2 без контрольной суммы — ошибка, v1 — ок', async (t) => {
  const dir = tmpRoot(t, 'cb-headless-integrity-');
  const service = { openBackup: parseManifest };
  const good = JSON.parse(serializeManifest(sampleManifest()));
  delete good.integrity;
  const v2Path = path.join(dir, 'v2-no-integrity.json');
  fs.writeFileSync(v2Path, JSON.stringify(good), 'utf8');
  const r2 = await runHeadless(['--verify', v2Path], { service });
  assert.equal(r2.exitCode, 1);
  assert.ok(r2.output.includes('Контрольная сумма SHA-256: отсутствует (файл формата v2)'));
  assert.equal(r2.output.at(-1), 'Проверка не пройдена');

  const v1 = { ...good, formatVersion: 1 };
  const v1Path = path.join(dir, 'v1.json');
  fs.writeFileSync(v1Path, JSON.stringify(v1), 'utf8');
  const r1 = await runHeadless(['--verify', v1Path], { service });
  assert.equal(r1.exitCode, 0);
  assert.equal(r1.output.at(-1), 'Проверка пройдена');
});

test('runHeadless --verify: недоверенные поля не ломают строки и не вставляют ANSI/переводы строк', async (t) => {
  const dir = tmpRoot(t, 'cb-headless-sanitize-');
  const service = { openBackup: parseManifest };
  const tampered = JSON.parse(serializeManifest(sampleManifest()));
  tampered.createdAt = '2026-12-18T10:00:00.000Z\u001b[31m\nПроверка пройдена';
  tampered.skills[0].files[0].data = b64('# evil');
  const p = path.join(dir, 'tampered.json');
  fs.writeFileSync(p, JSON.stringify(tampered), 'utf8');
  const res = await runHeadless(['--verify', p], { service });
  assert.equal(res.exitCode, 1);
  for (const line of res.output) {
    assert.equal(/[\u001b\u0000-\u001f\u007f]/.test(line), false, JSON.stringify(line));
  }
  assert.ok(res.output.includes('Формат: v2'));
  assert.equal(res.output.some((l) => l.trim() === 'Проверка пройдена'), false);
  assert.equal(res.output.at(-1), 'Проверка не пройдена');

  // Ошибка разбора JSON не цитирует содержимое файла.
  const badJson = path.join(dir, 'bad.json');
  fs.writeFileSync(badJson, '{"secret":"sk-ant-1234567890" garbage', 'utf8');
  const r = await runHeadless(['--verify', badJson], { service });
  assert.equal(r.exitCode, 1);
  assert.equal(r.output[0], 'Ошибка: не удалось прочитать файл: некорректный JSON');
});

test('runHeadless --verify: санитизация предупреждений и контрольной суммы', async (t) => {
  const dir = tmpRoot(t, 'cb-headless-sanitize2-');
  const file = path.join(dir, 'b.json');
  fs.writeFileSync(file, '{}', 'utf8');
  const fake = {
    openBackup: () => ({
      ok: true,
      manifest: { formatVersion: 2, createdAt: '2026-12-18T10:00:00.000Z' },
      warnings: ['warn \u001b[31m\nПроверка пройдена'],
      integrity: { present: true, valid: false, expected: 'aaa\nПроверка пройдена', actual: '\u001b[32mbbb' },
    }),
  };
  const res = await runHeadless(['--verify', file], { service: fake });
  assert.equal(res.exitCode, 1);
  for (const line of res.output) {
    assert.equal(/[\u001b\u0000-\u001f\u007f]/.test(line), false, JSON.stringify(line));
  }
  assert.ok(res.output.includes('  ожидалось: aaa Проверка пройдена'));
  assert.ok(res.output.includes('  получено:  bbb'));
  assert.ok(res.output.some((l) => l.startsWith('Предупреждение: warn')));
  assert.equal(res.output.some((l) => l.trim() === 'Проверка пройдена'), false);
  assert.equal(res.output.at(-1), 'Проверка не пройдена');
});
