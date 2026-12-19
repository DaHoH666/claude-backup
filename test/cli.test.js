'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cli = require('../src/main/cli');

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-backup-cli-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('locateClaudeCli: where.exe, потом fallback-пути, иначе not found', async (t) => {
  const viaWhere = await cli.locateClaudeCli({
    whereFn: async () => 'C:\\Tools\\claude.exe\r\nC:\\Other\\claude.cmd\r\n',
    env: {},
  });
  assert.deepEqual(viaWhere, { found: true, path: 'C:\\Tools\\claude.exe', kind: 'exe' });

  const home = tmp(t);
  const cmdPath = path.join(home, '.local', 'bin', 'claude.cmd');
  fs.mkdirSync(path.dirname(cmdPath), { recursive: true });
  fs.writeFileSync(cmdPath, '@echo off');
  const viaFallback = await cli.locateClaudeCli({ whereFn: async () => '', env: { USERPROFILE: home, APPDATA: path.join(home, 'nope') } });
  assert.deepEqual(viaFallback, { found: true, path: cmdPath, kind: 'cmd' });

  const emptyHome = tmp(t);
  const none = await cli.locateClaudeCli({ whereFn: async () => '', env: { USERPROFILE: emptyHome, APPDATA: path.join(emptyHome, 'nope'), PATH: '' } });
  assert.deepEqual(none, { found: false, path: null, kind: null });
});

test('buildSpawnSpec: exe напрямую, cmd через cmd.exe со /s /c', () => {
  assert.deepEqual(cli.buildSpawnSpec('C:\\x\\claude.exe', 'exe', ['--version']), { command: 'C:\\x\\claude.exe', args: ['--version'] });
  const spec = cli.buildSpawnSpec('C:\\x\\claude.cmd', 'cmd', ['plugin', 'install', 'a@b', '--scope', 'user']);
  assert.match(spec.command, /cmd\.exe$/i);
  assert.deepEqual(spec.args.slice(0, 3), ['/d', '/s', '/c']);
  assert.equal(spec.args.length, 4);
  const line = spec.args[3];
  assert.ok(line.includes('"C:\\x\\claude.cmd"'));
  assert.ok(line.includes('"plugin"') && line.includes('"install"') && line.includes('"a@b"'));
});

test('compareVersions и isCliVersionSupported', () => {
  assert.equal(cli.compareVersions('2.1.351', '2.1.351'), 0);
  assert.ok(cli.compareVersions('2.2.0', '2.1.351') > 0);
  assert.ok(cli.compareVersions('2.1.9', '2.1.351') < 0);
  assert.ok(cli.compareVersions('10.0.0', '2.1.351') > 0);
  assert.equal(cli.isCliVersionSupported('2.1.351'), true);
  assert.equal(cli.isCliVersionSupported('2.0.0'), false);
  assert.equal(cli.isCliVersionSupported(null), false);
  assert.equal(cli.isCliVersionSupported('garbage'), false);
  assert.equal(cli.MIN_SUPPORTED_CLI, '2.1.351');
});

