'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('claudeBackup', {
  detectCli: () => ipcRenderer.invoke('claude-backup:detect-cli'),
  scan: () => ipcRenderer.invoke('claude-backup:scan'),
  saveBackup: (selection) => ipcRenderer.invoke('claude-backup:save', selection),
  openBackup: () => ipcRenderer.invoke('claude-backup:open'),
  restore: (manifest, options) => ipcRenderer.invoke('claude-backup:restore', manifest, options),
  onProgress: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('claude-backup:progress', handler);
    return () => ipcRenderer.removeListener('claude-backup:progress', handler);
  },
});
