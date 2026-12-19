'use strict';

const nodeFs = require('node:fs');
const nodePath = require('node:path');
const nodeOs = require('node:os');
const nodeCrypto = require('node:crypto');
const { normalizeRestoreOptions } = require('./service');
const {
  parseManifest,
  validateManifest,
  MAX_BACKUP_BYTES,
  FORMAT_VERSION,
  isPlainObject,
} = require('./manifest');
const { validatePassword } = require('./crypto');
const {
  REPO_URL,
  RELEASES_URL,
  ISSUES_URL,
  checkForUpdates,
  isAllowedExternalUrl,
  buildDiagnostics,
} = require('./about');

const INDEX_FILE = nodePath.join(__dirname, '..', 'renderer', 'index.html');
const MAX_TEXT_CHARS = 2 * 1024 * 1024;
const MAX_PATH_LENGTH = 4096;
const READ_CHUNK_BYTES = 64 * 1024;
const MAX_ERROR_MESSAGE = 500;
const MAX_CONFIRM_NAMES = 50;

const CHANNELS = [
  'info',
  'detect-cli',
  'scan',
  'save',
  'open',
  'open-dropped',
  'unlock',
  'cancel-unlock',
  'preview-restore',
  'restore',
  'cancel-restore',
  'save-report',
  'copy-text',
  'open-external',
  'check-updates',
  'diagnostics',
];

function stripControlChars(value) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, ' ')
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ');
}

function sanitizeError(err) {
  let message;
  if (err && typeof err === 'object') {
    message = typeof err.message === 'string' && err.message ? err.message : String(err);
  } else {
    message = String(err === undefined || err === null ? '' : err);
  }
  return stripControlChars(message).trim().slice(0, MAX_ERROR_MESSAGE) || 'Неизвестная ошибка';
}

function errorResult(err) {
  return { ok: false, error: sanitizeError(err) };
}

