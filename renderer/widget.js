/* Fairy Music v5.59 桌面悬浮小组件逻辑：时间进度、自由拖动弹性动画、尺寸形态、主题同步 */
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
  let pb = { hasSong: false, title: '', artist: '', isPlaying: false, loading: false, favorited: false, cover: '', volume: 85, muted: false, currentTime: 0, duration: 0 };
  let coverUrl = '';
  let draggingVol = false;
  /* 本地走时：主界面每秒同步一次，中间由小组件平滑补间 */
  const clock = { cur: 0, dur: 0, playing: false, has: false, at: performance.now() };
  let lastFmtCur = '', lastFmtDur = '', lastPct = -1;

  function applyCover(url) {
    if (url === coverUrl) return;
    coverUrl = url;
    el.cover.classList.remove('is-loaded');
    if (url) {
      el.cover.src = url;
      if (el.cover.complete && el.cover.naturalWidth > 0) el.cover.classList.add('is-loaded');
    } else {
      el.cover.removeAttribute('src');
    }
  }
  el.cover.addEventListener('load', () => { if (coverUrl) el.cover.classList.add('is-loaded'); });
  el.cover.addEventListener('error', () => el.cover.classList.remove('is-loaded'));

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
    if (curText !== lastFmtCur) { lastFmtCur = curText; el.curTime.textContent = curText; }
    if (durText !== lastFmtDur) { lastFmtDur = durText; el.durTime.textContent = durText; }
    const pct = dur > 0 ? Math.max(0, Math.min(100, (cur / dur) * 100)) : 0;
    const p = Math.round(pct * 10) / 10;
    if (p !== lastPct) {
      lastPct = p;
      el.progFill.style.width = `${p}%`;
      el.progDot.style.left = `${p}%`;
    }
  }
  function setClockFrom(next) {
    const dur = Math.max(0, Number(next.duration) || 0);
    let cur = Math.max(0, Number(next.currentTime) || 0);
    // 换歌时若新时间接近 0，重置；否则信任主界面时间
    clock.dur = dur;
    clock.cur = cur;
    clock.playing = !!next.isPlaying && !!next.hasSong && !next.loading;
    clock.has = !!next.hasSong;
    clock.at = performance.now();
    lastPct = -1;
    paintTime();
  }
  setInterval(() => { if (document.visibilityState !== 'hidden') paintTime(); }, 250);

  /* 形态：min（仅歌名+时间）/ mid / large */
  let lastForm = '';
  function syncForm() {
    const w = window.innerWidth, h = window.innerHeight;
    let form = 'mid';
    if (w < 300 || h < 118) form = 'min';
    else if (w >= 430 && h >= 196) form = 'large';
    if (form !== lastForm) {
      lastForm = form;
      document.body.dataset.form = form;
    }
  }
  window.addEventListener('resize', syncForm);
  syncForm();

  /* v5.58：主题风格、明暗、字体统一走 FairyThemeSync */
  function syncTheme(state) {
    const ts = window.FairyThemeSync;
    if (!ts) {
      if (state.theme) document.documentElement.dataset.theme = state.theme === 'light' ? 'light' : 'dark';
      return;
    }
    ts.clearVars();
    ts.applyFont(state.font);
    ts.applyAccent(state.accent);
    ts.applyThemeInfo(state.themeInfo, state.theme);
  }
  function renderVolume(v, muted) {
    const val = Math.max(0, Math.min(100, Math.round(Number(v) || 0)));
    if (!draggingVol) {
      if (el.volume.value !== String(val)) el.volume.value = val;
      el.volume.style.setProperty('--p', `${val}%`);
      el.volVal.textContent = `${val}%`;
    }
    el.muteBtn.title = muted || val === 0 ? '取消静音' : '静音';
    if (el.volWave) el.volWave.style.display = (muted || val === 0) ? 'none' : '';
  }
  function render(state) {
    if (!state || !state.playback) return;
    const next = state.playback;
    const prevFav = !!pb.favorited;
    pb = { ...pb, ...next };
    syncTheme(state);
    document.body.dataset.widgetStyle = state.widgetStyle === 'immersive' ? 'immersive' : 'card';
    const has = !!next.hasSong;
    document.body.classList.toggle('is-empty', !has);
    el.title.textContent = has ? (next.title || '未知歌曲') : 'Fairy Music';
    el.artist.textContent = has ? (next.artist || '未知歌手') : '还没有播放歌曲';
    el.title.title = el.title.textContent;
    el.artist.title = el.artist.textContent;
    applyCover(has ? (next.cover || '') : '');
    const playKey = next.loading ? 'loading' : next.isPlaying ? 'pause' : 'play';
    if (el.play.dataset.k !== playKey) {
      el.play.dataset.k = playKey;
      el.playIco.innerHTML = ICONS[playKey];
    }
    el.play.title = next.loading ? '正在加载' : next.isPlaying ? '暂停' : '播放';
    el.play.disabled = !has; el.prev.disabled = !has; el.next.disabled = !has; el.fav.disabled = !has;
    const favOn = !!next.favorited && has;
    el.fav.classList.toggle('is-on', favOn);
    el.fav.setAttribute('aria-pressed', String(favOn));
    el.fav.title = favOn ? '取消收藏（黄心）' : '收藏（黄心）';
    if (prevFav !== favOn && favOn && el.fav.dataset.userClick === '1') animate(el.fav, 'is-bump', 420);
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
    if (el.fav.disabled) return;
    const nextOn = !el.fav.classList.contains('is-on');
    el.fav.classList.toggle('is-on', nextOn);
    el.fav.setAttribute('aria-pressed', String(nextOn));
    el.fav.dataset.userClick = nextOn ? '1' : '0';
    if (nextOn) animate(el.fav, 'is-bump', 420);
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
    const idx = Math.max(0, order.indexOf(cur));
    control('preset-size', order[(idx + 1) % order.length]);
  });

  if (api) {
    if (typeof api.onState === 'function') api.onState((s) => render(s));
    const load = () => { try { const p = api.getState(); if (p && p.then) p.then((r) => render(r && r.ok ? r : r)).catch(() => {}); } catch { /* ignore */ } };
    if (document.readyState === 'complete') load(); else window.addEventListener('load', load);
  }
})();