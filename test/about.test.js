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

test('checkForUpdates: таймер реально прерывает зависший fetch и чтение тела', async () => {
  let aborted = false;
  const hangingFetch = (url, o) => {
    return new Promise((resolve, reject) => {
      o.signal.addEventListener('abort', () => {
        aborted = true;
        const err = new Error('aborted');
        err.name = 'AbortError';
        reject(err);
      });
    });
  };
  const res = await about.checkForUpdates({ fetchImpl: hangingFetch, currentVersion: '1.0.0', timeoutMs: 30 });
  assert.deepEqual(res, { ok: false, error: 'Истекло время ожидания ответа GitHub' });
  assert.equal(aborted, true);

  // Тело, которое не отдаёт данные, тоже должно прерываться по таймеру.
  let bodyAborted = false;
  let cancelled = false;
  const hangingBody = (url, o) => Promise.resolve({
    ok: true,
    status: 200,
    body: {
      getReader() {
        return {
          read() {
            return new Promise((resolve, reject) => {
              o.signal.addEventListener('abort', () => {
                bodyAborted = true;
                const err = new Error('aborted');
                err.name = 'AbortError';
                reject(err);
              });
            });
          },
          async cancel() { cancelled = true; },
          releaseLock() {},
        };
      },
    },
  });
  const res2 = await about.checkForUpdates({ fetchImpl: hangingBody, currentVersion: '1.0.0', timeoutMs: 30 });
  assert.deepEqual(res2, { ok: false, error: 'Истекло время ожидания ответа GitHub' });
  assert.equal(bodyAborted, true);

  // Потоковый лимит: после превышения лимита чтение прекращается и reader отменяется.
  let reads = 0;
  const flood = async () => ({
    ok: true,
    status: 200,
    body: {
      getReader() {
        return {
          async read() {
            reads += 1;
            if (reads > 100) throw new Error('чтение не остановилось после лимита');
            return { done: false, value: new Uint8Array(65536).fill(120) };
          },
          async cancel() { cancelled = true; },
          releaseLock() {},
        };
      },
    },
  });
  const res3 = await about.checkForUpdates({ fetchImpl: flood, currentVersion: '1.0.0', timeoutMs: 1000 });
  assert.deepEqual(res3, { ok: false, error: 'Слишком большой ответ GitHub' });
  assert.equal(cancelled, true);
  assert.ok(reads <= 20, `прочитано чанков: ${reads}`);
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
  // Пути с прямыми слэшами и JSON-экранированием тоже скрываются.
  assert.equal(about.maskHome('путь: C:/Users/Bob/.claude', 'C:\\Users\\Bob'), 'путь: ~/.claude');
  assert.equal(about.maskHome('{"cwd":"C:\\\\Users\\\\Bob\\\\proj"}', 'C:\\Users\\Bob'), '{"cwd":"~\\\\proj"}');
  assert.equal(about.maskHome('C:\\Users\\Bob\\x', 'C:\\Users\\Bob\\'), '~\\x');
});

test('maskSecrets скрывает ключи и токены в тексте ошибок', () => {
  assert.equal(about.maskSecrets(''), '');
  assert.equal(about.maskSecrets('ключ sk-ant-api03-abcdef123456 отклонён'), 'ключ sk-•••• отклонён');
  assert.equal(about.maskSecrets('Authorization: Bearer abcdef1234567890'), 'Authorization: Bearer ••••');
  assert.equal(about.maskSecrets('sk-proj-1234567890abcdef'), 'sk-••••');
  assert.equal(about.maskSecrets('ANTHROPIC_API_KEY=sk-ant-secret123456'), 'ANTHROPIC_API_KEY=••••');
  assert.equal(about.maskSecrets('ANTHROPIC_AUTH_TOKEN: tok_1234567890'), 'ANTHROPIC_AUTH_TOKEN=••••');
  assert.equal(about.maskSecrets('GITHUB_TOKEN=ghp_abcdef123456 и OPENAI_API_KEY: abcdef'), 'GITHUB_TOKEN=•••• и OPENAI_API_KEY=••••');
  assert.equal(about.maskSecrets('обычный текст без секретов'), 'обычный текст без секретов');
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

  // Ключи и токены в тексте ошибки не попадают в диагностику.
  const withSecrets = about.buildDiagnostics({
    homeDir: 'C:\\Users\\Bob',
    lastError: { code: 'E_CLI', route: 'scan', message: 'spawn failed: Authorization Bearer TopSecretToken12345 for C:/Users/Bob/.claude' },
  });
  assert.equal(withSecrets.includes('TopSecretToken12345'), false);
  assert.match(withSecrets, /Bearer ••••/);
  assert.equal(withSecrets.includes('C:/Users/Bob'), false);
  assert.equal(withSecrets.includes('C:\\Users\\Bob'), false);

  // Секреты из MCP-URL, переменных окружения и ключей не утекают даже вместе с данными MCP.
  const withMcp = about.buildDiagnostics({
    homeDir: 'C:\\Users\\Bob',
    cli: { found: true, version: '2.1.351', supported: true, path: 'C:\\Users\\Bob\\bin\\claude.exe' },
    lastError: {
      code: 'E_MCP',
      route: 'scan',
      message: 'mcp add https://mcp.example/mcp?token=MCPSecretToken987654 ANTHROPIC_API_KEY=sk-ant-FullSecretKey123456 sk-proj-AnotherSecret654321',
    },
    mcpServers: { ctx: { url: 'https://mcp.example/mcp?token=MCPSecretToken987654', headers: { Authorization: 'Bearer MCPSecretToken987654' } } },
  });
  for (const secret of ['MCPSecretToken987654', 'sk-ant-FullSecretKey123456', 'AnotherSecret654321', 'C:\\Users\\Bob']) {
    assert.equal(withMcp.includes(secret), false, secret);
  }
  assert.match(withMcp, /ANTHROPIC_API_KEY=••••/);
  assert.match(withMcp, /sk-••••/);
});

