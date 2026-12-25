'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('pioneer', Object.freeze({
  getAppVersion: () => ipcRenderer.invoke('app:version'),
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
  discoverEmails: input => ipcRenderer.invoke('hospitals:discover-emails', input),
  discoverWebsite: input => ipcRenderer.invoke('hospitals:discover-website', input),
  setLeadSaved: input => ipcRenderer.invoke('hospitals:set-saved', input),
  states: () => ipcRenderer.invoke('hospitals:states'),
  importCms: () => ipcRenderer.invoke('cms:import'),
  importNppes: () => ipcRenderer.invoke('nppes:import'),
  searchNppes: input => ipcRenderer.invoke('nppes:search', input),
  lookupNpi: input => ipcRenderer.invoke('npi:lookup', input),
  searchCmsClinicians: input => ipcRenderer.invoke('cms-clinicians:search', input),
  listNppes: filters => ipcRenderer.invoke('nppes:list', filters),
  countNppes: filters => ipcRenderer.invoke('nppes:count', filters),
  exportNppesExcel: filters => ipcRenderer.invoke('nppes:export-excel', filters),
  exportCsv: filters => ipcRenderer.invoke('hospitals:export', filters),
  exportExcel: filters => ipcRenderer.invoke('hospitals:export-excel', filters),
  backupDatabase: () => ipcRenderer.invoke('database:backup'),
  restoreDatabase: () => ipcRenderer.invoke('database:restore'),
  placesKeyStatus: () => ipcRenderer.invoke('places:key-status'),
  savePlacesKey: key => ipcRenderer.invoke('places:save-key', key),
  searchPlaces: input => ipcRenderer.invoke('places:search', input),
  savePlaceId: id => ipcRenderer.invoke('places:save-id', id),
  openExternal: url => ipcRenderer.invoke('external:open-url', url),
  chooseAndCall: (number, changeApp = false) => ipcRenderer.invoke('dialer:choose-and-call', { number, changeApp }),
  mailboxStatus: () => ipcRenderer.invoke('mailbox:status'),
  mailboxSaveAccount: input => ipcRenderer.invoke('mailbox:save-account', input),
  mailboxRemoveAccount: () => ipcRenderer.invoke('mailbox:remove-account'),
  mailboxTest: () => ipcRenderer.invoke('mailbox:test'),
  mailboxDeliverability: () => ipcRenderer.invoke('mailbox:deliverability'),
  mailboxFolders: () => ipcRenderer.invoke('mailbox:folders'),
  mailboxList: input => ipcRenderer.invoke('mailbox:list', input),
  mailboxRead: input => ipcRenderer.invoke('mailbox:read', input),
  mailboxSaveAttachment: input => ipcRenderer.invoke('mailbox:save-attachment', input),
  mailboxMarkSeen: input => ipcRenderer.invoke('mailbox:mark-seen', input),
  mailboxMove: input => ipcRenderer.invoke('mailbox:move', input),
  mailboxSend: input => ipcRenderer.invoke('mailbox:send', input),
  mailboxSaveDraft: input => ipcRenderer.invoke('mailbox:save-draft', input),
  mailboxChooseAttachments: () => ipcRenderer.invoke('mailbox:choose-attachments')
}));