test('runClaude: stdout/stderr/код, stdin, таймаут', async () => {
  const nodeCli = { found: true, path: process.execPath, kind: 'exe' };
  const basic = await cli.runClaude(nodeCli, ['-e', 'process.stdout.write("out"); process.stderr.write("err")']);
  assert.equal(basic.code, 0);
  assert.equal(basic.stdout, 'out');
  assert.equal(basic.stderr, 'err');
  const echo = await cli.runClaude(nodeCli, ['-e', 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(s))'], { input: 'hello' });
  assert.equal(echo.stdout, 'hello');
  const fail = await cli.runClaude(nodeCli, ['-e', 'process.exit(3)']);
  assert.equal(fail.code, 3);
  const slow = await cli.runClaude(nodeCli, ['-e', 'setTimeout(()=>{}, 5000)'], { timeoutMs: 300 });
  assert.equal(slow.code, -1);
  assert.match(slow.stderr, /таймаут/i);
});

test('getClaudeVersion парсит версию; detectClaudeCli собирает CliInfo', async () => {
  const v = await cli.getClaudeVersion({}, async () => ({ code: 0, stdout: '2.1.351 (Claude Code)\n', stderr: '' }));
  assert.equal(v, '2.1.351');
  const bad = await cli.getClaudeVersion({}, async () => ({ code: 1, stdout: '', stderr: 'boom' }));
  assert.equal(bad, null);

  const notFound = await cli.detectClaudeCli({
    locate: async () => ({ found: false, path: null, kind: null }),
    getVersion: async () => null,
  });
  assert.deepEqual(notFound, { found: false, path: null, kind: null, version: null, supported: false, minSupported: '2.1.351' });

  const ok = await cli.detectClaudeCli({
    locate: async () => ({ found: true, path: 'C:\\c\\claude.exe', kind: 'exe' }),
    getVersion: async () => '2.1.351',
  });
  assert.equal(ok.found, true);
  assert.equal(ok.version, '2.1.351');
  assert.equal(ok.supported, true);

  const old = await cli.detectClaudeCli({
    locate: async () => ({ found: true, path: 'C:\\c\\claude.exe', kind: 'exe' }),
    getVersion: async () => '2.0.0',
  });
  assert.equal(old.found, true);
  assert.equal(old.supported, false);
});

test('locateClaudeCli игнорирует относительные, UNC и device-пути из where.exe', async (t) => {
  const home = tmp(t);
  const res = await cli.locateClaudeCli({
    whereFn: async () => [
      'claude.cmd',                        // относительный путь из cwd — не доверяем
      '\\\\server\\share\\claude.exe',      // UNC
      '\\\\?\\C:\\evil\\claude.exe',        // device path
      'C:claude.exe',                      // drive-relative
      'C:\\Windows\\..\\..\\evil\\claude.cmd',
      'C:\\Users\\Bob\\AppData\\Roaming\\npm\\claude.cmd',
      '',
    ].join('\r\n'),
    env: { USERPROFILE: home, APPDATA: path.join(home, 'nope') },
  });
  assert.deepEqual(res, { found: true, path: 'C:\\Users\\Bob\\AppData\\Roaming\\npm\\claude.cmd', kind: 'cmd' });

  // Только недоверенные строки -> fallback на домашние каталоги, а не запуск из cwd.
  const fallback = await cli.locateClaudeCli({
    whereFn: async () => 'claude.cmd\r\n\\\\server\\share\\claude.cmd\r\n',
    env: { USERPROFILE: home, APPDATA: path.join(home, 'nope') },
  });
  assert.deepEqual(fallback, { found: false, path: null, kind: null });

  // Относительные USERPROFILE/APPDATA в fallback игнорируются.
  const relativeEnv = await cli.locateClaudeCli({
    whereFn: async () => '',
    env: { USERPROFILE: 'relative\\home', APPDATA: 'relative\\appdata' },
  });
  assert.deepEqual(relativeEnv, { found: false, path: null, kind: null });
});

test('runClaude: .cmd shim запускается через cmd.exe и возвращает аргументы и stdin', async (t) => {
  if (process.platform !== 'win32') {
    t.skip('cmd.exe доступен только в Windows');
    return;
  }
  const dir = tmp(t);
  const js = path.join(dir, 'echo.js');
  fs.writeFileSync(js, 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.stringify(process.argv.slice(2))+"|"+s));');
  const cmd = path.join(dir, 'claude.cmd');
  fs.writeFileSync(cmd, '@echo off\r\n"' + process.execPath + '" "%~dp0echo.js" %*\r\n');
  const res = await cli.runClaude(
    { found: true, path: cmd, kind: 'cmd' },
    ['plugin', 'install', 'a@b', '--scope', 'user'],
    { input: 'привет' },
  );
  assert.equal(res.code, 0, res.stderr);
  assert.equal(res.stdout, '["plugin","install","a@b","--scope","user"]|привет');
  assert.equal(res.stderr, '');
});

