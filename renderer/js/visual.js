/* ==========================================================================
   Sona Music — 封面取色（v4）
   - 从一个很小的画布采样封面像素，得到主色 / 辅色 / 点缀色，写入 CSS 变量
   - 播放页只保留「颜色随封面变化」：背景、色调层、歌词高亮、标题点缀色都取自这里
   - 换歌时在 0.9 秒内平滑过渡到新配色，不再绘制任何光带 / 光柱 / 粒子
   ========================================================================== */
(function () {
  'use strict';

  const V = {
    inited: false,
    reduced: false,
    palette: null,   // 目标配色 { c1, c2, c3 }，每项含 h / s / l / rgb
    shown: null,     // 当前显示中的配色（过渡过程中会逐帧逼近目标）
    tween: 0,        // 取色过渡的 rAF id
    coverToken: 0,
    onFrame: null,
  };

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  /* ---------------------------------------------------------------- 颜色 */
  function rgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const mx = Math.max(r, g, b);
    const mn = Math.min(r, g, b);
    let h = 0;
    const l = (mx + mn) / 2;
    const d = mx - mn;
    let s = 0;
    if (d > 1e-6) {
      s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
      if (mx === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
      else if (mx === g) h = ((b - r) / d + 2) / 6;
      else h = ((r - g) / d + 4) / 6;
    }
    return [h * 360, s * 100, l * 100];
  }

  function hslToRgb(h, s, l) {
    h = ((h % 360) + 360) % 360 / 360;
    s = clamp(s, 0, 100) / 100;
    l = clamp(l, 0, 100) / 100;
    if (s === 0) {
      const v = Math.round(l * 255);
      return [v, v, v];
    }
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    const hue = (t) => {
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    };
    return [Math.round(hue(h + 1 / 3) * 255), Math.round(hue(h) * 255), Math.round(hue(h - 1 / 3) * 255)];
  }

  function hueDist(a, b) {
    const d = Math.abs(a - b) % 360;
    return d > 180 ? 360 - d : d;
  }

  /** 从 48×48 像素里按 24 个色相桶（桶内圆周加权平均色相，消除桶中心偏差）找出主色 / 辅色 / 点缀色 */
  function samplePixels(data) {
    const BINS = 24;
    const step = 360 / BINS;
    const bins = Array.from({ length: BINS }, () => ({ w: 0, r: 0, g: 0, b: 0, sin: 0, cos: 0 }));
    for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3];
      if (a < 128) continue;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const [h, s, l] = rgbToHsl(r, g, b);
      if (l < 8 || l > 97) continue;
      // 饱和度权重优先于面积权重，防止灰墙/肤色/白底把主色稀释成中性色
      const w = 0.012 + Math.pow(s / 100, 1.35) * (0.35 + 0.65 * Math.sin(Math.PI * l / 100));
      const rad = h * Math.PI / 180;
      const idx = Math.floor(h / step) % BINS;
      const bin = bins[idx];
      bin.w += w; bin.r += r * w; bin.g += g * w; bin.b += b * w;
      bin.sin += Math.sin(rad) * w; bin.cos += Math.cos(rad) * w;
    }
    const ranked = bins
      .map((bin, i) => {
        if (bin.w <= 0) return null;
        const meanHue = ((Math.atan2(bin.sin, bin.cos) * 180 / Math.PI) % 360 + 360) % 360;
        const hsl = rgbToHsl(bin.r / bin.w, bin.g / bin.w, bin.b / bin.w);
        // 桶均色度比单像素更稳，但若桶内色相离散度大，用圆周平均色相 + 均饱和度
        return { i, w: bin.w, h: meanHue, s: hsl[1], l: hsl[2] };
      })
      .filter(Boolean)
      .sort((a, b) => b.w - a.w);
    if (!ranked.length) return null;
    const dom = ranked[0];
    const c1 = { h: dom.h, s: clamp(Math.max(dom.s * 1.25, 48), 46, 90), l: clamp(dom.l, 44, 58) };
    // 辅色选色相差 >= 22° 的真实第二大色群，直接采用它的真实色相（不强行 ±14° 偏移）
    let sec = null;
    let secScore = -1;
    for (const r of ranked.slice(1)) {
      const d = hueDist(r.h, dom.h);
      if (d < 22) continue;
      const score = (0.3 + d / 180) * Math.min(1.4, r.w / dom.w + 0.2);
      if (score > secScore) { secScore = score; sec = r; }
    }
    const c2 = sec
      ? { h: sec.h, s: clamp(Math.max(sec.s * 1.12, 52), 50, 92), l: clamp(sec.l, 42, 58) }
      : { h: (dom.h + (dom.h < 200 ? 36 : -36) + 360) % 360, s: clamp(dom.s * 0.96, 50, 86), l: clamp(dom.l + 3, 44, 58) };
    // 点缀色：优先选与主色拉开色相差的高饱和像素群；单色封面则用邻近类比色，绝不默认套红/绿
    let acc = null;
    let accScore = -1;
    for (const r of ranked) {
      const d = hueDist(r.h, dom.h);
      if (d < 16) continue;
      const score = r.w * (r.s / 100) * (0.5 + d / 180);
      if (score > accScore) { accScore = score; acc = r; }
    }
    const c3 = acc
      ? { h: acc.h, s: clamp(acc.s + 8, 62, 96), l: clamp(acc.l + 8, 58, 74) }
      : { h: (dom.h + 52) % 360, s: clamp(dom.s * 0.9 + 8, 56, 90), l: 66 };
    return { c1, c2, c3 };
  }

  /** 取不到封面时，按歌名生成一组稳定配色 */
  function paletteFromKey(key) {
    let h = 0;
    for (const ch of String(key || 'sona')) h = (h * 31 + ch.charCodeAt(0)) % 360;
    return {
      c1: { h, s: 64, l: 50 },
      c2: { h: (h + 34) % 360, s: 68, l: 52 },
      c3: { h: (h + 66) % 360, s: 76, l: 62 },
    };
  }

  function normalize(pal) {
    const one = (c) => {
      const h = ((Number(c.h) % 360) + 360) % 360;
      const s = clamp(Number(c.s) || 0, 0, 100);
      const l = clamp(Number(c.l) || 0, 0, 100);
      return { h, s, l, rgb: hslToRgb(h, s, l) };
    };
    return { c1: one(pal.c1), c2: one(pal.c2), c3: one(pal.c3) };
  }

  /* v5.28：沉浸歌词页没打开时不做取色过渡
     - 关闭状态下只有主界面强调色需要更新，逐帧写根变量会让整棵文档树连续重算样式（backdrop-filter 也一起重绘）
     - 打开时才启用 0.9s 过渡，并且只有在打开状态下才写 --np-* 系列变量 */
  function npOpen() {
    const el = document.getElementById('nowplaying');
    return !!(el && el.classList.contains('open'));
  }

  /** 把当前显示中的配色写到 CSS 变量上：播放页、环境光晕与全局强调色都从这里取色 */
  function writeVars(cur, force) {
    const np = force || npOpen() ? document.getElementById('nowplaying') : null;
    if (np) {
      np.style.setProperty('--np-h1', cur.c1.h.toFixed(1));
      np.style.setProperty('--np-c1', `${cur.c1.h.toFixed(0)} ${cur.c1.s.toFixed(1)}% ${cur.c1.l.toFixed(1)}%`);
      np.style.setProperty('--np-c2', `${cur.c2.h.toFixed(0)} ${cur.c2.s.toFixed(1)}% ${cur.c2.l.toFixed(1)}%`);
      np.style.setProperty('--np-c3', `${cur.c3.h.toFixed(0)} ${cur.c3.s.toFixed(1)}% ${cur.c3.l.toFixed(1)}%`);
      np.style.setProperty('--np-c1-rgb', cur.c1.rgb.join(','));
      np.style.setProperty('--np-c2-rgb', cur.c2.rgb.join(','));
      np.style.setProperty('--np-c3-rgb', cur.c3.rgb.join(','));
      // v5.2：沉浸页的深色基调。沿用封面主色相，大幅压低饱和度与明度，
      // 得到与封面协调、不刺眼的深色底；三段式明度（上亮下暗）让背景过渡连续、没有色块接缝
      const bgS = clamp(cur.c1.s * 0.46, 14, 42);
      const bgTopL = clamp(cur.c1.l * 0.5, 17, 26);
      const bgMidL = Math.max(12, bgTopL - 4.2);
      const bgBotL = Math.max(9, bgTopL - 9.2);
      np.style.setProperty('--np-bg-top', `${cur.c1.h.toFixed(0)} ${bgS.toFixed(1)}% ${bgTopL.toFixed(1)}%`);
      np.style.setProperty('--np-bg-mid', `${cur.c1.h.toFixed(0)} ${(bgS * 0.94).toFixed(1)}% ${bgMidL.toFixed(1)}%`);
      np.style.setProperty('--np-bg-bot', `${cur.c1.h.toFixed(0)} ${(bgS * 0.84).toFixed(1)}% ${bgBotL.toFixed(1)}%`);
    }
    const amb = document.getElementById('ambient');
    if (amb) {
      amb.style.setProperty('--amb-h', String(Math.round(cur.c1.h)));
      amb.style.setProperty('--amb-h2', String(Math.round(cur.c2.h)));
    }
    // 界面里其它使用封面色的元素（播放条封面光晕、强调色等）跟随当前封面
    // v5.6：全局变量每帧改写会让整棵文档树重新匹配样式（切歌/开播放页时最卡的一环），
    // 过渡动画期间把它们限流到约 12 次/秒；整数色相没变时直接跳过
    const now = performance.now();
    const h1 = String(Math.round(cur.c1.h));
    if (V._rootVars && now - (V._rootT || 0) < 80) return;
    V._rootT = now;
    const root = document.documentElement.style;
    if (V._rootH1 !== h1) {
      V._rootH1 = h1;
      root.setProperty('--cover-h1', h1);
    }
    root.setProperty('--cover-c1', cur.c1.rgb.join(','));
    root.setProperty('--cover-c2', cur.c2.rgb.join(','));
    root.setProperty('--cover-c3', cur.c3.rgb.join(','));
    emitCoverPalette(cur, false);
  }

  function emitCoverPalette(cur, finalFlag) {
    if (!V._coverBased || !cur || !cur.c1) return;
    const now = performance.now();
    if (!finalFlag && now - (V._lastPalEmitAt || 0) < 90) return;
    V._lastPalEmitAt = now;
    try {
      window.dispatchEvent(new CustomEvent('sona:cover-palette', {
        detail: { c1: { ...cur.c1 }, c2: { ...cur.c2 }, c3: { ...cur.c3 }, final: !!finalFlag },
      }));
    } catch { /* ignore */ }
  }

  function reduceMotion() {
    try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
  }

  const COLOR_KEYS = ['c1', 'c2', 'c3'];

  function stopTween() {
    if (V.tween) { clearTimeout(V.tween); try { cancelAnimationFrame(V.tween); } catch { /* ignore */ } }
    V.tween = 0;
    V._rootVars = false;
  }

  /** 应用新配色：沉浸页打开时在 0.9s 内从旧配色平滑过渡；关闭时一次性写入 */
  function applyPalette(pal, immediate, fromCover = true) {
    const target = normalize(pal);
    V.palette = target;
    if (fromCover) V._coverBased = true;
    if (!V.shown || immediate || V.reduced || reduceMotion() || !npOpen()) {
      stopTween();
      V._rootVars = false;
      V.shown = target;
      writeVars(target);
      emitCoverPalette(target, true);
      return;
    }
    const from = V.shown;
    stopTween();
    const start = performance.now();
    const DUR = 900;
    V._rootVars = true;
    V._rootT = 0;
    const step = () => {
      if (document.hidden || (document.documentElement && document.documentElement.classList.contains('win-anim-paused'))) {
        // 后台/窗口暂停时不再逐帧补间（避免恢复后颜色卡在半途），直接落终值
        stopTween();
        V.shown = target;
        writeVars(target);
        emitCoverPalette(target, true);
        return;
      }
      const k = clamp((performance.now() - start) / DUR, 0, 1);
      const e = 1 - Math.pow(1 - k, 3); // easeOutCubic
      if (k >= 1) {
        V._rootVars = false;
        V.shown = target;
        writeVars(target);
        emitCoverPalette(target, true);
        V.tween = 0;
        return;
      }
      const cur = { c1: {}, c2: {}, c3: {} };
      for (const key of COLOR_KEYS) {
        const a = from[key];
        const b = target[key];
        let dh = ((b.h - a.h + 540) % 360) - 180;
        const h = ((a.h + dh * e) % 360 + 360) % 360;
        const s = a.s + (b.s - a.s) * e;
        const l = a.l + (b.l - a.l) * e;
        cur[key] = { h, s, l, rgb: hslToRgb(h, s, l) };
      }
      V.shown = cur;
      writeVars(cur);
      // 约 20fps 推进取色过渡：足够呈现「绿缓缓变蓝」的渐变，同时避免每次重写大量 CSS 变量导致频谱与切歌卡顿
      V.tween = setTimeout(step, 50);
    };
    V.tween = setTimeout(step, 50);
  }

  /** v6.10.18：优先交给主进程 Rust 边车取色（结果带 LRU 缓存），不可用时回退旧 canvas 采样 */
  async function extractFromSidecar(src) {
    try {
      const api = window.sona;
      if (!api || typeof api.coverPalette !== 'function' || !/^https?:\/\//i.test(src)) return null;
      const pal = await api.coverPalette(src);
      if (pal && pal.c1 && pal.c2 && pal.c3) return pal;
    } catch { /* ignore */ }
    return null;
  }

  function extractFromImage(src) {
    return new Promise((resolve) => {
      if (!src || /^data:image\/svg/.test(src)) { resolve(null); return; }
      const img = new Image();
      img.crossOrigin = 'anonymous';
      let done = false;
      const finish = (v) => { if (!done) { done = true; resolve(v); } };
      img.onload = () => {
        try {
          const c = document.createElement('canvas');
          c.width = 48; c.height = 48;
          const g = c.getContext('2d', { willReadFrequently: true });
          g.drawImage(img, 0, 0, 48, 48);
          const px = g.getImageData(0, 0, 48, 48).data;
          finish(samplePixels(px));
        } catch (err) {
          finish(null); // 跨域污染：退回按歌名生成的取色
        }
      };
      img.onerror = () => finish(null);
      setTimeout(() => finish(null), 5000);
      img.src = src;
    });
  }

  /* ---------------------------------------------------------------- 对外 */
  function init() {
    if (V.inited) return;
    V.inited = true;
    V.reduced = reduceMotion();
    V._coverBased = false;
    applyPalette(paletteFromKey('sona'), true, false);
  }

  const Visual = {
    init,
    get energy() { return 0; },
    get palette() { return V.palette; },
    get colors() { return V.shown; },
    /** 从封面地址取色；取不到时按歌名生成一组稳定配色。换封面时颜色平滑过渡 */
    async setCover(src, key) {
      const token = ++V.coverToken;
      if (!src) {
        applyPalette(paletteFromKey(key), false, false);
        return;
      }
      // 不再先切到「按 uid 生成」的占位色再切到封面取色，避免切歌时两次颜色补间造成闪烁与卡顿；
      // 新取色就绪后直接从旧封面颜色平滑过渡到新封面颜色（例如绿 → 蓝）。
      let pal = await extractFromSidecar(src);
      if (token !== V.coverToken) return;
      if (!pal) pal = await extractFromImage(src);
      if (token !== V.coverToken) return;
      if (pal) applyPalette(pal, false, true);
      else applyPalette(paletteFromKey(key), false, false);
    },
    _samplePixels: samplePixels,
    /** 播放状态：只用来控制顶栏小律动与播放页的呼吸，不再驱动任何光效 */
    setPlaying(on) {
      document.getElementById('nowplaying')?.classList.toggle('np-playing', !!on);
    },
    setOpen(on) {
      document.getElementById('nowplaying')?.classList.toggle('np-live', !!on);
    },
    /** 兼容旧调用：打开沉浸页时立即重绘一次当前配色（含 --np-* 变量） */
    pulse() {
      if (V.shown) writeVars(V.shown, true);
    },
    onFrame(fn) { V.onFrame = fn; },
  };

  window.Visual = Visual;
})();