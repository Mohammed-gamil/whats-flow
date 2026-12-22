const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  isDesktop: true,
  platform: process.platform,
  sendNotification: (title, body, type = 'info') => ipcRenderer.send('notify', { title, body, type }),
  getAppInfo: () => ipcRenderer.invoke('get-app-info'),
  checkForUpdates: () => ipcRenderer.send('check-for-updates'),
  downloadUpdate: () => ipcRenderer.send('download-update'),
  cancelUpdate: () => ipcRenderer.send('cancel-update'),
  installUpdate: () => ipcRenderer.send('install-update'),
  openUpdateFolder: () => ipcRenderer.send('open-update-folder'),
  onUpdateStatus: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on('update-status', handler);
    return () => ipcRenderer.removeListener('update-status', handler);
  },
  license: {
    getStatus: () => ipcRenderer.invoke('license:get-status'),
    activate: (licenseKey, serverUrl) => ipcRenderer.invoke('license:activate', { licenseKey, serverUrl }),
    refresh: () => ipcRenderer.invoke('license:refresh'),
    deactivate: () => ipcRenderer.invoke('license:deactivate'),
    onStatusChanged: (callback) => {
      const handler = (_event, data) => callback(data);
      ipcRenderer.on('license-status', handler);
      return () => ipcRenderer.removeListener('license-status', handler);
    },
  },
});
