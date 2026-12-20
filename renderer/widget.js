/* Fairy Music v5.59 桌面悬浮小组件逻辑：时间进度、自由拖动弹性动画、尺寸形态、主题同步 */
(function () {
  'use strict';
  const api = window.sonaWidget;
  const $ = (id) => document.getElementById(id);
  const ICONS = {
    play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7.35 5.05c.5-.5 1.15-.28 1.75.12l9.1 5.98c.78.52.8 1.46.04 2l-9.04 6.2c-.66.46-1.62.42-1.78-.38-.52-4.2-.6-9.5-.07-13.92z" fill="currentColor" stroke="none"/></svg>',
    pause: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6.2" y="4.9" width="4.05" height="14.3" rx="1.85" fill="currentColor" stroke="none"/><rect x="13.8" y="4.9" width="4.05" height="14.3" rx="1.85" fill="currentColor" stroke="none"/></svg>',
    loading: '<svg class="spin" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.4c4.75 0 8.6 3.85 8.6 8.6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>',
    shuffle: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 7.2h2.9c1.3 0 2.4.65 3.1 1.7l4.9 7.1c.7 1 1.8 1.65 3.1 1.65h2.6"/><path d="M3.5 16.8h2.9c1.3 0 2.4-.65 3.1-1.7l4.9-7.1c.7-1 1.8-1.65 3.1-1.65h2.6"/><path d="M18.3 4.8l2.4 2.4-2.4 2.4M18.3 14.4l2.4 2.4-2.4 2.4"/></svg>',
    repeat: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M17.1 3.1l3.2 3.1-3.2 3.1"/><path d="M4 11.2V10a4 4 0 0 1 4-4h12"/><path d="M6.9 20.9L3.7 17.8l3.2-3.1"/><path d="M20 12.8V14a4 4 0 0 1-4 4H4"/></svg>',
    repeat1: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M17.1 3.1l3.2 3.1-3.2 3.1"/><path d="M4 11.2V10a4 4 0 0 1 4-4h12"/><path d="M6.9 20.9L3.7 17.8l3.2-3.1"/><path d="M20 12.8V14a4 4 0 0 1-4 4H4"/><path d="M11.1 10.6l1.7-1.3v5.2" stroke-width="1.55"/></svg>',
  };
  const el = {
    card: $('card'), title: $('title'), artist: $('artist'), cover: $('cover'), coverWrap: $('coverWrap'),
    fav: $('fav'), play: $('play'), playIco: $('playIco'), prev: $('prev'), next: $('next'),
    openMain: $('openMain'), closeWidget: $('closeWidget'),
    volume: $('volume'), volVal: $('volVal'), muteBtn: $('muteBtn'), volWave: $('volWave'),
    curTime: $('curTime'), durTime: $('durTime'), progFill: $('progFill'), progDot: $('progDot'),
    resizeGrip: $('resizeGrip'),
    imm: $('imm'), immCover: $('immCover'), immTitle: $('immTitle'), immArtist: $('immArtist'),
    immFav: $('immFav'), immClose: $('immClose'), immCur: $('immCur'), immDur: $('immDur'),
    immProgFill: $('immProgFill'), immProgDot: $('immProgDot'),
    immShuffle: $('immShuffle'), immPrev: $('immPrev'), immPlay: $('immPlay'), immPlayIco: $('immPlayIco'),
    immNext: $('immNext'), immRepeat: $('immRepeat'), immRepeatIco: $('immRepeatIco'),
  };
  let pb = { hasSong: false, title: '', artist: '', isPlaying: false, loading: false, favorited: false, heart: 'none', cover: '', volume: 85, muted: false, currentTime: 0, duration: 0, shuffle: false, repeat: 'off' };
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
  /* 本地走时：主界面每秒同步一次，中间由小组件平滑补间 */
  const clock = { cur: 0, dur: 0, playing: false, has: false, at: performance.now() };
  let lastFmtCur = '', lastFmtDur = '', lastPct = -1;

  /* v5.65：桌面背景明暗 -> 沉浸式文字配色 */
  function setTextMode(mode) {
    document.body.dataset.textMode = mode === 'dark' ? 'dark' : 'light';
  }
  setTextMode('light');

  function applyCover(url) {
    if (url === coverUrl) return;
    coverUrl = url;
    for (const img of [el.cover, el.immCover]) {
      if (!img) continue;
      img.classList.remove('is-loaded');
      if (url) {
        img.src = url;
        if (img.complete && img.naturalWidth > 0) img.classList.add('is-loaded');
      } else {
        img.removeAttribute('src');
      }
    }
  }
  for (const img of [el.cover, el.immCover]) {
    if (!img) continue;
    img.addEventListener('load', () => { if (coverUrl) img.classList.add('is-loaded'); });
    img.addEventListener('error', () => img.classList.remove('is-loaded'));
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
      if (el.immCur) el.immCur.textContent = curText;
    }
    if (durText !== lastFmtDur) {
      lastFmtDur = durText;
      el.durTime.textContent = durText;
      if (el.immDur) el.immDur.textContent = durText;
    }
    const pct = dur > 0 ? Math.max(0, Math.min(100, (cur / dur) * 100)) : 0;
    const p = Math.round(pct * 10) / 10;
    if (p !== lastPct) {
      lastPct = p;
      el.progFill.style.width = `${p}%`;
      el.progDot.style.left = `${p}%`;
      if (el.immProgFill) el.immProgFill.style.width = `${p}%`;
      if (el.immProgDot) el.immProgDot.style.left = `${p}%`;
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

  /* 形态：min（仅歌名+时间）/ square（方形：上封面、中名字、下播放进度）/ mid / large */
  let lastForm = '';
  function syncForm() {
    const w = window.innerWidth, h = window.innerHeight;
    const style = document.body.dataset.widgetStyle || 'card';
    let form = 'mid';
    const minBar = h < 118 || (h < 150 && w / Math.max(1, h) > 1.5 && w < 320);
    if (minBar) form = 'min';
    else if (style !== 'immersive' && Math.min(w, h) >= 160 && Math.max(w, h) / Math.max(1, Math.min(w, h)) <= 1.25) form = 'square';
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
  function setFavUI(st) {
    const heart = (st === 'both' || st === 'platform' || st === 'local') ? st : 'none';
    for (const b of [el.fav, el.immFav]) {
      if (!b) continue;
      const on = heart !== 'none';
      b.classList.toggle('is-on', on);
      b.classList.toggle('is-platform', heart === 'platform' || heart === 'both');
      b.classList.toggle('is-both', heart === 'both');
      b.style.setProperty('--like-color', HEART_COLOR[heart] || HEART_COLOR.local);
      b.setAttribute('aria-pressed', String(on));
      b.title = HEART_TIP[heart] || HEART_TIP.none;
      b.setAttribute('aria-label', b.title);
    }
  }
  function renderModeUI() {
    if (el.immShuffle) {
      el.immShuffle.classList.toggle('is-on', !!pb.shuffle);
      el.immShuffle.setAttribute('aria-pressed', String(!!pb.shuffle));
    }
    if (el.immRepeat) {
      const rep = pb.repeat === 'one' ? 'one' : pb.repeat === 'all' ? 'all' : 'off';
      el.immRepeat.classList.toggle('is-on', rep !== 'off');
      el.immRepeat.title = rep === 'one' ? '单曲循环（点击切换）' : rep === 'all' ? '列表循环（点击切换）' : '循环关闭（点击切换）';
      const key = rep === 'one' ? 'repeat1' : 'repeat';
      if (el.immRepeatIco && el.immRepeatIco.dataset.k !== key) {
        el.immRepeatIco.dataset.k = key;
        el.immRepeatIco.innerHTML = ICONS[key];
      }
    }
  }
  function render(state) {
    if (!state || !state.playback) return;
    const next = state.playback;
    const prevHeart = heartOf(pb);
    pb = { ...pb, ...next };
    syncTheme(state);
    setTextMode(state.textMode);
    document.body.dataset.widgetStyle = state.widgetStyle === 'immersive' ? 'immersive' : 'card';
    const has = !!next.hasSong;
    document.body.classList.toggle('is-empty', !has);
    const titleText = has ? (next.title || '未知歌曲') : 'Fairy Music';
    const artistText = has ? (next.artist || '未知歌手') : '还没有播放歌曲';
    el.title.textContent = titleText;
    el.artist.textContent = artistText;
    el.title.title = titleText;
    el.artist.title = artistText;
    if (el.immTitle) { el.immTitle.textContent = titleText; el.immTitle.title = titleText; }
    if (el.immArtist) { el.immArtist.textContent = artistText; el.immArtist.title = artistText; }
    applyCover(has ? (next.cover || '') : '');
    const playKey = next.loading ? 'loading' : next.isPlaying ? 'pause' : 'play';
    for (const [btn, ico] of [[el.play, el.playIco], [el.immPlay, el.immPlayIco]]) {
      if (!btn || !ico) continue;
      if (btn.dataset.k !== playKey) {
        btn.dataset.k = playKey;
        ico.innerHTML = ICONS[playKey];
      }
      btn.title = next.loading ? '正在加载' : next.isPlaying ? '暂停' : '播放';
      btn.disabled = !has;
    }
    el.prev.disabled = !has; el.next.disabled = !has; el.fav.disabled = !has;
    if (el.immPrev) el.immPrev.disabled = !has;
    if (el.immNext) el.immNext.disabled = !has;
    if (el.immFav) el.immFav.disabled = !has;
    if (el.immShuffle) el.immShuffle.disabled = !has;
    if (el.immRepeat) el.immRepeat.disabled = !has;
    const heart = has ? heartOf(next) : 'none';
    setFavUI(heart);
    const hasLocal = heart === 'local' || heart === 'both';
    const prevHasLocal = prevHeart === 'local' || prevHeart === 'both';
    if (has && hasLocal && !prevHasLocal && (el.fav.dataset.userClick === '1' || (el.immFav && el.immFav.dataset.userClick === '1'))) {
      animate(el.fav.dataset.userClick === '1' ? el.fav : el.immFav, 'is-bump', 420);
    }
    el.fav.dataset.userClick = '0';
    if (el.immFav) el.immFav.dataset.userClick = '0';
    renderModeUI();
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
  if (el.immPrev) el.immPrev.addEventListener('click', () => control('prev'));
  if (el.immNext) el.immNext.addEventListener('click', () => control('next'));
  if (el.immPlay) el.immPlay.addEventListener('click', () => control('play-pause'));
  if (el.immShuffle) el.immShuffle.addEventListener('click', () => control('shuffle-toggle'));
  if (el.immRepeat) el.immRepeat.addEventListener('click', () => control('repeat-cycle'));
  function onFavClick(btn) {
    if (!btn || btn.disabled || !pb.hasSong) return;
    const cur = heartOf(pb);
    const nextHeart = nextHeartAfterFav(cur);
    const addLocal = nextHeart === 'local' || nextHeart === 'both';
    pb.heart = nextHeart;
    pb.favorited = addLocal;
    setFavUI(nextHeart);
    const mark = addLocal ? '1' : '0';
    el.fav.dataset.userClick = mark;
    if (el.immFav) el.immFav.dataset.userClick = mark;
    if (addLocal) animate(btn, 'is-bump', 420);
    control('fav-current');
  }
  el.fav.addEventListener('click', () => onFavClick(el.fav));
  if (el.immFav) el.immFav.addEventListener('click', () => onFavClick(el.immFav));
  el.openMain.addEventListener('click', () => control('open-main'));
  el.closeWidget.addEventListener('click', () => control('hide-widget'));
  if (el.immClose) el.immClose.addEventListener('click', () => control('hide-widget'));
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