/* Fairy Music v5.26 托盘迷你播放器面板逻辑 */
(function () {
  'use strict';

  const api = window.sonaTray;
  const $ = (id) => document.getElementById(id);

  /* 与主界面一致的手绘线条图标 */
  const ICONS = {
    play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7.35 4.75c.5-.5 1.15-.28 1.75.12l9.2 6.05c.78.52.8 1.46.04 2L9.2 19.3c-.66.46-1.62.42-1.78-.38-.52-4.2-.6-9.6-.07-14.17z" fill="currentColor" stroke="none"/></svg>',
    pause: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6.2" y="4.9" width="4.05" height="14.3" rx="1.85" transform="rotate(-2 8.2 12)" fill="currentColor" stroke="none"/><rect x="13.8" y="4.75" width="4.05" height="14.4" rx="1.85" transform="rotate(2 15.8 12)" fill="currentColor" stroke="none"/></svg>',
    loading: '<svg class="spin" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.4c4.75 0 8.6 3.85 8.6 8.6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>',
  };

  const el = {
    title: $('title'),
    artist: $('artist'),
    cover: $('cover'),
    coverWrap: $('coverWrap'),
    fav: $('fav'),
    play: $('play'),
    playIco: $('playIco'),
    prev: $('prev'),
    next: $('next'),
    openMain: $('openMain'),
    quitApp: $('quitApp'),
  };

  let pb = {
    hasSong: false,
    title: '',
    artist: '',
    isPlaying: false,
    loading: false,
    favorited: false,
    cover: '',
  };
  let coverUrl = '';
  /* v5.56：主题风格 / 明暗变化同步（液态玻璃主题色、Poweramp 皮肤等） */
  const THEME_VAR_KEYS = [
    '--accent', '--accent-2', '--accent-rgb', '--accent-deep',
    '--pa-bg', '--pa-bg2', '--pa-accent', '--pa-accent2', '--pa-card', '--pa-border',
    '--pa-text', '--pa-text2', '--pa-on-accent', '--pa-radius', '--pa-accent-soft', '--pa-accent-glow',
  ];
  let appliedThemeVars = [];
  function clearThemeVars() {
    const rs = document.documentElement.style;
    for (const key of appliedThemeVars) {
      try { rs.removeProperty(key); } catch { /* ignore */ }
    }
    appliedThemeVars = [];
  }
  function applyThemeInfo(info, fallbackMode) {
    const root = document.documentElement;
    const tone = info && (info.tone === 'light' || info.tone === 'dark') ? info.tone : '';
    const mode = tone || (info && (info.mode === 'light' || info.mode === 'dark')
      ? info.mode
      : (fallbackMode === 'light' ? 'light' : 'dark'));
    root.dataset.theme = mode;
    const clean = (v, max) => String(v == null ? '' : v).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, max);
    const style = info ? clean(info.style, 48) : '';
    const kind = info ? clean(info.kind, 24) : '';
    if (style && style !== 'glass') root.dataset.fairyTheme = style; else delete root.dataset.fairyTheme;
    if (kind && kind !== 'glass') root.dataset.fairyThemeKind = kind; else delete root.dataset.fairyThemeKind;
    if (info && (info.tone === 'light' || info.tone === 'dark')) root.dataset.fairyThemeTone = info.tone;
    else delete root.dataset.fairyThemeTone;
    if (!info || !info.vars || typeof info.vars !== 'object') return;
    const rs = root.style;
    for (const key of THEME_VAR_KEYS) {
      const val = info.vars[key];
      if (typeof val !== 'string' || !val || val.length > 200) continue;
      try {
        rs.setProperty(key, val);
        appliedThemeVars.push(key);
      } catch { /* ignore */ }
    }
    // 托盘样式使用 --accent-hi；主界面 CSS 变量名是 --accent-2
    const hi = info.vars['--accent-2'];
    if (typeof hi === 'string' && hi && hi.length <= 200) {
      try {
        rs.setProperty('--accent-hi', hi);
        appliedThemeVars.push('--accent-hi');
      } catch { /* ignore */ }
    }
  }

  function applyCover(url) {
    if (url === coverUrl) return;
    coverUrl = url;
    el.cover.classList.remove('is-loaded');
    el.coverWrap.classList.remove('has-cover');
    if (url) {
      el.cover.src = url;
      if (el.cover.complete && el.cover.naturalWidth > 0) {
        el.cover.classList.add('is-loaded');
        el.coverWrap.classList.add('has-cover');
      }
    } else {
      el.cover.removeAttribute('src');
    }
  }

  el.cover.addEventListener('load', () => {
    if (!coverUrl) return;
    el.cover.classList.add('is-loaded');
    el.coverWrap.classList.add('has-cover');
  });
  el.cover.addEventListener('error', () => {
    el.cover.classList.remove('is-loaded');
    el.coverWrap.classList.remove('has-cover');
  });

  function animate(node, cls, ms) {
    if (!node) return;
    node.classList.remove(cls);
    // 强制重排以重启动画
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
    const mix = (a, b, t) => Math.round(a + (b - a) * t);
    const deep = '#' + [
      mix((n >> 16) & 255, 0, 0.24),
      mix((n >> 8) & 255, 0, 0.24),
      mix(n & 255, 0, 0.24),
    ].map((v) => v.toString(16).padStart(2, '0')).join('');
    const rs = document.documentElement.style;
    rs.setProperty('--accent', prim);
    rs.setProperty('--accent-hi', sec);
    rs.setProperty('--accent-rgb', `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`);
    rs.setProperty('--accent-deep', deep);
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
    pb = next;

    clearThemeVars();
    applyFont(state.font);
    applyAccent(state.accent);
    applyThemeInfo(state.themeInfo, state.theme);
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
    el.play.setAttribute('aria-label', el.play.title);
    el.play.disabled = !has;
    el.prev.disabled = !has;
    el.next.disabled = !has;
    el.fav.disabled = !has;

    const favOn = !!next.favorited && has;
    el.fav.classList.toggle('is-on', favOn);
    el.fav.setAttribute('aria-pressed', String(favOn));
    el.fav.title = favOn ? '取消喜爱' : '喜爱';
    // 只有用户点击后状态从关到开才弹跳，避免切歌自动点亮时乱跳
    if (prevFav !== favOn && favOn && el.fav.dataset.userClick === '1') {
      animate(el.fav, 'is-bump', 460);
    }
    el.fav.dataset.userClick = '0';
  }

  function control(action) {
    try {
      const p = api.control(action);
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch { /* ignore */ }
  }

  el.prev.addEventListener('click', () => control('prev'));
  el.next.addEventListener('click', () => control('next'));
  el.play.addEventListener('click', () => control('play-pause'));
  el.fav.addEventListener('click', () => {
    if (el.fav.disabled) return;
    const nextOn = !el.fav.classList.contains('is-on');
    // 乐观切换，主界面随后推送真实状态校正
    el.fav.classList.toggle('is-on', nextOn);
    el.fav.setAttribute('aria-pressed', String(nextOn));
    el.fav.dataset.userClick = nextOn ? '1' : '0';
    if (nextOn) animate(el.fav, 'is-bump', 460);
    control('fav-current');
  });
  el.openMain.addEventListener('click', () => control('open-main'));
  el.quitApp.addEventListener('click', () => control('quit'));

  // 键盘快捷键：空格播放/暂停，左右切歌（面板聚焦时）
  window.addEventListener('keydown', (e) => {
    if (e.key === ' ') {
      e.preventDefault();
      if (!el.play.disabled) control('play-pause');
    } else if (e.key === 'ArrowLeft') {
      if (!el.prev.disabled) control('prev');
    } else if (e.key === 'ArrowRight') {
      if (!el.next.disabled) control('next');
    }
  });

  if (api) {
    api.getState().then((r) => {
      if (r && r.ok) render(r);
    }).catch(() => {});
    api.onState((state) => render(state));
  }
})();