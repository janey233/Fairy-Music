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
    progressBar: $('progressBar'),
  };

  let pb = {
    hasSong: false,
    title: '',
    artist: '',
    isPlaying: false,
    loading: false,
    favorited: false,
    heart: 'none',
    cover: '',
  };
  /* v5.66：与主界面 / 悬浮组件共用三态心形（黄=我的歌 / 红=平台喜欢 / 绿=两者都有） */
  const HEART_COLOR = { local: '#ffcf3f', platform: '#ff4d6d', both: '#35d07f' };
  function heartTip(st, hasPlatform) {
    if (st === 'both') return '已收藏并喜欢（绿心）· 短按取消收藏，双击取消平台喜欢，长按取消两者';
    if (st === 'platform') return '平台已喜欢（红心）· 短按收藏，双击取消平台喜欢，长按收藏并喜欢';
    if (st === 'local') return hasPlatform ? '已收藏（黄心）· 短按取消收藏，双击喜欢到平台，长按收藏并喜欢' : '已收藏（黄心）· 短按取消收藏';
    return hasPlatform ? '短按收藏（黄心）· 双击平台我喜欢（红心）· 长按两者都有（绿心）' : '短按收藏（黄心）';
  }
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
  function nextHeartAfterPlatform(st) {
    if (st === 'both') return 'local';
    if (st === 'platform') return 'none';
    if (st === 'local') return 'both';
    return 'platform';
  }
  /* v5.94.1：主进程每秒都会推送状态；用户手势后短暂保留乐观结果，避免平台请求返回前心形来回闪 */
  let optimisticHeart = '';
  let optimisticUntil = 0;
  function effectivePlayback(next) {
    if (!optimisticHeart) return next;
    const actual = heartOf(next);
    if (actual === optimisticHeart || performance.now() > optimisticUntil) {
      optimisticHeart = '';
      optimisticUntil = 0;
      return next;
    }
    const hasLocal = optimisticHeart === 'local' || optimisticHeart === 'both';
    return Object.assign({}, next, { heart: optimisticHeart, favorited: hasLocal });
  }
  function paintFav(heart, has) {
    const st = has ? heart : 'none';
    const on = st !== 'none';
    el.fav.classList.toggle('is-on', on);
    el.fav.classList.toggle('is-platform', st === 'platform' || st === 'both');
    el.fav.classList.toggle('is-both', st === 'both');
    el.fav.style.setProperty('--like-color', HEART_COLOR[st] || HEART_COLOR.local);
    el.fav.setAttribute('aria-pressed', String(on));
    el.fav.title = heartTip(st, !!(pb && pb.platform));
    el.fav.setAttribute('aria-label', el.fav.title);
    return st;
  }
  let coverUrl = '';
  /* v5.58：主题同步统一走 FairyThemeSync（与桌面悬浮小组件共用一套逻辑）
     v5.81：主进程每秒推送一次状态，主题未变化时不再重写整套 CSS 变量（避免每秒重复清空 / 计算样式） */
  let themeSig = '';
  function applyPanelTheme(state) {
    const sig = [state.theme || '', state.font || '', JSON.stringify(state.accent || null), JSON.stringify(state.themeInfo || null)].join('|');
    if (sig === themeSig) return;
    themeSig = sig;
    const ts = window.FairyThemeSync;
    if (!ts) {
      document.documentElement.dataset.theme = state.theme === 'light' ? 'light' : 'dark';
      return;
    }
    ts.clearVars();
    ts.applyFont(state.font);
    ts.applyAccent(state.accent);
    ts.applyThemeInfo(state.themeInfo, state.theme);
  }

  /* v5.81：底部播放进度 —— 主进程每秒同步 currentTime / duration，中间用本地时钟平滑补间 */
  const clock = { cur: 0, dur: 0, playing: false, has: false, at: performance.now() };
  let clockTimer = 0;
  let lastPct = -1;
  function clockNow() {
    let cur = clock.cur;
    if (clock.playing && clock.has && !pb.loading) cur += (performance.now() - clock.at) / 1000;
    if (clock.dur > 0) cur = Math.min(cur, clock.dur);
    return Math.max(0, cur);
  }
  function paintProgress() {
    const dur = clock.dur;
    const pct = dur > 0 ? Math.max(0, Math.min(100, (clockNow() / dur) * 100)) : 0;
    const p = Math.round(pct * 10) / 10;
    if (p !== lastPct && el.progressBar) {
      lastPct = p;
      el.progressBar.style.transform = `scaleX(${(p / 100).toFixed(4)})`;
    }
    const show = clock.has && dur > 0;
    if (document.body.classList.contains('has-progress') !== show) document.body.classList.toggle('has-progress', show);
  }
  function ensureClockTicker() {
    const paused = document.documentElement && document.documentElement.classList.contains('win-anim-paused');
    const need = clock.playing && clock.has && clock.dur > 0 && document.visibilityState !== 'hidden' && !paused;
    if (need && !clockTimer) clockTimer = setInterval(paintProgress, 250);
    else if (!need && clockTimer) {
      clearInterval(clockTimer);
      clockTimer = 0;
    }
  }
  document.addEventListener('visibilitychange', () => {
    ensureClockTicker();
    if (document.visibilityState !== 'hidden') paintProgress();
  });
  document.addEventListener('win:throttle', () => {
    ensureClockTicker();
    if (!document.documentElement.classList.contains('win-anim-paused')) paintProgress();
  });
  function setClock(next) {
    clock.dur = Math.max(0, Number(next.duration) || 0);
    clock.cur = Math.max(0, Number(next.currentTime) || 0);
    clock.playing = !!next.isPlaying && !!next.hasSong && !next.loading;
    clock.has = !!next.hasSong;
    clock.at = performance.now();
    lastPct = -1;
    paintProgress();
    ensureClockTicker();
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

  function render(state) {
    if (!state || !state.playback) return;
    const next = effectivePlayback(state.playback);
    const prevHeart = heartOf(pb);
    pb = next;

    applyPanelTheme(state);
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

    const heart = paintFav(heartOf(next), has);
    const hasLocal = heart === 'local' || heart === 'both';
    const prevHasLocal = prevHeart === 'local' || prevHeart === 'both';
    // 只有用户点击后从「未收藏」到「已收藏」才弹跳，避免切歌自动点亮 / 异步校正时乱跳
    if (has && hasLocal && !prevHasLocal && el.fav.dataset.userClick === '1') {
      animate(el.fav, 'is-bump', 460);
    }
    el.fav.dataset.userClick = '0';
    setClock(next);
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
  /* v5.94.1：与主界面播放栏 / 歌词页同一套三态心形手势
     短按 = 收藏到「我的歌」（黄心），260ms 内双击 = 平台我喜欢（红心），按住 520ms = 两者都有（绿心） */
  function applyHeartGesture(kind) {
    if (el.fav.disabled || !pb.hasSong) return;
    const cur = heartOf(pb);
    let nextHeart;
    let action;
    let ttl;
    if (kind === 'long') {
      nextHeart = cur === 'both' ? 'none' : 'both';
      action = 'like-both';
      ttl = 2400;
    } else if (kind === 'platform') {
      nextHeart = nextHeartAfterPlatform(cur);
      action = 'like-platform';
      ttl = 2200;
    } else {
      nextHeart = nextHeartAfterFav(cur);
      action = 'fav-current';
      ttl = 1600;
    }
    optimisticHeart = nextHeart;
    optimisticUntil = performance.now() + ttl;
    const addLocal = nextHeart === 'local' || nextHeart === 'both';
    pb = Object.assign({}, pb, { heart: nextHeart, favorited: addLocal });
    // 乐观切换，主界面随后推送真实状态校正；期间不被每秒心跳覆盖回旧心形
    paintFav(nextHeart, true);
    el.fav.dataset.userClick = addLocal ? '1' : '0';
    if (addLocal) animate(el.fav, 'is-bump', kind === 'long' ? 520 : 460);
    control(action);
  }
  (function bindHeartGestures() {
    const btn = el.fav;
    let pressTimer = 0;
    let pressing = false;
    let longFired = false;
    let sx = 0;
    let sy = 0;
    let clickTimer = 0;
    let clickCount = 0;
    const clearPress = () => { if (pressTimer) { clearTimeout(pressTimer); pressTimer = 0; } };
    btn.addEventListener('pointerdown', (e) => {
      if (e.button !== undefined && e.button !== 0) return;
      if (btn.disabled || !pb.hasSong) return;
      pressing = true;
      longFired = false;
      sx = e.clientX;
      sy = e.clientY;
      clearPress();
      pressTimer = setTimeout(() => {
        pressTimer = 0;
        if (!pressing || btn.disabled || !pb.hasSong) return;
        longFired = true;
        clickCount = 0;
        if (clickTimer) { clearTimeout(clickTimer); clickTimer = 0; }
        applyHeartGesture('long');
      }, 520);
    });
    btn.addEventListener('pointermove', (e) => {
      if (!pressing) return;
      if (Math.abs(e.clientX - sx) > 8 || Math.abs(e.clientY - sy) > 8) {
        pressing = false;
        clearPress();
      }
    });
    const endPress = () => { pressing = false; clearPress(); };
    btn.addEventListener('pointerup', endPress);
    btn.addEventListener('pointercancel', endPress);
    btn.addEventListener('pointerleave', endPress);
    btn.addEventListener('click', (e) => {
      if (longFired) {
        longFired = false;
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (btn.disabled || !pb.hasSong) return;
      clickCount++;
      if (clickTimer) clearTimeout(clickTimer);
      if (clickCount >= 2) {
        clickCount = 0;
        clickTimer = 0;
        applyHeartGesture('platform');
        return;
      }
      clickTimer = setTimeout(() => {
        clickTimer = 0;
        clickCount = 0;
        applyHeartGesture('fav');
      }, 260);
    });
    btn.addEventListener('contextmenu', (e) => e.preventDefault());
  })();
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

  /* v6.10.21：任务栏弹窗展开 / 缩回动画（170ms 弹出，110ms 轻收） */
  {
    const stage = document.querySelector('.stage');
    let openTimer = 0;
    const playOpen = () => {
      if (!stage) return;
      clearTimeout(openTimer);
      stage.classList.remove('is-closing', 'is-opening');
      void stage.offsetWidth;
      stage.classList.add('is-opening');
      openTimer = setTimeout(() => stage.classList.remove('is-opening'), 190);
    };
    const playClose = () => {
      if (!stage) return;
      clearTimeout(openTimer);
      stage.classList.remove('is-opening', 'is-closing');
      void stage.offsetWidth;
      stage.classList.add('is-closing');
      openTimer = setTimeout(() => stage.classList.remove('is-closing'), 120);
    };
    document.addEventListener('win:throttle', (e) => {
      if (e && e.detail && e.detail.paused === false) playOpen();
    });
    document.addEventListener('tray-panel-closing', playClose);
  }
})();
