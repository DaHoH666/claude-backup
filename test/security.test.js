'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const security = require('../src/main/security');

const INDEX = path.resolve(__dirname, '..', 'src', 'renderer', 'index.html');

function fakeWindow() {
  const mainFrame = { url: pathToFileURL(INDEX).href };
  const webContents = { mainFrame, isDestroyed: () => false };
  return { webContents, isDestroyed: () => false };
}

test('isAllowedIndexUrl принимает только точный file-URL index.html без query и hash', () => {
  const good = pathToFileURL(INDEX).href;
  assert.equal(security.isAllowedIndexUrl(good, INDEX, 'win32'), true);
  assert.equal(security.isAllowedIndexUrl(good + '?x=1', INDEX, 'win32'), false);
  assert.equal(security.isAllowedIndexUrl(good + '#frag', INDEX, 'win32'), false);
  assert.equal(security.isAllowedIndexUrl(good.toUpperCase(), INDEX, 'win32'), true);
  assert.equal(security.isAllowedIndexUrl(good.toUpperCase(), INDEX, 'linux'), false);
  assert.equal(security.isAllowedIndexUrl(pathToFileURL(path.join(path.dirname(INDEX), 'other.html')).href, INDEX, 'win32'), false);
  assert.equal(security.isAllowedIndexUrl('https://example.com/', INDEX, 'win32'), false);
  assert.equal(security.isAllowedIndexUrl('file:///etc/passwd', INDEX, 'win32'), false);
  assert.equal(security.isAllowedIndexUrl('not a url', INDEX, 'win32'), false);
  assert.equal(security.isAllowedIndexUrl(null, INDEX, 'win32'), false);
});

test('isTrustedSender требует основное окно, его главный фрейм и URL index.html', () => {
  const win = fakeWindow();
  const goodEvent = { sender: win.webContents, senderFrame: win.webContents.mainFrame };
  assert.equal(security.isTrustedSender(goodEvent, win, INDEX, 'win32'), true);

  assert.equal(security.isTrustedSender({ sender: {}, senderFrame: win.webContents.mainFrame }, win, INDEX, 'win32'), false);
  assert.equal(security.isTrustedSender({ sender: win.webContents, senderFrame: { url: win.webContents.mainFrame.url } }, win, INDEX, 'win32'), false);
  assert.equal(security.isTrustedSender({ sender: win.webContents }, win, INDEX, 'win32'), false);
  assert.equal(security.isTrustedSender(null, win, INDEX, 'win32'), false);
  assert.equal(security.isTrustedSender(goodEvent, null, INDEX, 'win32'), false);
  assert.equal(
    security.isTrustedSender(
      { sender: win.webContents, senderFrame: { url: 'file:///etc/passwd' } },
      win,
      INDEX,
      'win32',
    ),
    false,
  );
  const destroyedWin = { ...win, isDestroyed: () => true };
  assert.equal(security.isTrustedSender(goodEvent, destroyedWin, INDEX, 'win32'), false);
  const destroyedWc = { mainFrame: win.webContents.mainFrame, isDestroyed: () => true };
  const dWin = { webContents: destroyedWc, isDestroyed: () => false };
  assert.equal(
    security.isTrustedSender({ sender: destroyedWc, senderFrame: destroyedWc.mainFrame }, dWin, INDEX, 'win32'),
    false,
  );
});
