/* v5.73 歌词频谱（内置）：原 fairy-lyrics-spectrum 插件转正
   三种播放页形态（底部沉浸 / 封面内 / 播放条）+ 收起界面安全区形态
   无背景、无边框、无泛光矩形；播放状态由 app.js 同步，配置读取正式设置 */
(function () {
  'use strict';
  if (window.FairySpectrum) return;

  var MAX_BARS = 96;
  var np = null;
  var box = null;
  var canvas = null;
  var ctx = null;
  var probe = null;
  var getState = function () { return { playing: false, settings: {} }; };
  var bound = false;

  var barCount = MAX_BARS;
  var levels = new Float32Array(MAX_BARS);
  var targets = new Float32Array(MAX_BARS);
  var raf = 0;
  var tickTimer = 0;
  var running = false;
  var lastTs = 0;
  var idleStartTs = 0;
  var cssW = 0;
  var cssH = 0;
  var dpr = 1;
  /* v5.81：只在真正需要时（ResizeObserver / 窗口尺寸变化 / 切换落点）才重读布局尺寸，
     不再每帧 getBoundingClientRect + clientWidth 强制同步布局 */
  var needResize = true;
  var palette = { accent: [250, 45, 72], accent2: [255, 95, 115], glass: true };
  var gradFill = null;
  var gradIdle = null;
  var gradLine = null;
  var forcedPlaying = null;
  var curMode = 'bottom';

  function clampNum(v, lo, hi, def) {
    var n = Number(v);
    if (!Number.isFinite(n)) return def;
    return Math.max(lo, Math.min(hi, n));
  }
  function normalizeMode(m) {
    return m === 'cover' || m === 'bar' ? m : 'bottom';
  }
  function cfg() {
    var st = getState() || {};
    var s = st.settings || {};
    return {
      enabled: s.lyricsSpec !== false,
      mode: normalizeMode(s.lyricsSpecMode),
      opacity: clampNum(s.lyricsSpecOpacity, 0.15, 1, 0.92),
      height: clampNum(s.lyricsSpecHeight, 0.5, 1.8, 1),
      focus: s.lyricsSpecFocus !== false,
      style: (s.lyricsSpecStyle || 'bars'),
    };
  }
  function playingNow() {
    if (forcedPlaying !== null) return forcedPlaying;
    var st = getState() || {};
    return !!st.playing;
  }

  function parseRgbText(s) {
    if (!s) return null;
    var m = String(s).trim().match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i);
    if (m) return [Math.round(+m[1]), Math.round(+m[2]), Math.round(+m[3])];
    var trip = String(s).trim().match(/^([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)$/);
    if (trip) return [Math.round(+trip[1]), Math.round(+trip[2]), Math.round(+trip[3])];
    return null;
  }
  function resolveColor(val) {
    var v = String(val == null ? '' : val).trim();
    if (!v) return null;
    var direct = parseRgbText(v);
    if (direct) return direct;
    try {
      if (!probe) return null;
      probe.style.color = '';
      probe.style.color = v;
      if (!probe.style.color) return null;
      return parseRgbText(getComputedStyle(probe).color);
    } catch (err) { return null; }
  }
  function mix(a, b, t) {
    return [
      Math.round(a[0] + (b[0] - a[0]) * t),
      Math.round(a[1] + (b[1] - a[1]) * t),
      Math.round(a[2] + (b[2] - a[2]) * t),
    ];
  }
  function rgba(c, a) {
    return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + a + ')';
  }

  function refreshPalette() {
    if (!np) return;
    var root = document.documentElement;
    var rootCS = getComputedStyle(root);
    var npCS = getComputedStyle(np);
    var kind = root.getAttribute('data-fairy-theme-kind') || '';
    var glass = kind !== 'poweramp';
    // 所有主题的频谱都跟随当前封面取色（此前非玻璃主题固定用主题强调色，切歌时频谱不变）
    var accent = parseRgbText(npCS.getPropertyValue('--np-c1-rgb')) ||
      parseRgbText(rootCS.getPropertyValue('--cover-c1')) ||
      parseRgbText(rootCS.getPropertyValue('--np-c1-rgb')) ||
      resolveColor(rootCS.getPropertyValue('--accent')) || [250, 45, 72];
    var accent2 = parseRgbText(npCS.getPropertyValue('--np-c2-rgb')) || parseRgbText(rootCS.getPropertyValue('--cover-c2')) || resolveColor(rootCS.getPropertyValue('--accent-2')) || mix(accent, [255, 255, 255], 0.5);
    var accent3 = parseRgbText(npCS.getPropertyValue('--np-c3-rgb')) ||
      parseRgbText(rootCS.getPropertyValue('--cover-c3')) ||
      resolveColor(rootCS.getPropertyValue('--accent-3')) ||
      resolveColor(rootCS.getPropertyValue('--accent-2')) || mix(accent, [92, 110, 245], 0.42);
    palette = { accent: accent, accent2: accent2, accent3: accent3, glass: glass };
    gradFill = null;
    gradIdle = null;
    gradLine = null;
  }

  /* 当前封面形状是否允许把频谱叠进封面：唱片型 / 全屏背景型 / 动态 MV 型不可用 */
  function coverAllowed() {
    var shape = document.documentElement.getAttribute('data-cover-shape') || 'square';
    if (shape === 'vinyl' || shape === 'bg' || shape === 'mv') return false;
    if (document.documentElement.getAttribute('data-cover-mode') === 'mv') return false;
    var col = np && np.querySelector('.np-art-col');
    if (col && getComputedStyle(col).display === 'none') return false;
    return true;
  }

  function artColVisible() {
    if (!np) return null;
    var col = np.querySelector('.np-art-col');
    if (!col) return null;
    if (getComputedStyle(col).display === 'none') return null;
    return col;
  }
  function inFocus() {
    return !!(np && np.classList.contains('open') && np.classList.contains('np-focus'));
  }
  function seatFor(mode) {
    if (mode === 'focus') {
      if (np.dataset.focusLayout === 'corner') return np;
      // v6.10.17：收起歌词界面时始终保留频谱。方形/圆形封面放在封面下方；
      // 唱片 / 全屏封面 / MV（封面列可能被隐藏或不适合叠放）改为底部居中安全区，避免频谱消失。
      if (!coverAllowed()) return np;
      return artColVisible() || np;
    }
    if (mode === 'cover') return document.getElementById('npArt') || np;
    if (mode === 'bar') return np.querySelector('.np-progress') || np;
    return np;
  }

  function applyLook(c) {
    if (!box) return;
    box.style.setProperty('--spec-opacity', String(c.opacity));
    box.style.setProperty('--spec-scale', String(c.height));
    box.style.setProperty('--spec-focus-scale', String(Math.min(1.35, c.height)));
  }

  function isBgStyleMode(c) {
    var st = (c || cfg()).style || 'bars';
    return st !== 'bars';
  }

  function syncPlacement(forceResize, c) {
    if (!np || !box) return false;
    c = c || cfg();
    if (!c.enabled) {
      np.removeAttribute('data-spec-focus');
      box.style.display = 'none';
      return true;
    }
    box.style.display = '';
    if (isBgStyleMode(c)) {
      // v6.10.18：背景律动样式也支持收起布局；由「收起布局显示频谱」开关控制，关闭时隐藏并停止绘制
      if (inFocus() && !c.focus) {
        np.removeAttribute('data-spec-focus');
        box.style.display = 'none';
        return true;
      }
      np.removeAttribute('data-spec-focus');
      var bgMode = 'bg-' + (c.style || 'halo');
      var changedBg = box.dataset.mode !== bgMode || box.parentNode !== np || !box.classList.contains('is-bg-spec');
      box.dataset.mode = bgMode;
      box.classList.add('is-bg-spec');
      box.classList.remove('in-cover', 'in-bar');
      if (box.parentNode !== np) np.appendChild(box);
      applyLook(c);
      if (forceResize || changedBg) {
        cssW = 0; cssH = 0; needResize = true;
        resize();
      }
      return changedBg;
    }
    box.classList.remove('is-bg-spec');
    var focus = inFocus();
    if (focus && !c.focus) {
      box.style.display = 'none';
      np.removeAttribute('data-spec-focus');
      return true;
    }
    if (focus) np.setAttribute('data-spec-focus', '1');
    else np.removeAttribute('data-spec-focus');
    var mode = focus ? 'focus' : c.mode;
    if (mode === 'cover' && !coverAllowed()) mode = 'bottom';
    curMode = mode;
    var seat = seatFor(mode);
    var changed = box.dataset.mode !== mode || box.parentNode !== seat;
    if (box.dataset.mode !== mode) box.dataset.mode = mode;
    if (seat && box.parentNode !== seat) seat.appendChild(box);
    applyLook(c);
    if (forceResize || changed) {
      cssW = 0;
      cssH = 0;
      needResize = true;
      resize();
    }
    return changed;
  }

  function resize() {
    if (!box || !canvas || !ctx) return false;
    var r = box.getBoundingClientRect();
    var w = Math.max(1, Math.round(canvas.clientWidth || r.width || 1280));
    var h = Math.max(1, Math.round(canvas.clientHeight || r.height || 140));
    if (r.width < 2 || r.height < 2) return false;
    // v6.10.18：铺满整页的背景律动样式固定在 1x 像素比，减少大半画布像素与 GPU 填充开销；律动柱仍保留 2x 清晰度
    var bgLayer = box.classList.contains('is-bg-spec');
    dpr = Math.min(bgLayer ? 1 : 2, window.devicePixelRatio || 1);
    if (w === cssW && h === cssH && canvas.width === Math.round(w * dpr)) {
      needResize = false;
      return true;
    }
    cssW = w;
    cssH = h;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    gradFill = null;
    gradIdle = null;
    gradLine = null;
    needResize = false;
    return true;
  }

  function ensureGradients() {
    if (gradFill || !ctx) return;
    var hot = mix(palette.accent, [255, 255, 255], 0.22);
    var viewMode = box.dataset.mode || 'bottom';
    var k = viewMode === 'cover' ? 0.82 : viewMode === 'focus' ? 0.9 : 1;
    gradFill = ctx.createLinearGradient(0, 0, 0, cssH);
    if (palette.glass) {
      gradFill.addColorStop(0, rgba(palette.accent2, 0));
      gradFill.addColorStop(0.26, rgba(palette.accent2, 0.34 * k));
      gradFill.addColorStop(0.62, rgba(palette.accent, 0.84 * k));
      gradFill.addColorStop(1, rgba(hot, 0.98 * k));
    } else {
      gradFill.addColorStop(0, rgba(palette.accent2, 0));
      gradFill.addColorStop(0.22, rgba(palette.accent2, 0.48 * k));
      gradFill.addColorStop(0.66, rgba(palette.accent, 0.92 * k));
      gradFill.addColorStop(1, rgba(hot, 1 * k));
    }
    gradIdle = ctx.createLinearGradient(0, 0, 0, cssH);
    gradIdle.addColorStop(0, rgba(palette.accent, 0));
    gradIdle.addColorStop(0.5, rgba(palette.accent, (palette.glass ? 0.28 : 0.38) * k));
    gradIdle.addColorStop(1, rgba(palette.accent2, (palette.glass ? 0.5 : 0.62) * k));
    gradLine = ctx.createLinearGradient(0, 0, cssW, 0);
    gradLine.addColorStop(0, rgba(palette.accent2, 0.12 * k));
    gradLine.addColorStop(0.28, rgba(palette.accent, 0.62 * k));
    gradLine.addColorStop(0.5, rgba(mix(palette.accent2, [255, 255, 255], 0.35), 0.92 * k));
    gradLine.addColorStop(0.72, rgba(palette.accent, 0.62 * k));
    gradLine.addColorStop(1, rgba(palette.accent2, 0.12 * k));
  }

  function isActive() {
    if (!np || !box) return false;
    var c = cfg();
    if (!c.enabled) return false;
    if (!(np.classList.contains('open') && !document.hidden && box.isConnected)) return false;
    if (document.documentElement && document.documentElement.classList.contains('win-anim-paused')) return false;
    var bgLayer = box.classList.contains('is-bg-spec');
    var focusOn = np.classList.contains('np-focus');
    if (focusOn && !c.focus) return false;
    if (bgLayer) return true;
    if (focusOn) return box.dataset.mode === 'focus';
    if (c.mode === 'cover' && !coverAllowed()) return false;
    return true;
  }

  function computeTargets(now, playing) {
    var t = now / 1000;
    var spec = null;
    try {
      var eng = window.SonaEngine || window.Engine;
      spec = (eng && typeof eng.spectrum === 'function') ? eng.spectrum() : null;
    } catch (err) { spec = null; }
    if (playing && spec && spec.length > 8) {
      var maxBin = Math.min(spec.length - 1, 320);
      var peak = 0;
      for (var p = 1; p <= maxBin; p += 4) { if (spec[p] > peak) peak = spec[p]; }
      if (peak > 3) {
        for (var i = 0; i < barCount; i++) {
          var d = barCount > 1 ? Math.abs(i - (barCount - 1) / 2) / ((barCount - 1) / 2) : 0;
          var bin = 1 + Math.floor(Math.pow(d, 1.5) * (maxBin - 1));
          var v = (spec[bin] * 1.0 + (spec[bin + 1] || 0) * 0.5 + (spec[bin - 1] || 0) * 0.5) / 2;
          var raw = Math.max(0, v / 255 - 0.11) / 0.89;
          targets[i] = Math.min(1, Math.pow(raw, 1.5) * (1.06 - d * 0.3) * 1.2);
        }
        return;
      }
    }
    if (playing) {
      /* 独占输出 / DSD / 一起听接收等拿不到音频图时，用对称的柔和律动模拟频谱 */
      var beat = 0.5 + 0.5 * Math.sin(t * 4.4);
      var beat2 = 0.5 + 0.5 * Math.sin(t * 2.1 + 1.3);
      var bass = Math.pow(beat, 2.5) * (0.58 + 0.26 * beat2);
      for (var j = 0; j < barCount; j++) {
        var dj = barCount > 1 ? Math.abs(j - (barCount - 1) / 2) / ((barCount - 1) / 2) : 0;
        var center = Math.exp(-Math.pow(dj / 0.52, 2));
        var w1 = 0.5 + 0.5 * Math.sin(t * (2.25 + dj * 2.0) + dj * 5.4);
        var w2 = 0.5 + 0.5 * Math.sin(t * (3.7 + dj * 2.4) - dj * 4.1 + 1.1);
        var val = 0.07 + bass * center * 0.7 + w1 * 0.19 * (1 - dj * 0.34) + w2 * 0.1 * (1 - dj * 0.2);
        targets[j] = Math.max(0.05, Math.min(0.96, val));
      }
      return;
    }
    for (var k = 0; k < barCount; k++) {
      var dk = barCount > 1 ? Math.abs(k - (barCount - 1) / 2) / ((barCount - 1) / 2) : 0;
      var g = 0.5 + 0.5 * Math.sin(t * 1.25 + dk * 4.2);
      targets[k] = (0.032 + g * 0.03) * (0.55 + 0.45 * (1 - dk * 0.7));
    }
  }

  /* ---------- 6.10.0 新频谱动画样式 ---------- */
  var orbitPts = null;
  var tunnelStars = null;
  var haloWave = 0;
  var haloLastBeat = 0;
  function ensureParticles() {
    if (!orbitPts) {
      orbitPts = [];
      for (var i = 0; i < 44; i++) {
        orbitPts.push({ a: (i / 44) * Math.PI * 2, r: 0.35 + ((i * 37) % 100) / 160, vr: 0, sp: 0.25 + ((i * 53) % 90) / 130, sz: 1.4 + ((i * 19) % 20) / 10 });
      }
    }
    if (!tunnelStars) {
      tunnelStars = new Float32Array(96 * 3);
      for (var j = 0; j < 96; j++) {
        tunnelStars[j * 3] = (Math.sin(j * 12.9898) * 43758.5453) % 1;
        if (Math.abs(tunnelStars[j * 3]) < 0.08) tunnelStars[j * 3] = 0.32;
        tunnelStars[j * 3 + 1] = ((j * 0.61803398875) % 1) * 2 - 1;
        tunnelStars[j * 3] = (((j * 0.381966) % 1) * 2 - 1);
        tunnelStars[j * 3 + 2] = 0.05 + ((j * 0.137) % 1) * 0.95;
      }
    }
  }

  /* ---------------- 背景律动视觉（位于歌词文字之下、封面色纱之上） ---------------- */
  var bgKindPrev = '';
  var bgOrbitP = null;
  var bgRipples = [];
  var bgStars = null;
  var bgLastBass = 0;
  var bgLastRipple = 0;

  function bgBand(a, b) {
    var sum = 0, n = 0;
    for (var i = Math.max(0, a | 0); i < Math.min(barCount, b | 0); i++) { sum += levels[i] || 0; n++; }
    return n ? sum / n : 0;
  }

  function bgPalette() {
    var light = !!(np && np.classList.contains('np-tone-light'));
    var a1 = light ? mix(palette.accent, [26, 36, 88], 0.18) : mix(palette.accent, [255, 255, 255], 0.12);
    var a2 = light ? mix(palette.accent3 || palette.accent, [26, 36, 88], 0.16) : (palette.accent3 || palette.accent2 || palette.accent);
    var k = light ? 1.15 : 1;
    return { c1: a1, c2: a2, light: light, k: k };
  }

  /* 光圈波纹：多层实时频谱极坐标环 + 鼓点能量触发扩散涟漪 */
  function drawHalo(t, w, h, playing, frame, dtSec, B) {
    var cx = w * 0.5, cy = h * 0.52;
    var unit = Math.min(w, h);
    var bass = bgBand(0, 8), mid = bgBand(8, 26), hi = bgBand(26, 56);
    var pal = bgPalette();
    var maxR = unit * 0.95;

    // Beat / transient detection -> push a new ripple ring
    if (playing && bass > Math.max(0.16, bgLastBass * 1.16) && t - bgLastRipple > 0.42) {
      bgLastRipple = t;
      bgRipples.push({ r: unit * (0.16 + bass * 0.05), born: t });
      if (bgRipples.length > 9) bgRipples.shift();
    }
    bgLastBass += (bass - bgLastBass) * Math.min(1, 0.25 * frame);

    // Expanding ripple rings (pure arcs, zero gradients per ring)
    var alive = [];
    for (var r = 0; r < bgRipples.length; r++) {
      var rp = bgRipples[r];
      rp.r += (unit * 0.13 + bass * unit * 0.08) * dtSec;
      var prog = rp.r / maxR;
      if (prog < 1) {
        alive.push(rp);
        var a = (1 - prog) * (0.24 + bass * 0.22) * pal.k;
        ctx.strokeStyle = rgba(pal.c1, a);
        ctx.lineWidth = 0.8 + (1 - prog) * 2.2;
        ctx.beginPath();
        ctx.arc(cx, cy, rp.r, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    bgRipples = alive;

    // 3 audio-reactive polar spectrum halos
    var rings = [
      { base: 0.19 + bass * 0.045, amp: 0.085, alpha: 0.30, col: pal.c1, lw: 2.0, off: 0 },
      { base: 0.29 + mid * 0.055, amp: 0.07, alpha: 0.23, col: pal.c2, lw: 1.6, off: 18 },
      { base: 0.40 + hi * 0.06, amp: 0.06, alpha: 0.16, col: pal.c1, lw: 1.3, off: 36 },
    ];
    for (var k = 0; k < rings.length; k++) {
      var rg = rings[k];
      var N = 144;
      var pts = [];
      for (var i = 0; i < N; i++) {
        var idx = (i + rg.off) % barCount;
        var mirrorIdx = Math.abs((idx - barCount / 2)) % barCount | 0;
        var lv = levels[mirrorIdx] || 0;
        var ang = (i / N) * Math.PI * 2 + (k % 2 === 0 ? t * 0.06 : -t * 0.045);
        var rad = unit * rg.base + lv * unit * rg.amp + Math.sin(ang * 6 + t * 1.4 + k) * unit * 0.004;
        pts.push([cx + Math.cos(ang) * rad, cy + Math.sin(ang) * rad]);
      }
      ctx.strokeStyle = rgba(rg.col, rg.alpha * pal.k);
      ctx.lineWidth = rg.lw;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      for (var j = 0; j <= N; j++) {
        var p0 = pts[j % N];
        var prev = pts[(j + N - 1) % N];
        var mx = (prev[0] + p0[0]) * 0.5, my = (prev[1] + p0[1]) * 0.5;
        if (j === 0) ctx.moveTo(mx, my);
        else {
          var pPrev = pts[(j + N - 1) % N];
          ctx.quadraticCurveTo(pPrev[0], pPrev[1], mx, my);
        }
      }
      ctx.stroke();
    }
  }

  /* 粒子环绕碰撞：椭圆轨道环绕 + 邻近弹性碰撞闪光 + 星座连线 */
  function drawOrbit(t, w, h, playing, frame, dtSec, B) {
    var cx = w * 0.5, cy = h * 0.52;
    var unit = Math.min(w, h);
    var pal = bgPalette();
    var bass = bgBand(0, 8), mid = bgBand(10, 30);
    var N = 60;
    if (!bgOrbitP) {
      bgOrbitP = [];
      for (var i = 0; i < N; i++) {
        bgOrbitP.push({
          ang: (i / N) * Math.PI * 2 + (i % 7) * 0.23,
          rad: 0.14 + ((i * 37) % 100) / 100 * 0.36,
          spd: (0.18 + ((i * 53) % 100) / 100 * 0.38) * (i % 5 === 0 ? -1 : 1),
          kick: 0, kickV: 0, flash: 0,
          x: 0, y: 0, size: 1.8 + (i % 5) * 0.45,
        });
      }
    }
    var energySpd = 1 + mid * 2.2 + bass * 0.8;
    var pulseR = 1 + bass * 0.16;
    for (var p = 0; p < bgOrbitP.length; p++) {
      var pt = bgOrbitP[p];
      pt.ang += pt.spd * energySpd * dtSec;
      // radial spring dynamics from collisions
      pt.kickV += (-pt.kick * 14 - pt.kickV * 4.5) * dtSec;
      pt.kick += pt.kickV * dtSec;
      var rr = (pt.rad * pulseR + pt.kick * 0.03) * unit;
      pt.x = cx + Math.cos(pt.ang) * rr * 1.5; // wider ellipse around lyric column
      pt.y = cy + Math.sin(pt.ang) * rr * 0.92;
      pt.flash *= Math.pow(0.9, frame);
    }
    // Pairwise soft collisions (N=60 -> 1770 checks, negligible)
    for (var a = 0; a < bgOrbitP.length; a++) {
      for (var b = a + 1; b < bgOrbitP.length; b++) {
        var pa = bgOrbitP[a], pb = bgOrbitP[b];
        var dx = pb.x - pa.x, dy = pb.y - pa.y;
        var minD = 26 + (pa.size + pb.size) * 1.5;
        if (dx * dx + dy * dy < minD * minD) {
          pa.kickV -= 2.4; pb.kickV += 2.4;
          pa.ang -= 0.012 * pa.spd; pb.ang += 0.012 * pb.spd;
          pa.flash = Math.min(1, pa.flash + 0.55);
          pb.flash = Math.min(1, pb.flash + 0.55);
        }
      }
    }
    // Constellation links batched into one stroke
    var linkDist = Math.max(90, unit * 0.13);
    ctx.strokeStyle = rgba(pal.c2, 0.11 * pal.k);
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (var m = 0; m < bgOrbitP.length; m++) {
      for (var n = m + 1; n < bgOrbitP.length; n++) {
        var pm = bgOrbitP[m], pn = bgOrbitP[n];
        var ddx = pm.x - pn.x, ddy = pm.y - pn.y;
        if (ddx * ddx + ddy * ddy < linkDist * linkDist) {
          ctx.moveTo(pm.x, pm.y);
          ctx.lineTo(pn.x, pn.y);
        }
      }
    }
    ctx.stroke();

    // Particles: soft outer halo circle + bright core (no per-particle gradients)
    for (var q = 0; q < bgOrbitP.length; q++) {
      var pq = bgOrbitP[q];
      var rr2 = pq.size + pq.flash * 1.5;
      ctx.fillStyle = rgba(pal.c1, (0.06 + pq.flash * 0.08) * pal.k);
      ctx.beginPath();
      ctx.arc(pq.x, pq.y, rr2 * 2.1, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = rgba(q % 3 === 0 ? pal.c2 : pal.c1, (0.55 + pq.flash * 0.35) * pal.k);
      ctx.beginPath();
      ctx.arc(pq.x, pq.y, rr2, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  /* 丝线飘荡：22 缕纤细丝线横贯背景交错起伏，微相位差编织感 + FFT 呼吸驱动，无宽带填充 */
  function drawAurora(t, w, h, playing, frame, dtSec, B) {
    var pal = bgPalette();
    var bass = bgBand(0, 8), lowMid = bgBand(8, 20), mid = bgBand(20, 44), hi = bgBand(44, 72);
    var N = 22;
    var SAMPLES = 72;
    // 横向两端淡出、中段柔亮的共享描边渐变（每帧创建一次供全部丝线复用）
    var grad = ctx.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0, rgba(pal.c1, 0));
    grad.addColorStop(0.12, rgba(pal.c1, 0.42 * pal.k));
    grad.addColorStop(0.5, rgba(mix(pal.c1, pal.c2, 0.35), 0.62 * pal.k));
    grad.addColorStop(0.88, rgba(pal.c2, 0.42 * pal.k));
    grad.addColorStop(1, rgba(pal.c2, 0));
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = grad;
    for (var k = 0; k < N; k++) {
      var fk = k / (N - 1); // 0..1 丝束纵向分布
      var spread = (fk - 0.5); // -0.5..0.5
      var baseY = h * (0.52 + spread * 0.44) + Math.sin(t * 0.19 + k * 0.37) * h * 0.025;
      var ph1 = k * 0.31;      // 相邻丝线小相位差 -> 丝线编织交叉而非平行带
      var ph2 = k * 0.19;
      var ampA = h * (0.018 + bass * 0.055 + lowMid * 0.035) * (0.65 + 0.35 * Math.sin(fk * 3.14));
      var ampB = h * (0.01 + mid * 0.03) * (0.6 + 0.4 * Math.cos(fk * 6.0 + t * 0.2));
      var spA = 0.55 + (k % 5) * 0.045;
      var spB = 0.92 - (k % 4) * 0.05;
      ctx.globalAlpha = 0.36 + 0.52 * (0.5 + 0.5 * Math.sin(k * 1.7 + t * 0.6));
      ctx.lineWidth = k % 5 === 0 ? 1.35 : (k % 2 === 0 ? 0.95 : 0.65);
      ctx.beginPath();
      for (var i = 0; i <= SAMPLES; i++) {
        var u = i / SAMPLES;
        var x = u * w;
        var binLv = levels[Math.min(barCount - 1, Math.floor(u * barCount * 0.8))] || 0;
        var y = baseY
          + Math.sin(u * 3.6 + t * spA + ph1) * ampA
          + Math.sin(u * 8.4 - t * spB + ph2) * ampB
          + Math.cos(u * 14.2 + t * 0.72 + k * 0.4) * (h * 0.004 + hi * h * 0.012)
          + (binLv - 0.2) * h * 0.042 * Math.sin(fk * Math.PI);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
    // 丝线游走的高光小亮点（丝线反光，数量克制不增负担）
    ctx.globalAlpha = 1;
    for (var g = 0; g < 12; g++) {
      var gk = (g * 5 + 1) % N;
      var gu = ((t * (0.035 + (g % 4) * 0.008) + g * 0.091) % 1);
      var gfk = gk / (N - 1) - 0.5;
      var gY = h * (0.52 + gfk * 0.44) + Math.sin(t * 0.19 + gk * 0.37) * h * 0.025
        + Math.sin(gu * 3.6 + t * (0.55 + (gk % 5) * 0.045) + gk * 0.31) * h * (0.018 + bass * 0.055 + lowMid * 0.035) * 0.8
        + Math.sin(gu * 8.4 - t * (0.92 - (gk % 4) * 0.05) + gk * 0.19) * h * 0.01;
      var gx = gu * w;
      ctx.fillStyle = rgba(mix(pal.c2, pal.light ? [30, 40, 80] : [255, 255, 255], 0.65), 0.28 * pal.k);
      ctx.beginPath();
      ctx.arc(gx, gY, 1.5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  /* 星尘隧道：透视几何环自灭点推进 + 110 颗透视拖尾星点随低频加速 */
  function drawTunnel(t, w, h, playing, frame, dtSec, B) {
    var pal = bgPalette();
    var bass = bgBand(0, 8), hi = bgBand(30, 70);
    var cx = w * 0.5 + Math.sin(t * 0.35) * 10;
    var cy = h * 0.52 + Math.cos(t * 0.27) * 6;
    var unit = Math.min(w, h);
    var rot = t * 0.14;

    if (!bgStars) {
      bgStars = [];
      for (var i = 0; i < 110; i++) {
        bgStars.push({
          ang: ((i * 73) % 360) * Math.PI / 180,
          rBase: 0.08 + ((i * 41) % 100) / 100 * 0.62,
          z: 0.06 + ((i * 29) % 100) / 100 * 0.94,
          spd: 0.22 + ((i * 17) % 100) / 100 * 0.32,
        });
      }
    }

    // Perspective tunnel rings (6-sided rounded feel via polygon)
    var SIDES = 6;
    for (var r = 0; r < 9; r++) {
      var z = ((r / 9) + (t * (0.085 + bass * 0.09)) % (1 / 9) * 9 * 0 + ((t * (0.085 + bass * 0.09)) % (1 / 9)) + (r / 9)) % 1;
      z = Math.max(0.04, z);
      var scale = 1 / (z * 4.6 + 0.18);
      var rad = unit * 0.24 * scale;
      var alpha = Math.min(0.24, (1 - z) * 0.26 + z * 0.04) * pal.k;
      ctx.strokeStyle = rgba(r % 2 === 0 ? pal.c1 : pal.c2, alpha);
      ctx.lineWidth = Math.min(3, 0.8 + scale * 0.18);
      ctx.beginPath();
      for (var s = 0; s <= SIDES; s++) {
        var ang = (s / SIDES) * Math.PI * 2 + rot * (r % 2 ? 1 : -1);
        var px = cx + Math.cos(ang) * rad * 1.38;
        var py = cy + Math.sin(ang) * rad * 0.96;
        if (s === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
      ctx.stroke();
    }

    // Star dust streaks moving outward from vanishing point
    var zSpeed = (0.22 + bass * 0.55) * dtSec;
    ctx.lineCap = 'round';
    for (var k = 0; k < bgStars.length; k++) {
      var st = bgStars[k];
      st.z -= st.spd * zSpeed;
      if (st.z <= 0.04) { st.z = 0.98; st.ang += 0.37; }
      var zPrev = Math.min(1.1, st.z + st.spd * 0.045 * (1 + bass * 2.5));
      var proj = unit * 0.42 / (st.z * 2.4 + 0.1);
      var projPrev = unit * 0.42 / (zPrev * 2.4 + 0.1);
      var aAng = st.ang + rot * 0.6;
      var x1 = cx + Math.cos(aAng) * st.rBase * proj * 1.3;
      var y1 = cy + Math.sin(aAng) * st.rBase * proj * 0.92;
      var x0 = cx + Math.cos(aAng) * st.rBase * projPrev * 1.3;
      var y0 = cy + Math.sin(aAng) * st.rBase * projPrev * 0.92;
      var alpha = Math.min(0.55, (1 - st.z) * 0.52 + hi * 0.1) * pal.k;
      ctx.strokeStyle = rgba(k % 3 === 0 ? pal.c2 : pal.c1, alpha);
      ctx.lineWidth = Math.min(2.8, 0.6 + (1 - st.z) * 1.8);
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    }
  }

  function drawAltStyle(kind, t, w, h, playing, dtMs) {
    var frame = Math.max(0.5, Math.min(2.5, (dtMs || 33) / 16.67));
    for (var i = 0; i < barCount; i++) {
      var tar = targets[i];
      levels[i] += (tar - levels[i]) * (tar > levels[i] ? 0.34 : 0.12) * Math.min(1.6, frame * 0.5);
    }
    if (bgKindPrev !== kind) {
      bgKindPrev = kind;
      bgRipples = [];
    }
    var dtSec = Math.min(0.12, Math.max(0.008, (dtMs || 33) / 1000));
    ctx.globalAlpha = playing ? 1 : 0.82;
    if (kind === 'halo') drawHalo(t, w, h, playing, frame, dtSec);
    else if (kind === 'orbit') drawOrbit(t, w, h, playing, frame, dtSec);
    else if (kind === 'aurora') drawAurora(t, w, h, playing, frame, dtSec);
    else if (kind === 'tunnel') drawTunnel(t, w, h, playing, frame, dtSec);
    ctx.globalAlpha = 1;
  }

  function draw(now, playing, dt) {
    if (needResize || !cssW || !cssH) { if (!resize()) return; }
    var viewMode = box.dataset.mode || 'bottom';
    var focusWide = viewMode === 'focus' && cssW >= 700;
    var cap = viewMode === 'cover' ? 56 : viewMode === 'focus' ? (focusWide ? MAX_BARS : 48) : MAX_BARS;
    var minBars = viewMode === 'focus' ? (focusWide ? 64 : 16) : 24;
    var fitBars = Math.floor(cssW / (viewMode === 'focus' ? (focusWide ? 7.8 : 4.4) : 3.4));
    barCount = Math.max(minBars, Math.min(cap, fitBars));
    computeTargets(now, playing);
    if ((cfg().style || 'bars') === 'bars') ensureGradients();
    var w = cssW, h = cssH;
    ctx.clearRect(0, 0, w, h);
    var gap = barCount > 72
      ? (w > 920 ? 2.6 : 2)
      : viewMode === 'focus'
        ? Math.max(1.4, Math.min(2.4, (w / barCount) * 0.32))
        : 1.7;
    var bw = Math.max(1.2, (w - gap * (barCount - 1)) / barCount);
    var radius = Math.min(bw * 0.46, 3.4);
    var maxH = h * (viewMode === 'cover' ? 0.78 : viewMode === 'bar' ? 0.92 : 0.88);
    var minH = 1.6;
    var rise = playing ? 0.4 : 0.13;
    var fall = playing ? 0.14 : 0.09;
    // v5.91：帧间隔归一化 —— 播放帧率上限降到约 33fps 后，柱体上升 / 回落速度与 60fps 时保持一致
    var frame = Math.max(0.5, Math.min(2.5, (dt || 16.67) / 16.67));
    var riseK = 1 - Math.pow(1 - rise, frame);
    var fallK = 1 - Math.pow(1 - fall, frame);
    var grad = playing ? gradFill : gradIdle;
    var specStyle = cfg().style || 'bars';
    if (specStyle !== 'bars') {
      drawAltStyle(specStyle, now / 1000, w, h, playing, dt);
      return;
    }

    ctx.globalAlpha = playing ? 1 : 0.78;
    if (!playing) {
      for (var q = 0; q < barCount; q++) levels[q] += (targets[q] - levels[q]) * (1 - Math.pow(1 - 0.12, frame));
      ctx.beginPath();
      for (var s = 0; s < barCount; s++) {
        var sx = s * (bw + gap) + bw / 2;
        var sy = h - 3 - levels[s] * h * 0.34;
        if (s === 0) ctx.moveTo(sx, sy); else ctx.lineTo(sx, sy);
      }
      ctx.strokeStyle = gradIdle;
      ctx.lineWidth = Math.max(1.4, Math.min(2.6, bw * 0.36));
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.stroke();
      ctx.globalAlpha = 1;
      return;
    }
    ctx.fillStyle = grad;
    ctx.beginPath();
    for (var i = 0; i < barCount; i++) {
      var cur = levels[i];
      var tar = targets[i];
      cur += (tar - cur) * (tar > cur ? riseK : fallK);
      levels[i] = cur;
      var bh = minH + cur * (maxH - minH);
      var x = i * (bw + gap);
      var y = h - bh;
      if (ctx.roundRect) ctx.roundRect(x, y, bw, bh, [radius, radius, 0, 0]);
      else ctx.rect(x, y, bw, bh);
    }
    ctx.fill();
    ctx.globalAlpha = 1;

    if (gradLine) {
      var lineH = viewMode === 'focus' ? 1 : 1.5;
      ctx.fillStyle = gradLine;
      ctx.globalAlpha = playing ? (viewMode === 'focus' ? 0.55 : 0.9) : 0.5;
      ctx.fillRect(0, h - lineH, w, lineH);
      ctx.globalAlpha = 1;
    }
  }

  function frameGap(playing) {
    var eco = document.documentElement && document.documentElement.classList.contains('perf-eco');
    if (eco) return 56;
    if (box && box.classList.contains('is-bg-spec')) return 40;
    return playing ? 28 : 46;
  }
  function scheduleLoop(delay) {
    if (!running || tickTimer) return;
    tickTimer = setTimeout(function () {
      tickTimer = 0;
      if (!running) return;
      if (!isActive()) { running = false; return; }
      // 每个目标帧只在定时器到点后借一次 rAF 对齐显示刷新；
      // 不再像旧版那样在 240Hz 屏幕上每个 vsync 空转 rAF 再跳帧。
      raf = requestAnimationFrame(loop);
    }, delay);
  }
  function loop(ts) {
    raf = 0;
    if (!running) return;
    if (!isActive()) { running = false; return; }
    var playing = playingNow();
    // v6.10.20：按目标帧间隔（播放 28-40ms / 暂停 46ms / eco 56ms）由定时器排程，
    // 暂停落位 1.5s 后彻底停止；失焦/隐藏/尺寸变化由 syncRun/ResizeObserver 控制启停。
    var gap = frameGap(playing);
    var dt = lastTs ? Math.min(80, Math.max(0, ts - lastTs)) : 16.67;
    lastTs = ts;
    draw(ts, playing, dt);
    if (playing) {
      idleStartTs = 0;
      scheduleLoop(gap);
    } else {
      if (!idleStartTs) idleStartTs = ts;
      if (ts - idleStartTs >= 1500) { running = false; idleStartTs = 0; return; }
      scheduleLoop(gap);
    }
  }
  function startLoop() {
    if (running || !isActive()) return;
    running = true;
    lastTs = 0;
    idleStartTs = 0;
    scheduleLoop(0);
  }
  function kickLoop() {
    if (!running) { startLoop(); return; }
    if (tickTimer) { clearTimeout(tickTimer); tickTimer = 0; }
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    scheduleLoop(0);
  }
  function stopLoop() {
    running = false;
    if (tickTimer) { clearTimeout(tickTimer); tickTimer = 0; }
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    levels.fill(0);
  }
  function syncRun() {
    if (isActive()) startLoop();
    else {
      stopLoop();
      try { if (ctx) ctx.clearRect(0, 0, cssW, cssH); } catch (err) { /* ignore */ }
    }
  }

  function onThemeMutation() {
    refreshPalette();
    syncPlacement(false);
    syncRun();
  }

  var npObs, npStyleObs, themeObs, ro;
  function bindRefs() {
    if (bound) return;
    bound = true;
    var offState = function () {};
    npObs = new MutationObserver(function () {
      syncPlacement(false);
      syncRun();
    });
    npObs.observe(np, { attributes: true, attributeFilter: ['class', 'data-focus-layout'] });
    npStyleObs = new MutationObserver(function () { refreshPalette(); });
    npStyleObs.observe(np, { attributes: true, attributeFilter: ['style'] });
    themeObs = new MutationObserver(onThemeMutation);
    themeObs.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-fairy-theme', 'data-fairy-theme-kind', 'data-fairy-theme-tone', 'data-cover-shape', 'style'],
    });
    if (window.ResizeObserver) {
      ro = new ResizeObserver(function () { needResize = true; resize(); if (isActive()) kickLoop(); else syncRun(); });
      ro.observe(box);
      var artCol = document.querySelector('#nowplaying .np-art-col');
      if (artCol) ro.observe(artCol);
    }
    window.addEventListener('resize', onWinResize);
    document.addEventListener('visibilitychange', onVis);
    document.addEventListener('win:throttle', () => { syncRun(); });
    return offState;
  }
  function onWinResize() { needResize = true; syncPlacement(false); resize(); if (isActive()) kickLoop(); else syncRun(); }
  function onVis() {
    // 动态 MV 封面与频谱都依赖页面可见状态
    try { window.dispatchEvent(new CustomEvent('fairy-visibility', { detail: { hidden: document.hidden } })); } catch (err) { /* ignore */ }
    syncRun();
  }

  function init(getter) {
    if (typeof getter === 'function') getState = getter;
    if (window.FairySpectrumBooted) {
      window.FairySpectrum.refresh();
      return;
    }
    np = document.getElementById('nowplaying');
    if (!np) return;
    window.FairySpectrumBooted = true;
    box = document.createElement('div');
    box.className = 'np-spec';
    box.setAttribute('aria-hidden', 'true');
    canvas = document.createElement('canvas');
    canvas.className = 'np-spec-canvas';
    box.appendChild(canvas);
    np.appendChild(box);
    ctx = canvas.getContext('2d');
    probe = document.createElement('i');
    probe.style.cssText = 'position:absolute;left:-9999px;top:-9999px;width:0;height:0;visibility:hidden;pointer-events:none';
    (document.body || document.documentElement).appendChild(probe);
    bindRefs();
    refreshPalette();
    syncPlacement(true);
    resize();
    syncRun();
    try {
      window.dispatchEvent(new CustomEvent('fairy-spectrum-ready', { detail: { isCoverAllowed: coverAllowed } }));
    } catch (err) { /* ignore */ }
  }

  window.FairySpectrum = {
    init: init,
    refresh: function () {
      forcedPlaying = null;
      if (!window.FairySpectrumBooted) { init(getState); return; }
      refreshPalette();
      syncPlacement(true);
      syncRun();
    },
    setPlaying: function (v) {
      forcedPlaying = typeof v === 'boolean' ? v : null;
      // 播放状态变化后立即唤醒/收起循环；绘制循环自身读取最新播放状态
      if (isActive()) startLoop();
      else syncRun();
    },
    refreshPalette: refreshPalette,
    isCoverAllowed: function () { return !!np && coverAllowed(); },
    getMode: function () { return curMode; },
  };
})();