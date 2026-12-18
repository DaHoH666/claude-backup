'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const about = require('../src/main/about');

function fakeFetch(payload, status = 200) {
  const calls = [];
  const fn = async (url, opts) => {
    calls.push({ url, opts });
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => (typeof payload === 'string' ? payload : JSON.stringify(payload)),
    };
  };
  fn.calls = calls;
  return fn;
}

test('semver: сравнение и определение более новой версии', () => {
  assert.equal(about.compareSemver('1.2.0', '1.1.0'), 1);
  assert.equal(about.compareSemver('1.1.0', '1.2.0'), -1);
  assert.equal(about.compareSemver('1.2.0', '1.2.0'), 0);
  assert.equal(about.compareSemver('v1.10.0', '1.9.9'), 1);
  assert.equal(about.compareSemver('1.2.0-beta.1', '1.2.0'), -1);
  assert.equal(about.compareSemver('1.2.0-beta.2', '1.2.0-beta.1'), 1);
  assert.equal(about.compareSemver('1.2.0-beta.1', '1.2.0-alpha.9'), 1);
  assert.equal(about.compareSemver('1.2.0-1', '1.2.0-alpha'), -1);
  assert.equal(about.compareSemver('garbage', '1.0.0'), 0);
  assert.deepEqual(about.parseSemver('v1.2.3-rc.1+build'), { major: 1, minor: 2, patch: 3, prerelease: ['rc', '1'] });
  assert.equal(about.parseSemver('1.2'), null);
  assert.equal(about.isNewerVersion('1.2.0', '1.1.0'), true);
  assert.equal(about.isNewerVersion('1.1.0', '1.1.0'), false);
  assert.equal(about.isNewerVersion('1.0.0', '1.1.0'), false);
  assert.equal(about.isNewerVersion('v1.10.0', '1.9.9'), true);
  assert.equal(about.isNewerVersion('1.2.0-beta.1', '1.2.0'), false);
  assert.equal(about.isNewerVersion('1.2.0', '1.2.0-beta.1'), true);
  assert.equal(about.isNewerVersion('nope', '1.2.0'), false);
  assert.equal(about.isNewerVersion(null, '1.2.0'), false);
});

test('checkForUpdates: успешный ответ GitHub Releases и корректные заголовки', async () => {
  const fetchImpl = fakeFetch({
    tag_name: 'v1.2.0',
    html_url: 'https://github.com/DaHoH666/claude-backup/releases/tag/v1.2.0',
    body: 'Что нового',
    published_at: '2026-12-18T10:00:00Z',
  });
  const res = await about.checkForUpdates({ fetchImpl, currentVersion: '1.1.0', timeoutMs: 2000 });
  assert.deepEqual(res, {
    ok: true,
    current: '1.1.0',
    latest: '1.2.0',
    tag: 'v1.2.0',
    hasUpdate: true,
    url: 'https://github.com/DaHoH666/claude-backup/releases/tag/v1.2.0',
    publishedAt: '2026-12-18T10:00:00Z',
    notes: 'Что нового',
  });
  assert.equal(fetchImpl.calls.length, 1);
  assert.equal(fetchImpl.calls[0].url, 'https://api.github.com/repos/DaHoH666/claude-backup/releases/latest');
  assert.equal(fetchImpl.calls[0].opts.method, 'GET');
  assert.equal(fetchImpl.calls[0].opts.headers['User-Agent'], 'Claude-Backup/1.1.0');
  assert.equal(fetchImpl.calls[0].opts.headers.Accept, 'application/vnd.github+json');
  assert.ok(fetchImpl.calls[0].opts.signal);

  const same = await about.checkForUpdates({
    fetchImpl: fakeFetch({ tag_name: 'v1.1.0', html_url: 'https://github.com/DaHoH666/claude-backup/releases/tag/v1.1.0' }),
    currentVersion: '1.1.0',
  });
  assert.equal(same.ok, true);
  assert.equal(same.hasUpdate, false);
  assert.equal(same.notes, '');
  assert.equal(same.publishedAt, null);
});

test('checkForUpdates: недоверенный html_url заменяется канонической ссылкой', async () => {
  for (const evil of [
    'https://evil.example/DaHoH666/claude-backup/releases/tag/v1.2.0',
    'https://github.com/DaHoH666/claude-backup/releases/../../other/repo',
    'javascript:alert(1)',
    undefined,
  ]) {
    const res = await about.checkForUpdates({
      fetchImpl: fakeFetch({ tag_name: 'v1.2.0', html_url: evil }),
      currentVersion: '1.1.0',
    });
    assert.equal(res.ok, true);
    assert.equal(res.url, 'https://github.com/DaHoH666/claude-backup/releases/tag/v1.2.0', String(evil));
  }
  const custom = await about.checkForUpdates({
    fetchImpl: (url) => {
      assert.equal(url, 'https://api.github.com/repos/foo/bar/releases/latest');
      return Promise.resolve({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ tag_name: 'v2.0.0', html_url: 'https://github.com/foo/bar/releases/tag/v2.0.0' }),
      });
    },
    currentVersion: '1.0.0',
    owner: 'foo',
    repo: 'bar',
  });
  assert.equal(custom.ok, true);
  assert.equal(custom.url, 'https://github.com/foo/bar/releases/tag/v2.0.0');
  assert.equal(custom.hasUpdate, true);
});

