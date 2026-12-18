'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('claudeBackup', {
  getInfo: () => ipcRenderer.invoke('claude-backup:info'),
  detectCli: () => ipcRenderer.invoke('claude-backup:detect-cli'),
  scan: () => ipcRenderer.invoke('claude-backup:scan'),
  saveBackup: (selection, options) => ipcRenderer.invoke('claude-backup:save', selection, options),
  openBackup: () => ipcRenderer.invoke('claude-backup:open'),
  openBackupPath: (filePath) => ipcRenderer.invoke('claude-backup:open-path', filePath),
  unlockBackup: (password) => ipcRenderer.invoke('claude-backup:unlock', password),
  cancelUnlock: () => ipcRenderer.invoke('claude-backup:cancel-unlock'),
  previewRestore: (manifest, options) => ipcRenderer.invoke('claude-backup:preview-restore', manifest, options),
  restore: (manifest, options) => ipcRenderer.invoke('claude-backup:restore', manifest, options),
  cancelRestore: () => ipcRenderer.invoke('claude-backup:cancel-restore'),
  saveReport: (text) => ipcRenderer.invoke('claude-backup:save-report', text),
  copyText: (text) => ipcRenderer.invoke('claude-backup:copy-text', text),
  openExternal: (url) => ipcRenderer.invoke('claude-backup:open-external', url),
  checkUpdates: () => ipcRenderer.invoke('claude-backup:check-updates'),
  getDiagnostics: (clientInfo) => ipcRenderer.invoke('claude-backup:diagnostics', clientInfo),
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return '';
    }
  },
  onProgress: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('claude-backup:progress', handler);
    return () => ipcRenderer.removeListener('claude-backup:progress', handler);
  },
});
