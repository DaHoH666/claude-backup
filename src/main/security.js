'use strict';

const path = require('node:path');
const { fileURLToPath } = require('node:url');

function isAllowedIndexUrl(url, allowedIndexPath, platform = process.platform) {
  if (typeof url !== 'string') return false;
  let parsed;
  let filePath;
  try {
    parsed = new URL(url);
    if (parsed.protocol !== 'file:') return false;
    if (parsed.search || parsed.hash) return false;
    filePath = fileURLToPath(parsed);
  } catch {
    return false;
  }
  const actual = path.resolve(filePath);
  const expected = path.resolve(allowedIndexPath);
  return platform === 'win32'
    ? actual.toLowerCase() === expected.toLowerCase()
    : actual === expected;
}

function isTrustedSender(event, win, allowedIndexPath, platform = process.platform) {
  if (!event || !event.sender || !event.senderFrame) return false;
  if (!win || typeof win.isDestroyed !== 'function' || win.isDestroyed()) return false;
  const wc = win.webContents;
  if (!wc || typeof wc.isDestroyed !== 'function' || wc.isDestroyed()) return false;
  if (event.sender !== wc) return false;
  if (event.senderFrame !== wc.mainFrame) return false;
  return isAllowedIndexUrl(event.senderFrame.url, allowedIndexPath, platform);
}

module.exports = { isAllowedIndexUrl, isTrustedSender };