test('checkForUpdates: ошибки сети, лимитов и некорректные ответы', async () => {
  const opts = { currentVersion: '1.1.0', timeoutMs: 1000 };
  assert.deepEqual(await about.checkForUpdates({ ...opts, fetchImpl: fakeFetch({}, 404) }), { ok: false, error: 'Релизы ещё не опубликованы' });
  assert.deepEqual(await about.checkForUpdates({ ...opts, fetchImpl: fakeFetch({}, 403) }), { ok: false, error: 'GitHub ограничил частоту запросов, попробуйте позже' });
  assert.deepEqual(await about.checkForUpdates({ ...opts, fetchImpl: fakeFetch({}, 429) }), { ok: false, error: 'GitHub ограничил частоту запросов, попробуйте позже' });
  assert.deepEqual(await about.checkForUpdates({ ...opts, fetchImpl: fakeFetch({}, 500) }), { ok: false, error: 'GitHub вернул ошибку 500' });
  assert.deepEqual(await about.checkForUpdates({ ...opts, fetchImpl: fakeFetch('not json') }), { ok: false, error: 'Некорректный ответ GitHub' });
  assert.deepEqual(await about.checkForUpdates({ ...opts, fetchImpl: fakeFetch({ tag_name: 'not-a-version' }) }), { ok: false, error: 'Некорректный ответ GitHub: нет номера версии' });
  assert.deepEqual(await about.checkForUpdates({ ...opts, fetchImpl: fakeFetch({}) }), { ok: false, error: 'Некорректный ответ GitHub: нет номера версии' });
  assert.deepEqual(await about.checkForUpdates({ ...opts, fetchImpl: fakeFetch('x'.repeat(300001)) }), { ok: false, error: 'Слишком большой ответ GitHub' });
  const abortErr = Object.assign(new Error('aborted'), { name: 'AbortError' });
  assert.deepEqual(await about.checkForUpdates({ ...opts, fetchImpl: async () => { throw abortErr; } }), { ok: false, error: 'Истекло время ожидания ответа GitHub' });
  const timeoutErr = Object.assign(new Error('timeout'), { name: 'TimeoutError' });
  assert.deepEqual(await about.checkForUpdates({ ...opts, fetchImpl: async () => { throw timeoutErr; } }), { ok: false, error: 'Истекло время ожидания ответа GitHub' });
  assert.deepEqual(await about.checkForUpdates({ ...opts, fetchImpl: async () => { throw new Error('ECONNREFUSED'); } }), { ok: false, error: 'Не удалось связаться с GitHub' });
  assert.deepEqual(await about.checkForUpdates({ ...opts, fetchImpl: null }), { ok: false, error: 'Проверка обновлений недоступна' });
});

test('isAllowedExternalUrl пропускает только HTTPS-ссылки нужного репозитория', () => {
  const allow = [
    'https://github.com/DaHoH666/claude-backup',
    'https://github.com/DaHoH666/claude-backup/',
    'https://github.com/DaHoH666/claude-backup/releases',
    'https://github.com/DaHoH666/claude-backup/releases/tag/v1.2.0',
    'https://github.com/DaHoH666/claude-backup/issues',
    'https://github.com/DaHoH666/claude-backup/issues?q=is%3Aissue#top',
  ];
  for (const u of allow) {
    const out = about.isAllowedExternalUrl(u);
    assert.equal(typeof out, 'string', u);
    assert.equal(out.includes('#'), false, u);
  }
  assert.equal(
    about.isAllowedExternalUrl('https://github.com/DaHoH666/claude-backup/issues?q=is%3Aissue#top'),
    'https://github.com/DaHoH666/claude-backup/issues?q=is%3Aissue'
  );
  const deny = [
    'http://github.com/DaHoH666/claude-backup',
    'https://evil.example/DaHoH666/claude-backup',
    'https://github.com.evil.example/DaHoH666/claude-backup',
    'https://github.com/DaHoH666/claude-backup-evil',
    'https://github.com/DaHoH666/claude-backup2/releases',
    'https://github.com/DaHoH666/claude-backup/../other',
    'https://github.com/DaHoH666/other',
    'https://github.com/DaHoH666/claude-backup-evil/x',
    'https://github.com:8443/DaHoH666/claude-backup',
    'https://user:pass@github.com/DaHoH666/claude-backup',
    'javascript:alert(1)',
    'file:///C:/Windows/System32/cmd.exe',
    '',
    'not a url',
    null,
    undefined,
    123,
    'https://github.com/DaHoH666/claude-backup/' + 'a'.repeat(2100),
  ];
  for (const u of deny) {
    assert.equal(about.isAllowedExternalUrl(u), null, String(u));
  }
  assert.equal(about.isAllowedExternalUrl('https://github.com/foo/bar/issues', { owner: 'foo', repo: 'bar' }), 'https://github.com/foo/bar/issues');
  assert.equal(about.isAllowedExternalUrl('https://github.com/DaHoH666/claude-backup/issues', { owner: 'foo', repo: 'bar' }), null);
});

