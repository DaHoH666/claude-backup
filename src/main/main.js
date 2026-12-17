'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, Menu, dialog, ipcMain, session } = require('electron');
const { createService } = require('./service');
const { detectClaudeCli, runClaude } = require('./cli');
const { parseManifest, validateManifest, MAX_BACKUP_BYTES } = require('./manifest');
const { isTrustedSender } = require('./security');

const INDEX_FILE = path.join(__dirname, '..', 'renderer', 'index.html');
const ICON_FILE = path.join(__dirname, '..', 'renderer', 'assets', 'icon.png');

let service = null;
let mainWindow = null;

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
  });
  win.loadFile(INDEX_FILE);
  return win;
}

function errorResult(err) {
  return { ok: false, error: err && err.message ? err.message : String(err) };
}

function handle(channel, handler) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!isTrustedSender(event, mainWindow, INDEX_FILE)) {
      return { ok: false, error: 'Доступ запрещён' };
    }
    return handler(event, ...args);
  });
}

function registerIpc() {
  handle('claude-backup:detect-cli', async () => {
    try {
      return await service.detectCli();
    } catch (err) {
      return errorResult(err);
    }
  });

  handle('claude-backup:scan', () => {
    try {
      return service.scan();
    } catch (err) {
      return errorResult(err);
    }
  });

  handle('claude-backup:save', async (_event, selection) => {
    try {
      const { text, fileName } = await service.createBackupText(selection);
      const result = await dialog.showSaveDialog(mainWindow, {
        defaultPath: path.join(app.getPath('documents'), fileName),
        filters: [{ name: 'Claude Backup', extensions: ['json'] }],
      });
      if (result.canceled || !result.filePath) return { canceled: true };
      fs.writeFileSync(result.filePath, text, 'utf8');
      return { canceled: false, path: result.filePath, bytes: Buffer.byteLength(text) };
    } catch (err) {
      return errorResult(err);
    }
  });

  handle('claude-backup:open', async () => {
    try {
      const result = await dialog.showOpenDialog(mainWindow, {
        properties: ['openFile'],
        filters: [{ name: 'Claude Backup', extensions: ['json'] }],
      });
      if (result.canceled || !result.filePaths || result.filePaths.length === 0) return { canceled: true };
      const filePath = result.filePaths[0];
      let text;
      try {
        const stat = fs.statSync(filePath);
        if (!stat.isFile()) return { ok: false, error: 'Это не файл бэкапа' };
        if (stat.size > MAX_BACKUP_BYTES) {
          return { ok: false, error: 'Файл бэкапа слишком большой (лимит ' + MAX_BACKUP_BYTES + ' байт)' };
        }
        text = fs.readFileSync(filePath, 'utf8');
      } catch (err) {
        return { ok: false, error: 'Не удалось прочитать файл: ' + (err && err.message ? err.message : String(err)) };
      }
      const parsed = parseManifest(text);
      if (!parsed.ok) return { ok: false, error: parsed.error };
      return { ok: true, manifest: parsed.manifest, fileName: path.basename(filePath) };
    } catch (err) {
      return errorResult(err);
    }
  });

  handle('claude-backup:restore', async (event, manifest, options) => {
    try {
      const check = validateManifest(manifest);
      if (!check.ok) return { ok: false, error: check.error };
      const sender = event.sender;
      return await service.restore(
        manifest,
        { overwriteSkills: Boolean(options && options.overwriteSkills) },
        (ev) => {
          if (!sender.isDestroyed()) sender.send('claude-backup:progress', ev);
        }
      );
    } catch (err) {
      return errorResult(err);
    }
  });
}

app.enableSandbox();

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  service = createService({
    claudeDir: path.join(os.homedir(), '.claude'),
    claudeJsonPath: path.join(os.homedir(), '.claude.json'),
    appVersion: app.getVersion(),
    hostname: os.hostname(),
    detectCli: () => detectClaudeCli(),
    createRunner: (cli) => (args, opts) => runClaude(cli, args, { input: opts && opts.stdin }),
  });
  registerIpc();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  app.quit();
});
