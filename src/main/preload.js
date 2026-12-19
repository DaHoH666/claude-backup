'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('claudeBackup', {
  getInfo: () => ipcRenderer.invoke('claude-backup:info'),
  detectCli: () => ipcRenderer.invoke('claude-backup:detect-cli'),
  scan: () => ipcRenderer.invoke('claude-backup:scan'),
  saveBackup: (selection, options) => ipcRenderer.invoke('claude-backup:save', selection, options),
  openBackup: () => ipcRenderer.invoke('claude-backup:open'),
  openDroppedFile: (file) => {
    let filePath = '';
    try {
      filePath = webUtils.getPathForFile(file);
    } catch {
      filePath = '';
    }
    if (typeof filePath !== 'string' || filePath.length === 0) {
      return Promise.resolve({ ok: false, error: 'Не удалось определить путь к файлу' });
    }
    return ipcRenderer.invoke('claude-backup:open-dropped', filePath);
  },
  unlockBackup: (id, password) => ipcRenderer.invoke('claude-backup:unlock', id, password),
  cancelUnlock: (id) => ipcRenderer.invoke('claude-backup:cancel-unlock', id),
  previewRestore: (id, options) => ipcRenderer.invoke('claude-backup:preview-restore', id, options),
  restore: (id, options) => ipcRenderer.invoke('claude-backup:restore', id, options),
  cancelRestore: () => ipcRenderer.invoke('claude-backup:cancel-restore'),
  saveReport: (text) => ipcRenderer.invoke('claude-backup:save-report', text),
  copyText: (text) => ipcRenderer.invoke('claude-backup:copy-text', text),
  openExternal: (url) => ipcRenderer.invoke('claude-backup:open-external', url),
  checkUpdates: () => ipcRenderer.invoke('claude-backup:check-updates'),
  getDiagnostics: (clientInfo) => ipcRenderer.invoke('claude-backup:diagnostics', clientInfo),
  onProgress: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('claude-backup:progress', handler);
    return () => ipcRenderer.removeListener('claude-backup:progress', handler);
  },
});
