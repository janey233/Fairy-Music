'use strict';
// 第二阶段按 IPC 域行为等价拆分自 main/main.js registerIpc：TURN 中继凭证、平台账号登录与歌单、一起听与喜欢状态 IPC。
// 通道注册数：18。原 registerIpc 的局部 helper 通过 ctx.ipc 共享，节流引用挂回 ctx。
const { app, BrowserWindow, ipcMain, shell, dialog, Menu, session, screen, globalShortcut, Tray, nativeImage, nativeTheme, desktopCapturer, clipboard, powerSaveBlocker } = require('electron');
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

function registerAccountIpc(ctx) {
  const h = ctx.ipc.h;
h('turn:creds', async (_e, opts = {}) => {
    try {
      const data = await ctx.getTurnCreds(!!(opts && opts.force));
      return ctx.ok({ iceServers: data.iceServers, expiresAt: (data.at || Date.now()) + 4 * 60 * 1000 });
    } catch (err) {
      return ctx.ok({ iceServers: [], error: String((err && err.message) || '获取中继服务失败') });
    }
  });
h('account:status', () => ctx.ok({ accounts: ctx.accounts.status() }));
h('account:qrStart', async (_e, platform) => ctx.ok({ qr: await ctx.accounts.qrStart(platform) }));
h('account:qrPoll', async (_e, platform, key) => ctx.ok({ ...(await ctx.accounts.qrPoll(platform, key)), accounts: ctx.accounts.status() }));
h('account:cookieLogin', async (_e, platform, cookie) => ctx.ok({ account: await ctx.accounts.cookieLogin(platform, cookie), accounts: ctx.accounts.status() }));
h('account:webLogin', async (_e, platform) => ctx.ok(await ctx.openPlatformWebLogin(platform)));
h('account:logout', (_e, platform) => ctx.ok(ctx.accounts.logout(platform)));
h('account:playlists', async (_e, platform) => ctx.ok({ playlists: await ctx.accounts.playlists(platform) }));
h('account:playlistSongs', async (_e, platform, id, opts) => ctx.ok(await ctx.accounts.playlistSongs(platform, id, opts || {})));
h('account:prefetchPlaylist', async (_e, platform, id) => ctx.ok({ cached: await ctx.accounts.prefetchPlaylistSongs(platform, id) }));
h('account:playlistPreview', async (_e, platform, id, limit, cover) => ctx.ok(await ctx.accounts.playlistPreview(platform, id, limit || 2, cover || '')));
h('account:exportCredential', (_e, platform) => ctx.ok(ctx.accounts.exportCredential(platform)));
h('account:dailyRecommend', async (_e, platform, opts) => ctx.ok(await ctx.accounts.dailyRecommend(platform, opts || {})));
h('account:radio', async (_e, platform, opts) => ctx.ok(await ctx.accounts.radio(platform, opts || {})));
h('account:likeStatus', async (_e, platform, song) => ctx.ok(await ctx.accounts.likeStatus(platform, song)));
h('account:likeStatusBatch', async (_e, platform, songs) => ctx.ok(await ctx.accounts.likeStatusBatch(platform, songs)));
h('account:likeToggle', async (_e, platform, song, like) => ctx.ok(await ctx.accounts.toggleLike(platform, song, like)));
ipcMain.on('together:active', (ev, active) => {
    try {
      if (ctx.win && !ctx.win.isDestroyed() && ev.sender !== ctx.win.webContents) return;
      const on = !!active;
      // v6.9.93：一起听期间持有 prevent-app-suspension 电源锁防止系统睡眠断网；退出房间释放（重复调用幂等，不受状态早退影响）
      try {
        if (powerSaveBlocker && typeof powerSaveBlocker.start === 'function') {
          if (on) {
            if (!ctx._tgPowerBlockerId || (typeof powerSaveBlocker.isStarted === 'function' && !powerSaveBlocker.isStarted(ctx._tgPowerBlockerId))) {
              ctx._tgPowerBlockerId = powerSaveBlocker.start('prevent-app-suspension');
            }
          } else if (ctx._tgPowerBlockerId) {
            const bid = ctx._tgPowerBlockerId;
            ctx._tgPowerBlockerId = 0;
            powerSaveBlocker.stop(bid);
          }
        }
      } catch { ctx._tgPowerBlockerId = 0; }
      if (ctx.togetherActive === on) return;
      ctx.togetherActive = on;
      ctx.applyBackgroundThrottle();
      if (!ctx.inBackground) return;
      const s = (ctx.store && ctx.store.get('settings')) || {};
      const lowMemory = s.backgroundLowMemory !== false && !ctx.togetherActive;
      ctx.sendToWin('bg:change', {
        active: true,
        reason: ctx.bgReason || 'background',
        lowMemory,
        hidden: (ctx.bgReason || 'background') === 'tray',
        keepPlatforms: ctx.trayKeepSettings(),
        hasDesktopLyric: !!(ctx.lyricWin && !ctx.lyricWin.isDestroyed() && ctx.lyricWin.isVisible()),
      });
      ctx.scheduleBackgroundTrim(lowMemory);
      try { if (ctx.governor) ctx.governor.setBackground(!ctx.togetherActive); } catch { /* ignore */ }
    } catch { /* ignore */ }
  });
}

module.exports = { registerAccountIpc };
