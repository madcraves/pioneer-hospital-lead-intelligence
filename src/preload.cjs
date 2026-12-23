const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('pioneer', {
  stats: () => ipcRenderer.invoke('dashboard:stats'),
  list: filters => ipcRenderer.invoke('hospitals:list', filters),
  states: () => ipcRenderer.invoke('hospitals:states'),
  importCms: () => ipcRenderer.invoke('cms:import'),
  exportCsv: filters => ipcRenderer.invoke('hospitals:export', filters)
});