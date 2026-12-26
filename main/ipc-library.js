'use strict';
// 第二阶段按 IPC 域行为等价拆分自 main/main.js registerIpc：本地曲库、下载任务、媒体库、数据库 KV/统计/歌单/历史/收藏及曲库同步 IPC。
// 通道注册数：42。原 registerIpc 的局部 helper 通过 ctx.ipc 共享，节流引用挂回 ctx。
const { app, BrowserWindow, ipcMain, shell, dialog, Menu, session, screen, globalShortcut, Tray, nativeImage, nativeTheme, desktopCapturer, clipboard } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { StreamServer } = require('./stream-server');
const { Store, normalizeSettings, normalizeStats, normalizePlaybackSession, DEFAULTS, normalizeLocalPlaylists } = require('./store');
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

function registerLibraryIpc(ctx) {
  const h = ctx.ipc.h;
h('local:list', () => ctx.ok(ctx.localLib.list()));
h('local:pickFolders', async () => {
    const res = await dialog.showOpenDialog(ctx.win, {
      title: '选择音乐文件夹（可多选）',
      properties: ['openDirectory', 'multiSelections'],
    });
    if (res.canceled || !res.filePaths || !res.filePaths.length) return ctx.ok({ canceled: true, ...ctx.localLib.list() });
    const data = await ctx.localLib.addFolders(res.filePaths);
    return ctx.ok({ canceled: false, added: res.filePaths, ...data });
  });
h('local:addFolders', async (_e, folders) => ctx.ok(await ctx.localLib.addFolders(Array.isArray(folders) ? folders : [folders])));
h('local:removeFolder', async (_e, dir) => ctx.ok(await ctx.localLib.removeFolder(dir)));
h('local:rescan', () => ctx.ok(ctx.localLib.rescan()));
h('local:remove', (_e, uid) => ctx.ok(ctx.localLib.removeTrack(uid)));
h('local:match', async (_e, uid, force) => ctx.ok({ song: await ctx.localLib.matchOne(uid, !!force) }));
h('local:matchMissing', () => ctx.ok(ctx.localLib.queueMissing(false)));
h('local:setLoudness', (_e, uid, lufs) => ctx.ok({ song: ctx.localLib.setLoudness(uid, lufs) }));
h('local:openFolder', async (_e, uid) => {
    const t = ctx.localLib.findTrack(uid);
    if (t && t.filePath && fs.existsSync(t.filePath)) shell.showItemInFolder(t.filePath);
    return ctx.ok();
  });
h('downloads:list', () => ctx.ok({ tasks: ctx.downloader.list() }));
h('downloads:add', (_e, song, opts) => ctx.ok(ctx.downloader.add(song, opts && typeof opts === 'object' ? opts : {})));
h('downloads:pause', (_e, id) => { ctx.downloader.pause(id); return ctx.ok(); });
h('downloads:resume', (_e, id) => { ctx.downloader.resume(id); return ctx.ok(); });
h('downloads:cancel', (_e, id) => { ctx.downloader.cancel(id); return ctx.ok(); });
h('downloads:retry', (_e, id) => { ctx.downloader.retry(id); return ctx.ok(); });
h('downloads:remove', (_e, id) => { ctx.downloader.remove(id); return ctx.ok(); });
h('downloads:clearFinished', () => { ctx.downloader.clearFinished(); return ctx.ok(); });
h('downloads:openFolder', async (_e, filePath) => {
    if (filePath && fs.existsSync(filePath)) {
      shell.showItemInFolder(filePath);
    } else {
      await fsp.mkdir(ctx.store.get('settings').downloadDir, { recursive: true });
      await shell.openPath(ctx.store.get('settings').downloadDir);
    }
    return ctx.ok();
  });
h('library:list', () => ctx.ok({ library: ctx.ipc.readLibrary() }));
h('library:remove', async (_e, uid, deleteFile) => {
    const lib = ctx.ipc.readLibrary();
    const target = lib.find((x) => x.uid === uid);
    if (target && deleteFile) {
      try { await fsp.rm(target.filePath, { force: true }); } catch { /* ignore */ }
      try { if (target.song?.coverFile) await fsp.rm(path.join(ctx.coversDir, target.song.coverFile), { force: true }); } catch { /* ignore */ }
    }
    // 删除文件期间可能又完成了其他下载或删除，写回时重新读取当前曲库，避免并发读改写互相覆盖
    ctx.store.set('library', ctx.ipc.readLibrary().filter((x) => x.uid !== uid));
    return ctx.ok({ library: ctx.ipc.readLibrary() });
  });
h('library:openFolder', async (_e, filePath) => {
    if (filePath && fs.existsSync(filePath)) shell.showItemInFolder(filePath);
    else await shell.openPath(ctx.store.get('settings').downloadDir);
    return ctx.ok();
  });
h('db:get', () => ctx.ok({
    settings: ctx.store.get('settings'),
    favorites: ctx.store.get('favorites') || [],
    localPlaylists: normalizeLocalPlaylists(ctx.store.get('localPlaylists') || []),
    recent: ctx.store.get('recent') || [],
    history: ctx.store.get('history') || [],
    stats: normalizeStats(ctx.store.get('stats')),
    playbackSession: ctx.store.get('playbackSession') || null,
  }));
  // v6.9.8：跨重启 / 重装记忆上次播放队列与进度。存于 userData/sona-db.json（安装与卸载程序均不清理该目录）。
  h('session:save', (_e, payload, opts) => {
    try {
      const clean = normalizePlaybackSession(payload);
      ctx.store.set('playbackSession', clean);
      if (opts && opts.immediate && ctx.store && typeof ctx.store.saveNow === 'function') ctx.store.saveNow();
      return ctx.ok({ saved: true, position: clean ? clean.position : 0 });
    } catch (err) {
      return ctx.ok({ saved: false, error: String((err && err.message) || err) });
    }
  });
  ipcMain.on('session:saveSync', (_e, payload) => {
    try {
      const clean = normalizePlaybackSession(payload);
      ctx.store.set('playbackSession', clean);
      if (ctx.store && typeof ctx.store.saveNow === 'function') ctx.store.saveNow();
    } catch { /* 忽略退出阶段的写盘异常 */ }
  });
h('db:statsGet', () => {
    const stats = normalizeStats(ctx.store.get('stats'));
    return ctx.ok({ stats });
  });
h('db:statsAdd', (_e, entry) => {
    if (!entry || !entry.song || !entry.song.uid) return ctx.ok({ skipped: true });
    const stats = normalizeStats(ctx.store.get('stats'));
    const song = entry.song;
    const uid = String(song.uid).slice(0, 160);
    const now = Math.max(1, Math.min(Date.now() + 60000, Number(entry.at) || Date.now()));
    const addMs = Math.max(0, Math.min(10 * 60 * 1000, Math.round(Number(entry.ms) || 0)));
    const addPlay = entry.play ? 1 : 0;
    const addDone = entry.completed ? 1 : 0;
    if (!addMs && !addPlay && !addDone) return ctx.ok({ skipped: true });
    const clean = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, n);
    const platform = clean(song.platform || String(uid).split(':')[0] || 'unknown', 24).toLowerCase() || 'unknown';
    const prev = stats.songs[uid] || {
      uid,
      title: clean(song.title, 160) || '未知歌曲',
      artist: clean(song.artist, 120),
      album: clean(song.album, 120),
      platform,
      cover: clean(song.cover, 600),
      duration: Math.max(0, Math.min(86400, Math.round(Number(song.duration) || 0))),
      plays: 0,
      ms: 0,
      completed: 0,
      firstAt: now,
      lastAt: 0,
    };
    // 同一首歌可能从不同来源播放：保留最新歌名/歌手/封面，便于统计页跳转播放
    if (clean(song.title, 160)) prev.title = clean(song.title, 160);
    if (clean(song.artist, 120)) prev.artist = clean(song.artist, 120);
    if (clean(song.album, 120)) prev.album = clean(song.album, 120);
    if (clean(song.cover, 600)) prev.cover = clean(song.cover, 600);
    if (Number(song.duration) > 0) prev.duration = Math.max(0, Math.min(86400, Math.round(Number(song.duration))));
    prev.platform = platform;
    prev.plays = Math.max(0, (Number(prev.plays) || 0) + addPlay);
    prev.ms = Math.max(0, (Number(prev.ms) || 0) + addMs);
    prev.completed = Math.max(0, (Number(prev.completed) || 0) + addDone);
    if (!prev.firstAt || now < prev.firstAt) prev.firstAt = now;
    prev.lastAt = Math.max(Number(prev.lastAt) || 0, now);
    stats.songs[uid] = prev;
    stats.totalMs += addMs;
    stats.totalPlays += addPlay;
    stats.completedPlays += addDone;
    if (!stats.firstAt || now < stats.firstAt) stats.firstAt = now;
    stats.lastAt = Math.max(Number(stats.lastAt) || 0, now);
    const dayKey = ctx.ipc.statsDateKey(now);
    const day = stats.daily[dayKey] || { ms: 0, plays: 0 };
    day.ms += addMs;
    day.plays += addPlay;
    stats.daily[dayKey] = day;
    const pf = stats.platforms[platform] || { ms: 0, plays: 0 };
    pf.ms += addMs;
    pf.plays += addPlay;
    stats.platforms[platform] = pf;
    const hour = new Date(now).getHours();
    stats.hoursMs[hour] = (stats.hoursMs[hour] || 0) + addMs;
    stats.hoursPlays[hour] = (stats.hoursPlays[hour] || 0) + addPlay;
    stats.updatedAt = now;
    ctx.store.set('stats', stats);
    return ctx.ok({
      totalMs: stats.totalMs,
      totalPlays: stats.totalPlays,
      completedPlays: stats.completedPlays,
      firstAt: stats.firstAt,
      lastAt: stats.lastAt,
    });
  });
