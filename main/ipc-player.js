'use strict';
// 第二阶段按 IPC 域行为等价拆分自 main/main.js registerIpc：歌曲评论、流地址解析预取、音频设备与 WASAPI 独占/均衡器及退出停采 IPC。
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
const { LoudnessCache } = require('./loudness-cache');

let loudnessCache = null;
function getLoudnessCache() {
  if (!loudnessCache) {
    loudnessCache = new LoudnessCache(path.join(app.getPath('userData'), 'loudness-cache.json'), { limit: 5000, writeDelay: 900 });
  }
  return loudnessCache;
}

const SOURCE_FALLBACK_PLATFORMS = ['netease', 'qq', 'kugou', 'bilibili', 'qishui'];
const SOURCE_PLATFORM_NAMES = {
  netease: '网易云音乐', qq: 'QQ音乐', kugou: '酷狗音乐', bilibili: '哔哩哔哩',
  qishui: '汽水音乐', youtube: 'YouTube', spotify: 'Spotify', apple: 'Apple Music', local: '本地音乐',
};
function sourceTimeout(p, ms) {
  let timer;
  const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('timeout')), ms); });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}
const SHARE_HEADER_KEYS = { referer: 'Referer', origin: 'Origin', 'user-agent': 'User-Agent', accept: 'Accept', 'accept-language': 'Accept-Language' };
function sanitizeShareHeaders(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw)) {
    const name = SHARE_HEADER_KEYS[String(k).toLowerCase()];
    if (!name || typeof v !== 'string' || !v || /[\r\n]/.test(v)) continue;
    out[name] = v.slice(0, 512);
  }
  return out;
}
function buildShareInfo(r) {
  if (!r || !r.url) return null;
  const headers = sanitizeShareHeaders(r.headers);
  const candidates = [];
  const seen = new Set();
  const push = (u) => {
    const s = String(u == null ? '' : u).trim();
    if (!/^https?:\/\//i.test(s) || seen.has(s)) return;
    seen.add(s);
    candidates.push({ url: s, headers });
  };
  if (Array.isArray(r.candidateUrls)) for (const u of r.candidateUrls) push(u);
  push(r.url);
  return candidates.length ? { candidates: candidates.slice(0, 4) } : null;
}

function registerPlayerIpc(ctx) {
  const h = ctx.ipc.h;
h('song:comments', async (_e, { platform, song, page = 1, limit = 20 } = {}) => {
    const p = providers[platform];
    if (!p || typeof p.comments !== 'function') {
      return ctx.ok({ supported: false, reason: '该平台暂未开放评论', hot: [], list: [], total: 0, more: false });
    }
    try {
      const r = await p.comments(song || {}, { page, limit, cookie: ctx.accounts ? ctx.accounts.getCookie(platform) : '' });
      return ctx.ok({
        supported: !r.unsupported,
        hot: Array.isArray(r.hot) ? r.hot : [],
        list: Array.isArray(r.list) ? r.list : [],
        total: Number(r.total) || 0,
        more: !!r.more,
        source: r.source || '',
      });
    } catch (err) {
      return ctx.ok({ supported: false, reason: (err && err.message) || '该平台评论暂时无法读取', hot: [], list: [], total: 0, more: false });
    }
  });
// v2 第二阶段：播放失败自动换源兜底。使用全局同曲置信度评分器在其它平台候选里严格挑选，
// 只替换当前播放项，不改变任何平台正常搜索结果的原始排序。
h('stream:fallback', async (_e, song) => {
    const t0 = Date.now();
    if (!song || !song.title || song.local || !song.platform) return ctx.ok({ found: false });
    const tm = await lyricMatch.loadTrackMatch();
    if (!tm || typeof tm.pickBestMatch !== 'function') return ctx.ok({ found: false });
    const tried = Array.isArray(song._fallbackTried) ? song._fallbackTried.map(String) : [];
    const exclude = new Set([String(song.platform), ...tried]);
    const ids = SOURCE_FALLBACK_PLATFORMS.filter((id) => !exclude.has(id) && providers[id] && typeof providers[id].search === 'function');
    if (!ids.length) return ctx.ok({ found: false, tried });
    const keyword = `${song.title || ''} ${song.artist || ''}`.replace(/\s+/g, ' ').trim();
    const settled = await Promise.allSettled(ids.map((id) => sourceTimeout(
      providers[id].search(keyword, { limit: 8, page: 1 }), 7000
    )));
    const candidates = [];
    settled.forEach((r, i) => {
      if (r.status !== 'fulfilled' || !Array.isArray(r.value)) return;
      for (const s of r.value) {
        if (!s || !s.title) continue;
        candidates.push({ ...s, _platform: ids[i] });
      }
    });
    const target = {
      title: song.title || '',
      artist: song.artist || '',
      album: song.album || '',
      duration: Number(song.duration) || 0,
    };
    // 自动换源宁缺毋滥：默认 78 分，确保同名翻唱 / DJ 变速 / 现场剪辑不会顶替原唱
    const best = tm.pickBestMatch(candidates, target, { minScore: Number(song._fallbackMinScore) || 78 });
    if (!best || !best.candidate) {
      try { if (ctx.diag) ctx.diag.info('stream.fallback', { found: false, from: song.platform, uid: song.uid || '', ms: Date.now() - t0 }); } catch { /* ignore */ }
      return ctx.ok({ found: false, tried });
    }
    const c = best.candidate;
    const platform = c._platform;
    const platformName = SOURCE_PLATFORM_NAMES[platform] || platform;
    const nextTried = Array.from(new Set([...exclude, platform]));
    try { if (ctx.diag) ctx.diag.info('stream.fallback', { found: true, from: song.platform, to: platform, score: best.score, ms: Date.now() - t0 }); } catch { /* ignore */ }
    return ctx.ok({
      found: true,
      score: best.score,
      reason: best.reason,
      platform,
      platformName,
      tried: nextTried,
      song: {
        ...c,
        platform,
        uid: c.uid || `${platform}:${c.id || ''}`,
        _platform: undefined,
        _fallbackTried: nextTried,
      },
    });
  });
// v2 第二阶段：在线流响度增益 LRU 缓存（uid + 音质档位，上限 5000 条，原子写入本地 JSON）
h('loudness:get', (_e, { uid, tier } = {}) => {
    const v = uid ? getLoudnessCache().get(uid, tier) : null;
    return ctx.ok({ entry: v });
  });
h('loudness:set', (_e, { uid, tier, lufs, gainDb } = {}) => {
    if (!uid) return ctx.ok({ saved: false });
    const saved = getLoudnessCache().set(uid, tier, { lufs, gainDb, at: Date.now() });
    return ctx.ok({ saved });
  });
h('loudness:batchGet', (_e, items) => {
    const cache = getLoudnessCache();
    const out = {};
    if (Array.isArray(items)) {
      for (const it of items.slice(0, 300)) {
        if (!it || !it.uid) continue;
        const k = `${it.uid}|${it.tier || 'default'}`;
        const v = cache.get(it.uid, it.tier);
        if (v) out[k] = v;
      }
    }
    return ctx.ok({ entries: out });
  });
h('stream:resolve', async (_e, song, opts = {}) => {
    const t0 = Date.now();
    if (!song || !song.platform) throw new Error('无效的歌曲信息');
    const wantTier = String((opts && opts.quality) || '').trim();
    const wantQuality = wantTier && wantTier !== 'auto' ? wantTier : '';
    if (song.local) {
      if (!song.filePath || !fs.existsSync(song.filePath)) {
        throw Object.assign(new Error('本地文件不存在，可能已被移动或删除'), { code: 'MISSING' });
      }
      const srcExt = path.extname(song.filePath).slice(1).toLowerCase();
      const url = ctx.streamServer.registerFile(song.filePath);
      // v7：DSD / APE / WavPack / ALAC / AIFF 等 Chromium 内核不能直接解码的母带格式交由原生音频引擎直解，
      // 不再调用 FFmpeg 转码；其余格式仍由 <audio> 播放以保留音效、一起听采集等 WebAudio 能力
      const NATIVE_ONLY = { dsf: 'DSF DSD', dff: 'DFF DSD', ape: "Monkey's Audio", wv: 'WavPack', wvc: 'WavPack', alac: 'ALAC', aiff: 'AIFF', aif: 'AIFF', mka: 'MKA', tta: 'TTA', tak: 'TAK' };
      const nativeLabel = NATIVE_ONLY[srcExt] || ((srcExt === 'm4a' || srcExt === 'm4b') && /alac/i.test(String(song.codec || '')) ? 'ALAC' : '') || (srcExt === 'wma' ? 'WMA' : '');
      const nativeOnly = !!nativeLabel;
      const quality = nativeOnly ? `${nativeLabel} · 原生直解` : '本地文件';
      const qualityDetail = nativeOnly ? `${nativeLabel} 原生解码（不经转码）` : '已下载到本地';
      try { if (ctx.diag) ctx.diag.info('stream.resolve', { ok: true, local: true, ms: Date.now() - t0, nativeOnly }); } catch { /* ignore */ }
      return ctx.ok({ stream: { url, ext: srcExt, quality, qualityTier: 'local', requestedTier: 'local', fallback: false, qualityDetail, nativeOnly, localPath: song.filePath } });
    }
    const p = providers[song.platform];
    if (!p) throw new Error('不支持的平台');
    // v5.82：命中上一首播放期间预解析好的流（已带开头预缓冲），免去二次解析与首段等待
    const prefetched = ctx.takePrefetchedStream(song, wantQuality);
    if (prefetched && prefetched.stream) {
      try { if (ctx.diag) ctx.diag.info('stream.resolve', { ok: true, prefetched: true, platform: song.platform, uid: song.uid || '', ms: Date.now() - t0 }); } catch { /* ignore */ }
      return ctx.ok({ stream: { ...prefetched.stream, prefetched: true } });
    }
    const quality = wantQuality || ctx.qualityFor(song.platform);
    let r;
    try {
      r = await p.resolveUrl(song, { quality, cookie: ctx.accounts.getCookie(song.platform), ...ctx.accountTier(song.platform) });
    } catch (err) {
      try { if (ctx.diag) ctx.diag.warn('stream.resolve', { ok: false, platform: song.platform, uid: song.uid || '', code: (err && err.code) || '', message: (err && err.message) || String(err), ms: Date.now() - t0 }); } catch { /* ignore */ }
      throw err;
    }
    const url = ctx.streamServer.registerStream({ url: r.url, headers: r.headers });
    try { if (ctx.diag) ctx.diag.info('stream.resolve', { ok: true, platform: song.platform, uid: song.uid || '', qualityTier: r.qualityTier || '', fallback: !!r.fallback, ms: Date.now() - t0 }); } catch { /* ignore */ }
    return ctx.ok({
      stream: {
        url,
        ext: r.ext,
        quality: r.quality || '',
        qualityTier: r.qualityTier || '',
        qualityDetail: r.qualityDetail || r.quality || '',
        requestedTier: r.requestedTier || quality,
        fallback: !!r.fallback,
        trial: !!r.trial,
        auto: quality === 'auto',
        topTier: r.topTier || '',
        available: Array.isArray(r.available) ? r.available : null,
        share: buildShareInfo(r),
      },
    });
  });
h('stream:register', async (_e, payload = {}) => {
    const raw = String((payload && payload.url) || '').trim();
    if (!/^https?:\/\//i.test(raw)) throw new Error('无效的共享音源地址');
    const url = ctx.streamServer.registerStream({ url: raw, headers: sanitizeShareHeaders(payload && payload.headers) });
    return ctx.ok({ url });
  });
h('stream:prefetch', async (_e, song, opts = {}) => {
    if (!song || !song.platform || song.local) return ctx.ok({ skipped: true });
    const wantTier = String((opts && opts.quality) || '').trim();
    const wantQuality = wantTier && wantTier !== 'auto' ? wantTier : '';
    const key = ctx.streamPrefetchKey(song, wantQuality);
    if (!key) return ctx.ok({ skipped: true });
    const exist = ctx.streamPrefetchCache.get(key);
    if (exist && Date.now() - exist.at < ctx.STREAM_PREFETCH_TTL_MS) return ctx.ok({ cached: true, url: exist.stream.url });
    const p = providers[song.platform];
    if (!p) return ctx.ok({ skipped: true });
    try {
      const quality = wantQuality || ctx.qualityFor(song.platform);
      const r = await p.resolveUrl(song, { quality, cookie: ctx.accounts.getCookie(song.platform), ...ctx.accountTier(song.platform) });
      const url = ctx.streamServer.registerStream({ url: r.url, headers: r.headers });
      try { ctx.streamServer.prefetch(url); } catch { /* ignore */ }
      const stream = {
        url,
        ext: r.ext,
        quality: r.quality || '',
        qualityTier: r.qualityTier || '',
        qualityDetail: r.qualityDetail || r.quality || '',
        requestedTier: r.requestedTier || quality,
        fallback: !!r.fallback,
        trial: !!r.trial,
        auto: quality === 'auto',
        topTier: r.topTier || '',
        available: Array.isArray(r.available) ? r.available : null,
        share: buildShareInfo(r),
      };
      ctx.streamPrefetchCache.set(key, { at: Date.now(), stream });
      while (ctx.streamPrefetchCache.size > 4) {
        const firstKey = ctx.streamPrefetchCache.keys().next().value;
        const old = ctx.streamPrefetchCache.get(firstKey);
        ctx.streamPrefetchCache.delete(firstKey);
        try { if (old && old.stream && old.stream.url) ctx.streamServer.dropPrefetch(old.stream.url); } catch { /* ignore */ }
      }
      return ctx.ok({ prefetched: true, url });
    } catch (err) {
      return ctx.ok({ skipped: true, error: String((err && err.message) || err) });
    }
  });
app.on('before-quit', () => {
    try { if (ctx.audioHost) ctx.audioHost.stopWatch(); } catch { /* ignore */ }
    try { if (loudnessCache) loudnessCache.flush(); } catch { /* ignore */ }
  });
h('audio:devices', async () => {
    if (!ctx.audioHost.available) return ctx.ok({ devices: [], available: false });
    // v6.0：首次读取时同时启动设备监听（输出设备插拔 / 默认设备切换时通知渲染层）
    if (!ctx.deviceWatchStarted) {
      ctx.deviceWatchStarted = true;
      ctx.audioHost.startWatch(() => {
        try {
          for (const w of BrowserWindow.getAllWindows()) {
            if (!w.isDestroyed()) w.webContents.send('audio:devices-changed');
          }
        } catch { /* ignore */ }
      });
    }
    const devices = await ctx.audioHost.listDevices();
    return ctx.ok({ devices, available: true });
  });
h('audio:peaceScan', async (_e, opts = {}) => {
    try {
      const r = peaceEq.scanPeaceDir(String(opts.dir || ''), Array.isArray(opts.extraDirs) ? opts.extraDirs : []);
      return ctx.ok({ dirs: r.dirs, presets: r.presets, errors: r.errors });
    } catch (err) {
      return ctx.ok({ dirs: [], presets: [], errors: [(err && err.message) || '读取 Peace 配置失败'] });
    }
  });
h('audio:peaceImport', async () => {
    const res = await dialog.showOpenDialog(ctx.win, {
      title: '导入 Peace / Equalizer APO 调音方案',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'Peace / APO 调音方案 (.peace / .txt)', extensions: ['peace', 'txt'] },
        { name: '所有文件', extensions: ['*'] },
      ],
    });
    if (res.canceled || !res.filePaths || !res.filePaths.length) return ctx.ok({ canceled: true, presets: [], errors: [] });
    const presets = [];
    const errors = [];
    for (const fp of res.filePaths) {
      try {
        const list = peaceEq.parseImportedFile(fp);
        if (!list.length) errors.push(`${require('node:path').basename(fp)}: 没有可用的均衡滤波段`);
        presets.push(...list);
      } catch (err) {
        errors.push(`${require('node:path').basename(fp)}: ${(err && err.message) || '解析失败'}`);
      }
    }
    return ctx.ok({ canceled: false, presets, errors });
  });
h('audio:opraSearch', async (_e, opts = {}) => {
    try {
      const r = await opraEq.search(app.getPath('userData'), {
        query: String(opts.query || ''),
        limit: Number(opts.limit) || 36,
        force: !!opts.force,
      });
      return ctx.ok(r);
    } catch (err) {
      return ctx.ok({ ok: false, query: String(opts.query || ''), items: [], total: 0, error: (err && err.message) || '在线方案库暂时不可用' });
    }
  });
h('audio:exclusiveStart', async (_e, opts = {}) => {
    const t0 = Date.now();
    const rawUrl = String(opts.url || '');
    let filePath = String(opts.filePath || '');
    if (!filePath && rawUrl) {
      try { filePath = ctx.streamServer.resolveFileUrl(rawUrl) || ''; } catch { filePath = ''; }
    }
    if (filePath && !fs.existsSync(filePath)) filePath = '';
    const mode = opts.mode === 'shared' ? 'shared' : 'exclusive';
    let info;
    try {
      info = await ctx.audioHost.start({
        deviceId: String(opts.deviceId || ''),
        url: rawUrl,
        filePath,
        mode,
        volume: Number(opts.volume),
        start: Number(opts.start) || 0,
        paused: !!opts.paused,
        meta: opts.meta && typeof opts.meta === 'object' ? opts.meta : null,
        mirrorDeviceId: String(opts.mirrorDeviceId || ''),
        channels: [2, 4, 6, 8].includes(Number(opts.channels)) ? Number(opts.channels) : 0,
      });
    } catch (err) {
      try { if (ctx.diag) ctx.diag.warn('audio.exclusiveStart', { ok: false, mode, code: (err && err.code) || '', message: (err && err.message) || String(err), ms: Date.now() - t0 }); } catch { /* ignore */ }
      throw err;
    }
    ctx.diagAudioMode = mode === 'shared' ? '原生解码共享直出（Windows 系统混音器）' : 'WASAPI 独占 / 原生直通';
    try { if (ctx.diag) ctx.diag.info('audio.exclusiveStart', { ok: true, mode, sampleRate: info && info.sampleRate, bits: info && info.bits, channels: info && info.channels, dsd: !!(info && info.dsd), ms: Date.now() - t0 }); } catch { /* ignore */ }
    return ctx.ok({ info });
  });
h('audio:exclusiveControl', async (_e, { action, value } = {}) => {
    switch (action) {
      case 'pause':
        ctx.audioHost.pause();
        return ctx.ok();
      case 'resume':
        ctx.audioHost.resume();
        return ctx.ok();
      case 'volume':
        ctx.audioHost.setVolume(value);
        return ctx.ok();
      case 'seek': {
        const okSeek = await ctx.audioHost.seek(value);
        return ctx.ok({ seeked: okSeek });
      }
      case 'stop':
        ctx.audioHost.stop('STOPPED');
        ctx.diagAudioMode = '已停止（独占 / 原生直通）';
        return ctx.ok();
      default:
        throw new Error('未知的音频控制命令');
    }
  });
}

module.exports = { registerPlayerIpc };