test('runClaude: небезопасные символы cmd и слишком большой stdin отклоняются до запуска', async () => {
  const amp = await cli.runClaude({ path: 'C:\\x\\claude.cmd', kind: 'cmd' }, ['a&b']);
  assert.equal(amp.code, -1);
  assert.match(amp.stderr, /Недопустимые символы/);
  const quote = await cli.runClaude({ path: 'C:\\x\\claude.cmd', kind: 'cmd' }, ['a"b']);
  assert.equal(quote.code, -1);
  const rel = await cli.runClaude({ path: 'claude.cmd', kind: 'cmd' }, ['--version']);
  assert.equal(rel.code, -1);
  assert.match(rel.stderr, /Недопустимые символы/);
  const big = await cli.runClaude(
    { path: process.execPath, kind: 'exe' },
    ['-e', 'process.exit(0)'],
    { input: 'x'.repeat(cli.MAX_INPUT_BYTES + 1) },
  );
  assert.equal(big.code, -1);
  assert.match(big.stderr, /Слишком большой объём входных данных/);
});

test('runClaude: EPIPE при раннем выходе ребёнка не роняет процесс', async () => {
  const res = await cli.runClaude(
    { path: process.execPath, kind: 'exe' },
    ['-e', 'process.exit(0)'],
    { input: 'x'.repeat(2 * 1024 * 1024) },
  );
  assert.equal(res.code, 0);
  assert.equal(res.stdout, '');
});

test('runClaude: лимит вывода обрезает stdout и stderr и добавляет пометку', async () => {
  const res = await cli.runClaude(
    { path: process.execPath, kind: 'exe' },
    ['-e', 'const s=Buffer.alloc(1024*1024,97); for(let i=0;i<6;i++) process.stdout.write(s); for(let i=0;i<6;i++) process.stderr.write(Buffer.alloc(1024*1024,98));'],
    { timeoutMs: 30000 },
  );
  assert.equal(res.code, 0);
  const note = '\n[вывод обрезан: превышен лимит ' + cli.MAX_OUTPUT_CHARS + ' символов]';
  assert.equal(res.stdout.length, cli.MAX_OUTPUT_CHARS + note.length);
  assert.ok(res.stdout.endsWith(note));
  assert.ok(res.stderr.length <= cli.MAX_OUTPUT_CHARS + note.length);
  assert.ok(res.stderr.endsWith(note));
});

test('runClaude: многобайтовый UTF-8, разорванный между чанками, декодируется целиком', async () => {
  const code = 'const b=Buffer.from("Привет, мир");process.stdout.write(b.subarray(0,3));setTimeout(()=>process.stdout.write(b.subarray(3)),40);';
  const res = await cli.runClaude({ path: process.execPath, kind: 'exe' }, ['-e', code], { timeoutMs: 15000 });
  assert.equal(res.code, 0, res.stderr);
  assert.equal(res.stdout, 'Привет, мир');
});

test('runClaude: таймаут завершает всё дерево процессов, включая потомков .cmd', async (t) => {
  if (process.platform !== 'win32') {
    t.skip('тест дерева процессов через taskkill только для Windows');
    return;
  }
  const dir = tmp(t);
  const marker = path.join(dir, 'marker.txt');
  const child = path.join(dir, 'child.js');
  fs.writeFileSync(child,
    'require("child_process").spawn(process.execPath,[\'--version\'],{stdio:"ignore"});'
    + 'require("child_process").spawn(process.execPath,["-e","setTimeout(()=>require(\'fs\').writeFileSync(process.argv[1],\'alive\'),1200)",'
    + JSON.stringify(marker) + ']);'
    + 'setTimeout(()=>{},10000);');
  const cmd = path.join(dir, 'claude.cmd');
  fs.writeFileSync(cmd, '@echo off\r\n"' + process.execPath + '" "%~dp0child.js"\r\n');
  const started = Date.now();
  const res = await cli.runClaude({ path: cmd, kind: 'cmd' }, ['--version'], { timeoutMs: 300 });
  assert.equal(res.code, -1);
  assert.match(res.stderr, /Таймаут выполнения команды/);
  assert.ok(Date.now() - started < 5000);
  await new Promise((r) => setTimeout(r, 2200));
  assert.equal(fs.existsSync(marker), false, 'потомок не должен пережить таймаут');
});
