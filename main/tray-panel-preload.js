'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const invoke = (channel, ...args) => ipcRenderer.invoke(channel, ...args);
const on = (channel, cb) => {
  const listener = (_event, data) => cb(data);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
};

/* 窗口隐藏/park 到屏幕外时暂停 CSS 装饰动画与 rAF，恢复可见第一帧前由主进程先解除暂停 */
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
/* 缩回动画：主进程在 park 到屏幕外之前先通知页面做 110ms 收起过渡 */
ipcRenderer.on('trayPanel:closing', () => {
  try { document.dispatchEvent(new CustomEvent('tray-panel-closing')); } catch { /* ignore */ }
});
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', applyWinAnimPausedClass, { once: true });

contextBridge.exposeInMainWorld('sonaTray', {
  getState: () => invoke('trayPanel:getState'),
  control: (action) => invoke('trayPanel:control', action),
  onState: (cb) => on('trayPanel:state', cb),
});