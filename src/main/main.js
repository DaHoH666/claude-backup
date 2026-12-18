'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, Menu, clipboard, dialog, ipcMain, session, shell } = require('electron');
const { createService, normalizeRestoreOptions } = require('./service');
const { detectClaudeCli, runClaude } = require('./cli');
const {
  parseManifest,
  validateManifest,
  MAX_BACKUP_BYTES,
  FORMAT_VERSION,
  isPlainObject,
} = require('./manifest');
const { validatePassword } = require('./crypto');
const { parseHeadlessArgs, runHeadless } = require('./headless');
const {
  REPO_URL,
  RELEASES_URL,
  ISSUES_URL,
  checkForUpdates,
  isAllowedExternalUrl,
  buildDiagnostics,
} = require('./about');
const { isTrustedSender } = require('./security');

const INDEX_FILE = path.join(__dirname, '..', 'renderer', 'index.html');
const ICON_FILE = path.join(__dirname, '..', 'renderer', 'assets', 'icon.png');
const MAX_TEXT_CHARS = 2 * 1024 * 1024;

let service = null;
let mainWindow = null;
let pendingEncrypted = null;
let restoring = false;
let restoreCancelRequested = false;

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
    pendingEncrypted = null;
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

function readBackupFile(filePath) {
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
  const fileName = path.basename(filePath);
  const parsed = parseManifest(text);
  if (!parsed.ok) {
    if (parsed.encrypted) {
      pendingEncrypted = { text, fileName };
      return { ok: false, encrypted: true, fileName, error: 'Файл зашифрован паролем. Введите пароль для открытия.' };
    }
    pendingEncrypted = null;
    return { ok: false, error: parsed.error, fileName };
  }
  pendingEncrypted = null;
  return {
    ok: true,
    manifest: parsed.manifest,
    warnings: parsed.warnings || [],
    integrity: parsed.integrity || null,
    fileName,
  };
}

function sanitizeClientError(raw) {
  if (!isPlainObject(raw)) return null;
  const out = {};
  if (typeof raw.code === 'string') out.code = raw.code.slice(0, 80);
  if (typeof raw.route === 'string') out.route = raw.route.slice(0, 120);
  if (typeof raw.message === 'string') out.message = raw.message.slice(0, 300);
  if (Number.isInteger(raw.status)) out.status = raw.status;
  return out;
}

