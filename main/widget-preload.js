'use strict';

/* v5.59 桌面悬浮小组件预加载：读取/控制、无边框自绘拖动与自由缩放 */
const { contextBridge, ipcRenderer } = require('electron');

const invoke = (channel, ...args) => ipcRenderer.invoke(channel, ...args);
const send = (channel, ...args) => ipcRenderer.send(channel, ...args);

contextBridge.exposeInMainWorld('sonaWidget', {
  getState: () => invoke('widget:getState'),
  control: (action, value) => invoke('widget:control', action, value),
  drag: (phase) => send('widget:drag', phase),
  dragEnd: () => send('widget:dragEnd'),
  resize: (phase) => send('widget:resize', phase),
  onState: (cb) => {
    const listener = (_e, data) => { try { cb(data); } catch { /* ignore */ } };
    ipcRenderer.on('widget:state', listener);
    return () => ipcRenderer.removeListener('widget:state', listener);
  },
});