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
    var kind = root.getAttribute('data-fairy-theme-kind') || '';
    var accent = null;
    var accent2 = null;
    var glass = kind !== 'poweramp';
    if (kind === 'poweramp') {
      accent = resolveColor(rootCS.getPropertyValue('--pa-accent')) || [250, 45, 72];
      accent2 = resolveColor(rootCS.getPropertyValue('--pa-accent2')) || mix(accent, [255, 255, 255], 0.28);
    } else if (kind && kind !== 'glass') {
      /* 自制主题：优先使用主题强调色；没有覆盖时回落到封面主色 */
      accent = resolveColor(rootCS.getPropertyValue('--accent')) || [250, 45, 72];
      accent2 = resolveColor(rootCS.getPropertyValue('--accent-2')) || mix(accent, [255, 255, 255], 0.34);
    } else {
      var npCS = getComputedStyle(np);
      accent = parseRgbText(npCS.getPropertyValue('--np-c1-rgb')) ||
        parseRgbText(rootCS.getPropertyValue('--np-c1-rgb')) ||
        resolveColor(rootCS.getPropertyValue('--accent')) || [250, 45, 72];
      accent2 = mix(accent, [255, 255, 255], 0.5);
    }
    palette = { accent: accent, accent2: accent2, glass: glass };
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

  function syncPlacement(forceResize, c) {
    if (!np || !box) return false;
    c = c || cfg();
    if (!c.enabled) {
      np.removeAttribute('data-spec-focus');
      box.style.display = 'none';
      return true;
    }
    box.style.display = '';
    var focus = inFocus() && c.focus;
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
    dpr = Math.min(2, window.devicePixelRatio || 1);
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
    if (np.classList.contains('np-focus')) return !!(c.focus && box.dataset.mode === 'focus');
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

  function drawHalo(t, w, h, playing, frame) {
    ensureParticles();
    var cx = w * 0.5, cy = h * 0.5;
    var rx0 = w * 0.17, ry0 = Math.max(8, h * 0.2);
    var rxAmp = w * 0.26, ryAmp = Math.max(10, h * 0.46);
    var bass = 0;
    for (var b = 0; b < 8 && b < levels.length; b++) bass += levels[b];
    bass /= Math.min(8, levels.length);
    haloWave += frame * 0.016 * (0.35 + bass * 1.8);
    // 扩散波纹光圈
    for (var ring = 0; ring < 5; ring++) {
      var phase = (haloWave * 0.22 + ring / 5) % 1;
      var rxx = rx0 + phase * (rxAmp * 1.15);
      var ryy = ry0 + phase * (ryAmp * 1.05);
      ctx.beginPath();
      ctx.ellipse(cx, cy, Math.max(4, rxx), Math.max(3, ryy), 0, 0, Math.PI * 2);
      ctx.strokeStyle = rgba(mix(palette.accent2, palette.accent, phase), (1 - phase) * (playing ? 0.52 : 0.22));
      ctx.lineWidth = 1.2 + (1 - phase) * 2.2;
      ctx.stroke();
    }
    // 沿椭圆环绕排布的频谱光环
    var N = 72;
    ctx.lineCap = 'round';
    for (var i = 0; i < N; i++) {
      var u = i / N;
      var idx = Math.floor(Math.abs(((u * 2) % 2) - 1) * (barCount - 1));
      var v = levels[idx] || 0;
      var ang = u * Math.PI * 2 - Math.PI * 0.5 + t * 0.08;
      var cosA = Math.cos(ang), sinA = Math.sin(ang);
      var baseX = cx + cosA * (rx0 + bass * rxAmp * 0.22), baseY = cy + sinA * (ry0 + bass * ryAmp * 0.22);
      var len = (2.5 + v * ryAmp * 0.85);
      ctx.beginPath();
      ctx.moveTo(baseX, baseY);
      ctx.lineTo(baseX + cosA * len, baseY + sinA * len);
      ctx.strokeStyle = rgba(i % 2 ? palette.accent : palette.accent2, playing ? (0.35 + v * 0.6) : 0.3);
      ctx.lineWidth = 2.1;
      ctx.stroke();
    }
    // 中心呼吸光晕
    var gradCore = ctx.createRadialGradient(cx, cy, 2, cx, cy, Math.max(rx0 * 0.75, ry0 * 1.6));
    gradCore.addColorStop(0, rgba(palette.accent, playing ? 0.18 + bass * 0.24 : 0.08));
    gradCore.addColorStop(1, rgba(palette.accent, 0));
    ctx.fillStyle = gradCore;
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx0 * 1.1, ry0 * 1.4, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  function drawOrbit(t, w, h, playing, frame, dtMs) {
    ensureParticles();
    var cx = w * 0.5, cy = h * 0.5;
    var bass = 0;
    for (var b = 0; b < 6 && b < levels.length; b++) bass += levels[b];
    bass /= Math.min(6, levels.length);
    var dtS = Math.min(0.08, (dtMs || 30) / 1000);
    var innerR = Math.min(w, h) * 0.22, outerR = Math.min(w, h) * 0.47;
    var pos = [];
    for (var i = 0; i < orbitPts.length; i++) {
      var p = orbitPts[i];
      var lv = levels[(i * 3) % barCount] || 0;
      p.a += dtS * p.sp * (playing ? (1.1 + bass * 4.2) : 0.45);
      var targetR = 0.3 + lv * 0.68;
      p.r += (targetR - p.r) * (playing ? 0.18 : 0.06);
      // 外壳弹性碰撞：超出外圈速度反弹并加冲量
      if (p.r > 1.02) { p.r = 1.02; p.sp = Math.min(1.8, p.sp + 0.08); lv = Math.min(1, lv + 0.2); }
      if (p.r < 0.22) { p.r = 0.22; p.sp = Math.max(0.3, p.sp - 0.05); }
      var rr = innerR + (outerR - innerR) * p.r;
      pos.push([cx + Math.cos(p.a) * rr * 1.9, cy + Math.sin(p.a) * rr, lv, i]);
    }
    // 邻近粒子碰撞连线（O(4n) 局部近邻，开销极小）
    ctx.lineWidth = 1;
    for (var k = 0; k < pos.length; k++) {
      for (var d = 1; d <= 3; d++) {
        var q = pos[(k + d) % pos.length];
        var a1 = pos[k];
        var dx = q[0] - a1[0], dy = q[1] - a1[1];
        var dist2 = dx * dx + dy * dy;
        var maxD = Math.min(90, w * 0.08 + 30);
        if (dist2 < maxD * maxD) {
          var al = (1 - Math.sqrt(dist2) / maxD) * (0.16 + Math.min(a1[2], q[2]) * 0.4);
          ctx.strokeStyle = rgba(palette.accent2, al);
          ctx.beginPath();
          ctx.moveTo(a1[0], a1[1]);
          ctx.lineTo(q[0], q[1]);
          ctx.stroke();
        }
      }
    }
    for (var j = 0; j < pos.length; j++) {
      var pt = pos[j];
      var r = pt[2] * 2.8 + 1.6;
      ctx.beginPath();
      ctx.arc(pt[0], pt[1], r, 0, Math.PI * 2);
      ctx.fillStyle = rgba(j % 2 ? palette.accent : mix(palette.accent2, [255, 255, 255], 0.25), playing ? (0.55 + pt[2] * 0.45) : 0.4);
      ctx.fill();
    }
    // 中心核
    ctx.beginPath();
    ctx.arc(cx, cy, Math.min(w, h) * (0.08 + bass * 0.12), 0, Math.PI * 2);
    ctx.fillStyle = rgba(palette.accent, 0.12 + bass * 0.18);
    ctx.fill();
  }

  function drawAurora(t, w, h, playing) {
    for (var layer = 0; layer < 3; layer++) {
      var baseY = h * (0.62 - layer * 0.13);
      var amp = h * (0.24 - layer * 0.045);
      var pts = 48;
      ctx.beginPath();
      for (var i = 0; i <= pts; i++) {
        var u = i / pts;
        var lv = levels[Math.floor(u * (barCount - 1))] || 0;
        var wave = Math.sin(u * Math.PI * 2 * 1.4 + t * (0.8 + layer * 0.35) + layer * 1.7) * 0.5
          + Math.sin(u * Math.PI * 4.5 - t * (1.1 + layer * 0.2)) * 0.28;
        var y = baseY + wave * amp * 0.7 - lv * amp * 1.15;
        if (i === 0) ctx.moveTo(0, y); else ctx.lineTo(u * w, y);
      }
      ctx.strokeStyle = rgba(mix(palette.accent2, palette.accent, layer / 2), playing ? (0.72 - layer * 0.16) : 0.34);
      ctx.lineWidth = 1.8;
      ctx.stroke();
      // 丝带下方柔和垂坠渐变面
      ctx.lineTo(w, h);
      ctx.lineTo(0, h);
      ctx.closePath();
      var g = ctx.createLinearGradient(0, h * 0.2, 0, h);
      g.addColorStop(0, rgba(layer % 2 ? palette.accent2 : palette.accent, playing ? 0.2 - layer * 0.04 : 0.08));
      g.addColorStop(1, rgba(palette.accent2, 0));
      ctx.fillStyle = g;
      ctx.fill();
    }
  }

  function drawTunnel(t, w, h, playing, dtMs) {
    ensureParticles();
    var cx = w * 0.5, cy = h * 0.5;
    var bass = 0;
    for (var b = 0; b < 10 && b < levels.length; b++) bass += levels[b];
    bass /= Math.min(10, levels.length);
    var dtS = Math.min(0.1, (dtMs || 30) / 1000);
    var sx = w * 0.52, sy = h * 0.62;
    ctx.lineCap = 'round';
    for (var i = 0; i < 96; i++) {
      var idx = i * 3;
      var z = tunnelStars[idx + 2];
      var speed = (0.14 + bass * 0.72 + (levels[i % barCount] || 0) * 0.25) * (playing ? 1 : 0.25);
      var nz = z - dtS * speed;
      if (nz < 0.025) {
        nz = 1;
        tunnelStars[idx] = (((i * 17 + Math.floor(t * 7)) % 23) / 11.5) - 1;
        tunnelStars[idx + 1] = (((i * 31 + Math.floor(t * 11)) % 29) / 14.5) - 1;
      }
      tunnelStars[idx + 2] = nz;
      var x = tunnelStars[idx], y = tunnelStars[idx + 1];
      var px1 = cx + (x / z) * sx, py1 = cy + (y / z) * sy;
      var px0 = cx + (x / nz) * sx, py0 = cy + (y / nz) * sy;
      var alpha = Math.max(0, Math.min(1, (1 - nz) * 1.15)) * (playing ? 0.85 : 0.3);
      ctx.strokeStyle = rgba(i % 3 === 0 ? palette.accent2 : palette.accent, alpha);
      ctx.lineWidth = Math.min(3.2, 0.5 + (1 - nz) * 2.2);
      ctx.beginPath();
      ctx.moveTo(px0, py0);
      ctx.lineTo(px1, py1);
      ctx.stroke();
    }
    // 隧道中心光圈
    ctx.beginPath();
    ctx.ellipse(cx, cy, w * (0.06 + bass * 0.06), h * (0.1 + bass * 0.14), 0, 0, Math.PI * 2);
    ctx.strokeStyle = rgba(palette.accent, 0.3 + bass * 0.4);
    ctx.lineWidth = 1.6;
    ctx.stroke();
  }

  function drawAltStyle(kind, t, w, h, playing, dtMs) {
    var frame = Math.max(0.5, Math.min(2.5, (dtMs || 33) / 16.67));
    for (var i = 0; i < barCount; i++) {
      var tar = targets[i];
      levels[i] += (tar - levels[i]) * (tar > levels[i] ? 0.36 : 0.14) * Math.min(1.6, frame * 0.5);
    }
    ctx.globalAlpha = playing ? 1 : 0.78;
    if (kind === 'halo') drawHalo(t, w, h, playing, frame);
    else if (kind === 'orbit') drawOrbit(t, w, h, playing, frame, dtMs);
    else if (kind === 'aurora') drawAurora(t, w, h, playing);
    else if (kind === 'tunnel') drawTunnel(t, w, h, playing, dtMs);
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
    ensureGradients();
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

  function loop(ts) {
    raf = 0;
    if (!running) return;
    if (!isActive()) { running = false; return; }
    var playing = playingNow();
    /* v5.91：播放时限制到约 33fps（原 60fps），暂停时约 20fps；柔和律动观感基本不变，GPU / CPU 占用明显降低 */
    var eco = document.documentElement && document.documentElement.classList.contains('perf-eco');
    var minGap = eco ? 56 : (playing ? 28 : 46);
    if (lastTs && ts - lastTs < minGap) {
      raf = requestAnimationFrame(loop);
      return;
    }
    var dt = lastTs ? Math.min(80, ts - lastTs) : 16.67;
    lastTs = ts;
    draw(ts, playing, dt);
    // v6.5.2：未播放时只做 1.5s 柔和落位，随后冻结保留最后一帧曲线并停止 rAF（尺寸/主题/开关变化由 syncRun 重新唤醒）。
    // 避免暂停态每 50ms 重绘画布触发歌词页毛玻璃整屏重采样，显著降低 renderer 原生绘制与 GPU 占用。
    if (playing) {
      idleStartTs = 0;
      raf = requestAnimationFrame(loop);
    } else {
      if (!idleStartTs) idleStartTs = ts;
      if (ts - idleStartTs >= 1500) { running = false; idleStartTs = 0; return; }
      raf = requestAnimationFrame(loop);
    }
  }
  function startLoop() {
    if (running || !isActive()) return;
    running = true;
    lastTs = 0;
    idleStartTs = 0;
    raf = requestAnimationFrame(loop);
  }
  function stopLoop() {
    running = false;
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
      ro = new ResizeObserver(function () { needResize = true; resize(); syncRun(); });
      ro.observe(box);
      var artCol = document.querySelector('#nowplaying .np-art-col');
      if (artCol) ro.observe(artCol);
    }
    window.addEventListener('resize', onWinResize);
    document.addEventListener('visibilitychange', onVis);
    document.addEventListener('win:throttle', () => { syncRun(); });
    return offState;
  }
  function onWinResize() { needResize = true; syncPlacement(false); resize(); syncRun(); }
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