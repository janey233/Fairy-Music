'use strict';

/* v5.39 桌面悬浮小组件预加载：只暴露小组件所需的读取与控制能力 */
const { contextBridge, ipcRenderer } = require('electron');

const invoke = (channel, ...args) => ipcRenderer.invoke(channel, ...args);

contextBridge.exposeInMainWorld('sonaWidget', {
  getState: () => invoke('widget:getState'),
  control: (action, value) => invoke('widget:control', action, value),
  onState: (cb) => {
    const listener = (_e, data) => { try { cb(data); } catch { /* ignore */ } };
    ipcRenderer.on('widget:state', listener);
    return () => ipcRenderer.removeListener('widget:state', listener);
  },
});