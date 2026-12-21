const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('api', {
  options: () => ipcRenderer.invoke('options'),
  pickFolder: () => ipcRenderer.invoke('pick-folder'),
  scanFolder: (p) => ipcRenderer.invoke('scan-folder', p),
  outputDir: (o) => ipcRenderer.invoke('output-dir', o),
  start: (o) => ipcRenderer.invoke('start', o),
  stop: () => ipcRenderer.invoke('stop'),
  openPath: (p) => ipcRenderer.invoke('open-path', p),
  pathForFile: (file) => webUtils.getPathForFile(file),
  onProbe: (cb) => ipcRenderer.on('probe', (_e, d) => cb(d)),
  onRun: (cb) => ipcRenderer.on('run', (_e, d) => cb(d)),
});
