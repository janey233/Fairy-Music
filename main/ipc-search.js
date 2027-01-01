'use strict';
// 第二阶段按 IPC 域行为等价拆分自 main/main.js registerIpc：单平台/聚合搜索、搜索建议与去重缓存、专辑艺人、公开歌单、MV 检索与封面 IPC。
// 通道注册数：14。原 registerIpc 的局部 helper 通过 ctx.ipc 共享，节流引用挂回 ctx。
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
const crypto = require('node:crypto');
const { getSharedImgCore } = require('./img-native');

// v6.10.18：封面取色 LRU 缓存（最多 96 张），换歌重复封面直接命中
const coverPaletteCache = new Map();
function cachePalette(key, pal) {
  coverPaletteCache.set(key, pal);
  if (coverPaletteCache.size > 96) {
    const first = coverPaletteCache.keys().next().value;
    if (first !== undefined) coverPaletteCache.delete(first);
  }
}
async function computeCoverPalette(src) {
  const core = getSharedImgCore();
  if (!core || typeof core.palette !== 'function' || !core.isPaletteAvailable()) return null;
  const key = crypto.createHash('sha1').update(src).digest('hex');
  if (coverPaletteCache.has(key)) {
    const hit = coverPaletteCache.get(key);
    coverPaletteCache.delete(key);
    coverPaletteCache.set(key, hit);
    return hit;
  }
  try {
    if (typeof fetch !== 'function' || typeof AbortController !== 'function') return null;
    const ctl = new AbortController();
    const timer = setTimeout(() => { try { ctl.abort(); } catch { /* ignore */ } }, 3000);
    if (timer && typeof timer.unref === 'function') timer.unref();
    let res;
    try {
      res = await fetch(src, { signal: ctl.signal });
    } finally {
      clearTimeout(timer);
    }
    if (!res || !res.ok) return null;
    const len = Number(res.headers.get('content-length') || 0);
    if (len > 12 * 1024 * 1024) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 64 || buf.length > 12 * 1024 * 1024) return null;
    const pal = await core.palette(buf);
    cachePalette(key, pal || null);
    return pal || null;
  } catch {
    return null;
  }
}

