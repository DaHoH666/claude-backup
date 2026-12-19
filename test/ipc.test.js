'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ipc = require('../src/main/ipc.js');
const { FORMAT_VERSION } = require('../src/main/manifest.js');

function tmpDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-ipc-'));
  t.after(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {}
  });
  return dir;
}

function makeCtx(t, over = {}) {
  const { service: serviceOver, ...rest } = over;
  const dir = tmpDir(t);
  const calls = {
    saveDialog: [],
    openDialog: [],
    msgBox: [],
    openExternal: [],
    writeText: [],
    preview: [],
    restore: [],
    unlock: [],
  };
  const service = {
    detectCli: async () => ({ found: true, version: '2.1.0', supported: true }),
    scan: () => ({ ok: true, skills: [] }),
    createBackupText: async () => ({
      text: '{"formatVersion":2}',
      fileName: 'claude-backup-2026-12-19.json',
      encrypted: false,
    }),
    unlockBackup: async (text, password) => {
      calls.unlock.push({ text, password });
      return { ok: false, error: 'Неверный пароль' };
    },
    previewRestore: async (manifest, opts) => {
      calls.preview.push({ manifest, opts });
      return { ok: true, steps: [], warnings: [] };
    },
    restore: async (manifest, opts, onEvent, extra) => {
      calls.restore.push({ manifest, opts, onEvent, extra });
      return { ok: true, summary: { ok: 0, skipped: 0, failed: 0 }, items: [], verification: [], warnings: [] };
    },
    ...(serviceOver || {}),
  };
  const deps = {
    fs,
    path,
    os: { ...os, release: () => '10.0.26100' },
    platform: 'win32',
    arch: 'x64',
    appVersion: '1.2.1',
    electronVersion: '40.0.0',
    chromeVersion: '140.0.0',
    nodeVersion: '24.0.0',
    isPackaged: true,
    homeDir: () => dir,
    documentsDir: () => dir,
    getWindow: () => null,
    service,
    showSaveDialog: async (_win, opts) => {
      calls.saveDialog.push(opts);
      return { canceled: true };
    },
    showOpenDialog: async (_win, opts) => {
      calls.openDialog.push(opts);
      return { canceled: true };
    },
    showMessageBox: async (_win, opts) => {
      calls.msgBox.push(opts);
      return { response: 1 };
    },
    shell: {
      openExternal: async (u) => {
        calls.openExternal.push(u);
      },
    },
    clipboard: {
      writeText: (text) => {
        calls.writeText.push(text);
      },
    },
    checkForUpdates: async (args) => ({ ok: true, hasUpdate: false, current: '1.2.1', args }),
    buildDiagnostics: () => 'DIAG',
    isAllowedExternalUrl: (u) =>
      u === 'https://github.com/DaHoH666/claude-backup/releases' ? u : null,
    validateManifest: () => ({ ok: true }),
    now: () => new Date('2026-12-19T12:00:00.000Z'),
    ...rest,
    service,
  };
  const ctrl = ipc.createIpc(deps);
  return { dir, calls, deps, ctrl };
}

async function withOpenedBackup(t, over = {}, manifest = { formatVersion: 2, skills: [] }) {
  const ctx = makeCtx(t, {
    parseManifest: () => ({ ok: true, manifest, warnings: [], integrity: { present: true, valid: true } }),
    ...over,
  });
  const file = path.join(ctx.dir, 'backup.json');
  fs.writeFileSync(file, '{}');
  const res = ctx.ctrl.readBackupFile(file);
  assert.equal(res.ok, true);
  return { ...ctx, res, manifest };
}

test('isLocalFileInputPath: win32 принимает только локальные абсолютные пути', () => {
  const ok = (p) => ipc.isLocalFileInputPath(p, 'win32');
  assert.equal(ok('C:\\Users\\u\\backup.json'), true);
  assert.equal(ok('C:/Users/u/backup.json'), true);
  assert.equal(ok('d:\\b.json'), true);
  const bad = [
    '',
    'backup.json',
    'C:backup.json',
    'C:\\',
    'C:\\\\server',
    '\\\\server\\share\\b.json',
    '\\\\?\\C:\\b.json',
    '\\\\.\\C:\\b.json',
    'C:\\a\\..\\b.json',
    'C:\\a\\.\\b.json',
    'C:\\a\\b\u0000.json',
    'C:\\a|b.json',
    'C:\\a<b.json',
    'C:\\a\nb.json',
    'C:\\' + 'a'.repeat(4096),
    123,
    null,
    undefined,
  ];
  for (const value of bad) assert.equal(ok(value), false, JSON.stringify(value));
});

test('isLocalFileInputPath: posix принимает только локальные абсолютные пути', () => {
  const ok = (p) => ipc.isLocalFileInputPath(p, 'posix');
  assert.equal(ok('/home/u/backup.json'), true);
  for (const value of ['', 'backup.json', '//srv/share/b.json', '/home/../b.json', '/home/./b.json', '/', '/home//b.json', '/home/\u0000b.json', 5]) {
    assert.equal(ok(value), false, JSON.stringify(value));
  }
});