/** Проверяет, что путь, переданный из drag&drop, — локальный абсолютный путь к файлу. */
function isLocalFileInputPath(filePath, platform = process.platform) {
  if (typeof filePath !== 'string') return false;
  if (filePath.length === 0 || filePath.length > MAX_PATH_LENGTH) return false;
  if (/[\u0000-\u001f\u007f-\u009f]/.test(filePath)) return false;
  if (platform === 'win32') {
    // Только локальный диск: C:\..., без UNC (\\server\share), без \\.\ и \\?\ устройств.
    if (!/^[A-Za-z]:[\\/][^\\/]/.test(filePath)) return false;
    if (/[<>|?*"]/.test(filePath)) return false;
    const segments = filePath.slice(3).split(/[\\/]+/);
    for (const seg of segments) {
      if (seg === '' || seg === '.' || seg === '..') return false;
    }
    return true;
  }
  if (!filePath.startsWith('/') || filePath.startsWith('//')) return false;
  const segments = filePath.slice(1).split('/');
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) return false;
  return true;
}

function writeFileAtomic(fsImpl, filePath, text) {
  const suffix = process.pid + '-' + nodeCrypto.randomBytes(6).toString('hex');
  const tmp = filePath + '.tmp-' + suffix;
  let fd = null;
  try {
    fd = fsImpl.openSync(tmp, 'wx', 0o600);
    const buf = Buffer.from(text, 'utf8');
    let offset = 0;
    while (offset < buf.length) {
      const written = fsImpl.writeSync(fd, buf, offset, buf.length - offset);
      if (!Number.isInteger(written) || written <= 0) throw new Error('Не удалось записать файл');
      offset += written;
    }
    if (typeof fsImpl.fsyncSync === 'function') {
      try { fsImpl.fsyncSync(fd); } catch {}
    }
    fsImpl.closeSync(fd);
    fd = null;
    fsImpl.renameSync(tmp, filePath);
  } catch (err) {
    if (fd !== null) {
      try { fsImpl.closeSync(fd); } catch {}
    }
    try { fsImpl.unlinkSync(tmp); } catch {}
    throw err;
  }
}

function readFileBounded(fsImpl, filePath, maxBytes) {
  let fd = null;
  try {
    fd = fsImpl.openSync(filePath, 'r');
    const stat = fsImpl.fstatSync(fd);
    if (!stat || typeof stat.isFile !== 'function' || !stat.isFile()) {
      return { ok: false, error: 'Это не файл бэкапа' };
    }
    if (stat.size > maxBytes) {
      return { ok: false, error: 'Файл бэкапа слишком большой (лимит ' + maxBytes + ' байт)' };
    }
    const chunks = [];
    const buf = Buffer.alloc(READ_CHUNK_BYTES);
    let total = 0;
    for (;;) {
      const n = fsImpl.readSync(fd, buf, 0, buf.length, null);
      if (!Number.isInteger(n) || n <= 0) break;
      total += n;
      if (total > maxBytes) {
        return { ok: false, error: 'Файл бэкапа слишком большой (лимит ' + maxBytes + ' байт)' };
      }
      chunks.push(Buffer.from(buf.subarray(0, n)));
    }
    return { ok: true, text: Buffer.concat(chunks, total).toString('utf8') };
  } catch (err) {
    const code = err && typeof err.code === 'string' ? err.code.slice(0, 40) : '';
    return { ok: false, error: 'Не удалось прочитать файл' + (code ? ' (' + stripControlChars(code) + ')' : '') };
  } finally {
    if (fd !== null) {
      try { fsImpl.closeSync(fd); } catch {}
    }
  }
}

function sanitizeClientError(raw) {
  if (!isPlainObject(raw)) return null;
  const out = {};
  if (typeof raw.code === 'string') out.code = stripControlChars(raw.code).trim().slice(0, 80);
  if (typeof raw.route === 'string') out.route = stripControlChars(raw.route).trim().slice(0, 120);
  if (typeof raw.message === 'string') out.message = stripControlChars(raw.message).slice(0, 300);
  if (Number.isInteger(raw.status)) out.status = raw.status;
  return out;
}

function formatMcpConfirmation(names) {
  const shown = names.slice(0, MAX_CONFIRM_NAMES).map((n) => stripControlChars(String(n)).slice(0, 200));
  const suffix = names.length > MAX_CONFIRM_NAMES ? ' и ещё ' + (names.length - MAX_CONFIRM_NAMES) : '';
  return (
    'Заменить MCP-серверы: ' + shown.join(', ') + suffix + '?\n\n' +
    'Текущие определения будут удалены командой «claude mcp remove» и заменены определениями из бэкапа.'
  );
}

/**
 * Создаёт обработчики IPC с зависимостями (для тестирования без Electron).
 * Открытый бэкап хранится в main-процессе с идентификатором: renderer не может
 * подменить manifest между preview и restore.
 */
function createIpc(deps) {
  const d = deps || {};
  const fsImpl = d.fs || nodeFs;
  const pathImpl = d.path || nodePath;
  const osImpl = d.os || nodeOs;
  const dialog = d.dialog || {};
  const shellImpl = d.shell || {};
  const clipboardImpl = d.clipboard || {};
  const platform = d.platform || process.platform;
  const appVersion = d.appVersion || '0.0.0';
  const getWindow = typeof d.getWindow === 'function' ? d.getWindow : () => null;
  const service = d.service;
  const fetchImpl = typeof d.fetchImpl === 'function' ? d.fetchImpl : null;
  const now = typeof d.now === 'function' ? d.now : () => new Date();
  const showSaveDialog = typeof d.showSaveDialog === 'function' ? d.showSaveDialog : dialog.showSaveDialog && dialog.showSaveDialog.bind(dialog);
  const showOpenDialog = typeof d.showOpenDialog === 'function' ? d.showOpenDialog : dialog.showOpenDialog && dialog.showOpenDialog.bind(dialog);
  const showMessageBox = typeof d.showMessageBox === 'function' ? d.showMessageBox : dialog.showMessageBox && dialog.showMessageBox.bind(dialog);
  const checkUpdatesImpl = typeof d.checkForUpdates === 'function' ? d.checkForUpdates : checkForUpdates;
  const buildDiagnosticsImpl = typeof d.buildDiagnostics === 'function' ? d.buildDiagnostics : buildDiagnostics;
  const isAllowedUrlImpl = typeof d.isAllowedExternalUrl === 'function' ? d.isAllowedExternalUrl : isAllowedExternalUrl;
  const validatePasswordImpl = typeof d.validatePassword === 'function' ? d.validatePassword : validatePassword;
  const validateManifestImpl = typeof d.validateManifest === 'function' ? d.validateManifest : validateManifest;
  const parseManifestImpl = typeof d.parseManifest === 'function' ? d.parseManifest : parseManifest;
  const normalizeOptionsImpl = typeof d.normalizeRestoreOptions === 'function' ? d.normalizeRestoreOptions : normalizeRestoreOptions;
  const homeDir = typeof d.homeDir === 'function' ? d.homeDir : () => osImpl.homedir();
  const documentsDir = typeof d.documentsDir === 'function' ? d.documentsDir : homeDir;

  const state = {
    openedBackup: null,
    pendingEncrypted: null,
    restoring: false,
    restoreCancelRequested: false,
    counter: 0,
  };

  function newId() {
    state.counter += 1;
    return 'b' + state.counter + '-' + nodeCrypto.randomBytes(8).toString('hex');
  }

  function resetSensitive() {
    state.openedBackup = null;
    state.pendingEncrypted = null;
  }

  function readBackupFile(filePath, options) {
    const opts = options || {};
    state.openedBackup = null;
    state.pendingEncrypted = null;
    const read = readFileBounded(fsImpl, filePath, MAX_BACKUP_BYTES);
    if (!read.ok) return { ok: false, error: read.error };
    const text = read.text;
    const rawName = pathImpl.basename(filePath);
    const fileName = stripControlChars(rawName).trim().slice(0, 260) || 'backup.json';
    const parsed = parseManifestImpl(text);
    if (!parsed.ok) {
      if (parsed.encrypted) {
        const id = newId();
        state.pendingEncrypted = { id, text, fileName };
        return {
          ok: false,
          encrypted: true,
          unlockId: id,
          fileName,
          error: 'Файл зашифрован паролем. Введите пароль для открытия.',
        };
      }
      return { ok: false, error: sanitizeError(parsed.error), fileName };
    }
    const id = newId();
    state.openedBackup = {
      id,
      manifest: parsed.manifest,
      warnings: parsed.warnings || [],
      integrity: parsed.integrity || null,
      fileName,
      encrypted: Boolean(opts.encrypted),
    };
    return {
      ok: true,
      id,
      manifest: parsed.manifest,
      warnings: parsed.warnings || [],
      integrity: parsed.integrity || null,
      fileName,
    };
  }

  function getOpened(id) {
    if (!state.openedBackup || typeof id !== 'string' || id.length === 0 || id.length > 128) return null;
    if (state.openedBackup.id !== id) return null;
    return state.openedBackup;
  }

  const staleError = {
    ok: false,
    code: 'STALE_BACKUP',
    error: 'Открытый бэкап устарел — откройте файл заново',
  };

  const handlers = {
    info: () => ({
      ok: true,
      version: appVersion,
      platform,
      arch: d.arch || process.arch,
      repoUrl: REPO_URL,
      releasesUrl: RELEASES_URL,
      issuesUrl: ISSUES_URL,
      formatVersion: FORMAT_VERSION,
    }),

    'detect-cli': async () => {
      try {
        return await service.detectCli();
      } catch (err) {
        return errorResult(err);
      }
    },

    scan: () => {
      try {
        return service.scan();
      } catch (err) {
        return errorResult(err);
      }
    },

    save: async (_event, selection, options) => {
      try {
        const password =
          options && typeof options.password === 'string' && options.password !== '' ? options.password : null;
        if (password !== null) {
          const pwdError = validatePasswordImpl(password);
          if (pwdError) return { ok: false, error: sanitizeError(pwdError), code: 'INVALID_PASSWORD' };
        }
        const { text, fileName, encrypted } = await service.createBackupText(selection, { password });
        if (typeof text !== 'string') return { ok: false, error: 'Сервис вернул некорректные данные' };
        const bytes = Buffer.byteLength(text, 'utf8');
        if (bytes > MAX_BACKUP_BYTES) {
          return { ok: false, error: 'Бэкап слишком большой: файл ' + bytes + ' байт превышает лимит ' + MAX_BACKUP_BYTES + ' байт', code: 'BACKUP_TOO_LARGE' };
        }
        const safeName = typeof fileName === 'string' && /^[A-Za-z0-9._-]{1,100}$/.test(fileName) ? fileName : 'claude-backup.json';
        if (typeof showSaveDialog !== 'function') return { ok: false, error: 'Диалог сохранения недоступен' };
        const result = await showSaveDialog(getWindow(), {
          defaultPath: pathImpl.join(documentsDir() || osImpl.tmpdir(), safeName),
          filters: [{ name: encrypted ? 'Claude Backup (зашифрован)' : 'Claude Backup', extensions: ['json'] }],
        });
        if (!result || result.canceled || !result.filePath) return { canceled: true };
        try {
          writeFileAtomic(fsImpl, result.filePath, text);
        } catch (err) {
          return { ok: false, error: 'Не удалось сохранить файл: ' + sanitizeError(err), code: 'SAVE_FAILED' };
        }
        return { ok: true, canceled: false, path: result.filePath, bytes, encrypted: Boolean(encrypted) };
      } catch (err) {
        return errorResult(err);
      }
    },

    open: async () => {
      try {
        if (state.restoring) return { ok: false, error: 'Дождитесь завершения восстановления' };
        if (typeof showOpenDialog !== 'function') return { ok: false, error: 'Диалог открытия недоступен' };
        const result = await showOpenDialog(getWindow(), {
          properties: ['openFile'],
          filters: [{ name: 'Claude Backup', extensions: ['json'] }],
        });
        if (!result || result.canceled || !result.filePaths || result.filePaths.length === 0) {
          return { canceled: true };
        }
        if (state.restoring) return { ok: false, error: 'Дождитесь завершения восстановления' };
        return readBackupFile(result.filePaths[0]);
      } catch (err) {
        return errorResult(err);
      }
    },

    'open-dropped': (_event, filePath) => {
      try {
        if (state.restoring) return { ok: false, error: 'Дождитесь завершения восстановления' };
        if (!isLocalFileInputPath(filePath, platform)) {
          return { ok: false, error: 'Некорректный путь к файлу' };
        }
        return readBackupFile(filePath);
      } catch (err) {
        return errorResult(err);
      }
    },

    unlock: async (_event, id, password) => {
      try {
        if (!state.pendingEncrypted) return { ok: false, error: 'Нет зашифрованного бэкапа для открытия', code: 'UNLOCK_STALE' };
        if (typeof id !== 'string' || state.pendingEncrypted.id !== id) {
          return { ok: false, error: 'Открытие устарело — откройте файл заново', code: 'UNLOCK_STALE' };
        }
        if (typeof password !== 'string' || password.length === 0) return { ok: false, error: 'Введите пароль' };
        if (password.length > 1024) return { ok: false, error: 'Слишком длинный пароль' };
        const pending = state.pendingEncrypted;
        let res;
        try {
          res = await service.unlockBackup(pending.text, password);
        } catch (err) {
          return { ok: false, error: sanitizeError(err), code: 'UNLOCK_FAILED' };
        }
        if (!state.pendingEncrypted || state.pendingEncrypted.id !== pending.id) {
          return { ok: false, error: 'Открытие отменено', code: 'UNLOCK_CANCELLED' };
        }
        if (!res || !res.ok) {
          return { ok: false, error: sanitizeError((res && res.error) || 'Не удалось расшифровать файл'), code: 'UNLOCK_FAILED' };
        }
        const parsed = res.manifest ? res : parseManifestImpl(res);
        if (!parsed || !parsed.ok) {
          return { ok: false, error: sanitizeError((parsed && parsed.error) || 'Не удалось расшифровать файл'), code: 'UNLOCK_FAILED' };
        }
        const newIdValue = newId();
        if (state.restoring) {
          state.pendingEncrypted = null;
          return { ok: false, error: 'Дождитесь завершения восстановления', code: 'BUSY' };
        }
        state.openedBackup = {
          id: newIdValue,
          manifest: parsed.manifest,
          warnings: parsed.warnings || [],
          integrity: parsed.integrity || null,
          fileName: pending.fileName,
          encrypted: true,
        };
        state.pendingEncrypted = null;
        return {
          ok: true,
          id: newIdValue,
          manifest: parsed.manifest,
          warnings: parsed.warnings || [],
          integrity: parsed.integrity || null,
          fileName: pending.fileName,
        };
      } catch (err) {
        return errorResult(err);
      }
    },

    'cancel-unlock': (_event, id) => {
      if (!id || (state.pendingEncrypted && state.pendingEncrypted.id === id)) {
        state.pendingEncrypted = null;
      }
      return { ok: true };
    },

    'preview-restore': async (_event, id, options) => {
      try {
        const opened = getOpened(id);
        if (!opened) return staleError;
        return await service.previewRestore(opened.manifest, normalizeOptionsImpl(options));
      } catch (err) {
        return errorResult(err);
      }
    },

    restore: async (event, id, options) => {
      try {
        if (state.restoring) return { ok: false, error: 'Восстановление уже выполняется' };
        const opened = getOpened(id);
        if (!opened) return staleError;
        const check = validateManifestImpl(opened.manifest);
        if (!check.ok) return { ok: false, error: sanitizeError(check.error) };
        const normalized = normalizeOptionsImpl(options);
        if (normalized.replaceMcpKeys && normalized.replaceMcpKeys.length > 0) {
          if (typeof showMessageBox !== 'function') {
            return { ok: false, error: 'Подтверждение замены MCP недоступно' };
          }
          const names = [];
          for (const key of normalized.replaceMcpKeys) {
            const text = String(key || '');
            names.push(text.startsWith('mcp:') ? text.slice(4) : text);
          }
          let answer;
          try {
            answer = await showMessageBox(getWindow(), {
              type: 'question',
              buttons: ['Отмена', 'Заменить'],
              defaultId: 0,
              cancelId: 0,
              noLink: true,
              title: 'Замена MCP-серверов',
              message: formatMcpConfirmation(names),
            });
          } catch (err) {
            return { ok: false, error: 'Не удалось показать подтверждение: ' + sanitizeError(err) };
          }
          if (!answer || answer.response !== 1) {
            return { ok: false, canceled: true };
          }
        }
        state.restoring = true;
        state.restoreCancelRequested = false;
        const sender = event && event.sender;
        const send = (ev) => {
          if (!sender || typeof sender.send !== 'function') return;
          if (typeof sender.isDestroyed === 'function' && sender.isDestroyed()) return;
          try {
            sender.send('claude-backup:progress', ev);
          } catch {
            // окно могло закрыться
          }
        };
        try {
          return await service.restore(
            opened.manifest,
            normalized,
            send,
            { shouldCancel: () => state.restoreCancelRequested }
          );
        } finally {
          state.restoring = false;
          state.restoreCancelRequested = false;
        }
      } catch (err) {
        return errorResult(err);
      }
    },

    'cancel-restore': () => {
      if (state.restoring) state.restoreCancelRequested = true;
      return { ok: true, cancelRequested: state.restoring };
    },

    'save-report': async (_event, text) => {
      try {
        if (typeof text !== 'string' || text.length === 0) return { ok: false, error: 'Пустой отчёт' };
        if (text.length > MAX_TEXT_CHARS) return { ok: false, error: 'Отчёт слишком большой' };
        if (typeof showSaveDialog !== 'function') return { ok: false, error: 'Диалог сохранения недоступен' };
        const date = now().toISOString().slice(0, 10);
        const result = await showSaveDialog(getWindow(), {
          defaultPath: pathImpl.join(documentsDir() || osImpl.tmpdir(), 'claude-backup-report-' + date + '.txt'),
          filters: [{ name: 'Текстовый файл', extensions: ['txt'] }],
        });
        if (!result || result.canceled || !result.filePath) return { canceled: true };
        try {
          writeFileAtomic(fsImpl, result.filePath, text);
        } catch (err) {
          return { ok: false, error: 'Не удалось сохранить отчёт: ' + sanitizeError(err), code: 'SAVE_FAILED' };
        }
        return { ok: true, canceled: false, path: result.filePath };
      } catch (err) {
        return errorResult(err);
      }
    },

    'copy-text': (_event, text) => {
      try {
        if (typeof text !== 'string' || text.length === 0 || text.length > MAX_TEXT_CHARS) {
          return { ok: false, error: 'Некорректный текст для копирования' };
        }
        clipboardImpl.writeText(text);
        return { ok: true };
      } catch (err) {
        return errorResult(err);
      }
    },

    'open-external': async (_event, url) => {
      try {
        const safeUrl = isAllowedUrlImpl(url);
        if (!safeUrl) return { ok: false, error: 'Ссылка не разрешена' };
        await shellImpl.openExternal(safeUrl);
        return { ok: true };
      } catch (err) {
        return errorResult(err);
      }
    },

    'check-updates': async () => {
      try {
        return await checkUpdatesImpl({ fetchImpl, currentVersion: appVersion });
      } catch (err) {
        return errorResult(err);
      }
    },

    diagnostics: async (_event, clientInfo) => {
      try {
        let cli;
        try {
          cli = await service.detectCli();
        } catch {
          cli = { found: false };
        }
        const info = isPlainObject(clientInfo) ? clientInfo : {};
        let manifestVersion = null;
        if (state.openedBackup && state.openedBackup.manifest) {
          const v = state.openedBackup.manifest.formatVersion;
          manifestVersion = Number.isInteger(v) ? v : null;
        }
        const home = homeDir();
        const text = buildDiagnosticsImpl({
          appVersion,
          platform,
          osRelease: osImpl.release(),
          arch: d.arch || process.arch,
          electronVersion: d.electronVersion || null,
          chromeVersion: d.chromeVersion || null,
          nodeVersion: d.nodeVersion || process.versions.node,
          isPackaged: Boolean(d.isPackaged),
          cli,
          claudeDir: pathImpl.join(home, '.claude'),
          claudeJsonPath: pathImpl.join(home, '.claude.json'),
          backupFormatVersion: FORMAT_VERSION,
          manifestVersion,
          lastError: sanitizeClientError(info.lastError),
          homeDir: home,
        });
        return { ok: true, text };
      } catch (err) {
        return errorResult(err);
      }
    },
  };

  return { handlers, state, readBackupFile, resetSensitive, getOpened };
}

function registerIpc(ipcMain, deps) {
  const controller = createIpc(deps);
  const isTrusted = typeof deps.isTrustedSender === 'function' ? deps.isTrustedSender : () => true;
  for (const name of CHANNELS) {
    const handler = controller.handlers[name];
    ipcMain.handle('claude-backup:' + name, async (event, ...args) => {
      if (!isTrusted(event, deps.getWindow ? deps.getWindow() : null, deps.indexFile || INDEX_FILE)) {
        return { ok: false, error: 'Доступ запрещён' };
      }
      try {
        return await handler(event, ...args);
      } catch (err) {
        return errorResult(err);
      }
    });
  }
  return controller;
}

module.exports = {
  CHANNELS,
  INDEX_FILE,
  MAX_TEXT_CHARS,
  createIpc,
  registerIpc,
  readFileBounded,
  writeFileAtomic,
  isLocalFileInputPath,
  sanitizeClientError,
  sanitizeError,
  stripControlChars,
  formatMcpConfirmation,
  errorResult,
};