function registerIpc() {
  handle('claude-backup:info', () => ({
    ok: true,
    version: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    repoUrl: REPO_URL,
    releasesUrl: RELEASES_URL,
    issuesUrl: ISSUES_URL,
    formatVersion: FORMAT_VERSION,
  }));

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

  handle('claude-backup:save', async (_event, selection, options) => {
    try {
      const password =
        options && typeof options.password === 'string' && options.password !== '' ? options.password : null;
      if (password !== null) {
        const pwdError = validatePassword(password);
        if (pwdError) return { ok: false, error: pwdError, code: 'INVALID_PASSWORD' };
      }
      const { text, fileName, encrypted } = await service.createBackupText(selection, { password });
      const result = await dialog.showSaveDialog(mainWindow, {
        defaultPath: path.join(app.getPath('documents'), fileName),
        filters: [{ name: encrypted ? 'Claude Backup (зашифрован)' : 'Claude Backup', extensions: ['json'] }],
      });
      if (result.canceled || !result.filePath) return { canceled: true };
      fs.writeFileSync(result.filePath, text, 'utf8');
      return { canceled: false, path: result.filePath, bytes: Buffer.byteLength(text), encrypted: Boolean(encrypted) };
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
      return readBackupFile(result.filePaths[0]);
    } catch (err) {
      return errorResult(err);
    }
  });

  handle('claude-backup:open-path', (_event, filePath) => {
    try {
      if (typeof filePath !== 'string' || filePath.length === 0 || filePath.length > 4096) {
        return { ok: false, error: 'Некорректный путь к файлу' };
      }
      if (/[\u0000-\u001f\u007f]/.test(filePath) || !path.isAbsolute(filePath)) {
        return { ok: false, error: 'Некорректный путь к файлу' };
      }
      return readBackupFile(filePath);
    } catch (err) {
      return errorResult(err);
    }
  });

  handle('claude-backup:unlock', (_event, password) => {
    try {
      if (!pendingEncrypted) return { ok: false, error: 'Нет зашифрованного бэкапа для открытия' };
      if (typeof password !== 'string' || password.length === 0) return { ok: false, error: 'Введите пароль' };
      if (password.length > 1024) return { ok: false, error: 'Слишком длинный пароль' };
      const res = service.unlockBackup(pendingEncrypted.text, password);
      if (!res.ok) return { ok: false, error: res.error };
      const fileName = pendingEncrypted.fileName;
      pendingEncrypted = null;
      return {
        ok: true,
        manifest: res.manifest,
        warnings: res.warnings || [],
        integrity: res.integrity || null,
        fileName,
      };
    } catch (err) {
      return errorResult(err);
    }
  });

  handle('claude-backup:cancel-unlock', () => {
    pendingEncrypted = null;
    return { ok: true };
  });

  handle('claude-backup:preview-restore', async (_event, manifest, options) => {
    try {
      return await service.previewRestore(manifest, normalizeRestoreOptions(options));
    } catch (err) {
      return errorResult(err);
    }
  });

  handle('claude-backup:restore', async (event, manifest, options) => {
    try {
      if (restoring) return { ok: false, error: 'Восстановление уже выполняется' };
      const check = validateManifest(manifest);
      if (!check.ok) return { ok: false, error: check.error };
      restoring = true;
      restoreCancelRequested = false;
      const sender = event.sender;
      try {
        return await service.restore(
          manifest,
          normalizeRestoreOptions(options),
          (ev) => {
            if (!sender.isDestroyed()) sender.send('claude-backup:progress', ev);
          },
          { shouldCancel: () => restoreCancelRequested }
        );
      } finally {
        restoring = false;
        restoreCancelRequested = false;
      }
    } catch (err) {
      return errorResult(err);
    }
  });

  handle('claude-backup:cancel-restore', () => {
    if (restoring) restoreCancelRequested = true;
    return { ok: true, cancelRequested: restoring };
  });

  handle('claude-backup:save-report', async (_event, text) => {
    try {
      if (typeof text !== 'string' || text.length === 0) return { ok: false, error: 'Пустой отчёт' };
      if (text.length > MAX_TEXT_CHARS) return { ok: false, error: 'Отчёт слишком большой' };
      const date = new Date().toISOString().slice(0, 10);
      const result = await dialog.showSaveDialog(mainWindow, {
        defaultPath: path.join(app.getPath('documents'), 'claude-backup-report-' + date + '.txt'),
        filters: [{ name: 'Текстовый файл', extensions: ['txt'] }],
      });
      if (result.canceled || !result.filePath) return { canceled: true };
      fs.writeFileSync(result.filePath, text, 'utf8');
      return { canceled: false, path: result.filePath };
    } catch (err) {
      return errorResult(err);
    }
  });

  handle('claude-backup:copy-text', (_event, text) => {
    try {
      if (typeof text !== 'string' || text.length === 0 || text.length > MAX_TEXT_CHARS) {
        return { ok: false, error: 'Некорректный текст для копирования' };
      }
      clipboard.writeText(text);
      return { ok: true };
    } catch (err) {
      return errorResult(err);
    }
  });

  handle('claude-backup:open-external', async (_event, url) => {
    try {
      const safeUrl = isAllowedExternalUrl(url);
      if (!safeUrl) return { ok: false, error: 'Ссылка не разрешена' };
      await shell.openExternal(safeUrl);
      return { ok: true };
    } catch (err) {
      return errorResult(err);
    }
  });

  handle('claude-backup:check-updates', async () => {
    try {
      return await checkForUpdates({
        fetchImpl: typeof fetch === 'function' ? fetch : null,
        currentVersion: app.getVersion(),
      });
    } catch (err) {
      return errorResult(err);
    }
  });

  handle('claude-backup:diagnostics', async (_event, clientInfo) => {
    try {
      let cli;
      try {
        cli = await service.detectCli();
      } catch {
        cli = { found: false };
      }
      const text = buildDiagnostics({
        appVersion: app.getVersion(),
        platform: process.platform,
        osRelease: os.release(),
        arch: process.arch,
        electronVersion: process.versions.electron,
        chromeVersion: process.versions.chrome,
        nodeVersion: process.versions.node,
        isPackaged: app.isPackaged,
        cli,
        claudeDir: path.join(os.homedir(), '.claude'),
        claudeJsonPath: path.join(os.homedir(), '.claude.json'),
        backupFormatVersion: FORMAT_VERSION,
        manifestVersion: clientInfo && isPlainObject(clientInfo) && Number.isInteger(clientInfo.manifestVersion) ? clientInfo.manifestVersion : null,
        lastError: clientInfo && isPlainObject(clientInfo) ? sanitizeClientError(clientInfo.lastError) : null,
        homeDir: os.homedir(),
      });
      return { ok: true, text };
    } catch (err) {
      return errorResult(err);
    }
  });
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
