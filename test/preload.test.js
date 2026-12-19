'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const PRELOAD = require.resolve('../src/main/preload.js');

function loadPreload(electronMock) {
  delete require.cache[PRELOAD];
  const origLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return electronMock;
    return origLoad.call(this, request, parent, isMain);
  };
  try {
    require(PRELOAD);
  } finally {
    Module._load = origLoad;
    delete require.cache[PRELOAD];
  }
}

function makeElectron(over = {}) {
  const exposed = [];
  const invokes = [];
  const listeners = new Map();
  const electron = {
    contextBridge: {
      exposeInMainWorld: (name, api) => exposed.push({ name, api }),
    },
    ipcRenderer: {
      invoke: (channel, ...args) => {
        invokes.push({ channel, args });
        return Promise.resolve({ channel, args });
      },
      on: (channel, handler) => {
        if (!listeners.has(channel)) listeners.set(channel, []);
        listeners.get(channel).push(handler);
      },
      removeListener: (channel, handler) => {
        const list = listeners.get(channel) || [];
        const index = list.indexOf(handler);
        if (index >= 0) list.splice(index, 1);
      },
    },
    webUtils: {
      getPathForFile: (file) => (file && typeof file.path === 'string' ? file.path : ''),
    },
    ...over,
  };
  return { electron, exposed, invokes, listeners };
}

test('preload: публикует только claudeBackup с ожидаемыми методами и без прямого доступа к ipcRenderer', () => {
  const { electron, exposed } = makeElectron();
  loadPreload(electron);
  assert.equal(exposed.length, 1);
  assert.equal(exposed[0].name, 'claudeBackup');
  const api = exposed[0].api;
  assert.deepEqual(Object.keys(api).sort(), [
    'cancelRestore',
    'cancelUnlock',
    'checkUpdates',
    'copyText',
    'detectCli',
    'getDiagnostics',
    'getInfo',
    'onProgress',
    'openBackup',
    'openDroppedFile',
    'openExternal',
    'previewRestore',
    'restore',
    'saveBackup',
    'saveReport',
    'scan',
    'unlockBackup',
  ]);
  for (const key of Object.keys(api)) assert.equal(typeof api[key], 'function', key);
  assert.equal(api.openBackupPath, undefined);
  assert.equal(api.getPathForFile, undefined);
  assert.equal(api.ipcRenderer, undefined);
  assert.equal(api.require, undefined);
  assert.equal(JSON.stringify(Object.keys(api)).includes('open-path'), false);
});

test('preload: каждый метод вызывает свой IPC-канал с аргументами', async () => {
  const { electron, exposed, invokes } = makeElectron();
  loadPreload(electron);
  const api = exposed[0].api;
  const selection = { skillNames: ['a'] };
  const options = { password: 'password1' };
  const clientInfo = { lastError: null };

  const results = await Promise.all([
    api.getInfo(),
    api.detectCli(),
    api.scan(),
    api.saveBackup(selection, options),
    api.openBackup(),
    api.unlockBackup('id1', 'password1'),
    api.cancelUnlock('id1'),
    api.previewRestore('id1', { overwriteSkills: true }),
    api.restore('id1', { overwriteSkills: true }),
    api.cancelRestore(),
    api.saveReport('text'),
    api.copyText('text'),
    api.openExternal('https://github.com/DaHoH666/claude-backup'),
    api.checkUpdates(),
    api.getDiagnostics(clientInfo),
  ]);

  const seen = invokes.map((i) => [i.channel, ...i.args]);
  assert.deepEqual(seen, [
    ['claude-backup:info'],
    ['claude-backup:detect-cli'],
    ['claude-backup:scan'],
    ['claude-backup:save', selection, options],
    ['claude-backup:open'],
    ['claude-backup:unlock', 'id1', 'password1'],
    ['claude-backup:cancel-unlock', 'id1'],
    ['claude-backup:preview-restore', 'id1', { overwriteSkills: true }],
    ['claude-backup:restore', 'id1', { overwriteSkills: true }],
    ['claude-backup:cancel-restore'],
    ['claude-backup:save-report', 'text'],
    ['claude-backup:copy-text', 'text'],
    ['claude-backup:open-external', 'https://github.com/DaHoH666/claude-backup'],
    ['claude-backup:check-updates'],
    ['claude-backup:diagnostics', clientInfo],
  ]);
  assert.equal(results.length, 15);
  for (const name of seen.map((s) => s[0])) assert.ok(name.startsWith('claude-backup:'), name);
});

test('preload: openDroppedFile извлекает путь через webUtils и отклоняет пустой путь', async () => {
  const { electron, exposed, invokes } = makeElectron();
  loadPreload(electron);
  const api = exposed[0].api;
  const file = { path: 'C:\\Users\\u\\backup.json' };

  const ok = await api.openDroppedFile(file);
  assert.deepEqual(ok, { channel: 'claude-backup:open-dropped', args: ['C:\\Users\\u\\backup.json'] });
  assert.equal(invokes.length, 1);

  for (const bad of [{}, { path: '' }, { path: 42 }, null, undefined]) {
    const res = await api.openDroppedFile(bad);
    assert.deepEqual(res, { ok: false, error: 'Не удалось определить путь к файлу' });
  }
  assert.equal(invokes.length, 1);

  const failing = makeElectron({
    webUtils: {
      getPathForFile: () => {
        throw new Error('boom');
      },
    },
  });
  loadPreload(failing.electron);
  const res = await failing.exposed[0].api.openDroppedFile({ path: 'C:\\x.json' });
  assert.deepEqual(res, { ok: false, error: 'Не удалось определить путь к файлу' });
  assert.equal(failing.invokes.length, 0);
});

test('preload: onProgress подписывается на progress, передаёт payload и умеет отписаться', () => {
  const { electron, exposed, listeners } = makeElectron();
  loadPreload(electron);
  const api = exposed[0].api;
  const got = [];
  const unsubscribe = api.onProgress((payload) => got.push(payload));
  assert.equal(typeof unsubscribe, 'function');
  const list = listeners.get('claude-backup:progress');
  assert.equal(list.length, 1);
  list[0]({ sender: 'event' }, { type: 'step', label: 'Шаг' });
  assert.deepEqual(got, [{ type: 'step', label: 'Шаг' }]);

  const handler = list[0];
  unsubscribe();
  assert.equal((listeners.get('claude-backup:progress') || []).length, 0);
  assert.equal(list.includes(handler), false);
});
