'use strict';
// 第二阶段按 IPC 域行为等价拆分自 main/main.js registerIpc：插件列表、启停、安装卸载、数据读写与模板导出 IPC。
// 通道注册数：10。原 registerIpc 的局部 helper 通过 ctx.ipc 共享，节流引用挂回 ctx。
const { app, BrowserWindow, ipcMain, shell, dialog, Menu, session, screen, globalShortcut, Tray, nativeImage, nativeTheme, desktopCapturer, clipboard } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { StreamServer } = require('./stream-server');
const { Store, normalizeSettings, normalizeStats, DEFAULTS, normalizeLocalPlaylists } = require('./store');
const { DownloadManager } = require('./downloader');
const { providers } = require('./providers');
const { AudioHost } = require('./audio-host');
const peaceEq = require('./peace-eq');
const opraEq = require('./opra-eq');
const librarySync = require('./library-sync');
const { Accounts } = require('./accounts');
const { PLATFORMS } = require('./quality');
const { PLATFORM_TRAY, PLATFORM_BY_ID } = require('./tray-menu');
const annotator = require('./annotate');
const formatPatch = require('./format-patch');
const { PluginManager } = require('./plugins');
const { Updater } = require('./updater');
const { LocalLibrary } = require('./local-library');
const lyricMatch = require('./lyric-match');
const powerampSkin = require('./poweramp-skin');
const { suggest } = require('./suggest');
const mediaVideo = require('./media-video');
const { ResourceGovernor } = require('./resource-governor');
const { createThrottledSender } = require('./ipc-throttle');
const gpuPolicy = require('./gpu-policy');

function registerPluginsIpc(ctx) {
  const h = ctx.ipc.h;
h('plugins:list', () => ctx.ok({ plugins: ctx.plugins.listPublic(), dir: ctx.plugins.baseDir, version: app.getVersion() }));
h('plugins:get', (_e, id) => ctx.ok(ctx.plugins.read(id)));
h('plugins:setEnabled', (_e, id, on) => ctx.ok({ plugins: ctx.plugins.setEnabled(id, !!on) }));
h('plugins:remove', (_e, id) => ctx.ok({ plugins: ctx.plugins.remove(id) }));
h('plugins:installZip', async () => {
    const res = await dialog.showOpenDialog(ctx.win, {
      title: '选择插件压缩包（.zip）',
      filters: [{ name: 'Fairy Music 插件压缩包', extensions: ['zip'] }],
      properties: ['openFile'],
    });
    if (res.canceled || !res.filePaths?.[0]) return ctx.ok({ canceled: true, plugins: ctx.plugins.listPublic() });
    const plugin = await ctx.plugins.installZipFile(res.filePaths[0]);
    return ctx.ok({ plugin, plugins: ctx.plugins.listPublic() });
  });
h('plugins:installFolder', async () => {
    const res = await dialog.showOpenDialog(ctx.win, {
      title: '选择插件文件夹（里面要有 plugin.json）',
      properties: ['openDirectory'],
    });
    if (res.canceled || !res.filePaths?.[0]) return ctx.ok({ canceled: true, plugins: ctx.plugins.listPublic() });
    const plugin = await ctx.plugins.installFolder(res.filePaths[0]);
    return ctx.ok({ plugin, plugins: ctx.plugins.listPublic() });
  });
h('plugins:dataGet', (_e, id) => ctx.ok({ data: ctx.plugins.getData(id) }));
h('plugins:dataSet', (_e, id, data) => ctx.ok({ data: ctx.plugins.setData(id, data) }));
h('plugins:openDir', async () => { await shell.openPath(ctx.plugins.baseDir); return ctx.ok(); });
h('plugins:exportTemplate', async () => {
    const dir = await ctx.plugins.exportTemplate(ctx.store.get('settings').downloadDir);
    try { shell.showItemInFolder(dir); } catch { /* ignore */ }
    return ctx.ok({ dir });
  });
}

module.exports = { registerPluginsIpc };
