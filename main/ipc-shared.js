'use strict';
// 原 registerIpc 内部局部常量、缓存与辅助函数：统一收敛到 ctx.ipc，按原声明顺序初始化一次，供各 IPC 域模块闭包共享。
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

function initIpcShared(ctx) {
  ctx.ipc = Object.create(null);
  ctx.ipc.h = (channel, fn) => {
    ipcMain.handle(channel, async (event, ...args) => {
      try {
        return await fn(event, ...args);
      } catch (err) {
        return ctx.fail(err);
      }
    });
  };
  ctx.ipc.AGG_CAP_MS = 4600;
  ctx.ipc.aggCap = (id, pr, ms = ctx.ipc.AGG_CAP_MS) => {
    let timer = null;
    return Promise.race([
      pr,
      new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('连接超时')), ms); }),
    ]).finally(() => { if (timer) clearTimeout(timer); });
  };
  ctx.ipc.SEARCH_CACHE_TTL = 90000;
  ctx.ipc.SEARCH_ERROR_TTL = 15000;
  ctx.ipc.searchCache = new Map();
  ctx.ipc.searchInflight = new Map();
  ctx.ipc.trimSearchCache = function trimSearchCache() {
    if (ctx.ipc.searchCache.size <= 360) return;
    const now = Date.now();
    for (const [k, it] of ctx.ipc.searchCache) {
      if (now - it.t >= (it.err ? ctx.ipc.SEARCH_ERROR_TTL : ctx.ipc.SEARCH_CACHE_TTL)) ctx.ipc.searchCache.delete(k);
    }
    while (ctx.ipc.searchCache.size > 360) ctx.ipc.searchCache.delete(ctx.ipc.searchCache.keys().next().value);
  };
  ctx.ipc.searchCached = function searchCached(key, run) {
    const hit = ctx.ipc.searchCache.get(key);
    if (hit) {
      const ttl = hit.err ? ctx.ipc.SEARCH_ERROR_TTL : ctx.ipc.SEARCH_CACHE_TTL;
      if (Date.now() - hit.t < ttl) return hit.err ? Promise.reject(new Error(hit.err)) : Promise.resolve(hit.v);
      ctx.ipc.searchCache.delete(key);
    }
    if (ctx.ipc.searchInflight.has(key)) return ctx.ipc.searchInflight.get(key);
    const p = Promise.resolve().then(run).then((v) => {
      ctx.ipc.searchCache.set(key, { t: Date.now(), v });
      ctx.ipc.trimSearchCache();
      return v;
    }, (err) => {
      // 失败 / 超时也短暂记下，避免短时间内每次搜索都重复等待同一个不可达平台
      ctx.ipc.searchCache.set(key, { t: Date.now(), err: (err && err.message) || '该平台暂时无法连接' });
      ctx.ipc.trimSearchCache();
      throw err;
    }).finally(() => { ctx.ipc.searchInflight.delete(key); });
    ctx.ipc.searchInflight.set(key, p);
    return p;
  };
  ctx.ipc.searchErr = (err) => ({ ok: false, error: { message: (err && err.message) || '该平台暂时无法连接' } });
  ctx.ipc.annotTrimTimer = 0;
  ctx.ipc.biliLyricCache = new Map();
  ctx.ipc.cacheGet = (key, ttl) => {
    const hit = ctx.ipc.biliLyricCache.get(key);
    if (hit && Date.now() - hit.at < ttl) return hit.value;
    if (hit) ctx.ipc.biliLyricCache.delete(key);
    return null;
  };
  ctx.ipc.cacheSet = (key, value) => {
    if (ctx.ipc.biliLyricCache.size >= 120) {
      const first = ctx.ipc.biliLyricCache.keys().next().value;
      if (first !== undefined) ctx.ipc.biliLyricCache.delete(first);
    }
    ctx.ipc.biliLyricCache.set(key, { at: Date.now(), value });
  };
  ctx.ipc.readLibrary = () => {
    const lib = ctx.store.get('library') || [];
    const alive = lib.filter((x) => x && x.filePath && fs.existsSync(x.filePath));
    if (alive.length !== lib.length) ctx.store.set('library', alive);
    return alive;
  };
  ctx.ipc.statsDateKey = (ts) => {
    const d = new Date(Number(ts) || Date.now());
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  };
  ctx.ipc.libSyncStatus = () => {
    const cur = ctx.store.get('settings') || {};
    const ls = cur.librarySync || {};
    return {
      dir: ls.dir || '',
      auto: ls.auto !== false,
      lastSyncAt: Number(ls.lastSyncAt) || 0,
      counts: librarySync.summarize(librarySync.buildPayload(ctx.store)),
    };
  };
  ctx.ipc.libSyncMergeIncoming = (incoming) => {
    const payload = incoming && typeof incoming === 'object' ? incoming : {};
    const picked = {
      favorites: Array.isArray(payload.favorites) ? payload.favorites : [],
      localPlaylists: Array.isArray(payload.localPlaylists) ? payload.localPlaylists : [],
      recent: Array.isArray(payload.recent) ? payload.recent : [],
      history: Array.isArray(payload.history) ? payload.history : [],
    };
    return picked;
  };
  ctx.ipc.isMiniPanelSender = (sender) => !!(
    (ctx.trayPanel && !ctx.trayPanel.isDestroyed() && sender === ctx.trayPanel.webContents) ||
    (ctx.trayClassic && !ctx.trayClassic.isDestroyed() && sender === ctx.trayClassic.webContents)
  );
}

module.exports = { initIpcShared };
