'use strict';
// 第二阶段行为等价重构拆分自 main/main.js：IPC 返回值包装、窗口消息发送、流预取缓存、音质档位与窗口毛玻璃检测等通用辅助。
// 跨模块共享状态与函数统一通过 ctx 访问；require 均为 Node 模块缓存中的同一实例。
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

function installSharedHelpers(ctx) {
  ctx.streamPrefetchKey = function streamPrefetchKey(song, quality) {
  if (!song || song.local) return '';
  const base = String(song.uid || `${song.platform || ''}:${song.id || song.songmid || song.hash || song.title || ''}`);
  const tier = String(quality || '').trim();
  return tier ? `${base}@${tier}` : base;
};

  ctx.takePrefetchedStream = function takePrefetchedStream(song, quality) {
  const key = ctx.streamPrefetchKey(song, quality);
  if (!key) return null;
  const hit = ctx.streamPrefetchCache.get(key);
  if (!hit) return null;
  ctx.streamPrefetchCache.delete(key);
  if (Date.now() - hit.at > ctx.STREAM_PREFETCH_TTL_MS) {
    try { if (ctx.streamServer && hit.stream && hit.stream.url) ctx.streamServer.dropPrefetch(hit.stream.url); } catch { /* ignore */ }
    return null;
  }
  return hit;
};

  ctx.ok = function ok(data = {}) {
  return { ok: true, ...data };
};

  ctx.fail = function fail(err) {
  return { ok: false, error: { code: err?.code || 'FAIL', message: err?.message || '操作失败，请稍后重试' } };
};

  ctx.sendToWin = function sendToWin(channel, payload) {
  if (ctx.win && !ctx.win.isDestroyed()) {
    try { ctx.win.webContents.send(channel, payload); } catch { /* ignore */ }
  }
};

  ctx.setPlatformBackground = function setPlatformBackground(pid, enabled) {
  const info = PLATFORM_BY_ID[pid];
  if (!info || !ctx.store) return;
  const s = ctx.store.get('settings');
  const map = { ...(s.platformBackground || {}) };
  map[pid] = !!enabled;
  s.platformBackground = map;
  ctx.store.set('settings', s);
  ctx.sendToWin('tray:platform-bg', { platform: pid, enabled: !!enabled, platformBackground: map });
  ctx.refreshTrayMenu();
};

  ctx.qualityFor = function qualityFor(platform) {
  const s = ctx.store && ctx.store.get('settings');
  const map = (s && s.quality) || {};
  return map[platform] || 'auto';
};

  ctx.accountTier = function accountTier(platform) {
  const st = (ctx.accounts && ctx.accounts.status()) || {};
  const a = st[platform] || {};
  return { vip: !!a.vip, svip: !!a.svip };
};

  ctx.downloadQualityFor = function downloadQualityFor(platform) {
  const s = ctx.store && ctx.store.get('settings');
  const dq = ((s && s.downloadQuality) || {})[platform];
  return dq && dq !== 'same' ? dq : ctx.qualityFor(platform);
};

  ctx.resolveHelperPath = function resolveHelperPath() {
  const base = process.resourcesPath || '';
  const packaged = [path.join(base, 'audio', 'SonaAudio.exe'), path.join(base, 'bin', 'SonaAudio.exe')].find((p) => fs.existsSync(p)) || '';
  const dev = path.join(__dirname, '..', 'tools', 'audio-host', 'bin', 'SonaAudio.exe');
  if (app.isPackaged && packaged) return packaged;
  return dev;
};

  ctx.detectWindowGlass = function detectWindowGlass() {
  if (process.platform !== 'win32') return false;
  const build = Number(String(os.release()).split('.')[2] || 0);
  return build >= 22621;
};

  ctx.fetchTurnCredsFromCloudflare = function fetchTurnCredsFromCloudflare() {
  return new Promise((resolve, reject) => {
    const https = require('node:https');
    const req = https.request('https://speed.cloudflare.com/turn-creds', {
      method: 'GET',
      family: 4,
      headers: {
        'Origin': 'https://speed.cloudflare.com',
        'Referer': 'https://speed.cloudflare.com/',
        'Accept': 'application/json',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      },
    }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { body += c; if (body.length > 32768) req.destroy(new Error('响应过大')); });
      res.on('end', () => {
        try {
          if (res.statusCode !== 200) throw new Error(`HTTP ${res.statusCode}`);
          const data = JSON.parse(body || '{}');
          const raw = Array.isArray(data.urls) ? data.urls : (data.urls ? [data.urls] : []);
          const turnOnly = raw.map((u) => String(u || '').trim()).filter((u) => /^(turn|turns):/i.test(u));
          // 剔除实测不分配的 UDP 443 与非 TLS 443 条目；每个 URL 独立成 iceServers 项，
          // 避免单条无效 URL 拖累整个分组的分配（跨运营商 UDP/TCP/TLS 多路并行兜底）。
          const urls = Array.from(new Set(turnOnly.concat(ctx.CF_TURN_EXTRA_URLS)))
            .filter((u) => u !== 'turn:turn.cloudflare.com:443?transport=udp' && u !== 'turn:turn.cloudflare.com:443?transport=tcp');
          if (!urls.length || !data.username || !data.credential) throw new Error('TURN 凭据格式异常');
          const username = String(data.username);
          const credential = String(data.credential);
          resolve({
            at: Date.now(),
            iceServers: urls.map((u) => ({ urls: u, username, credential })),
          });
        } catch (err) { reject(err); }
      });
    });
    req.on('error', reject);
    req.setTimeout(6500, () => req.destroy(new Error('TURN 凭据请求超时')));
    req.end();
  });
};

  function customIceFromSettings(settings) {
    const s = settings || {};
    const urls = String(s.tgCustomIceUrl || '').split(/[\n,;]+/).map((x) => x.trim()).filter((x) => /^(?:stuns?|turns?):\S+$/i.test(x));
    const username = String(s.tgCustomIceUser || '').trim();
    const credential = String(s.tgCustomIceCred || '').trim();
    const out = [];
    for (const url of Array.from(new Set(urls)).slice(0, 8)) {
      if (/^stuns?:/i.test(url)) out.push({ urls: url });
      else if (username && credential) out.push({ urls: url, username, credential });
    }
    return out;
  }

  ctx.getTurnCreds = function getTurnCreds(force = false) {
  // 自建 STUN/TURN 优先：配置后立即返回（云朵兜底仅在后台刷新，不阻塞开房/重连）。
  const settings = (ctx.store && ctx.store.get('settings')) || {};
  const custom = customIceFromSettings(settings);
  const TTL = 4 * 60 * 1000;
  const SOFT = 20 * 1000;
  const age = ctx.turnCredsCache.data ? Date.now() - ctx.turnCredsCache.at : Infinity;
  if (custom.length) {
    if (!ctx.turnCredsCache.inflight && (!ctx.turnCredsCache.data || age >= SOFT)) {
      ctx.turnCredsCache.inflight = ctx.fetchTurnCredsFromCloudflare()
        .then((data) => { ctx.turnCredsCache = { at: data.at || Date.now(), data, inflight: null }; return data; })
        .catch(() => { ctx.turnCredsCache.inflight = null; return null; });
    }
    const cf = ctx.turnCredsCache.data && age < TTL && Array.isArray(ctx.turnCredsCache.data.iceServers) ? ctx.turnCredsCache.data.iceServers : [];
    return Promise.resolve({ at: Date.now(), iceServers: custom.concat(cf) });
  }
  // Cloudflare 临时 TURN 凭据实际有效期约 5 分钟；超过后 TURN 分配会返回 400 Bad Request。
  // 缓存上限压到 4 分钟，并在每次发起新连接（force=true）时于 20 秒后强制重新获取，
  // 避免长时间停留后首次一起听必然中继失败。
  if (ctx.turnCredsCache.data && age < TTL && (!force || age < SOFT)) return Promise.resolve(ctx.turnCredsCache.data);
  if (ctx.turnCredsCache.inflight) return ctx.turnCredsCache.inflight;
  ctx.turnCredsCache.inflight = ctx.fetchTurnCredsFromCloudflare()
    .then((data) => {
      ctx.turnCredsCache = { at: data.at || Date.now(), data, inflight: null };
      return data;
    })
    .catch((err) => {
      ctx.turnCredsCache.inflight = null;
      // 刷新失败时退回旧凭据，避免一次网络抖动让一起听彻底失去中继
      if (ctx.turnCredsCache.data) return ctx.turnCredsCache.data;
      throw err;
    });
  return ctx.turnCredsCache.inflight;
};
}

module.exports = { installSharedHelpers };
