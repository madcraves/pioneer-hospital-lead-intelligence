'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('pioneer', Object.freeze({
  checkForUpdates: () => ipcRenderer.invoke('updater:check'),
  installUpdate: () => ipcRenderer.invoke('updater:install'),
  onUpdateStatus: callback => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('updater:status', listener);
    return () => ipcRenderer.removeListener('updater:status', listener);
  },
  stats: () => ipcRenderer.invoke('dashboard:stats'),
  list: filters => ipcRenderer.invoke('hospitals:list', filters),
  count: filters => ipcRenderer.invoke('hospitals:count', filters),
  updateLead: input => ipcRenderer.invoke('hospitals:update-lead', input),
  states: () => ipcRenderer.invoke('hospitals:states'),
  importCms: () => ipcRenderer.invoke('cms:import'),
  importNppes: () => ipcRenderer.invoke('nppes:import'),
  searchNppes: input => ipcRenderer.invoke('nppes:search', input),
  listNppes: filters => ipcRenderer.invoke('nppes:list', filters),
  countNppes: filters => ipcRenderer.invoke('nppes:count', filters),
  exportNppesExcel: filters => ipcRenderer.invoke('nppes:export-excel', filters),
  exportCsv: filters => ipcRenderer.invoke('hospitals:export', filters),
  exportExcel: filters => ipcRenderer.invoke('hospitals:export-excel', filters),
  backupDatabase: () => ipcRenderer.invoke('database:backup'),
  restoreDatabase: () => ipcRenderer.invoke('database:restore'),
  placesKeyStatus: () => ipcRenderer.invoke('places:key-status'),
  savePlacesKey: key => ipcRenderer.invoke('places:save-key', key),
  sheetsStatus: () => ipcRenderer.invoke('sheets:status'),
  saveSheetsConfig: config => ipcRenderer.invoke('sheets:save-config', config),
  connectSheets: () => ipcRenderer.invoke('sheets:connect'),
  syncSheets: filters => ipcRenderer.invoke('sheets:sync', filters),
  searchPlaces: input => ipcRenderer.invoke('places:search', input),
  savePlaceId: id => ipcRenderer.invoke('places:save-id', id),
  openExternal: url => ipcRenderer.invoke('external:open-url', url)
}));
