'use strict';
// 第二阶段行为等价重构拆分自 main/main.js：第三方平台官方网页登录窗口生命周期管理。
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

function installPlatformLogin(ctx) {
  ctx.openPlatformWebLogin = function openPlatformWebLogin(platform) {
  const key = platform || 'netease';
  const cfg = ctx.WEB_LOGIN_CONFIG[key];
  if (!cfg) throw new Error('该平台不需要网页登录');
  if (ctx.webLoginWin && !ctx.webLoginWin.isDestroyed()) {
    try { ctx.webLoginWin.show(); ctx.webLoginWin.focus(); } catch { /* ignore */ }
    return { started: true, reused: true };
  }
  const loginUA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
  const part = session.fromPartition(cfg.partition); // 内存会话，关闭后不落盘
  const notify = (payload) => {
    if (ctx.win && !ctx.win.isDestroyed()) {
      try { ctx.win.webContents.send('account:web-login', payload); } catch { /* ignore */ }
    }
  };

  const webPreferences = {
    session: part,
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    spellcheck: false,
    backgroundThrottling: true,
  };
  if (cfg.preload) webPreferences.preload = path.join(__dirname, cfg.preload);
  const w = new BrowserWindow({
    width: 1180,
    height: 800,
    minWidth: 900,
    minHeight: 620,
    parent: ctx.win && !ctx.win.isDestroyed() ? ctx.win : undefined,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#ffffff',
    title: cfg.title,
    icon: path.join(__dirname, '..', 'assets', 'icon.png'),
    webPreferences,
  });
  ctx.webLoginWin = w;
  w.setMenuBarVisibility(false);
  w.webContents.setUserAgent(loginUA);
  w.webContents.setWindowOpenHandler(({ url }) => {
    // 官方页面里点到的站外链接交给系统浏览器，站内登录相关链接留在窗口内
    if (cfg.allow.test(url)) return { action: 'allow' };
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  let finished = false;
  let pollTimer = null;
  let validating = false;
  let lastFailAt = 0;

  const finish = async (result) => {
    if (finished) return;
    finished = true;
    clearInterval(pollTimer);
    pollTimer = null;
    notify(result);
    try { if (!w.isDestroyed()) w.close(); } catch { /* ignore */ }
    try { await part.clearStorageData(); } catch { /* ignore */ }
  };

  const checkLogin = async () => {
    if (finished || validating || !w || w.isDestroyed()) return;
    // 非网易云平台在校验失败后 4 秒内不重复请求（避免 cookie 已出现但尚未生效时每秒打接口）
    if (key !== 'netease' && lastFailAt && Date.now() - lastFailAt < 4000) return;
    try {
      const cookies = await part.cookies.get({ url: cfg.cookieUrl });
      if (!cfg.ready(cookies)) return;
      validating = true;
      let cookie = cfg.pick(cookies);
      if (key === 'qishui') {
        // 合并 music.douyin.com 与 qishui.com 两个域名的登录 Cookie
        const all = await part.cookies.get({});
        const picked = {};
        const keep = ['sessionid', 'sessionid_ss', 'sid_tt', 'sid_guard', 'uid_tt', 'uid_tt_ss', 'passport_csrf_token', 'passport_csrf_token_default', 'ttwid', 'odin_tt', 's_v_web_id', 'msToken'];
        for (const c of all) {
          if (!c || !c.value) continue;
          if (!/(^|\.)(douyin\.com|qishui\.com)$/i.test(String(c.domain || ''))) continue;
          if (keep.includes(c.name) && !picked[c.name]) picked[c.name] = c.value;
        }
        cookie = Object.entries(picked).map(([k, v]) => `${k}=${v}`).join('; ');
      }
      let account = null;
      let message = '';
      try {
        account = await ctx.accounts.cookieLogin(key, cookie);
      } catch (err) {
        message = (err && err.message) || '读取账号信息失败';
      } finally {
        validating = false;
      }
      if (account) await finish({ ok: true, platform: key, account, accounts: ctx.accounts.status() });
      else if (key === 'netease') await finish({ ok: false, platform: key, message: message || cfg.failHint });
      else lastFailAt = Date.now();
    } catch {
      validating = false;
      /* 继续等待 */
    }
  };

  w.once('ready-to-show', () => { try { w.show(); } catch { /* ignore */ } });
  w.on('closed', () => {
    clearInterval(pollTimer);
    pollTimer = null;
    if (ctx.webLoginWin === w) ctx.webLoginWin = null;
    if (!finished) {
      finished = true;
      part.clearStorageData().catch(() => {});
      notify({ ok: false, platform: key, cancelled: true, message: key === 'qishui' ? cfg.failHint : '已关闭官方登录窗口' });
    }
  });
  pollTimer = setInterval(checkLogin, 1000);
  w.loadURL(cfg.url).catch(() => {});
  return { started: true };
};
}

module.exports = { installPlatformLogin };