test('checkForUpdates: потоковый лимит ответа, отмена чтения и пробелы в tag_name', async () => {
  let cancelled = false;
  const bigStream = async () => ({
    ok: true,
    status: 200,
    body: {
      getReader() {
        let sent = 0;
        return {
          async read() {
            if (sent === 0) {
              sent += 1;
              return { done: false, value: new TextEncoder().encode('x'.repeat(200000)) };
            }
            if (sent === 1) {
              sent += 1;
              return { done: false, value: new TextEncoder().encode('y'.repeat(200000)) };
            }
            return { done: true, value: undefined };
          },
          async cancel() { cancelled = true; },
          releaseLock() {},
        };
      },
    },
  });
  const big = await about.checkForUpdates({ fetchImpl: bigStream, currentVersion: '1.0.0', timeoutMs: 1000 });
  assert.deepEqual(big, { ok: false, error: 'Слишком большой ответ GitHub' });
  assert.equal(cancelled, true);

  const encoder = new TextEncoder();
  const payload = encoder.encode(JSON.stringify({ tag_name: '  v1.3.0  ', html_url: 'https://github.com/DaHoH666/claude-backup/releases/tag/v1.3.0', body: 'ok' }));
  const streamed = await about.checkForUpdates({
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      body: {
        getReader() {
          const half = Math.floor(payload.length / 2);
          const parts = [payload.slice(0, half), payload.slice(half)];
          let i = 0;
          return {
            async read() {
              if (i >= parts.length) return { done: true, value: undefined };
              return { done: false, value: parts[i++] };
            },
            async cancel() {},
            releaseLock() {},
          };
        },
      },
    }),
    currentVersion: '1.2.0',
  });
  // Половинки многобайтового UTF-8 не должны ломать декодирование: здесь только ASCII,
  // но проверяем, что потоковое чтение и trim работают.
  assert.equal(streamed.ok, true);
  assert.equal(streamed.latest, '1.3.0');
  assert.equal(streamed.tag, 'v1.3.0');
  assert.equal(streamed.url, 'https://github.com/DaHoH666/claude-backup/releases/tag/v1.3.0');
});

test('checkForUpdates: потоковое чтение собирает многобайтовый UTF-8 из нескольких чанков', async () => {
  const json = JSON.stringify({ tag_name: 'v1.3.0', html_url: 'https://github.com/DaHoH666/claude-backup/releases/tag/v1.3.0', body: 'Привет, мир — обновление 🚀' });
  const bytes = new TextEncoder().encode(json);
  const chunks = [];
  for (let i = 0; i < bytes.length; i += 7) chunks.push(bytes.slice(i, i + 7));
  let idx = 0;
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    body: {
      getReader() {
        return {
          async read() {
            if (idx >= chunks.length) return { done: true, value: undefined };
            return { done: false, value: chunks[idx++] };
          },
          async cancel() {},
          releaseLock() {},
        };
      },
    },
  });
  const res = await about.checkForUpdates({ fetchImpl, currentVersion: '1.2.0' });
  assert.equal(res.ok, true);
  assert.equal(res.notes, 'Привет, мир — обновление 🚀');
  assert.equal(res.latest, '1.3.0');
});

test('checkForUpdates: ошибки HTTP не читают тело ответа', async () => {
  let read = false;
  const res = await about.checkForUpdates({
    fetchImpl: async () => ({
      ok: false,
      status: 500,
      text: async () => { read = true; return 'boom'; },
      body: { getReader() { read = true; return { async read() { return { done: true }; }, async cancel() {}, releaseLock() {} }; } },
    }),
    currentVersion: '1.0.0',
  });
  assert.deepEqual(res, { ok: false, error: 'GitHub вернул ошибку 500' });
  assert.equal(read, false);
});

test('buildDiagnostics: домашний путь маскируется до обрезки текста ошибки', () => {
  const home = 'C:\\Users\\Bob';
  const longPrefix = 'x'.repeat(200);
  const msg = longPrefix + ' упал путь C:\\Users\\Bob\\AppData\\секрет sk-ant-abcdef123456';
  const out = about.buildDiagnostics({ homeDir: home, lastError: { code: 'E', message: msg } });
  assert.equal(out.toLowerCase().includes('c:\\users\\bob'), false);
  assert.equal(out.includes('sk-ant-abcdef123456'), false);
  assert.ok(out.includes('sk-••••'));
  const slashMsg = 'ошибка в C:/Users/Bob/.claude/settings и C:\\Users\\Bob\\x';
  const out2 = about.buildDiagnostics({ homeDir: home, lastError: slashMsg });
  assert.equal(out2.includes('C:/Users/Bob'), false);
  assert.equal(out2.toLowerCase().includes('c:\\users\\bob'), false);
  // Управляющие символы и переводы строк в тексте ошибки не добавляют строк в диагностику.
  const injected = about.buildDiagnostics({ homeDir: home, lastError: { code: 'E\nFAKE', route: 'r\r\nx', message: 'a\nClaude Backup: 9.9.9\u001b[31m' } });
  const lines = injected.split('\n');
  assert.equal(lines.some((l) => l === 'Claude Backup: 9.9.9'), false);
  assert.equal(lines.filter((l) => l.startsWith('Текст ошибки:')).length, 1);
  assert.ok(lines.includes('Текст ошибки: a Claude Backup: 9.9.9 [31m'));
  assert.ok(lines.includes('Последняя ошибка: E FAKE · r  x'));
});
