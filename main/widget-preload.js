'use strict';

/* v5.59 桌面悬浮小组件预加载：读取/控制、无边框自绘拖动与自由缩放 */
const { contextBridge, ipcRenderer } = require('electron');

const invoke = (channel, ...args) => ipcRenderer.invoke(channel, ...args);
const send = (channel, ...args) => ipcRenderer.send(channel, ...args);

let winAnimPaused = false;
function applyWinAnimPausedClass() {
  const el = document.documentElement;
  if (el) el.classList.toggle('win-anim-paused', winAnimPaused);
}
ipcRenderer.on('win:throttle', (_e, data) => {
  winAnimPaused = !!(data && data.paused);
  applyWinAnimPausedClass();
  try { document.dispatchEvent(new CustomEvent('win:throttle', { detail: { paused: winAnimPaused } })); } catch { /* ignore */ }
});
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', applyWinAnimPausedClass, { once: true });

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
  // v5.65：桌面背景明暗变化时切换沉浸式文字配色
  onTextMode: (cb) => {
    const listener = (_e, data) => { try { cb(data); } catch { /* ignore */ } };
    ipcRenderer.on('widget:text-mode', listener);
    return () => ipcRenderer.removeListener('widget:text-mode', listener);
  },
});