test('readFileBounded: читает файл, ограничивает размер и отклоняет не-файлы', (t) => {
  const dir = tmpDir(t);
  try {
    const file = path.join(dir, 'a.json');
    fs.writeFileSync(file, '{"a":1}');
    assert.deepEqual(ipc.readFileBounded(fs, file, 100), { ok: true, text: '{"a":1}' });

    const tooBig = ipc.readFileBounded(fs, file, 3);
    assert.equal(tooBig.ok, false);
    assert.match(tooBig.error, /слишком большой/);

    const missing = ipc.readFileBounded(fs, path.join(dir, 'no.json'), 100);
    assert.equal(missing.ok, false);
    assert.match(missing.error, /Не удалось прочитать файл/);

    const notFile = ipc.readFileBounded({ ...fs, fstatSync: () => ({ isFile: () => false, size: 0 }) }, file, 100);
    assert.deepEqual(notFile, { ok: false, error: 'Это не файл бэкапа' });

    // Файл вырос после fstat: чтение всё равно упирается в лимит.
    const grew = ipc.readFileBounded(
      {
        ...fs,
        fstatSync: (fd) => ({ ...fs.fstatSync(fd), size: 1, isFile: () => true }),
      },
      file,
      4
    );
    assert.equal(grew.ok, false);
    assert.match(grew.error, /слишком большой/);

    const empty = path.join(dir, 'e.json');
    fs.writeFileSync(empty, '');
    assert.deepEqual(ipc.readFileBounded(fs, empty, 10), { ok: true, text: '' });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('writeFileAtomic: атомарная запись, при сбое rename старый файл цел и временный удалён', (t) => {
  const dir = tmpDir(t);
  try {
    const target = path.join(dir, 'out.json');
    ipc.writeFileAtomic(fs, target, 'привет');
    assert.equal(fs.readFileSync(target, 'utf8'), 'привет');
    assert.deepEqual(fs.readdirSync(dir).filter((n) => n.includes('.tmp-')), []);

    fs.writeFileSync(target, 'old');
    const failFs = {
      ...fs,
      renameSync: () => {
        const err = new Error('rename boom');
        err.code = 'EPERM';
        throw err;
      },
    };
    assert.throws(() => ipc.writeFileAtomic(failFs, target, 'new'), /rename boom/);
    assert.equal(fs.readFileSync(target, 'utf8'), 'old');
    assert.deepEqual(fs.readdirSync(dir).filter((n) => n.includes('.tmp-')), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('stripControlChars, sanitizeError, formatMcpConfirmation', () => {
  assert.equal(ipc.stripControlChars('a\u001b[31mb\u0000c'), 'a b c');
  assert.equal(ipc.sanitizeError(new Error('boom\u001b[31m red')), 'boom  red');
  assert.equal(ipc.sanitizeError(''), 'Неизвестная ошибка');
  assert.equal(ipc.sanitizeError('x'.repeat(600)).length, 500);
  const many = Array.from({ length: 55 }, (_, i) => 's' + i);
  const msg = ipc.formatMcpConfirmation(many);
  assert.ok(msg.includes('s49'));
  assert.equal(msg.includes('s50'), false);
  assert.ok(msg.includes('и ещё 5'));
  assert.ok(ipc.formatMcpConfirmation(['a\u001b[31mb']).includes('a b'));
});

test('registerIpc: отклоняет недоверенный sender и регистрирует все каналы', async () => {
  const registered = new Map();
  const fakeIpc = { handle: (channel, fn) => registered.set(channel, fn) };
  let trusted = false;
  const seenPaths = [];
  const ctrl = ipc.registerIpc(fakeIpc, {
    isTrustedSender: (event, win, indexFile) => {
      seenPaths.push(indexFile);
      return trusted;
    },
    getWindow: () => null,
    service: { scan: () => ({ ok: true }) },
    appVersion: '1.2.1',
  });
  assert.equal(registered.size, ipc.CHANNELS.length);
  for (const name of ipc.CHANNELS) assert.ok(registered.has('claude-backup:' + name), name);

  const infoHandler = registered.get('claude-backup:info');
  assert.deepEqual(await infoHandler({}), { ok: false, error: 'Доступ запрещён' });
  assert.equal(seenPaths[0], ipc.INDEX_FILE);

  trusted = true;
  const info = await infoHandler({});
  assert.equal(info.ok, true);
  assert.equal(info.version, '1.2.1');
  assert.equal(info.formatVersion, FORMAT_VERSION);

  const scan = await registered.get('claude-backup:scan')({});
  assert.deepEqual(scan, { ok: true });
  void ctrl;
});

test('registerIpc: исключение обработчика превращается в безопасную ошибку', async () => {
  const registered = new Map();
  const fakeIpc = { handle: (channel, fn) => registered.set(channel, fn) };
  ipc.registerIpc(fakeIpc, {
    isTrustedSender: () => true,
    getWindow: () => null,
    service: {
      scan: () => {
        throw new Error('scan\u001b[31m fail');
      },
    },
  });
  const res = await registered.get('claude-backup:scan')({});
  assert.deepEqual(res, { ok: false, error: 'scan  fail' });
});

test('info возвращает сведения о сборке', async (t) => {
  const { ctrl } = makeCtx(t);
  const info = await ctrl.handlers.info({});
  assert.deepEqual(info, {
    ok: true,
    version: '1.2.1',
    platform: 'win32',
    arch: 'x64',
    repoUrl: 'https://github.com/DaHoH666/claude-backup',
    releasesUrl: 'https://github.com/DaHoH666/claude-backup/releases',
    issuesUrl: 'https://github.com/DaHoH666/claude-backup/issues',
    formatVersion: FORMAT_VERSION,
  });
});

test('scan и detect-cli санитизируют ошибки сервиса', async (t) => {
  const { ctrl } = makeCtx(t, {
    service: {
      scan: () => {
        throw new Error('scan\u001b[31m fail');
      },
      detectCli: async () => {
        throw new Error('cli\u0000 fail');
      },
    },
  });
  assert.deepEqual(ctrl.handlers.scan({}), { ok: false, error: 'scan  fail' });
  assert.deepEqual(await ctrl.handlers['detect-cli']({}), { ok: false, error: 'cli  fail' });
});

test('save: атомарно пишет файл и передаёт путь по умолчанию в documents', async (t) => {
  let created = null;
  let dialogOpts = null;
  let target = '';
  const ctx = makeCtx(t, {
    service: {
      createBackupText: async (selection, opts) => {
        created = { selection, opts };
        return { text: 'DATA', fileName: 'claude-backup-2026-12-19.json', encrypted: false };
      },
    },
    showSaveDialog: async (_win, opts) => {
      dialogOpts = opts;
      return { canceled: false, filePath: target };
    },
  });
  target = path.join(ctx.dir, 'saved.json');
  const res = await ctx.ctrl.handlers.save({}, { skillNames: ['a'] }, { password: null });
  assert.equal(res.ok, true);
  assert.equal(res.canceled, false);
  assert.equal(res.path, target);
  assert.equal(res.bytes, 4);
  assert.equal(res.encrypted, false);
  assert.equal(fs.readFileSync(target, 'utf8'), 'DATA');
  assert.deepEqual(created, { selection: { skillNames: ['a'] }, opts: { password: null } });
  assert.equal(dialogOpts.defaultPath, path.join(ctx.dir, 'claude-backup-2026-12-19.json'));
});

test('save: проверяет пароль, отмену диалога, безопасное имя файла и ошибки', async (t) => {
  let serviceCalled = false;
  const ctx1 = makeCtx(t, {
    service: {
      createBackupText: async () => {
        serviceCalled = true;
        return { text: 'x', fileName: 'x.json', encrypted: true };
      },
    },
  });
  const badPwd = await ctx1.ctrl.handlers.save({}, {}, { password: 'short' });
  assert.equal(badPwd.ok, false);
  assert.equal(badPwd.code, 'INVALID_PASSWORD');
  assert.match(badPwd.error, /не короче 8/);
  assert.equal(serviceCalled, false);

  let dialogOpts = null;
  const ctx2 = makeCtx(t, {
    service: {
      createBackupText: async () => ({ text: 'x', fileName: '../../evil.json', encrypted: true }),
    },
    showSaveDialog: async (_win, opts) => {
      dialogOpts = opts;
      return { canceled: true };
    },
  });
  assert.deepEqual(await ctx2.ctrl.handlers.save({}, {}, {}), { canceled: true });
  assert.equal(dialogOpts.defaultPath, path.join(ctx2.dir, 'claude-backup.json'));

  const ctx3 = makeCtx(t, {
    service: {
      createBackupText: async () => {
        throw new Error('boom\u001b[31m red');
      },
    },
  });
  const crashed = await ctx3.ctrl.handlers.save({}, {}, {});
  assert.deepEqual(crashed, { ok: false, error: 'boom  red' });

  const ctx4 = makeCtx(t, {
    showSaveDialog: async () => ({ canceled: false, filePath: path.join(tmpDir(t), 'nope', 'x.json') }),
  });
  const writeFail = await ctx4.ctrl.handlers.save({}, {}, {});
  assert.equal(writeFail.ok, false);
  assert.equal(writeFail.code, 'SAVE_FAILED');
  assert.ok(writeFail.error.startsWith('Не удалось сохранить файл: '));
  assert.equal(/[\u0000-\u001f]/.test(writeFail.error), false);
});

test('open: читает файл из диалога, хранит manifest в main и выдаёт id', async (t) => {
  const manifest = { formatVersion: 2, createdAt: '2026-12-19T00:00:00.000Z', skills: [] };
  let parsedText = null;
  const ctx = makeCtx(t, {
    parseManifest: (text) => {
      parsedText = text;
      return { ok: true, manifest, warnings: ['w1'], integrity: { present: true, valid: true } };
    },
  });
  const file = path.join(ctx.dir, 'b.json');
  fs.writeFileSync(file, '{"raw":1}');
  const ctrl = ipc.createIpc({
    ...ctx.deps,
    showOpenDialog: async () => ({ canceled: false, filePaths: [file] }),
  });
  const res = await ctrl.handlers.open({});
  assert.equal(res.ok, true);
  assert.equal(typeof res.id, 'string');
  assert.notEqual(res.id.length, 0);
  assert.deepEqual(res.manifest, manifest);
  assert.deepEqual(res.warnings, ['w1']);
  assert.deepEqual(res.integrity, { present: true, valid: true });
  assert.equal(res.fileName, 'b.json');
  assert.equal(parsedText, '{"raw":1}');
  assert.equal(ctrl.state.openedBackup.id, res.id);
  assert.equal(ctrl.getOpened(res.id).manifest, manifest);
  assert.equal(ctrl.getOpened('b1-other'), null);
  assert.equal(ctrl.getOpened(null), null);
});

test('open: отмена сохраняет состояние, ошибка формата очищает прошлый бэкап', async (t) => {
  const manifest = { formatVersion: 2 };
  let nextDialog = { canceled: true };
  let nextParse = { ok: true, manifest, warnings: [], integrity: null };
  const ctx = makeCtx(t, { parseManifest: () => nextParse });
  const file = path.join(ctx.dir, 'b.json');
  fs.writeFileSync(file, '{}');
  const ctrl = ipc.createIpc({
    ...ctx.deps,
    showOpenDialog: async () => nextDialog,
  });
  nextDialog = { canceled: false, filePaths: [file] };
  const first = await ctrl.handlers.open({});
  assert.equal(first.ok, true);

  nextDialog = { canceled: true };
  assert.deepEqual(await ctrl.handlers.open({}), { canceled: true });
  assert.equal(ctrl.state.openedBackup.id, first.id);

  nextDialog = { canceled: false, filePaths: [file] };
  nextParse = { ok: false, error: 'Плохой\u001b[0m файл' };
  const bad = await ctrl.handlers.open({});
  assert.deepEqual(bad, { ok: false, error: 'Плохой  файл', fileName: 'b.json' });
  assert.equal(ctrl.state.openedBackup, null);
  assert.equal(ctrl.state.pendingEncrypted, null);
  assert.equal(ctrl.getOpened(first.id), null);
});

test('open: зашифрованный файл возвращает unlockId и хранит шифртекст в main', async (t) => {
  const ctx = makeCtx(t, {
    parseManifest: () => ({ ok: false, encrypted: true, error: 'encrypted' }),
  });
  const file = path.join(ctx.dir, 'enc.json');
  fs.writeFileSync(file, '{"encrypted":true}');
  const ctrl = ipc.createIpc({
    ...ctx.deps,
    showOpenDialog: async () => ({ canceled: false, filePaths: [file] }),
  });
  const res = await ctrl.handlers.open({});
  assert.equal(res.ok, false);
  assert.equal(res.encrypted, true);
  assert.equal(typeof res.unlockId, 'string');
  assert.equal(res.fileName, 'enc.json');
  assert.equal(res.error, 'Файл зашифрован паролем. Введите пароль для открытия.');
  assert.equal(ctrl.state.openedBackup, null);
  assert.equal(ctrl.state.pendingEncrypted.id, res.unlockId);
  assert.equal(ctrl.state.pendingEncrypted.text, '{"encrypted":true}');
  assert.equal(ctrl.state.pendingEncrypted.fileName, 'enc.json');
});

test('open-dropped: проверяет локальный путь и читает файл', (t) => {
  const manifest = { formatVersion: 2 };
  const ctx = makeCtx(t, {
    platform: process.platform,
    parseManifest: () => ({ ok: true, manifest, warnings: [], integrity: null }),
  });
  const file = path.join(ctx.dir, 'drop.json');
  fs.writeFileSync(file, '{}');
  const ok = ctx.ctrl.handlers['open-dropped']({}, file);
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.manifest, manifest);
  assert.equal(ctx.ctrl.state.openedBackup.id, ok.id);

  for (const bad of [
    'relative.json',
    '\\\\server\\share\\b.json',
    '\\\\?\\C:\\b.json',
    'C:\\a\\..\\b.json',
    '/etc/passwd',
    'C:\\a\u0000.json',
    '/a\u0000.json',
    '',
    null,
    123,
  ]) {
    if (typeof bad === 'string' && bad === file) continue;
    const res = ctx.ctrl.handlers['open-dropped']({}, bad);
    assert.deepEqual(res, { ok: false, error: 'Некорректный путь к файлу' }, JSON.stringify(bad));
  }
});

test('open-dropped: несуществующий локальный файл даёт безопасную ошибку', (t) => {
  const ctx = makeCtx(t, { platform: process.platform });
  const missing = path.join(ctx.dir, 'missing.json');
  const res = ctx.ctrl.handlers['open-dropped']({}, missing);
  assert.equal(res.ok, false);
  assert.match(res.error, /Не удалось прочитать файл/);
});

test('unlock: проверяет id, пароль, ошибки и успешную расшифровку', async (t) => {
  const manifest2 = { formatVersion: 2, skills: [] };
  let unlockResult = { ok: false, error: 'Неверный пароль' };
  const ctx = makeCtx(t, {
    parseManifest: () => ({ ok: false, encrypted: true, error: 'enc' }),
    service: {
      unlockBackup: async (text, password) => {
        ctx.calls.unlock.push({ text, password });
        return unlockResult;
      },
    },
  });
  const file = path.join(ctx.dir, 'enc.json');
  fs.writeFileSync(file, '{"enc":1}');
  const opened = ctx.ctrl.readBackupFile(file);
  const id = opened.unlockId;
  assert.equal(typeof id, 'string');

  assert.equal((await ctx.ctrl.handlers.unlock({}, 'nope', 'password1')).code, 'UNLOCK_STALE');
  assert.deepEqual(await ctx.ctrl.handlers.unlock({}, id, ''), { ok: false, error: 'Введите пароль' });
  assert.deepEqual(await ctx.ctrl.handlers.unlock({}, id, 'x'.repeat(1025)), {
    ok: false,
    error: 'Слишком длинный пароль',
  });
  assert.equal(ctx.ctrl.state.pendingEncrypted.id, id);

  const wrong = await ctx.ctrl.handlers.unlock({}, id, 'password1');
  assert.deepEqual(wrong, { ok: false, error: 'Неверный пароль', code: 'UNLOCK_FAILED' });
  assert.equal(ctx.ctrl.state.pendingEncrypted.id, id);
  assert.equal(ctx.calls.unlock[0].text, '{"enc":1}');
  assert.equal(ctx.calls.unlock[0].password, 'password1');

  // Чужой id в cancel-unlock не сбрасывает ожидающий файл.
  ctx.ctrl.handlers['cancel-unlock']({}, 'other-id');
  assert.equal(ctx.ctrl.state.pendingEncrypted.id, id);

  unlockResult = { ok: true, manifest: manifest2, warnings: ['w'], integrity: { present: true, valid: true } };
  const ok = await ctx.ctrl.handlers.unlock({}, id, 'password2');
  assert.equal(ok.ok, true);
  assert.equal(typeof ok.id, 'string');
  assert.notEqual(ok.id, id);
  assert.deepEqual(ok.manifest, manifest2);
  assert.deepEqual(ok.warnings, ['w']);
  assert.deepEqual(ok.integrity, { present: true, valid: true });
  assert.equal(ok.fileName, 'enc.json');
  assert.equal(ctx.ctrl.state.pendingEncrypted, null);
  assert.equal(ctx.ctrl.state.openedBackup.id, ok.id);
  assert.equal(ctx.calls.unlock[1].password, 'password2');

  const again = await ctx.ctrl.handlers.unlock({}, id, 'password2');
  assert.equal(again.code, 'UNLOCK_STALE');
});

test('unlock: cancel-unlock отменяет ожидание и игнорирует поздний результат', async (t) => {
  let resolveUnlock;
  const gate = new Promise((r) => {
    resolveUnlock = r;
  });
  const ctx = makeCtx(t, {
    parseManifest: () => ({ ok: false, encrypted: true, error: 'enc' }),
    service: { unlockBackup: () => gate },
  });
  const file = path.join(ctx.dir, 'enc.json');
  fs.writeFileSync(file, '{"enc":1}');
  const id = ctx.ctrl.readBackupFile(file).unlockId;

  const pending = ctx.ctrl.handlers.unlock({}, id, 'password1');
  ctx.ctrl.handlers['cancel-unlock']({}, id);
  assert.equal(ctx.ctrl.state.pendingEncrypted, null);
  resolveUnlock({ ok: true, manifest: { formatVersion: 2 }, warnings: [], integrity: null });
  const res = await pending;
  assert.deepEqual(res, { ok: false, error: 'Открытие отменено', code: 'UNLOCK_CANCELLED' });
  assert.equal(ctx.ctrl.state.openedBackup, null);
});

test('unlock: расшифрованный manifest проходит повторную проверку и очищает pending только при успехе', async (t) => {
  const rawManifest = { formatVersion: 2, skills: [] };
  let parseResult = { ok: true, manifest: rawManifest, warnings: [], integrity: null };
  const ctx = makeCtx(t, {
    parseManifest: () => ({ ok: false, encrypted: true, error: 'enc' }),
    service: { unlockBackup: async () => ({ ok: true, manifest: rawManifest, warnings: [], integrity: null }) },
  });
  const file = path.join(ctx.dir, 'enc.json');
  fs.writeFileSync(file, '{"enc":1}');
  const id = ctx.ctrl.readBackupFile(file).unlockId;
  assert.equal(typeof id, 'string');

  let current = { ok: true, manifest: rawManifest, warnings: [], integrity: null };
  const ctrl2 = ipc.createIpc({
    ...ctx.deps,
    parseManifest: (text) => {
      if (text === '{"enc":1}') return { ok: false, encrypted: true, error: 'enc' };
      return parseResult;
    },
    service: { unlockBackup: async () => current },
  });
  const opened = ctrl2.readBackupFile(file);
  current = { ok: false, error: 'повреждён' };
  const bad = await ctrl2.handlers.unlock({}, opened.unlockId, 'password1');
  assert.deepEqual(bad, { ok: false, error: 'повреждён', code: 'UNLOCK_FAILED' });
  assert.equal(ctrl2.state.pendingEncrypted.id, opened.unlockId);

  current = { ok: true, manifest: rawManifest, warnings: [], integrity: null };
  parseResult = { ok: true, manifest: rawManifest, warnings: [], integrity: null };
  const good = await ctrl2.handlers.unlock({}, opened.unlockId, 'password1');
  assert.equal(good.ok, true);
  assert.deepEqual(good.manifest, rawManifest);
  assert.equal(ctrl2.state.pendingEncrypted, null);
});

test('preview-restore: требует актуальный id и игнорирует подменённый manifest', async (t) => {
  const { ctrl, calls, res, manifest } = await withOpenedBackup(t);
  const stale = await ctrl.handlers['preview-restore']({}, 'b1-deadbeef', {});
  assert.deepEqual(stale, { ok: false, code: 'STALE_BACKUP', error: 'Открытый бэкап устарел — откройте файл заново' });
  assert.equal(calls.preview.length, 0);

  const out = await ctrl.handlers['preview-restore']({}, res.id, {
    overwriteSkills: true,
    overwriteKeys: ['k', 5, '', 'k2'],
    replaceMcpKeys: ['mcp:a', ''],
    restoreProjectMcp: 1,
  });
  assert.equal(out.ok, true);
  assert.equal(calls.preview.length, 1);
  assert.equal(calls.preview[0].manifest, manifest);
  assert.deepEqual(calls.preview[0].opts, {
    overwriteSkills: true,
    overwriteKeys: ['k', 'k2'],
    replaceMcpKeys: ['mcp:a'],
    restoreProjectMcp: false,
  });
});

test('preview-restore: ошибка сервиса санитизируется', async (t) => {
  const { ctrl, res } = await withOpenedBackup(t, {
    service: {
      previewRestore: async () => {
        throw new Error('preview\u001b[31m fail');
      },
    },
  });
  const out = await ctrl.handlers['preview-restore']({}, res.id, {});
  assert.deepEqual(out, { ok: false, error: 'preview  fail' });
});

test('restore: подтверждение замены MCP через системный диалог', async (t) => {
  let answer = { response: 0 };
  const { ctrl, calls, res, deps } = await withOpenedBackup(t, {
    showMessageBox: async (_win, opts) => {
      calls.msgBox.push(opts);
      return answer;
    },
  });
  const canceled = await ctrl.handlers.restore({}, res.id, {
    replaceMcpKeys: ['mcp:github', 'mcp:fs'],
  });
  assert.deepEqual(canceled, { ok: false, canceled: true });
  assert.equal(calls.restore.length, 0);
  assert.equal(calls.msgBox.length, 1);
  const box = calls.msgBox[0];
  assert.equal(box.type, 'question');
  assert.deepEqual(box.buttons, ['Отмена', 'Заменить']);
  assert.equal(box.defaultId, 0);
  assert.equal(box.cancelId, 0);
  assert.equal(box.noLink, true);
  assert.ok(box.message.includes('github, fs'));
  assert.ok(box.message.includes('«claude mcp remove»'));

  answer = { response: 1 };
  const ok = await ctrl.handlers.restore({}, res.id, { replaceMcpKeys: ['mcp:github', 'mcp:fs'] });
  assert.equal(ok.ok, true);
  assert.equal(calls.restore.length, 1);
  assert.equal(calls.restore[0].manifest, res.manifest);
  assert.deepEqual(calls.restore[0].opts.replaceMcpKeys, ['mcp:github', 'mcp:fs']);
  assert.equal(calls.msgBox.length, 2);
});

test('restore: без replaceMcpKeys подтверждение не показывается', async (t) => {
  const { ctrl, calls, res } = await withOpenedBackup(t);
  const ok = await ctrl.handlers.restore({}, res.id, { overwriteSkills: true });
  assert.equal(ok.ok, true);
  assert.equal(calls.msgBox.length, 0);
  assert.equal(calls.restore.length, 1);
  assert.equal(calls.restore[0].opts.overwriteSkills, true);
});

test('restore: устаревший id, ошибка подтверждения и невалидный manifest', async (t) => {
  const { ctrl, calls, res } = await withOpenedBackup(t);
  assert.deepEqual(await ctrl.handlers.restore({}, 'bad-id', {}), {
    ok: false,
    code: 'STALE_BACKUP',
    error: 'Открытый бэкап устарел — откройте файл заново',
  });
  assert.equal(calls.restore.length, 0);

  const t2 = await withOpenedBackup(t, {
    showMessageBox: async () => {
      throw new Error('dialog\u001b[31m broken');
    },
  });
  const failedBox = await t2.ctrl.handlers.restore({}, t2.res.id, { replaceMcpKeys: ['mcp:x'] });
  assert.deepEqual(failedBox, { ok: false, error: 'Не удалось показать подтверждение: dialog  broken' });
  assert.equal(t2.calls.restore.length, 0);

  const t3 = await withOpenedBackup(t, { validateManifest: () => ({ ok: false, error: 'Плохой\u001b[31m manifest' }) });
  const invalid = await t3.ctrl.handlers.restore({}, t3.res.id, {});
  assert.deepEqual(invalid, { ok: false, error: 'Плохой  manifest' });
  assert.equal(t3.calls.restore.length, 0);
  void res;
});

test('restore: занятость, отмена, прогресс и сброс состояния', async (t) => {
  let release;
  let savedExtra = null;
  const gate = new Promise((r) => {
    release = r;
  });
  const { ctrl, res, dir } = await withOpenedBackup(t, {
    service: {
      restore: async (_manifest, _opts, onEvent, extra) => {
        savedExtra = extra;
        onEvent({ type: 'step-start', key: 'k', label: 'Шаг' });
        return gate;
      },
    },
  });
  const sent = [];
  const sender = {
    isDestroyed: () => false,
    send: (channel, payload) => sent.push([channel, payload]),
  };
  const pending = ctrl.handlers.restore({ sender }, res.id, {});
  assert.equal(ctrl.state.restoring, true);
  assert.deepEqual(await ctrl.handlers.restore({ sender }, res.id, {}), {
    ok: false,
    error: 'Восстановление уже выполняется',
  });
  assert.deepEqual(await ctrl.handlers.open({}), { ok: false, error: 'Дождитесь завершения восстановления' });
  assert.deepEqual(ctrl.handlers['open-dropped']({}, path.join(dir, 'x.json')), {
    ok: false,
    error: 'Дождитесь завершения восстановления',
  });
  assert.deepEqual(ctrl.handlers['cancel-restore']({}), { ok: true, cancelRequested: true });
  assert.equal(savedExtra.shouldCancel(), true);
  assert.deepEqual(sent, [['claude-backup:progress', { type: 'step-start', key: 'k', label: 'Шаг' }]]);

  release({ ok: true, summary: { ok: 0, skipped: 0, failed: 0 }, items: [], verification: [], warnings: [] });
  const report = await pending;
  assert.equal(report.ok, true);
  assert.equal(ctrl.state.restoring, false);
  assert.equal(savedExtra.shouldCancel(), false);
  assert.deepEqual(ctrl.handlers['cancel-restore']({}), { ok: true, cancelRequested: false });
});

test('restore: разрушенный sender или падение send не ломают восстановление', async (t) => {
  const { ctrl, res } = await withOpenedBackup(t, {
    service: {
      restore: async (_manifest, _opts, onEvent) => {
        onEvent({ type: 'log', text: 'x' });
        return { ok: true, summary: { ok: 1, skipped: 0, failed: 0 }, items: [], verification: [], warnings: [] };
      },
    },
  });
  const destroyed = { isDestroyed: () => true, send: () => assert.fail('send must not be called') };
  assert.equal((await ctrl.handlers.restore({ sender: destroyed }, res.id, {})).ok, true);
  const throwing = {
    isDestroyed: () => false,
    send: () => {
      throw new Error('closed');
    },
  };
  assert.equal((await ctrl.handlers.restore({ sender: throwing }, res.id, {})).ok, true);
  assert.equal((await ctrl.handlers.restore({}, res.id, {})).ok, true);
});

test('save-report: дата в имени, атомарная запись и лимиты', async (t) => {
  let dialogOpts = null;
  let target = '';
  const ctx = makeCtx(t, {
    showSaveDialog: async (_win, opts) => {
      dialogOpts = opts;
      return { canceled: false, filePath: target };
    },
  });
  target = path.join(ctx.dir, 'report.txt');
  const res = await ctx.ctrl.handlers['save-report']({}, 'отчёт');
  assert.equal(res.ok, true);
  assert.equal(res.canceled, false);
  assert.equal(fs.readFileSync(target, 'utf8'), 'отчёт');
  assert.equal(dialogOpts.defaultPath, path.join(ctx.dir, 'claude-backup-report-2026-12-19.txt'));

  assert.deepEqual(await ctx.ctrl.handlers['save-report']({}, ''), { ok: false, error: 'Пустой отчёт' });
  assert.deepEqual(await ctx.ctrl.handlers['save-report']({}, 5), { ok: false, error: 'Пустой отчёт' });
  assert.deepEqual(await ctx.ctrl.handlers['save-report']({}, 'x'.repeat(ipc.MAX_TEXT_CHARS + 1)), {
    ok: false,
    error: 'Отчёт слишком большой',
  });
});

test('save-report: отмена диалога', async (t) => {
  const ctx = makeCtx(t);
  assert.deepEqual(await ctx.ctrl.handlers['save-report']({}, 'отчёт'), { canceled: true });
});

test('copy-text: проверяет вход и ошибки буфера обмена', async (t) => {
  const ctx = makeCtx(t);
  assert.deepEqual(await ctx.ctrl.handlers['copy-text']({}, 'abc'), { ok: true });
  assert.deepEqual(ctx.calls.writeText, ['abc']);
  for (const bad of ['', 42, null, 'x'.repeat(ipc.MAX_TEXT_CHARS + 1)]) {
    assert.deepEqual(await ctx.ctrl.handlers['copy-text']({}, bad), {
      ok: false,
      error: 'Некорректный текст для копирования',
    });
  }
  const failing = makeCtx(t, {
    clipboard: {
      writeText: () => {
        throw new Error('clipboard\u001b[31m busy');
      },
    },
  });
  assert.deepEqual(await failing.ctrl.handlers['copy-text']({}, 'abc'), { ok: false, error: 'clipboard  busy' });
});

test('open-external: разрешает только проверенные ссылки', async (t) => {
  const ctx = makeCtx(t);
  const good = 'https://github.com/DaHoH666/claude-backup/releases';
  assert.deepEqual(await ctx.ctrl.handlers['open-external']({}, good), { ok: true });
  assert.deepEqual(ctx.calls.openExternal, [good]);
  assert.deepEqual(await ctx.ctrl.handlers['open-external']({}, 'https://evil.example/'), {
    ok: false,
    error: 'Ссылка не разрешена',
  });
  assert.equal(ctx.calls.openExternal.length, 1);
});

test('check-updates: передаёт fetchImpl и текущую версию', async (t) => {
  let seen = null;
  const fakeFetch = () => {};
  const ctx = makeCtx(t, {
    fetchImpl: fakeFetch,
    checkForUpdates: async (args) => {
      seen = args;
      return { ok: true, hasUpdate: true, latest: '1.2.1', current: '1.2.0' };
    },
  });
  const res = await ctx.ctrl.handlers['check-updates']({});
  assert.equal(res.hasUpdate, true);
  assert.equal(seen.currentVersion, '1.2.1');
  assert.equal(seen.fetchImpl, fakeFetch);
});

test('diagnostics: версия manifest из открытого бэкапа и санитизация lastError', async (t) => {
  let seen = null;
  const ctx = makeCtx(t, {
    buildDiagnostics: (info) => {
      seen = info;
      return 'DIAG';
    },
    service: { detectCli: async () => ({ found: true, version: '2.1.0', supported: true }) },
  });
  const res = await ctx.ctrl.handlers.diagnostics({}, {
    manifestVersion: 99,
    lastError: {
      code: 'E\u001b[31mX',
      route: 'r'.repeat(200),
      message: 'a'.repeat(500) + '\nnext',
      status: 7,
      extra: 'drop',
    },
  });
  assert.deepEqual(res, { ok: true, text: 'DIAG' });
  assert.equal(seen.manifestVersion, null);
  assert.equal(seen.lastError.code, 'E X');
  assert.equal(seen.lastError.route.length, 120);
  assert.equal(seen.lastError.message.length, 300);
  assert.equal(seen.lastError.message.includes('\n'), false);
  assert.equal(seen.lastError.status, 7);
  assert.equal(seen.lastError.extra, undefined);
  assert.equal(seen.homeDir, ctx.dir);
  assert.equal(seen.claudeDir, path.join(ctx.dir, '.claude'));
  assert.equal(seen.claudeJsonPath, path.join(ctx.dir, '.claude.json'));
  assert.equal(seen.backupFormatVersion, FORMAT_VERSION);
  assert.equal(seen.appVersion, '1.2.1');
  assert.equal(seen.platform, 'win32');

  let parseManifest = () => ({ ok: true, manifest: { formatVersion: 2 }, warnings: [], integrity: null });
  const ctrl2 = ipc.createIpc({
    ...ctx.deps,
    parseManifest: () => parseManifest(),
    buildDiagnostics: (info) => {
      seen = info;
      return 'DIAG2';
    },
  });
  const file = path.join(ctx.dir, 'b.json');
  fs.writeFileSync(file, '{}');
  ctrl2.readBackupFile(file);
  await ctrl2.handlers.diagnostics({}, { manifestVersion: 1 });
  assert.equal(seen.manifestVersion, 2);
  parseManifest = () => ({ ok: true, manifest: { formatVersion: 7 }, warnings: [], integrity: null });
  ctrl2.readBackupFile(file);
  await ctrl2.handlers.diagnostics({}, {});
  assert.equal(seen.manifestVersion, 7);
});

test('diagnostics: падение detectCli не ломает сбор', async (t) => {
  let seen = null;
  const ctx = makeCtx(t, {
    buildDiagnostics: (info) => {
      seen = info;
      return 'DIAG';
    },
    service: {
      detectCli: async () => {
        throw new Error('cli failed');
      },
    },
  });
  const res = await ctx.ctrl.handlers.diagnostics({}, null);
  assert.deepEqual(res, { ok: true, text: 'DIAG' });
  assert.deepEqual(seen.cli, { found: false });
  assert.equal(seen.lastError, null);
});

test('resetSensitive очищает открытый и ожидающий бэкапы', async (t) => {
  const { ctrl, res } = await withOpenedBackup(t);
  assert.equal(ctrl.getOpened(res.id).id, res.id);
  ctrl.resetSensitive();
  assert.equal(ctrl.state.openedBackup, null);
  assert.equal(ctrl.state.pendingEncrypted, null);
  assert.equal(ctrl.getOpened(res.id), null);
});
