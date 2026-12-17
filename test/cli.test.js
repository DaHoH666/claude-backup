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