function registerSearchIpc(ctx) {
  const h = ctx.ipc.h;
h('search', async (_e, { platform, keyword, page = 1, limit } = {}) => {
    const p = providers[platform];
    if (!p) return ctx.ipc.searchErr(new Error('未知平台'));
    const kw = String(keyword || '').trim();
    if (!kw) return ctx.ok({ list: [] });
    try {
      const key = `s|${platform}|${kw.toLowerCase()}|${page}|${limit || ''}`;
      const list = await ctx.ipc.searchCached(key, () => ctx.ipc.aggCap(platform, p.search(kw, { page, limit })));
      return ctx.ok({ list });
    } catch (err) {
      return ctx.ipc.searchErr(err);
    }
  });
h('search:suggest', async (_e, { keyword, scope = 'all' } = {}) => {
    const kw = String(keyword || '').trim();
    if (!kw) return ctx.ok({ list: [] });
    try {
      const list = await suggest(kw, scope);
      return ctx.ok({ list });
    } catch {
      return ctx.ok({ list: [] });
    }
  });
h('search:aggregate', async (_e, { keyword, limit = 6 } = {}) => {
    const kw = String(keyword || '').trim();
    const ids = Object.keys(providers);
    const settled = await Promise.allSettled(ids.map((id) => ctx.ipc.aggCap(id, providers[id].search(kw, { limit }))));
    const results = {};
    ids.forEach((id, i) => {
      const r = settled[i];
      if (r.status === 'fulfilled') results[id] = { ok: true, list: r.value };
      else results[id] = { ok: false, list: [], error: r.reason?.message || '该平台暂时无法连接' };
    });
    return ctx.ok({ results });
  });
h('search:ext', async (_e, { platform, type, keyword, limit = 10, page = 1 } = {}) => {
    const p = providers[platform];
    if (!p) return ctx.ipc.searchErr(new Error('未知平台'));
    const kw = String(keyword || '').trim();
    if (!kw) return ctx.ok({ list: [], unsupported: false });
    const kind = type === 'album' ? 'album' : type === 'artist' ? 'artist' : 'playlist';
    if (typeof p.searchExt !== 'function') return ctx.ok({ list: [], unsupported: true });
    try {
      const key = `e|${platform}|${kind}|${kw.toLowerCase()}|${page}|${limit}`;
      const r = await ctx.ipc.searchCached(key, () => ctx.ipc.aggCap(platform, p.searchExt(kw, kind, { limit, page })));
      return ctx.ok({ list: r?.list || [], unsupported: !!r?.unsupported });
    } catch (err) {
      return ctx.ipc.searchErr(err);
    }
  });
h('search:aggregateExt', async (_e, { keyword, type, limit } = {}) => {
    const kw = String(keyword || '').trim();
    const kind = type === 'album' ? 'album' : type === 'artist' ? 'artist' : 'playlist';
    const ids = Object.keys(providers);
    if (!kw) return ctx.ok({ results: {} });
    const per = Number(limit) || (kind === 'album' ? 10 : kind === 'artist' ? 8 : 12);
    const settled = await Promise.allSettled(
      ids.map((id) => {
        const p = providers[id];
        if (typeof p.searchExt !== 'function') return Promise.resolve({ list: [], unsupported: true });
        return ctx.ipc.aggCap(id, p.searchExt(kw, kind, { limit: per, page: 1 }));
      })
    );
    const results = {};
    ids.forEach((id, i) => {
      const r = settled[i];
      if (r.status === 'fulfilled') {
        const v = r.value || {};
        results[id] = { ok: true, list: v.list || [], unsupported: !!v.unsupported };
      } else {
        results[id] = { ok: false, list: [], error: r.reason?.message || '该平台暂时无法连接' };
      }
    });
    return ctx.ok({ results });
  });
h('album:songs', async (_e, { platform, id, meta } = {}) => {
    const p = providers[platform];
    if (!p || typeof p.albumSongs !== 'function') throw Object.assign(new Error('该平台暂不支持专辑'), { code: 'FAIL' });
    const r = await p.albumSongs(id, meta || {});
    return ctx.ok({ info: r.info || {}, songs: r.songs || [] });
  });
h('artist:songs', async (_e, { platform, id, meta, sort } = {}) => {
    const p = providers[platform];
    if (!p || typeof p.artistSongs !== 'function') throw Object.assign(new Error('该平台暂不支持歌手'), { code: 'FAIL' });
    const r = await p.artistSongs(id, meta || {}, { sort: sort === 'new' ? 'new' : 'hot' });
    return ctx.ok({ info: r.info || {}, songs: r.songs || [] });
  });
h('playlist:public', async (_e, { platform, id, meta } = {}) => {
    const p = providers[platform];
    if (!p || typeof p.playlistDetail !== 'function') throw Object.assign(new Error('该平台暂不支持公开歌单'), { code: 'FAIL' });
    const r = await p.playlistDetail(id, meta || {});
    return ctx.ok({ info: r.info || {}, songs: r.songs || [], total: r.total || 0 });
  });
h('media:mvSearch', async (_e, opts = {}) => {
    const r = await mediaVideo.searchMV({
      keyword: opts.keyword,
      platforms: Array.isArray(opts.platforms) ? opts.platforms : undefined,
      limit: opts.limit,
    });
    return ctx.ok({ items: r.items || [], errors: r.errors || [] });
  });
h('media:mvResolve', async (_e, item = {}, opts = {}) => {
    if (!item || !item.platform || !item.id) throw new Error('无效的视频信息');
    let cookie = '';
    try { cookie = ctx.accounts ? ctx.accounts.getCookie(item.platform) : ''; } catch { cookie = ''; }
    const r = await mediaVideo.resolveMV(item, { prefer: opts.prefer || 'high', cookie });
    const url = ctx.streamServer.registerStream({ url: r.url, headers: r.headers || {} });
    return ctx.ok({
      stream: {
        url,
        platform: item.platform,
        id: item.id,
        quality: r.quality || '',
        title: r.title || item.title || '',
        artist: r.artist || item.artist || '',
        cover: r.cover || item.cover || '',
        duration: r.duration || item.duration || 0,
      },
    });
  });
h('media:mvForSong', async (_e, song = {}, opts = {}) => {
    if (!song || !song.title) return ctx.ok({ found: false });
    let cookie = '';
    const tryCookie = (p) => { try { return ctx.accounts && p ? ctx.accounts.getCookie(p) || '' : ''; } catch { return ''; } };
    cookie = tryCookie(song.platform) || tryCookie('bilibili');
    const prefer = opts.prefer === 'high' ? 'high' : 'normal';
    const r = await mediaVideo.findSongMV(song, { prefer, cookie });
    if (!r) return ctx.ok({ found: false });
    // 如果歌曲本身来自 B 站，直接用它自己的登录 Cookie
    if (!cookie && r.item.platform === 'bilibili') cookie = tryCookie('bilibili');
    const url = ctx.streamServer.registerStream({ url: r.resolved.url, headers: r.resolved.headers || {} });
    return ctx.ok({
      found: true,
      item: { ...r.item, title: r.resolved.title || r.item.title, artist: r.resolved.artist || r.item.artist },
      stream: { url, quality: r.resolved.quality || '' },
    });
  });
h('cover:save', async (e, payload = {}) => {
    try {
      const url = String(payload.url || '');
      if (!/^https?:\/\//i.test(url)) return ctx.fail(new Error('没有可下载的封面'));
      const platform = String(payload.platform || '');
      const referer = platform === 'netease' ? 'https://music.163.com/' : platform === 'qq' ? 'https://y.qq.com/' : platform === 'bilibili' ? 'https://www.bilibili.com/' : platform === 'kugou' ? 'https://www.kugou.com/' : '';
      const item = await ctx.streamServer.fetchImage(`${url}|${referer}`, url, referer);
      const ext = item.type === 'image/png' ? '.png' : item.type === 'image/webp' ? '.webp' : item.type === 'image/gif' ? '.gif' : '.jpg';
      const rawName = `${payload.artist ? String(payload.artist) + ' - ' : ''}${payload.title || '歌曲封面'}`;
      const base = rawName.replace(/[\\/:*?"<>|\r\n]+/g, '_').trim().slice(0, 90) || '歌曲封面';
      const win = BrowserWindow.fromWebContents(e.sender) || mainWindow;
      const r = await dialog.showSaveDialog(win, {
        title: '保存歌曲封面',
        defaultPath: path.join(app.getPath('pictures'), `${base}${ext}`),
        filters: [{ name: '图片', extensions: [ext.slice(1)] }],
      });
      if (r.canceled || !r.filePath) return ctx.ok({ canceled: true });
      await fsp.writeFile(r.filePath, item.buf);
      return ctx.ok({ saved: true, path: r.filePath });
    } catch (err) {
      return ctx.fail(err);
    }
  });
h('home:feed', async (_e, opts) => ctx.ok(await ctx.accounts.homeFeed(opts || {})));
h('cover:palette', async (_e, src) => {
    try {
      const raw = String(src || '').trim();
      if (!raw || raw.length > 8192 || !/^https?:\/\//i.test(raw)) return ctx.ok(null);
      return ctx.ok(await computeCoverPalette(raw));
    } catch {
      return ctx.ok(null);
    }
  });
h('home:maybe', async (_e, opts) => ctx.ok(await ctx.accounts.maybeLike(opts || {})));
}

module.exports = { registerSearchIpc };