test('maskHome скрывает домашний каталог и не портит остальное', () => {
  assert.equal(about.maskHome('путь: C:\\Users\\Bob\\.claude', 'C:\\Users\\Bob'), 'путь: ~\\.claude');
  assert.equal(about.maskHome('C:\\Users\\Bob', 'C:\\Users\\Bob'), '~');
  assert.equal(about.maskHome('текст без пути', 'C:\\Users\\Bob'), 'текст без пути');
  assert.equal(about.maskHome('c:\\users\\bob\\x', 'C:\\Users\\Bob'), process.platform === 'win32' ? '~\\x' : 'c:\\users\\bob\\x');
  assert.equal(about.maskHome('C:\\Users\\Bob', 'C:'), 'C:\\Users\\Bob');
  assert.equal(about.maskHome(null, 'C:\\Users\\Bob'), '');
  assert.equal(about.maskHome('a$1b', 'a$1'), '~b');
});

test('buildDiagnostics: версии, пути, маскировка домашнего каталога и отсутствие секретов', () => {
  const info = {
    appVersion: '1.2.0',
    platform: 'win32',
    osRelease: '10.0.26300',
    arch: 'x64',
    electronVersion: '45.7.0',
    chromeVersion: '144.0.0.0',
    nodeVersion: '24.0.0',
    isPackaged: true,
    cli: { found: true, version: '2.1.351', supported: true, minSupported: '2.1.351', path: 'C:\\Users\\Bob\\AppData\\claude.exe' },
    claudeDir: 'C:\\Users\\Bob\\.claude',
    claudeJsonPath: 'C:\\Users\\Bob\\.claude.json',
    backupFormatVersion: 2,
    manifestVersion: 2,
    lastError: { code: 'E_SAVE', status: 500, route: 'save', message: 'не удалось записать' },
    homeDir: 'C:\\Users\\Bob',
  };
  const text = about.buildDiagnostics(info);
  const lines = text.split('\n');
  assert.equal(lines[0], 'Claude Backup: 1.2.0');
  assert.ok(lines.includes('ОС: win32 10.0.26300 (x64)'));
  assert.ok(lines.includes('Electron: 45.7.0'));
  assert.ok(lines.includes('Chromium: 144.0.0.0'));
  assert.ok(lines.includes('Node.js: 24.0.0'));
  assert.ok(lines.includes('Режим: установленная сборка'));
  assert.ok(lines.includes('Claude Code CLI: найден, версия 2.1.351'));
  assert.ok(lines.includes('CLI путь: ~\\AppData\\claude.exe'));
  assert.ok(lines.includes('Каталог настроек: ~\\.claude'));
  assert.ok(lines.includes('Файл MCP: ~\\.claude.json'));
  assert.ok(lines.includes('Формат бэкапа: v2'));
  assert.ok(lines.includes('Открытый бэкап: формат v2'));
  assert.ok(lines.includes('Последняя ошибка: E_SAVE (HTTP 500) · save'));
  assert.ok(lines.includes('Текст ошибки: не удалось записать'));
  assert.equal(lines.at(-1), 'Ключи и содержимое MCP-серверов в диагностику не включаются.');
  assert.equal(text.toLowerCase().includes('c:\\users\\bob'), false);

  const minimal = about.buildDiagnostics({ cli: { found: false } });
  const minLines = minimal.split('\n');
  assert.ok(minLines.includes('Claude Code CLI: не найден'));
  assert.ok(minLines.includes('Последняя ошибка: нет'));
  assert.ok(minLines.some((l) => l.startsWith('Claude Backup:')));
  assert.equal(minimal.includes('\n\n'), false);
  assert.ok(about.buildDiagnostics({ lastError: 'старая ошибка' }).includes('Последняя ошибка: старая ошибка'));
  assert.ok(about.buildDiagnostics({ cli: { found: true, version: null, supported: false, minSupported: '2.1.351' } }).includes('(ниже минимальной 2.1.351)'));
});
