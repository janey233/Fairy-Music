'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const invoke = (channel, ...args) => ipcRenderer.invoke(channel, ...args);
const on = (channel, cb) => {
  const listener = (_event, data) => cb(data);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
};

contextBridge.exposeInMainWorld('sonaTray', {
  getState: () => invoke('trayPanel:getState'),
  control: (action) => invoke('trayPanel:control', action),
  onState: (cb) => on('trayPanel:state', cb),
});