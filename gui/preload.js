const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  startServer: () => ipcRenderer.invoke('server:start'),
  stopServer: () => ipcRenderer.invoke('server:stop'),
  restartServer: () => ipcRenderer.invoke('server:restart'),
  launchClient: () => ipcRenderer.invoke('client:launch'),
  getInitialState: () => ipcRenderer.invoke('server:get-state'),
  onLogReceived: (callback) => ipcRenderer.on('server:log', (event, data) => callback(data)),
  onStatusChanged: (callback) => ipcRenderer.on('server:status', (event, status) => callback(status)),
  removeAllListeners: () => {
    ipcRenderer.removeAllListeners('server:log');
    ipcRenderer.removeAllListeners('server:status');
  },
  minimizeWindow: () => ipcRenderer.send('window:minimize'),
  closeWindow: () => ipcRenderer.send('window:close')
});
