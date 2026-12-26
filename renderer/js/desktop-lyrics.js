/* Sona Music — 桌面歌词悬浮窗脚本
   v5.4：
   - 窗口尺寸按歌词文字实际大小拟合（量出自然宽度 → 通知主进程收紧窗口），不再是一块 1000×210 的透明大框
   - 命中判断按歌词文字（以及悬停后浮现的控制条）的矩形来算：只有指针在文字上时窗口才接收鼠标，其余像素一律穿透到桌面
   - 拖动由歌词文字本身承担：按住歌词拖动（pointer capture 持续跟踪屏幕坐标），锁定后完全不可交互
*/
(function () {
  'use strict';

  const $ = (s) => document.querySelector(s);
  const api = window.sona && window.sona.desktopLyric;
  const dl = $('#dl');
  const lines = $('#dlLines');
  const bar = $('#dlBar');
  const elPrev = $('#dlPrev');
  const elCur = $('#dlCur');
  const elTrans = $('#dlTrans');
  const elNext = $('#dlNext');
  const elPlay = $('#dlPlayBtn');
  const elLock = $('#dlLockBtn');
  const elUnlock = $('#dlUnlockMini');

  /* 与 desktop-lyrics.css / 主进程 dl:fit 保持一致的尺寸常量（CSS px = DIP） */
  const PADX = 18;
  const PAD_TOP = 6;
  const PAD_BOTTOM = 4;
  const BAR_H = 38;
  const BAR_GAP = 6;
  const MIN_W = 150;
  const MIN_W_HOT = 296; // 未锁定时窗口至少放得下控制条（约 280px + 内边距）
  const MAX_TEXT_W = 1180;
  /* v5.15：桌面歌词字号改为 50%–140% 比例（基准 44px，与旧「中」一致）；
     v5.80：解锁按钮移到歌词下方，与控制条共用同一槽位，不再额外预留右侧宽度 */
  const BASE_FS = 44;
  const SCALE_MIN = 0.5;
  const SCALE_MAX = 1.4;
  const FONT_FALLBACK = '"SF Pro Display", "PingFang SC", "HarmonyOS Sans SC", "Microsoft YaHei UI", "Segoe UI", sans-serif';

  const S = {
    curKey: '',
    progress: 0,
    chars: [],
    transChars: [],
    playing: false,
    locked: false,
    scale: 1,
    opacity: 1,
    // v5.80：当前落点（center / top / bottom / custom）与固定位置模式（稳定画布，不随歌词长短改窗口）
    placement: 'bottom',
    fixed: false,
    // v5.53：font 为桌面歌词独立字体覆盖（空 = 跟随全局 globalFont），appliedFont 为当前实际渲染字体
    font: '',
    globalFont: '',
    appliedFont: null,
    theme: '',
    accel: '',
    hot: false,
    unlockHot: false,
    lockHover: false,
    dragging: false,
    fitW: 0,
    fitH: 0,
    fitRaf: 0,
    // v5.32：桌面歌词行数（one 一段 / three 三段）
    lineMode: '',
    karaoke: true,
    colorMode: 'cover',
    color: '#ffffff',
    kVals: [],
    transKVals: [],
    // v5.39.1：本地逐字动画锚点（由桌面歌词悬浮窗自己的 rAF 推进）
    anchorP: 0,
    anchorAt: 0,
    lineDur: 4,
    animRaf: 0,
    animPaintAt: 0,
  };

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  /* v5.42：空格不再包进 inline-block 的 .ch 里 —— inline-block 会把纯空格压成 0 宽，
     导致英文单词黏在一起；原样输出空格文本节点可保留词间距与换行点。 */
  function charsHTML(text) {
    let out = '';
    for (const c of Array.from(String(text || ''))) {
      if (c === ' ' || c === '\u3000') {
        out += c;
      } else if (c === '\t') {
        out += ' ';
      } else if (c === '\u00a0') {
        out += '<span class="ch ch-nbsp" data-c="\u00a0">\u00a0</span>';
      } else {
        out += `<span class="ch" data-c="${esc(c)}">${esc(c)}</span>`;
      }
    }
    return out;
  }

  /** 按注音分段生成逐字 HTML（含 ruby） */
  function segsHTML(segs) {
    return segs
      .map((seg) => {
        if (seg.r) return `<ruby>${charsHTML(seg.s)}<rt>${esc(seg.r)}</rt></ruby>`;
        return charsHTML(seg.s);
      })
      .join('');
  }

  /* v5.36：逐字连续过渡 —— 每个字按当前行进度得到 0–1 的填充量（--k），由 CSS ::after 覆盖层做平滑染色，
     不再靠「整字跳到下一个」的离散 class，跟随播放进度连续推进，不卡字、不跳字 */
  function collectChars() {
    S.chars = Array.from(elCur.querySelectorAll('.ch'));
    S.transChars = Array.from(elTrans.querySelectorAll('.ch'));
    S.kVals = new Array(S.chars.length).fill(-1);
    S.transKVals = new Array(S.transChars.length).fill(-1);
    for (const c of S.chars) c.style.setProperty('--k', '0');
    for (const c of S.transChars) c.style.setProperty('--k', '0');
  }

  function paintGroup(nodes, vals, progress) {
    const n = nodes.length;
    if (!n) return;
    const pos = progress * n;
    for (let i = 0; i < n; i++) {
      const local = pos - i;
      // 最后一个字在行尾补齐：进度接近 1 时整行完全点亮
      const v = progress >= 0.999 ? 1 : Math.max(0, Math.min(1, local));
      const q = Math.round(v * 200) / 200;
      if (q !== vals[i]) {
        vals[i] = q;
        nodes[i].style.setProperty('--k', q.toFixed(3));
      }
    }
  }

  function paintProgress(p) {
    S.progress = Math.max(0, Math.min(1, Number(p) || 0));
    paintGroup(S.chars, S.kVals, S.progress);
    // v5.42：翻译行（中文字幕）与主歌词同步逐字过渡
    paintGroup(S.transChars, S.transKVals, S.progress);
  }

  /* v5.39.1：逐字动画改由桌面歌词悬浮窗自己驱动。
     主窗口只在切行 / 播放暂停 / 拖动进度 / 改设置时发来一份快照（progress + lineDur + playing），
     悬浮窗用 requestAnimationFrame 在本地按「起播进度 + 经过时间 ÷ 行时长」连续插值；
     不再依赖主窗口的 rAF 或 50ms 一次的 IPC 进度包 —— 主窗口最小化、收进托盘或关掉歌词页时动画都不会卡住。 */
  function stopAnim() {
    if (S.animRaf) cancelAnimationFrame(S.animRaf);
    S.animRaf = 0;
  }

  function animPaused() {
    return !!(document.hidden || (document.documentElement && document.documentElement.classList.contains('win-anim-paused')));
  }

  function scheduleAnim() {
    if (S.animRaf || !S.playing || animPaused() || !S.chars.length || !S.karaoke) return;
    if (S.anchorP >= 1) return;
    S.animPaintAt = 0;
    S.animRaf = requestAnimationFrame(animTick);
  }

  function animTick(ts) {
    S.animRaf = 0;
    if (!S.playing || animPaused() || !S.chars.length || !S.karaoke) return;
    const now = typeof ts === 'number' ? ts : performance.now();
    const elapsed = Math.max(0, now - S.anchorAt) / 1000;
    const p = S.anchorP + elapsed / S.lineDur;
    if (!S.animPaintAt || now - S.animPaintAt >= 30) {
      S.animPaintAt = now;
      paintProgress(p);
    }
    if (p < 1) S.animRaf = requestAnimationFrame(animTick);
  }

  function anchorProgress(p, dur) {
    const v = Math.max(0, Math.min(1, Number(p) || 0));
    const d = Number(dur);
    if (Number.isFinite(d) && d > 0.05) S.lineDur = d;
    S.anchorP = v;
    S.anchorAt = performance.now();
    stopAnim();
    paintProgress(v);
    scheduleAnim();
  }

  /* 兼容旧版主窗口仍走 dl:progress 通道的情况：只作为一次重新对齐 */
  function applyProgress(p) {
    anchorProgress(p);
  }

  /* v5.36：桌面歌词文字颜色（cover 跟随封面主题色 / custom 使用用户自定义颜色） */
  function hexToRgb(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
    if (!m) return null;
    const v = parseInt(m[1], 16);
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
  }

  function applyColor(mode, color) {
    const custom = mode === 'custom';
    const rgb = custom ? hexToRgb(color) : null;
    S.colorMode = custom && rgb ? 'custom' : 'cover';
    if (custom && rgb) S.color = '#' + String(color).replace('#', '').toLowerCase();
    dl.classList.toggle('is-custom-color', S.colorMode === 'custom');
    if (S.colorMode === 'custom') {
      const [r, g, b] = rgb;
      const c = `${r}, ${g}, ${b}`;
      dl.style.setProperty('--dl-text', S.color);
      dl.style.setProperty('--dl-dim', `rgba(${c}, 0.36)`);
      dl.style.setProperty('--dl-aux', `rgba(${c}, 0.58)`);
      dl.style.setProperty('--dl-trans', `rgba(${c}, 0.8)`);
      dl.style.setProperty('--dl-acc', S.color);
    } else {
      dl.style.removeProperty('--dl-text');
      dl.style.removeProperty('--dl-dim');
      dl.style.removeProperty('--dl-aux');
      dl.style.removeProperty('--dl-trans');
    }
  }

  /* ------------------------------------------------------------------ 贴合尺寸 */
  function accentLabel(acc) {
    return String(acc || '')
      .replace(/CommandOrControl/gi, 'Ctrl')
      .replace(/Control/gi, 'Ctrl')
      .replace(/\+/g, '+');
  }

  function updateLockTitle() {
    const key = S.accel ? accentLabel(S.accel) : 'Ctrl+Alt+L';
    if (elLock) elLock.title = S.locked ? `解除锁定（${key}）` : `锁定（鼠标穿透，${key} 解锁）`;
    if (elUnlock) {
      const tip = `解除锁定（也可按 ${key}）`;
      elUnlock.title = tip;
      elUnlock.setAttribute('aria-label', tip);
    }
  }

  /* ------------------------------------------------------------------ v5.15：字号 / 不透明度 / 字体 */
  function applyScale(scale) {
    const n = Number(scale);
    const sc = Number.isFinite(n) ? Math.max(SCALE_MIN, Math.min(SCALE_MAX, n)) : 1;
    if (Math.abs(sc - S.scale) < 1e-6 && dl.style.getPropertyValue('--dl-fs')) return false;
    const first = !dl.style.getPropertyValue('--dl-fs');
    S.scale = sc;
    dl.style.setProperty('--dl-fs', `${(BASE_FS * sc).toFixed(2)}px`);
    return !first || Math.abs(sc - 1) > 1e-6;
  }

  function applyOpacity(opacity) {
    const n = Number(opacity);
    const o = Number.isFinite(n) ? Math.max(0.2, Math.min(1, n)) : 1;
    if (Math.abs(o - S.opacity) < 1e-6) return;
    S.opacity = o;
    dl.style.setProperty('--dl-opacity', String(o));
  }

  function applyResolvedFont() {
    const name = String(S.font || S.globalFont || '').replace(/[\r\n]/g, '').trim().slice(0, 80);
    if (name === S.appliedFont) return false;
    S.appliedFont = name;
    if (!name) {
      dl.style.fontFamily = '';
      return true;
    }
    const safe = name.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    dl.style.fontFamily = `"${safe}", ${FONT_FALLBACK}`;
    return true;
  }
  /** 桌面歌词独立字体覆盖（空字符串 = 跟随全局字体） */
  function applyFont(font) {
    const f = String(font == null ? '' : font).replace(/[\r\n]/g, '').trim().slice(0, 80);
    if (f === S.font) return false;
    S.font = f;
    return applyResolvedFont();
  }
  /** v5.53：全局字体；桌面歌词未单独指定字体时跟随 */
  function applyGlobalFont(font) {
    const f = String(font == null ? '' : font).replace(/[\r\n]/g, '').trim().slice(0, 80);
    if (f === S.globalFont) return false;
    S.globalFont = f;
    return applyResolvedFont();
  }

  function scheduleFit() {
    if (S.fitRaf) return;
    S.fitRaf = requestAnimationFrame(() => {
      S.fitRaf = 0;
      fitNow();
    });
  }

  function fitNow() {
    if (S.dragging) return;
    // 固定位置模式：由主进程维持稳定画布，这里不再量文字尺寸，也不请求改变窗口边界
    if (S.fixed) return;
    // 1) 量出「不换行、不限宽」时文字块的自然宽度（先清掉上一次写上的内联 max-width）
    lines.style.maxWidth = 'none';
    dl.classList.add('measure');
    const natural = Math.ceil(lines.getBoundingClientRect().width);
    dl.classList.remove('measure');

    const avail = (window.screen && window.screen.availWidth) || 1280;
    const maxText = Math.max(200, Math.min(MAX_TEXT_W, Math.round(avail * 0.84)));
    const textW = Math.max(40, Math.min(natural, maxText));
    // 固定文字块的最大宽度（px），高度按这个宽度下的真实排版来量（超长句会在这里折成两行）
    lines.style.maxWidth = textW + 'px';
    const linesH = Math.ceil(lines.getBoundingClientRect().height);

    // 控制条槽位固定占位（锁定时用来放歌词下方的解锁按钮），锁定/解锁不会让歌词上下跳动
    const barBlock = BAR_H + BAR_GAP + 2;
    const wantW = Math.max(PADX * 2 + textW, S.locked ? MIN_W : MIN_W_HOT);
    const wantH = PAD_TOP + linesH + barBlock + PAD_BOTTOM;
    const W = Math.round(wantW);
    const H = Math.max(36, Math.round(wantH));
    if (W === S.fitW && H === S.fitH) return;
    S.fitW = W;
    S.fitH = H;
    try {
      Promise.resolve(api && api.fit ? api.fit(W, H) : null).catch(() => {});
    } catch { /* ignore */ }
  }

  /* ------------------------------------------------------------------ 命中判断 / 悬停 */
  function inRect(r, x, y, pad) {
    return x >= r.left - pad && x <= r.right + pad && y >= r.top - pad && y <= r.bottom + pad;
  }

  /** 指针是否落在歌词文字（或已浮现的控制条）上 */
  function hitTest(x, y) {
    if (S.locked) return false;
    const lr = lines.getBoundingClientRect();
    // 文字块上下各放宽一点，方便按住歌词；左右只放宽 10px
    if (x >= lr.left - 10 && x <= lr.right + 10 && y >= lr.top - 6 && y <= lr.bottom + 6) return true;
    if (S.hot) {
      const br = bar.getBoundingClientRect();
      if (inRect(br, x, y, 4)) return true;
      // 歌词与控制条之间的缝隙也算在命中区里，指针从文字移向控制条时不会闪断
      const left = Math.min(lr.left, br.left);
      const right = Math.max(lr.right, br.right);
      if (x >= left && x <= right && y >= lr.bottom && y <= br.top) return true;
    }
    return false;
  }

  /** 锁定状态下：指针是否落在歌词文字上（或解锁按钮已经浮现后，指针移到按钮/过渡区上） */
  function lockHoverHitTest(x, y) {
    if (!S.locked) return false;
    const lr = lines.getBoundingClientRect();
    if (x >= lr.left - 10 && x <= lr.right + 10 && y >= lr.top - 6 && y <= lr.bottom + 6) return true;
    if (!S.lockHover || !elUnlock) return false;
    const ur = elUnlock.getBoundingClientRect();
    if (x >= ur.left - 8 && x <= ur.right + 8 && y >= ur.top - 8 && y <= ur.bottom + 8) return true;
    // 歌词与解锁按钮之间的竖直缝隙也保持显示，避免鼠标向下移动时闪断
    if (x >= ur.left - 6 && x <= ur.right + 6 && y >= lr.bottom - 2 && y <= ur.bottom + 8) return true;
    return false;
  }

  /** 锁定状态下：指针是否落在歌词下方的解锁按钮上（必须先由悬停歌词唤出，直接碰巧指到按钮不会触发） */
  function unlockHitTest(x, y) {
    if (!S.locked || !elUnlock || !S.lockHover) return false;
    const r = elUnlock.getBoundingClientRect();
    return x >= r.left - 4 && x <= r.right + 4 && y >= r.top - 4 && y <= r.bottom + 4;
  }

  function setLockHover(hover) {
    hover = !!hover && S.locked;
    if (hover === S.lockHover) return;
    S.lockHover = hover;
    dl.classList.toggle('is-lock-hover', hover);
  }

  function setUnlockHot(hot) {
    hot = !!hot && S.locked && S.lockHover;
    if (hot === S.unlockHot) return;
    S.unlockHot = hot;
    dl.classList.toggle('is-unlock-hot', hot);
    try { api && api.unlockHot && api.unlockHot(hot); } catch { /* ignore */ }
  }

  function setHot(hot, force) {
    hot = !!hot && !S.locked;
    if (S.dragging) hot = true;
    if (hot === S.hot && !force) return;
    S.hot = hot;
    dl.classList.toggle('is-hot', hot);
    try { api && api.hot && api.hot(hot); } catch { /* ignore */ }
  }

  let hotTimer = 0;
  function scheduleHot(hit) {
    clearTimeout(hotTimer);
    if (hit) {
      hotTimer = setTimeout(() => setHot(true), 0);
    } else {
      hotTimer = setTimeout(() => {
        if (!S.dragging) setHot(false);
      }, 70);
    }
  }

  window.addEventListener('mousemove', (e) => {
    // 锁定时窗口整体穿透，但系统仍会把鼠标移动转发进来：
    // 只有指针指到歌词时解锁按钮才浮现，移到按钮上后临时放行点击
    if (S.locked) {
      const overUnlock = unlockHitTest(e.clientX, e.clientY);
      const hover = overUnlock || lockHoverHitTest(e.clientX, e.clientY);
      setLockHover(hover);
      setUnlockHot(overUnlock && hover);
      return;
    }
    if (S.lockHover) setLockHover(false);
    if (S.unlockHot) setUnlockHot(false);
    if (S.dragging) return;
    scheduleHot(hitTest(e.clientX, e.clientY));
  });
  document.documentElement.addEventListener('mouseleave', (e) => {
    if (S.locked) {
      // 锁定态窗口在「整窗穿透(forward)」与「临时放行解锁按钮点击」之间切换时，Chromium 可能在指针仍位于窗口内时
      // 连续补发 mouseleave（实测切到解锁按钮的瞬间会连发数次）。此时坐标仍在窗口内，不能当作真正离开，
      // 否则解锁按钮会在指针移到它上面的瞬间被隐藏，导致永远点不到。只有坐标真正越出窗口才复位。
      const inside = e && e.clientX >= 0 && e.clientY >= 0 && e.clientX < innerWidth && e.clientY < innerHeight;
      if (inside) return;
      setUnlockHot(false);
      setLockHover(false);
      return;
    }
    if (S.dragging) return;
    clearTimeout(hotTimer);
    setHot(false);
  });
  window.addEventListener('blur', () => {
    if (S.dragging || S.hot) return;
  });

  /* ------------------------------------------------------------------ 按住歌词文字拖动窗口 */
  let drag = null;
  lines.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || S.locked) return;
    drag = { id: e.pointerId, sx: e.screenX, sy: e.screenY, wx: window.screenX, wy: window.screenY };
    S.dragging = true;
    setHot(true, true);
    dl.classList.add('is-dragging');
    try { lines.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    e.preventDefault();
    // v6.9.8：主进程按系统光标 16ms 轮询驱动位移，指针移出窗口顶缘也不会断流，可平滑拖到屏幕上方
    try { api && api.dragStart && api.dragStart(); } catch { /* ignore */ }
  });
  lines.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    // 已接入主进程光标轮询时不再发旧式 dl:move，避免双坐标源打架；旧桥接无 dragStart 时才走这里兜底
    if (api && api.dragStart) return;
    const nx = drag.wx + (e.screenX - drag.sx);
    const ny = drag.wy + (e.screenY - drag.sy);
    try { api && api.move && api.move(Math.round(nx), Math.round(ny)); } catch { /* ignore */ }
  });
  function endDrag(e) {
    if (!drag) return;
    const id = drag.id;
    drag = null;
    S.dragging = false;
    dl.classList.remove('is-dragging');
    try { lines.releasePointerCapture(id); } catch { /* ignore */ }
    try { api && api.moveEnd && api.moveEnd(); } catch { /* ignore */ }
    if (e && typeof e.clientX === 'number') scheduleHot(hitTest(e.clientX, e.clientY));
    if (!S.fixed) setTimeout(() => { try { scheduleFit(); } catch { /* ignore */ } }, 120);
  }
  lines.addEventListener('pointerup', endDrag);
  lines.addEventListener('pointercancel', endDrag);
  lines.addEventListener('lostpointercapture', endDrag);
  window.addEventListener('blur', () => endDrag(null));

  /* ------------------------------------------------------------------ 主进程状态 / 歌词渲染 */
  function applyAux(aux) {
    if (!aux) return;
    let needFit = false;
    if (typeof aux.locked === 'boolean' && aux.locked !== S.locked) {
      S.locked = aux.locked;
      dl.classList.toggle('is-locked', S.locked);
      setUnlockHot(false);
      setLockHover(false);
      if (S.locked) {
        clearTimeout(hotTimer);
        setHot(false, true);
      }
      updateLockTitle();
      needFit = true;
    }
    if (aux.scale !== undefined) {
      if (applyScale(aux.scale)) needFit = true;
    } else if (aux.size && aux.size !== 'md') {
      // 兼容旧版辅助状态：小 0.78 / 大 1.27
      const legacy = { sm: 0.78, lg: 1.27 }[aux.size] || 1;
      if (applyScale(legacy)) needFit = true;
    }
    if (aux.opacity !== undefined) applyOpacity(aux.opacity);
    let fontChanged = false;
    if (typeof aux.font === 'string') fontChanged = applyFont(aux.font) || fontChanged;
    if (typeof aux.globalFont === 'string') fontChanged = applyGlobalFont(aux.globalFont) || fontChanged;
    if (fontChanged) needFit = true;
    if (aux.colorMode !== undefined || aux.color !== undefined) {
      applyColor(aux.colorMode !== undefined ? aux.colorMode : S.colorMode, aux.color !== undefined ? aux.color : S.color);
    }
    if (typeof aux.accel === 'string' && aux.accel) {
      S.accel = aux.accel;
      updateLockTitle();
    }
    // v5.80：落点与固定位置模式
    if (typeof aux.placement === 'string' && aux.placement) {
      S.placement = aux.placement;
      dl.dataset.place = aux.placement;
    }
    if (typeof aux.fixed === 'boolean' && aux.fixed !== S.fixed) {
      S.fixed = aux.fixed;
      dl.classList.toggle('is-fixed', S.fixed);
      // 切换模式时清掉旧的贴合尺寸记录，保证切回动态模式一定会重新发 dl:fit
      S.fitW = 0;
      S.fitH = 0;
      if (S.fixed) {
        // 固定模式由宽度 100% 的画布控制换行，清掉动态模式写入的内联最大宽度
        lines.style.maxWidth = '';
        needFit = false;
      } else {
        needFit = true;
      }
    }
    if (needFit) scheduleFit();
  }

  function setPlayIcon(playing) {
    const next = !!playing;
    if (!next && S.playing) stopAnim();
    S.playing = next;
    elPlay.innerHTML = window.icon(playing ? 'pause' : 'play');
    elPlay.title = playing ? '暂停' : '播放';
  }

  /** 按当前主题的图标风格（手绘 / 几何线条）重绘控制条图标 */
  function refreshBarIcons() {
    document.querySelectorAll('#dlBar [data-icon]').forEach((el) => {
      el.innerHTML = window.icon(el.dataset.icon);
    });
    setPlayIcon(S.playing);
  }

  function render(p) {
    if (!p || typeof p !== 'object') return;
    let needFit = false;
    if (p.theme) {
      const themeChanged = p.theme !== S.theme;
      S.theme = p.theme;
      dl.dataset.theme = p.theme;
      if (themeChanged) {
        refreshBarIcons();
        needFit = true;
      }
    }
    if (p.scale !== undefined) {
      if (applyScale(p.scale)) needFit = true;
    } else if (p.size && p.scale === undefined && p.locked === undefined) {
      // 旧版快照只带 size：换算为比例（md = 1.0）
      const legacy = { sm: 0.78, md: 1, lg: 1.27 }[p.size] || 1;
      if (applyScale(legacy)) needFit = true;
    }
    if (p.opacity !== undefined) applyOpacity(p.opacity);
    let fontChanged = false;
    if (typeof p.font === 'string') fontChanged = applyFont(p.font) || fontChanged;
    if (typeof p.globalFont === 'string') fontChanged = applyGlobalFont(p.globalFont) || fontChanged;
    if (fontChanged) needFit = true;
    if (p.colorMode !== undefined || p.color !== undefined) {
      applyColor(p.colorMode !== undefined ? p.colorMode : S.colorMode, p.color !== undefined ? p.color : S.color);
    }
    if (p.accent && S.colorMode !== 'custom') dl.style.setProperty('--dl-acc', p.accent);
    if (p.accentDeep && S.colorMode !== 'custom') dl.style.setProperty('--dl-acc-deep', p.accentDeep);
    if (typeof p.playing === 'boolean' && p.playing !== S.playing) setPlayIcon(p.playing);
    if (typeof p.locked === 'boolean') applyAux({ locked: p.locked });

    // v5.32：行数（一段时隐藏上一行 / 下一行）
    const lineMode = p.lines === 'one' ? 'one' : 'three';
    if (lineMode !== S.lineMode) {
      S.lineMode = lineMode;
      dl.classList.toggle('is-one-line', lineMode === 'one');
      dl.dataset.lines = lineMode;
      needFit = true;
    }

    const karaoke = p.karaoke !== false;
    if (karaoke !== S.karaoke) {
      S.karaoke = karaoke;
      dl.classList.toggle('is-flat-karaoke', karaoke);
      if (!karaoke) stopAnim();
    }
    const showTrans = p.trans !== false;
    const line = p.hasSong ? p.line : null;
    const prevTxt = lineMode === 'three' && p.hasSong && p.prev ? p.prev : '';
    const nextTxt = lineMode === 'three' && p.hasSong && p.next ? p.next : '';
    if (elPrev.textContent !== prevTxt) {
      elPrev.textContent = prevTxt;
      needFit = true;
    }
    if (elNext.textContent !== nextTxt) {
      elNext.textContent = nextTxt;
      needFit = true;
    }
    const idle = !line;
    if (dl.classList.contains('is-idle') !== idle) {
      dl.classList.toggle('is-idle', idle);
      needFit = true;
    }

    const key = line
      ? [line.text || '', line.trans || '', JSON.stringify(line.segs || null), karaoke ? 'k' : 'n', showTrans ? 't' : 'x'].join('\u0001')
      : '';
    if (key !== S.curKey) {
      S.curKey = key;
      elCur.classList.toggle('no-karaoke', !karaoke);
      elTrans.classList.toggle('no-karaoke', !karaoke);
      if (line) {
        elCur.innerHTML = line.segs && line.segs.length ? segsHTML(line.segs) : charsHTML(line.text);
        elTrans.innerHTML = showTrans && line.trans ? charsHTML(line.trans) : '';
      } else {
        elCur.innerHTML = '';
        elTrans.innerHTML = '';
      }
      collectChars();
      needFit = true;
    }
    if (!line) stopAnim();
    // p.lineDur 为主窗口当前行时长（秒），桌面歌词据此在本地连续推进；播放中重复快照也会按最新实时进度重新对齐
    anchorProgress(line ? p.progress : 0, line ? p.lineDur : 0);
    if (needFit) scheduleFit();
  }

  function bind() {
    if (elUnlock) {
      elUnlock.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        setUnlockHot(false);
        setLockHover(false);
        try { api && api.action && api.action('unlock'); } catch { /* ignore */ }
      });
    }
    document.querySelectorAll('#dlBar [data-act]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const act = btn.dataset.act;
        switch (act) {
          case 'prev':
            api?.action('prev');
            break;
          case 'next':
            api?.action('next');
            break;
          case 'toggle':
            api?.action('toggle');
            break;
          case 'font-':
            api?.action('font', -1);
            break;
          case 'font+':
            api?.action('font', 1);
            break;
          case 'lock':
            api?.action('lock', !S.locked);
            break;
          case 'close':
            api?.action('close');
            break;
          default:
            break;
        }
      });
    });
  }

  // 图标（主题切换时由 refreshBarIcons 按当前图标风格重绘）
  if (elUnlock) elUnlock.innerHTML = window.icon('unlock');
  refreshBarIcons();
  updateLockTitle();
  bind();
  scheduleFit();
  // 字体加载完成后文字宽度可能略变，再量一次
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => scheduleFit()).catch(() => {});
  }

  if (api) {
    api.onUpdate(render);
    if (api.onProgress) api.onProgress((p) => applyProgress(p));
    api.onAux(applyAux);
    api.ready();
    setTimeout(() => api.ready(), 160);
  }
  document.addEventListener('visibilitychange', () => {
    if (animPaused()) stopAnim();
    else scheduleAnim();
  });
  document.addEventListener('win:throttle', () => {
    if (animPaused()) stopAnim();
    else scheduleAnim(); // 紧接着主进程会补发 lastDlPayload 触发 anchorProgress 重新对齐逐字位置
  });
})();