'use strict';
// 第二阶段按 IPC 域行为等价拆分自 main/main.js registerIpc：歌词获取/注解与桌面歌词窗口控制、歌词拖动/锁定/快捷键 IPC。
// 通道注册数：20。原 registerIpc 的局部 helper 通过 ctx.ipc 共享，节流引用挂回 ctx。
const { app, BrowserWindow, ipcMain, shell, dialog, Menu, session, screen, globalShortcut, Tray, nativeImage, nativeTheme, desktopCapturer, clipboard } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { StreamServer } = require('./stream-server');
const biliProvider = require('./providers/bilibili');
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

function registerLyricsIpc(ctx) {
  const h = ctx.ipc.h;
h('lyric:annotate', async (_e, { lines, mode } = {}) => {
    const result = await annotator.annotateLines(lines || [], mode || 'off');
    // v6.7.1：分词器由 annotate.js 在 worker_threads 内批处理并于闲置 2.5s 自动 terminate 释放，
    // 不再额外 spawn PowerShell 去换出工作集（假清理，且 PowerShell 自身很占内存）。
    return ctx.ok({ lines: result });
  });
h('dl:setVisible', (_e, on) => ctx.ok({ visible: ctx.setDesktopLyricVisible(!!on) }));
h('dl:setLock', (_e, on) => ctx.ok({ locked: ctx.toggleLyricLock(!!on) }));
h('dl:setSize', (_e, size) => {
    // 旧版三档接口保留兼容：换算为 50%–140% 比例
    if (!ctx.DL_SIZES.includes(size)) return ctx.ok();
    const s = ctx.store.get('settings');
    s.desktopLyricSize = size;
    s.desktopLyricScale = ctx.dlScale({ desktopLyricScale: null, desktopLyricSize: size });
    ctx.store.set('settings', s);
    ctx.pushLyricAux();
    return ctx.ok({ scale: s.desktopLyricScale });
  });
h('dl:setScale', (_e, scale) => {
    const s = ctx.store.get('settings');
    s.desktopLyricScale = ctx.clampDlScale(scale);
    ctx.store.set('settings', s);
    ctx.pushLyricAux();
    return ctx.ok({ scale: s.desktopLyricScale });
  });
h('dl:setPlacement', (_e, place) => {
    if (!ctx.DL_PLACEMENTS.includes(place)) return ctx.ok();
    const s = ctx.store.get('settings');
    s.desktopLyricPlacement = place;
    if (place !== 'custom') {
      s.desktopLyricPos = null;
    } else if (ctx.lyricWin && !ctx.lyricWin.isDestroyed()) {
      const b = ctx.lyricWin.getBounds();
      s.desktopLyricPos = { x: b.x, y: b.y };
    }
    ctx.store.set('settings', s);
    ctx.relayoutLyricForSettings();
    ctx.pushLyricAux();
    return ctx.ok({ placement: place, fixed: !!s.desktopLyricFixed });
  });
h('dl:setFixed', (_e, on) => {
    const s = ctx.store.get('settings');
    const next = !!on;
    if (!!s.desktopLyricFixed === next) return ctx.ok({ fixed: next });
    if (ctx.lyricWin && !ctx.lyricWin.isDestroyed()) {
      const b = ctx.lyricWin.getBounds();
      if (next) {
        // 动态贴合窗切到固定画布时，以当前文字窗口的中心作为画布中心，视觉位置不跳变
        if (ctx.dlPlacement(s) === 'custom' || s.desktopLyricPlacement === 'custom') {
          const area = screen.getPrimaryDisplay().workArea;
          const { w, h } = ctx.fixedCanvasSize(area);
          const u = ctx.unionWorkArea();
          const x = Math.round(b.x + b.width / 2 - w / 2);
          const y = Math.round(b.y + b.height / 2 - h / 2);
          s.desktopLyricPos = {
            x: Math.min(Math.max(x, u.x - w + 120), u.x + u.width - 120),
            y: Math.min(Math.max(y, u.y - 40), u.y + u.height - 60),
          };
          s.desktopLyricPlacement = 'custom';
        }
      } else if (ctx.dlPlacement(s) === 'custom') {
        // 固定画布切回动态贴合窗时，把画布中心换算为紧贴窗的中心，后续由渲染层量尺寸
        s.desktopLyricPos = { x: b.x + Math.round(b.width / 2 - 160), y: b.y + Math.round(b.height / 2 - 55) };
      }
    }
    s.desktopLyricFixed = next;
    ctx.store.set('settings', s);
    ctx.relayoutLyricForSettings();
    ctx.pushLyricAux();
    return ctx.ok({ fixed: next, placement: ctx.dlPlacement(s) });
  });
h('dl:setOpacity', (_e, opacity) => {
    const s = ctx.store.get('settings');
    s.desktopLyricOpacity = ctx.clampDlOpacity(opacity);
    ctx.store.set('settings', s);
    ctx.pushLyricAux();
    return ctx.ok({ opacity: s.desktopLyricOpacity });
  });
h('dl:setFont', (_e, font) => {
    const s = ctx.store.get('settings');
    s.desktopLyricFont = String(font == null ? '' : font).replace(/[\r\n]/g, '').trim().slice(0, 80);
    ctx.store.set('settings', s);
    ctx.pushLyricAux();
    return ctx.ok({ font: s.desktopLyricFont });
  });
h('dl:setColor', (_e, mode, color) => {
    const s = ctx.store.get('settings');
    s.desktopLyricColorMode = mode === 'custom' ? 'custom' : 'cover';
    const c = String(color || '').trim();
    if (/^#[0-9a-fA-F]{6}$/.test(c)) s.desktopLyricColor = c.toLowerCase();
    ctx.store.set('settings', s);
    ctx.pushLyricAux();
    if (ctx.lastDlPayload) {
      ctx.lastDlPayload.colorMode = s.desktopLyricColorMode;
      ctx.lastDlPayload.color = s.desktopLyricColor;
      if (ctx.isLyricWinShown()) {
        try { ctx.lyricWin.webContents.send('desktop:update', ctx.lastDlPayload); } catch { /* ignore */ }
      }
    }
    return ctx.ok({ colorMode: s.desktopLyricColorMode, color: s.desktopLyricColor });
  });
ipcMain.on('dl:update', (_e, payload) => {
    ctx.lastDlPayload = payload;
    // v5.15：同步渲染层传来的字号 / 不透明度 / 字体（拖动滑块时的即时预览也能在下次 aux 中保持一致）
    if (payload && typeof payload === 'object') {
      const s = ctx.store.get('settings');
      let dirty = false;
      if (payload.scale !== undefined) {
        const v = ctx.clampDlScale(payload.scale);
        if (Math.abs(ctx.dlScale(s) - v) > 1e-6) { s.desktopLyricScale = v; dirty = true; }
      }
      if (payload.opacity !== undefined) {
        const v = ctx.clampDlOpacity(payload.opacity);
        if (Math.abs(ctx.clampDlOpacity(s.desktopLyricOpacity) - v) > 1e-6) { s.desktopLyricOpacity = v; dirty = true; }
      }
      if (typeof payload.font === 'string') {
        const v = payload.font.trim().slice(0, 80);
        if ((s.desktopLyricFont || '') !== v) { s.desktopLyricFont = v; dirty = true; }
      }
      if (payload.colorMode === 'custom' || payload.colorMode === 'cover') {
        if (s.desktopLyricColorMode !== payload.colorMode) { s.desktopLyricColorMode = payload.colorMode; dirty = true; }
      }
      if (typeof payload.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(payload.color.trim())) {
        const cv = payload.color.trim().toLowerCase();
        if (s.desktopLyricColor !== cv) { s.desktopLyricColor = cv; dirty = true; }
      }
      if (dirty) ctx.store.set('settings', s);
    }
    // v5.81：渲染层已在推送桌面歌词内容（说明设置里开着桌面歌词），但窗口还没创建 / 被隐藏时兜底拉起
    try {
      const st = ctx.store.get('settings');
      if (st.desktopLyric === true && (!ctx.lyricWin || ctx.lyricWin.isDestroyed() || !ctx.lyricWin.isVisible())) {
        if (!ctx.lyricWin || ctx.lyricWin.isDestroyed()) {
          ctx.lyricLocked = !!st.desktopLyricLock;
          ctx.createLyricWindow(true);
          ctx.relayoutLyricForSettings();
        } else {
          ctx.setWinPaused(ctx.lyricWin, false, { throttle: false });
          ctx.lyricWin.showInactive();
          ctx.raiseWidgetAboveLyric();
        }
      }
    } catch { /* ignore */ }
    if (ctx.isLyricWinShown()) {
      try { ctx.lyricWin.webContents.send('desktop:update', payload); } catch { /* ignore */ }
    }
  });
ctx.dlProgressThrottle = createThrottledSender({
    intervalMs: 34,
    canSend: ctx.isLyricWinShown,
    send: (v) => { try { ctx.lyricWin.webContents.send('desktop:progress', v); } catch { /* ignore */ } },
  });
ipcMain.on('dl:progress', (_e, p) => {
    const v = Math.max(0, Math.min(1, Number(p) || 0));
    if (ctx.lastDlPayload) ctx.lastDlPayload.progress = v;
    if (ctx.dlProgressThrottle) ctx.dlProgressThrottle.push(v);
  });
ipcMain.on('dl:ready', () => {
    if (ctx.lyricWin && !ctx.lyricWin.isDestroyed() && ctx.lastDlPayload) {
      try { ctx.lyricWin.webContents.send('desktop:update', ctx.lastDlPayload); } catch { /* ignore */ }
    }
    ctx.pushLyricAux();
  });
ipcMain.on('dl:hot', (_e, hot) => ctx.setLyricHot(!!hot && !ctx.cursorOverWidget()));
ipcMain.on('dl:unlockHot', (_e, hot) => ctx.setLyricUnlockHot(!!hot && !ctx.cursorOverWidget()));
h('dl:fit', (_e, box = {}) => {
    if (!ctx.lyricWin || ctx.lyricWin.isDestroyed()) return ctx.ok();
    const s = ctx.store.get('settings');
    const b = ctx.lyricWin.getBounds();
    // 固定位置模式：窗口边界保持不变，渲染层只在固定画布内排版
    if (s.desktopLyricFixed) return ctx.ok({ w: b.width, h: b.height, x: b.x, y: b.y, fixed: true });
    const u = ctx.unionWorkArea();
    const area = screen.getPrimaryDisplay().workArea;
    const maxW = Math.min(1280, Math.max(300, u.width - 60));
    const w = Math.max(160, Math.min(Math.round(Number(box.w) || 0), maxW));
    const hh = Math.max(36, Math.min(Math.round(Number(box.h) || 0), 420));
    if (Math.abs(b.width - w) < 2 && Math.abs(b.height - hh) < 2 && !['center', 'top', 'bottom'].includes(ctx.dlPlacement(s))) {
      return ctx.ok({ w: b.width, h: b.height, x: b.x, y: b.y });
    }
    const place = ctx.dlPlacement(s);
    let nx;
    let ny;
    if (place === 'center' || place === 'top' || place === 'bottom') {
      // 预设落点：不继承上一次被拖动或旧尺寸影响的位置，始终精确对齐所选锚点
      const nb = ctx.presetLyricBounds(place, w, hh, area);
      nx = Math.min(Math.max(nb.x, area.x), area.x + area.width - w);
      ny = Math.min(Math.max(nb.y, area.y), area.y + area.height - hh);
    } else {
      // 自由模式：以窗口中心为锚点伸缩，歌词长短变化时不再左右或上下跳动
      const cx = b.x + b.width / 2;
      const cy = b.y + b.height / 2;
      nx = Math.round(cx - w / 2);
      ny = Math.round(cy - hh / 2);
      nx = Math.min(Math.max(nx, u.x + 4), u.x + u.width - w - 4);
      ny = Math.min(Math.max(ny, u.y), u.y + u.height - hh);
    }
    if (Math.abs(b.width - w) < 1 && Math.abs(b.height - hh) < 1 && Math.abs(b.x - nx) < 1 && Math.abs(b.y - ny) < 1) {
      return ctx.ok({ w, h: hh, x: nx, y: ny });
    }
    ctx.setLyricBounds({ x: nx, y: ny, width: w, height: hh });
    return ctx.ok({ w, h: hh, x: nx, y: ny });
  });
/* v6.9.8：自由位置拖动改由主进程 screen.getCursorScreenPoint() 16ms 轮询驱动。
   旧方案依赖渲染层 pointermove 的 e.screenY 与 lyricHot 门控，向上拖动时指针一旦越过窗口顶缘或触发鼠标穿透/热区延迟，
   事件流就中断导致拖不动。主进程直接读系统光标坐标，不受窗口移动、透明穿透和事件节流影响，可一路平滑拖到屏幕上方。 */
let dlDragPollTimer = null;
function stopLyricDragPoll() {
  if (dlDragPollTimer) { clearInterval(dlDragPollTimer); dlDragPollTimer = null; }
}

ipcMain.on('dl:dragStart', (e) => {
  if (!ctx.lyricWin || ctx.lyricWin.isDestroyed() || ctx.lyricLocked || e.sender !== ctx.lyricWin.webContents) return;
  stopLyricDragPoll();
  try {
    const b = ctx.lyricWin.getBounds();
    const c = screen.getCursorScreenPoint();
    ctx.lyricHot = true;
    ctx.refreshLyricIgnore();
    ctx.lyricDragging = true;
    ctx.lyricDragState = { sx: c.x, sy: c.y, bx: b.x, by: b.y, lastX: b.x, lastY: b.y, moved: false, startedAt: Date.now() };
    dlDragPollTimer = setInterval(stepLyricDragPoll, 16);
    if (dlDragPollTimer && typeof dlDragPollTimer.unref === 'function') dlDragPollTimer.unref();
  } catch { /* ignore */ }
});

function stepLyricDragPoll() {
  const st = ctx.lyricDragState;
  if (!ctx.lyricDragging || !st || ctx.lyricLocked || !ctx.lyricWin || ctx.lyricWin.isDestroyed() || !ctx.lyricWin.isVisible() || Date.now() - st.startedAt > 60000) {
    if (ctx.lyricDragState) {
      try {
        if (ctx.lyricWin && !ctx.lyricWin.isDestroyed()) {
          const [fx, fy] = ctx.lyricWin.getPosition();
          const fs = ctx.store.get('settings');
          fs.desktopLyricPlacement = 'custom';
          fs.desktopLyricPos = { x: fx, y: fy };
          ctx.store.set('settings', fs);
        }
      } catch { /* ignore */ }
    }
    stopLyricDragPoll();
    ctx.lyricDragState = null;
    ctx.lyricDragging = false;
    return;
  }
  try {
    const p = screen.getCursorScreenPoint();
    const u = typeof ctx.unionWorkArea === 'function' ? ctx.unionWorkArea() : screen.getPrimaryDisplay().workArea;
    const b = ctx.lyricWin.getBounds();
    let nx = Math.round(st.bx + (p.x - st.sx));
    let ny = Math.round(st.by + (p.y - st.sy));
    // 至少保留 80px 横向宽度与 32px 顶部高度在屏幕工作区内可抓回，纵向可贴到工作区最顶端
    nx = Math.min(Math.max(nx, u.x - b.width + 80), u.x + u.width - 80);
    ny = Math.min(Math.max(ny, u.y), u.y + u.height - 32);
    if (Math.abs(nx - st.bx) > 3 || Math.abs(ny - st.by) > 3) st.moved = true;
    if (nx !== st.lastX || ny !== st.lastY) {
      st.lastX = nx;
      st.lastY = ny;
      ctx.lyricWin.setPosition(nx, ny, false);
    }
  } catch { /* ignore */ }
}

ipcMain.on('dl:move', (_e, pos = {}) => {
    if (!ctx.lyricWin || ctx.lyricWin.isDestroyed() || ctx.lyricLocked || (!ctx.lyricHot && !ctx.lyricDragging)) return;
    const b = ctx.lyricWin.getBounds();
    const u = ctx.unionWorkArea();
    const nx = Math.round(Math.min(Math.max(Number(pos.x) || 0, u.x - b.width + 80), u.x + u.width - 80));
    const ny = Math.round(Math.min(Math.max(Number(pos.y) || 0, u.y), u.y + u.height - 32));
    ctx.lyricDragging = true;
    try { ctx.lyricWin.setPosition(nx, ny, false); } catch { /* ignore */ }
    // 一旦手动拖动即进入「自由位置」，不再被预设锚点拉回
    const s = ctx.store.get('settings');
    if (s.desktopLyricPlacement !== 'custom') {
      s.desktopLyricPlacement = 'custom';
      s.desktopLyricPos = { x: nx, y: ny };
      ctx.store.set('settings', s);
      ctx.pushLyricAux();
    }
  });
ipcMain.on('dl:moveEnd', () => {
    if (!ctx.lyricDragging && !ctx.lyricDragState) return;
    stopLyricDragPoll();
    ctx.lyricDragState = null;
    ctx.lyricDragging = false;
    try {
      if (ctx.lyricWin && !ctx.lyricWin.isDestroyed()) {
        const [x, y] = ctx.lyricWin.getPosition();
        const s = ctx.store.get('settings');
        s.desktopLyricPlacement = 'custom';
        s.desktopLyricPos = { x, y };
        ctx.store.set('settings', s);
        if (typeof ctx.store.saveNow === 'function') ctx.store.saveNow();
      }
    } catch { /* ignore */ }
    try { if (typeof ctx.pushLyricAux === 'function') ctx.pushLyricAux(); } catch { /* ignore */ }
  });
ipcMain.on('dl:action', (_e, action, data) => {
    if (!ctx.lyricWin || ctx.lyricWin.isDestroyed()) return;
    switch (action) {
      case 'prev':
      case 'next':
      case 'toggle':
        if (ctx.win && !ctx.win.isDestroyed()) ctx.win.webContents.send('desktop:action', action);
        break;
      case 'unlock':
        ctx.toggleLyricLock(false);
        break;
      case 'close':
        ctx.setDesktopLyricVisible(false);
        if (ctx.win && !ctx.win.isDestroyed()) ctx.win.webContents.send('desktop:closed');
        break;
      case 'lock':
        ctx.toggleLyricLock(typeof data === 'boolean' ? data : undefined);
        break;
      case 'font':
        ctx.stepLyricScale(Number(data) || 1);
        break;
      default:
        break;
    }
  });
h('lyric', async (_e, song) => {
    if (!song) return ctx.ok({ lyric: { lrc: '', tlyric: '' } });
    // v5.38：本地音乐——同名 .lrc / 内嵌歌词 / 已匹配歌词，缺歌词时即时触发一次跨平台匹配
    if (song.platform === 'local') {
      try {
        const uid = song.uid || ('local:' + song.id);
        const r = await ctx.localLib.lyricFor(uid);
        return ctx.ok({ lyric: { lrc: r.lrc || '', tlyric: r.tlyric || '', source: r.source || '', local: true, track: r.track || null } });
      } catch {
        return ctx.ok({ lyric: { lrc: '', tlyric: '' } });
      }
    }
    if (song.local) {
      // 已下载歌曲：优先读取同目录的 .lrc 文件，没有则回退到原平台的在线歌词
      try {
        const lrcPath = song.filePath.replace(/\.[^.\\/]+$/, '.lrc');
        const lrc = await fsp.readFile(lrcPath, 'utf8');
        if (lrc && lrc.trim()) return ctx.ok({ lyric: { lrc, tlyric: '' } });
      } catch { /* 没有同名歌词文件 */ }
    }
    // v5.71：哔哩哔哩——优先取 B 站 AI 字幕 / 人工字幕；无字幕时只按可信的视频信息严格回退，宁缺毋滥
    if (song.platform === 'bilibili') {
      // v6.9.93：B站歌词总开关（设置里可自主开启/关闭），关闭时不请求字幕也不走外部匹配，立即生效
      let biliEnabled = true;
      try { biliEnabled = !((ctx.store.get('settings') || {}).biliLyricEnabled === false); } catch { biliEnabled = true; }
      if (!biliEnabled) return ctx.ok({ lyric: { lrc: '', tlyric: '', source: 'off', disabled: true } });
      const bvid = String((song.extra && song.extra.bvid) || song.id || '');
      const cidKey = String((song.extra && song.extra.cid) || '');
      const cacheKey = `bili6993:${bvid}:${cidKey}:${Number(song.duration) || 0}`;
      const cached = ctx.ipc.cacheGet(cacheKey, 30 * 60 * 1000);
      if (cached) return ctx.ok({ lyric: cached });
      const p = providers.bilibili;
      let l = { lrc: '', tlyric: '', source: '', title: '', owner: '', tags: [], duration: 0, skipFallback: false };
      if (p && typeof p.lyric === 'function') {
        try { l = await p.lyric(song, { cookie: ctx.accounts.getCookie('bilibili') }) || l; } catch { /* ignore */ }
      }
      const songDur = Number((l && l.duration) || song.duration) || 0;
      const lastTime = (l && l.lrc && biliProvider && typeof biliProvider.parseLrcLastTime === 'function') ? biliProvider.parseLrcLastTime(l.lrc) : 0;
      const timelineMismatch = !!(l && l.lrc && songDur > 20 && lastTime > songDur + 20);
      if (l && l.lrc && l.lrc.trim() && !l.langMismatch && !timelineMismatch) {
        const out = { lrc: l.lrc, tlyric: l.tlyric || '', source: l.source || 'bilibili-ai', subtitleLang: l.subtitleLang || '' };
        ctx.ipc.cacheSet(cacheKey, out);
        return ctx.ok({ lyric: out });
      }
      if (l && l.skipFallback && !l.langMismatch) {
        // 教程 / 解说 / 盘点 / 超长合集 / 多首串烧：主动放弃匹配，避免提取到无关歌曲
        const empty = { lrc: '', tlyric: '', source: '', skipped: l.bad ? 'bad-video' : 'compilation' };
        ctx.ipc.cacheSet(cacheKey, empty);
        return ctx.ok({ lyric: empty });
      }
      const m = await lyricMatch.findLyricByTitle({
        title: (l && (l.title || l.videoTitle)) || song.title || '',
        artist: (l && l.owner) || song.artist || '',
        duration: Number((l && l.duration) || song.duration) || 0,
        tags: (l && Array.isArray(l.tags)) ? l.tags : [],
        strict: true,
      });
      if (m && m.ok && m.lrc) {
        const out = {
          lrc: m.lrc || '',
          tlyric: m.tlyric || '',
          source: m.source && m.source.platform ? m.source.platform : 'match',
          matched: m.source || null,
          matchedTitle: m.source ? `${m.source.title || ''} - ${m.source.artist || ''}` : '',
        };
        ctx.ipc.cacheSet(cacheKey, out);
        return ctx.ok({ lyric: out });
      }
      const empty = { lrc: '', tlyric: '', source: '', skipped: 'no-confident-match' };
      ctx.ipc.cacheSet(cacheKey, empty);
      return ctx.ok({ lyric: empty });
    }
    const p = providers[song.platform];
    if (!p || !p.lyric) return ctx.ok({ lyric: { lrc: '', tlyric: '' } });
    try {
      const l = await p.lyric(song, { cookie: ctx.accounts.getCookie(song.platform) });
      return ctx.ok({ lyric: { lrc: l.lrc || '', tlyric: l.tlyric || '' } });
    } catch {
      return ctx.ok({ lyric: { lrc: '', tlyric: '' } });
    }
  });
}

module.exports = { registerLyricsIpc };