h('db:statsReset', () => {
    const stats = normalizeStats(null);
    ctx.store.set('stats', stats);
    return ctx.ok({ stats });
  });
h('library-sync:status', () => ctx.ok(ctx.ipc.libSyncStatus()));
h('library-sync:pickDir', async () => {
    const cur = ctx.store.get('settings') || {};
    const res = await dialog.showOpenDialog(ctx.win, {
      title: '选择同步文件夹（可放在 OneDrive / 坚果云 / 网盘同步目录）',
      defaultPath: (cur.librarySync && cur.librarySync.dir) || app.getPath('documents'),
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || !res.filePaths || !res.filePaths[0]) return ctx.ok({ canceled: true, ...ctx.ipc.libSyncStatus() });
    const settings = normalizeSettings({
      ...cur,
      librarySync: { ...(cur.librarySync || {}), dir: res.filePaths[0], auto: true },
    }, DEFAULTS.settings);
    ctx.store.set('settings', settings);
    return ctx.ok({ ...ctx.ipc.libSyncStatus(), settings });
  });
h('library-sync:disconnect', () => {
    const cur = ctx.store.get('settings') || {};
    const settings = normalizeSettings({ ...cur, librarySync: { ...(cur.librarySync || {}), dir: '' } }, DEFAULTS.settings);
    ctx.store.set('settings', settings);
    return ctx.ok({ ...ctx.ipc.libSyncStatus(), settings });
  });
h('library-sync:setAuto', (_e, on) => {
    const cur = ctx.store.get('settings') || {};
    const settings = normalizeSettings({ ...cur, librarySync: { ...(cur.librarySync || {}), auto: !!on } }, DEFAULTS.settings);
    ctx.store.set('settings', settings);
    return ctx.ok({ ...ctx.ipc.libSyncStatus(), settings });
  });
h('library-sync:now', async (_e, payload) => {
    const cur = ctx.store.get('settings') || {};
    const ls = cur.librarySync || {};
    const incoming = ctx.ipc.libSyncMergeIncoming(payload);
    if (!ls.dir) {
      const merged = librarySync.mergeLibrary(librarySync.buildPayload(ctx.store), incoming);
      librarySync.applyMerged(ctx.store, merged, normalizeLocalPlaylists);
      return ctx.ok({ ok: true, localOnly: true, merged, counts: librarySync.summarize(merged), ...ctx.ipc.libSyncStatus() });
    }
    const r = await librarySync.syncWithDir(ls.dir, ctx.store, incoming);
    if (!r.ok) return ctx.ok({ ok: false, error: r.error || '同步失败', ...ctx.ipc.libSyncStatus() });
    librarySync.applyMerged(ctx.store, r.merged, normalizeLocalPlaylists);
    const now = Date.now();
    const settings = normalizeSettings({ ...cur, librarySync: { ...ls, lastSyncAt: now } }, DEFAULTS.settings);
    ctx.store.set('settings', settings);
    return ctx.ok({ ok: true, dir: ls.dir, filePath: r.filePath, merged: r.merged, counts: r.counts, syncedAt: now, fileExisted: r.fileExisted, ...ctx.ipc.libSyncStatus() });
  });
h('library-sync:export', async (_e, payload) => {
    const d = new Date();
    const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
    const res = await dialog.showSaveDialog(ctx.win, {
      title: '导出 Fairy Music 音乐库备份',
      defaultPath: path.join(app.getPath('documents'), `fairy-music-library-${stamp}.json`),
      filters: [{ name: 'Fairy Music 音乐库备份', extensions: ['json'] }],
    });
    if (res.canceled || !res.filePath) return ctx.ok({ canceled: true });
    const merged = librarySync.mergeLibrary(librarySync.buildPayload(ctx.store), ctx.ipc.libSyncMergeIncoming(payload));
    const out = { schema: librarySync.SYNC_SCHEMA, updatedAt: Date.now(), ...merged };
    await librarySync.writeJsonAtomic(res.filePath, out);
    return ctx.ok({ ok: true, filePath: res.filePath, counts: librarySync.summarize(out) });
  });
h('library-sync:import', async (_e, payload) => {
    const res = await dialog.showOpenDialog(ctx.win, {
      title: '导入 Fairy Music 音乐库备份',
      defaultPath: app.getPath('documents'),
      properties: ['openFile'],
      filters: [{ name: 'Fairy Music 音乐库备份', extensions: ['json'] }],
    });
    if (res.canceled || !res.filePaths || !res.filePaths[0]) return ctx.ok({ canceled: true });
    const data = await librarySync.readJson(res.filePaths[0]);
    if (!data) return ctx.ok({ ok: false, error: '备份文件格式不正确，无法导入', ...ctx.ipc.libSyncStatus() });
    let merged = librarySync.mergeLibrary(librarySync.buildPayload(ctx.store), data);
    merged = librarySync.mergeLibrary(merged, ctx.ipc.libSyncMergeIncoming(payload));
    librarySync.applyMerged(ctx.store, merged, normalizeLocalPlaylists);
    return ctx.ok({ ok: true, filePath: res.filePaths[0], merged, counts: librarySync.summarize(merged), ...ctx.ipc.libSyncStatus() });
  });
h('library-sync:openDir', async () => {
    const cur = ctx.store.get('settings') || {};
    const dir = (cur.librarySync && cur.librarySync.dir) || '';
    if (!dir) return ctx.ok({ ok: false, error: '尚未选择同步文件夹' });
    const err = await shell.openPath(dir);
    return ctx.ok({ ok: !err, error: err || '' });
  });
h('db:localPlaylistsSave', (_e, list) => {
    const localPlaylists = normalizeLocalPlaylists(list);
    ctx.store.set('localPlaylists', localPlaylists);
    return ctx.ok({ localPlaylists });
  });
h('db:historyAdd', (_e, entry) => {
    if (!entry || !entry.song || !entry.song.uid) return ctx.ok({ history: ctx.store.get('history') || [] });
    const max = Math.max(100, Math.min(3000, Number(ctx.store.get('settings').historyMax) || 1000));
    let history = Array.isArray(ctx.store.get('history')) ? ctx.store.get('history') : [];
    const uid = String(entry.song.uid);
    // 同一首歌连续播放只更新时间与来源，不刷屏；不同来源重复出现则保留最新一条
    history = history.filter((x) => x && x.uid !== uid);
    history.unshift({
      uid,
      song: entry.song,
      at: Number(entry.at) || Date.now(),
      src: entry.src && typeof entry.src === 'object' ? {
        type: String(entry.src.type || 'single').slice(0, 24),
        id: String(entry.src.id || '').slice(0, 120),
        name: String(entry.src.name || '').slice(0, 120),
        platform: String(entry.src.platform || entry.song.platform || '').slice(0, 24),
      } : { type: 'single', id: '', name: '单曲播放', platform: String(entry.song.platform || '') },
    });
    if (history.length > max) history = history.slice(0, max);
    ctx.store.set('history', history);
    return ctx.ok({ history });
  });
h('db:historyRemove', (_e, uid) => {
    const list = Array.isArray(uid) ? uid.map((x) => String(x)) : [String(uid)];
    const drop = new Set(list);
    const history = (ctx.store.get('history') || []).filter((x) => x && !drop.has(String(x.uid)));
    ctx.store.set('history', history);
    return ctx.ok({ history });
  });
h('db:historyClear', () => { ctx.store.set('history', []); return ctx.ok({ history: [] }); });
h('db:favToggle', (_e, song) => {
    let favs = ctx.store.get('favorites') || [];
    const exists = favs.some((x) => x.uid === song.uid);
    if (exists) favs = favs.filter((x) => x.uid !== song.uid);
    else favs = [song, ...favs];
    ctx.store.set('favorites', favs);
    return ctx.ok({ favorites: favs, favorited: !exists });
  });
h('db:recentAdd', (_e, song) => {
    let recent = ctx.store.get('recent') || [];
    recent = recent.filter((x) => x.uid !== song.uid);
    recent.unshift(song);
    if (recent.length > 100) recent = recent.slice(0, 100);
    ctx.store.set('recent', recent);
    return ctx.ok({ recent });
  });
h('db:recentClear', () => { ctx.store.set('recent', []); return ctx.ok(); });
h('db:recentSearchAdd', (_e, keyword) => {
    const kw = String(keyword || '').trim();
    if (!kw) return ctx.ok({ recentSearches: ctx.store.get('settings').recentSearches });
    const settings = ctx.store.get('settings');
    let list = (settings.recentSearches || []).filter((x) => x !== kw);
    list.unshift(kw);
    list = list.slice(0, 12);
    settings.recentSearches = list;
    ctx.store.set('settings', settings);
    return ctx.ok({ recentSearches: list });
  });
h('db:recentSearchClear', () => {
    const settings = ctx.store.get('settings');
    settings.recentSearches = [];
    ctx.store.set('settings', settings);
    return ctx.ok({ recentSearches: [] });
  });
}

module.exports = { registerLibraryIpc };
