/* Fairy Music v5.68 桌面悬浮小组件逻辑：时间进度、自由拖动弹性动画、尺寸形态、主题同步
   沉浸式与卡片式共用同一套排版（封面 / 歌名 / 时间条 / 播放与音量），只切换外观。 */
(function () {
  'use strict';
  const api = window.sonaWidget;
  const $ = (id) => document.getElementById(id);
  const ICONS = {
    play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7.35 5.05c.5-.5 1.15-.28 1.75.12l9.1 5.98c.78.52.8 1.46.04 2l-9.04 6.2c-.66.46-1.62.42-1.78-.38-.52-4.2-.6-9.5-.07-13.92z" fill="currentColor" stroke="none"/></svg>',
    pause: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6.2" y="4.9" width="4.05" height="14.3" rx="1.85" fill="currentColor" stroke="none"/><rect x="13.8" y="4.9" width="4.05" height="14.3" rx="1.85" fill="currentColor" stroke="none"/></svg>',
    loading: '<svg class="spin" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.4c4.75 0 8.6 3.85 8.6 8.6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>',
  };
  const el = {
    card: $('card'), title: $('title'), artist: $('artist'), cover: $('cover'), coverWrap: $('coverWrap'),
    fav: $('fav'), play: $('play'), playIco: $('playIco'), prev: $('prev'), next: $('next'),
    openMain: $('openMain'), closeWidget: $('closeWidget'),
    volume: $('volume'), volVal: $('volVal'), muteBtn: $('muteBtn'), volWave: $('volWave'),
    curTime: $('curTime'), durTime: $('durTime'), progFill: $('progFill'), progDot: $('progDot'),
    resizeGrip: $('resizeGrip'),
  };
  let pb = { hasSong: false, title: '', artist: '', isPlaying: false, loading: false, favorited: false, heart: 'none', cover: '', volume: 85, muted: false, currentTime: 0, duration: 0 };
  /* v5.66：与主界面一致的三态心形（黄=我的歌 / 红=平台喜欢 / 绿=两者都有） */
  const HEART_COLOR = { local: '#ffcf3f', platform: '#ff4d6d', both: '#35d07f' };
  const HEART_TIP = {
    none: '收藏（黄心）',
    local: '已收藏（黄心）· 点击取消收藏',
    platform: '平台已喜欢（红心）· 点击收藏（绿心）',
    both: '已收藏并喜欢（绿心）· 点击取消收藏',
  };
  function heartOf(state) {
    const h = state && state.heart;
    if (h === 'both' || h === 'platform' || h === 'local' || h === 'none') return h;
    return state && state.favorited ? 'local' : 'none';
  }
  function nextHeartAfterFav(st) {
    if (st === 'both') return 'platform';
    if (st === 'local') return 'none';
    if (st === 'platform') return 'both';
    return 'local';
  }
  let coverUrl = '';
  let draggingVol = false;
  /* 本地走时：主界面每秒同步一次，中间由小组件平滑补间；仅在播放且可见时走表 */
  const clock = { cur: 0, dur: 0, playing: false, has: false, at: performance.now() };
  let clockTimer = 0;
  let lastFmtCur = '', lastFmtDur = '', lastPct = -1;

  function setTextMode(mode) {
    const m = mode === 'dark' ? 'dark' : 'light';
    if (document.body.dataset.textMode !== m) document.body.dataset.textMode = m;
  }
  setTextMode('light');

  function applyCover(url) {
    if (url === coverUrl) return;
    coverUrl = url;
    const img = el.cover;
    if (!img) return;
    img.classList.remove('is-loaded');
    if (url) {
      img.src = url;
      if (img.complete && img.naturalWidth > 0) img.classList.add('is-loaded');
    } else {
      img.removeAttribute('src');
    }
  }
  if (el.cover) {
    el.cover.addEventListener('load', () => { if (coverUrl) el.cover.classList.add('is-loaded'); });
    el.cover.addEventListener('error', () => el.cover.classList.remove('is-loaded'));
  }

  function animate(node, cls, ms) {
    if (!node) return;
    node.classList.remove(cls);
    void node.offsetWidth;
    node.classList.add(cls);
    if (ms) setTimeout(() => node.classList.remove(cls), ms);
  }
  function fmt(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const m = Math.floor(s / 60);
    const ss = s % 60;
    return `${String(m).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
  }
  function clockNow() {
    let cur = clock.cur;
    if (clock.playing && clock.has && !pb.loading) cur += (performance.now() - clock.at) / 1000;
    if (clock.dur > 0) cur = Math.min(cur, clock.dur);
    return Math.max(0, cur);
  }
  function paintTime() {
    const cur = clockNow();
    const dur = clock.dur;
    const curText = fmt(cur);
    const durText = dur > 0 ? fmt(dur) : '--:--';
    if (curText !== lastFmtCur) {
      lastFmtCur = curText;
      el.curTime.textContent = curText;
    }
    if (durText !== lastFmtDur) {
      lastFmtDur = durText;
      el.durTime.textContent = durText;
    }
    const pct = dur > 0 ? Math.max(0, Math.min(100, (cur / dur) * 100)) : 0;
    const p = Math.round(pct * 10) / 10;
    if (p !== lastPct) {
      lastPct = p;
      el.progFill.style.width = `${p}%`;
      el.progDot.style.left = `${p}%`;
    }
  }
  function ensureClockTicker() {
    const paused = document.documentElement && document.documentElement.classList.contains('win-anim-paused');
    const need = clock.playing && clock.has && document.visibilityState !== 'hidden' && !paused;
    if (need && !clockTimer) {
      clockTimer = setInterval(paintTime, 250);
    } else if (!need && clockTimer) {
      clearInterval(clockTimer);
      clockTimer = 0;
    }
  }
  document.addEventListener('visibilitychange', () => {
    ensureClockTicker();
    if (document.visibilityState !== 'hidden') paintTime();
  });
  document.addEventListener('win:throttle', () => {
    ensureClockTicker();
    if (!document.documentElement.classList.contains('win-anim-paused')) paintTime();
  });
  function setClockFrom(next) {
    clock.dur = Math.max(0, Number(next.duration) || 0);
    clock.cur = Math.max(0, Number(next.currentTime) || 0);
    clock.playing = !!next.isPlaying && !!next.hasSong && !next.loading;
    clock.has = !!next.hasSong;
    clock.at = performance.now();
    lastPct = -1;
    paintTime();
    ensureClockTicker();
  }

  /* 形态：min（仅歌名+时间）/ square（上封面、中名字、下播放进度）/ mid / large；沉浸式与卡片式一致 */
  let lastForm = '';
  function syncForm() {
    const w = window.innerWidth, h = window.innerHeight;
    const minBar = h < 118 || (h < 150 && w / Math.max(1, h) > 1.5 && w < 320);
    let form;
    if (minBar) form = 'min';
    else if (Math.min(w, h) >= 160 && Math.max(w, h) / Math.max(1, Math.min(w, h)) <= 1.25) form = 'square';
    else if (w >= 430 && h >= 196) form = 'large';
    else form = 'mid';
    if (form !== lastForm) {
      lastForm = form;
      document.body.dataset.form = form;
    }
  }
  let formRaf = 0;
  function scheduleForm() {
    if (formRaf) return;
    formRaf = requestAnimationFrame(() => {
      formRaf = 0;
      syncForm();
    });
  }
  window.addEventListener('resize', scheduleForm);
  syncForm();

  /* v5.58：主题风格、明暗、字体统一走 FairyThemeSync；状态未变时不重复写入 CSS 变量 */
  let themeKey = '';
  function syncTheme(state) {
    const ts = window.FairyThemeSync;
    const key = [state.theme || '', state.font || '', JSON.stringify(state.accent || null), JSON.stringify(state.themeInfo || null)].join('|');
    if (key === themeKey) return;
    themeKey = key;
    if (!ts) {
      if (state.theme) document.documentElement.dataset.theme = state.theme === 'light' ? 'light' : 'dark';
      return;
    }
    ts.clearVars();
    ts.applyFont(state.font);
    ts.applyAccent(state.accent);
    ts.applyThemeInfo(state.themeInfo, state.theme);
  }
  let lastVolKey = '';
  function renderVolume(v, muted) {
    const val = Math.max(0, Math.min(100, Math.round(Number(v) || 0)));
    const key = `${val}|${muted ? 1 : 0}`;
    if (!draggingVol && key !== lastVolKey) {
      lastVolKey = key;
      if (el.volume.value !== String(val)) el.volume.value = val;
      el.volume.style.setProperty('--p', `${val}%`);
      el.volVal.textContent = `${val}%`;
    }
    el.muteBtn.title = muted || val === 0 ? '取消静音' : '静音';
    if (el.volWave) el.volWave.style.display = (muted || val === 0) ? 'none' : '';
  }
  let lastFavKey = '';
  function setFavUI(st) {
    const heart = (st === 'both' || st === 'platform' || st === 'local') ? st : 'none';
    if (heart === lastFavKey) return;
    lastFavKey = heart;
    const b = el.fav;
    const on = heart !== 'none';
    b.classList.toggle('is-on', on);
    b.classList.toggle('is-platform', heart === 'platform' || heart === 'both');
    b.classList.toggle('is-both', heart === 'both');
    b.style.setProperty('--like-color', HEART_COLOR[heart] || HEART_COLOR.local);
    b.setAttribute('aria-pressed', String(on));
    b.title = HEART_TIP[heart] || HEART_TIP.none;
    b.setAttribute('aria-label', b.title);
  }
  function render(state) {
    if (!state || !state.playback) return;
    const next = state.playback;
    const prevHeart = heartOf(pb);
    pb = { ...pb, ...next };
    syncTheme(state);
    setTextMode(state.textMode);
    const style = state.widgetStyle === 'immersive' ? 'immersive' : 'card';
    if (document.body.dataset.widgetStyle !== style) document.body.dataset.widgetStyle = style;
    const has = !!next.hasSong;
    document.body.classList.toggle('is-empty', !has);
    const titleText = has ? (next.title || '未知歌曲') : 'Fairy Music';
    const artistText = has ? (next.artist || '未知歌手') : '还没有播放歌曲';
    if (el.title.textContent !== titleText) el.title.textContent = titleText;
    if (el.artist.textContent !== artistText) el.artist.textContent = artistText;
    el.title.title = titleText;
    el.artist.title = artistText;
    applyCover(has ? (next.cover || '') : '');
    const playKey = next.loading ? 'loading' : next.isPlaying ? 'pause' : 'play';
    if (el.play.dataset.k !== playKey) {
      el.play.dataset.k = playKey;
      el.playIco.innerHTML = ICONS[playKey];
    }
    el.play.title = next.loading ? '正在加载' : next.isPlaying ? '暂停' : '播放';
    el.play.disabled = !has;
    el.prev.disabled = !has; el.next.disabled = !has; el.fav.disabled = !has;
    const heart = has ? heartOf(next) : 'none';
    setFavUI(heart);
    const hasLocal = heart === 'local' || heart === 'both';
    const prevHasLocal = prevHeart === 'local' || prevHeart === 'both';
    if (has && hasLocal && !prevHasLocal && el.fav.dataset.userClick === '1') {
      animate(el.fav, 'is-bump', 420);
    }
    el.fav.dataset.userClick = '0';
    renderVolume(next.volume, !!next.muted);
    setClockFrom(next);
    syncForm();
  }
  function control(action, value) {
    try {
      const p = api.control(action, value);
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch { /* ignore */ }
  }

  el.prev.addEventListener('click', () => control('prev'));
  el.next.addEventListener('click', () => control('next'));
  el.play.addEventListener('click', () => control('play-pause'));
  el.fav.addEventListener('click', () => {
    const btn = el.fav;
    if (btn.disabled || !pb.hasSong) return;
    const nextHeart = nextHeartAfterFav(heartOf(pb));
    const addLocal = nextHeart === 'local' || nextHeart === 'both';
    pb.heart = nextHeart;
    pb.favorited = addLocal;
    setFavUI(nextHeart);
    btn.dataset.userClick = addLocal ? '1' : '0';
    if (addLocal) animate(btn, 'is-bump', 420);
    control('fav-current');
  });
  el.openMain.addEventListener('click', () => control('open-main'));
  el.closeWidget.addEventListener('click', () => control('hide-widget'));
  el.muteBtn.addEventListener('click', () => control('mute-toggle'));
  el.volume.addEventListener('pointerdown', (e) => { draggingVol = true; e.stopPropagation(); });
  window.addEventListener('pointerup', () => { draggingVol = false; });
  el.volume.addEventListener('input', () => {
    const val = Number(el.volume.value) || 0;
    el.volume.style.setProperty('--p', `${val}%`);
    el.volVal.textContent = `${val}%`;
    control('set-volume', val);
  });

  /* ---------- 自绘拖动：无边框方框，拖动时弹性放大，放下回弹 ---------- */
  let dragId = null, dragMoved = false;
  function isInteractive(target) {
    return !!(target && target.closest && target.closest('button, input, .range, .resize-grip'));
  }
  el.card.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || isInteractive(e.target)) return;
    dragId = e.pointerId;
    dragMoved = false;
    try { el.card.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    document.body.classList.remove('is-dropped', 'is-dropped-soft');
    document.body.classList.add('is-dragging');
    try { api.drag('start'); } catch { /* ignore */ }
    e.preventDefault();
  });
  el.card.addEventListener('pointermove', (e) => {
    if (dragId !== e.pointerId) return;
    dragMoved = true;
    try { api.drag('move'); } catch { /* ignore */ }
  });
  function endDrag(e) {
    if (dragId === null) return;
    if (e && e.pointerId !== undefined && e.pointerId !== dragId) return;
    dragId = null;
    document.body.classList.remove('is-dragging');
    try { api.dragEnd(); } catch { /* ignore */ }
    if (dragMoved) {
      document.body.classList.add('is-dropped');
      setTimeout(() => document.body.classList.remove('is-dropped'), 560);
    }
  }
  el.card.addEventListener('pointerup', endDrag);
  el.card.addEventListener('pointercancel', endDrag);
  window.addEventListener('blur', () => { if (dragId !== null) endDrag(); });

  /* ---------- 自由缩放：拖动右下角，双击在三种形态间切换 ---------- */
  let resizeId = null;
  el.resizeGrip.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.stopPropagation(); e.preventDefault();
    resizeId = e.pointerId;
    try { el.resizeGrip.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    document.body.classList.remove('is-dropped', 'is-dropped-soft');
    document.body.classList.add('is-resizing');
    try { api.resize('start'); } catch { /* ignore */ }
  });
  el.resizeGrip.addEventListener('pointermove', (e) => {
    if (resizeId !== e.pointerId) return;
    try { api.resize('move'); } catch { /* ignore */ }
  });
  function endResize(e) {
    if (resizeId === null) return;
    if (e && e.pointerId !== undefined && e.pointerId !== resizeId) return;
    resizeId = null;
    document.body.classList.remove('is-resizing');
    try { api.resize('end'); } catch { /* ignore */ }
    document.body.classList.add('is-dropped-soft');
    setTimeout(() => document.body.classList.remove('is-dropped-soft'), 500);
  }
  el.resizeGrip.addEventListener('pointerup', endResize);
  el.resizeGrip.addEventListener('pointercancel', endResize);
  el.resizeGrip.addEventListener('dblclick', (e) => {
    e.stopPropagation();
    const order = ['min', 'mid', 'large'];
    const cur = document.body.dataset.form || 'mid';
    const idx = order.indexOf(cur);
    const next = order[(idx < 0 ? 1 : idx + 1) % order.length];
    control('preset-size', next);
  });

  if (api) {
    if (typeof api.onState === 'function') api.onState((s) => render(s));
    if (typeof api.onTextMode === 'function') api.onTextMode((m) => setTextMode(m && m.mode));
    const load = () => { try { const p = api.getState(); if (p && p.then) p.then((r) => render(r && r.ok ? r : r)).catch(() => {}); } catch { /* ignore */ } };
    if (document.readyState === 'complete') load(); else window.addEventListener('load', load);
  }
})();