'use strict';

const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { app, BrowserWindow, Menu, clipboard, dialog, ipcMain, session, shell } = require('electron');
const { createService } = require('./service');
const { detectClaudeCli, runClaude } = require('./cli');
const { parseHeadlessArgs, runHeadless } = require('./headless');
const { registerIpc: registerAppIpc, INDEX_FILE } = require('./ipc');
const { isTrustedSender } = require('./security');

const ICON_FILE = path.join(__dirname, '..', 'renderer', 'assets', 'icon.png');

let service = null;
let mainWindow = null;
let ipcController = null;

function createWindow() {
  const win = new BrowserWindow({
    width: 1120,
    height: 760,
    minWidth: 900,
    minHeight: 640,
    icon: ICON_FILE,
    backgroundColor: '#0a0c11',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow = win;
  const wc = win.webContents;
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', (event) => { event.preventDefault(); });
  wc.on('will-redirect', (event) => { event.preventDefault(); });
  wc.on('will-attach-webview', (event) => { event.preventDefault(); });
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
    if (ipcController) ipcController.resetSensitive();
  });
  win.loadFile(INDEX_FILE);
  return win;
}

function cliArgs() {
  return process.argv.slice(app.isPackaged ? 1 : 2);
}

function printLines(lines) {
  for (const line of lines || []) {
    try {
      process.stdout.write(String(line) + '\n');
    } catch {}
  }
}

function registerIpc() {
  ipcController = registerAppIpc(ipcMain, {
    fs,
    path,
    os,
    dialog,
    shell,
    clipboard,
    platform: process.platform,
    arch: process.arch,
    appVersion: app.getVersion(),
    electronVersion: process.versions.electron,
    chromeVersion: process.versions.chrome,
    nodeVersion: process.versions.node,
    isPackaged: app.isPackaged,
    getWindow: () => mainWindow,
    isTrustedSender,
    indexFile: INDEX_FILE,
    service,
    fetchImpl: typeof fetch === 'function' ? fetch : null,
    homeDir: () => os.homedir(),
    documentsDir: () => app.getPath('documents'),
  });
  return ipcController;
}

app.enableSandbox();

app.whenReady().then(async () => {
  const serviceOptions = {
    claudeDir: path.join(os.homedir(), '.claude'),
    claudeJsonPath: path.join(os.homedir(), '.claude.json'),
    appVersion: app.getVersion(),
    hostname: os.hostname(),
    detectCli: () => detectClaudeCli(),
    createRunner: (cli) => (args, opts) =>
      runClaude(cli, args, { input: opts && opts.stdin, cwd: opts && opts.cwd }),
  };

  const headless = parseHeadlessArgs(cliArgs());
  if (headless.mode !== 'none') {
    service = createService(serviceOptions);
    let res;
    try {
      res = await runHeadless(cliArgs(), { service });
    } catch (err) {
      res = { exitCode: 1, output: ['Ошибка: ' + (err && err.message ? err.message : String(err))] };
    }
    printLines(res.output);
    app.exit(res.exitCode);
    return;
  }

  Menu.setApplicationMenu(null);
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  service = createService(serviceOptions);
  registerIpc();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  app.quit();
});
