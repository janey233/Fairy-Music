/* Fairy Music v5.39 桌面悬浮小组件逻辑 */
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
    title: $('title'), artist: $('artist'), cover: $('cover'), coverWrap: $('coverWrap'),
    fav: $('fav'), play: $('play'), playIco: $('playIco'), prev: $('prev'), next: $('next'),
    openMain: $('openMain'), closeWidget: $('closeWidget'),
    volume: $('volume'), volVal: $('volVal'), muteBtn: $('muteBtn'), volWave: $('volWave'),
  };
  let pb = { hasSong: false, title: '', artist: '', isPlaying: false, loading: false, favorited: false, cover: '', volume: 85, muted: false };
  let coverUrl = '';
  let draggingVol = false;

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
  function applyAccent(ac) {
    if (!ac) return;
    const hexRe = /^#[0-9a-fA-F]{6}$/;
    const prim = hexRe.test(String(ac.primary || '')) ? ac.primary : '#fa2d48';
    const sec = hexRe.test(String(ac.secondary || '')) ? ac.secondary : '#ff5f73';
    const n = parseInt(prim.slice(1), 16);
    const rs = document.documentElement.style;
    rs.setProperty('--accent', prim);
    rs.setProperty('--accent-hi', sec);
    rs.setProperty('--accent-rgb', `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`);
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
  /* v5.53：同步全局字体 */
  function applyFont(font) {
    const f = String(font == null ? '' : font).replace(/[\r\n]/g, '').trim().slice(0, 80);
    const rs = document.documentElement.style;
    if (!f) {
      rs.removeProperty('--font');
      return;
    }
    const safe = f.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    rs.setProperty('--font', `"${safe}", "Microsoft YaHei UI", "Segoe UI", sans-serif`);
  }
  function render(state) {
    if (!state || !state.playback) return;
    const next = state.playback;
    const prevFav = !!pb.favorited;
    pb = { ...pb, ...next };
    document.documentElement.dataset.theme = state.theme === 'light' ? 'light' : 'dark';
    applyFont(state.font);
    applyAccent(state.accent);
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
  el.volume.addEventListener('pointerdown', () => { draggingVol = true; });
  window.addEventListener('pointerup', () => { draggingVol = false; });
  el.volume.addEventListener('input', () => {
    const val = Number(el.volume.value) || 0;
    el.volume.style.setProperty('--p', `${val}%`);
    el.volVal.textContent = `${val}%`;
    control('set-volume', val);
  });

  if (api) {
    if (typeof api.onState === 'function') api.onState((s) => render(s));
    const load = () => { try { const p = api.getState(); if (p && p.then) p.then((r) => render(r && r.ok ? r : r)).catch(() => {}); } catch { /* ignore */ } };
    if (document.readyState === 'complete') load(); else window.addEventListener('load', load);
  }
})();