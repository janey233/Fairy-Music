/* v5.64 沉浸式歌词频谱：在窗口底部整幅铺开、从底边向上起伏的无背景声波 */
define({
  onEnable(api) {
    var host = this;
    var np = document.getElementById('nowplaying');
    if (!np) return;

    var old = np.querySelector('.np-spec[data-fp-owner="' + api.id + '"]');
    if (old) old.remove();

    var box = document.createElement('div');
    box.className = 'np-spec';
    box.setAttribute('data-fp-owner', api.id);
    box.setAttribute('aria-hidden', 'true');
    var canvas = document.createElement('canvas');
    canvas.className = 'np-spec-canvas';
    box.appendChild(canvas);
    np.appendChild(box);
    var ctx = canvas.getContext('2d');

    var BARS = 96;
    var levels = new Float32Array(BARS);
    var targets = new Float32Array(BARS);
    var raf = 0;
    var running = false;
    var lastTs = 0;
    var cssW = 0;
    var cssH = 0;
    var dpr = 1;
    var palette = { accent: [250, 45, 72], accent2: [255, 95, 115], glass: true };
    var gradFill = null;
    var gradIdle = null;
    var gradGlow = null;
    var gradLine = null;
    var playing = !!(api.player.get() && api.player.get().playing);

    /* 临时元素用于把任意 CSS 颜色（hex / rgb / hsl / 变量）解析成 rgb 数组 */
    var probe = document.createElement('i');
    probe.style.cssText = 'position:absolute;left:-9999px;top:-9999px;width:0;height:0;visibility:hidden;pointer-events:none';
    (document.body || document.documentElement).appendChild(probe);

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
        /* 自制主题：优先使用主题自己的强调色；没有覆盖时回落到封面主色 */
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
      gradGlow = null;
      gradLine = null;
    }

    function resize() {
      var r = box.getBoundingClientRect();
      var w = Math.max(1, Math.round(canvas.clientWidth || r.width || 1280));
      var h = Math.max(1, Math.round(canvas.clientHeight || r.height || 140));
      dpr = Math.min(2, window.devicePixelRatio || 1);
      if (w === cssW && h === cssH && canvas.width === Math.round(w * dpr)) return;
      cssW = w;
      cssH = h;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      gradFill = null;
      gradIdle = null;
      gradGlow = null;
      gradLine = null;
    }

    function ensureGradients() {
      if (gradFill) return;
      var hot = mix(palette.accent, [255, 255, 255], 0.22);
      /* 柱体从底向上淡出：底部最亮、顶部融进背景，看不见盒子的边界 */
      gradFill = ctx.createLinearGradient(0, 0, 0, cssH);
      if (palette.glass) {
        gradFill.addColorStop(0, rgba(palette.accent2, 0.0));
        gradFill.addColorStop(0.26, rgba(palette.accent2, 0.34));
        gradFill.addColorStop(0.62, rgba(palette.accent, 0.84));
        gradFill.addColorStop(1, rgba(hot, 0.98));
      } else {
        gradFill.addColorStop(0, rgba(palette.accent2, 0.0));
        gradFill.addColorStop(0.22, rgba(palette.accent2, 0.48));
        gradFill.addColorStop(0.66, rgba(palette.accent, 0.92));
        gradFill.addColorStop(1, rgba(hot, 1));
      }
      gradIdle = ctx.createLinearGradient(0, 0, 0, cssH);
      gradIdle.addColorStop(0, rgba(palette.accent, 0.0));
      gradIdle.addColorStop(0.5, rgba(palette.accent, palette.glass ? 0.28 : 0.38));
      gradIdle.addColorStop(1, rgba(palette.accent2, palette.glass ? 0.5 : 0.62));
      /* 底部贴着地平线的一层极淡泛光，像屏幕边缘被声音点亮，而不是一个容器 */
      gradGlow = ctx.createLinearGradient(0, cssH, 0, cssH - 78);
      gradGlow.addColorStop(0, rgba(palette.accent, playing ? 0.2 : 0.09));
      gradGlow.addColorStop(0.45, rgba(palette.accent2, playing ? 0.075 : 0.035));
      gradGlow.addColorStop(1, rgba(palette.accent2, 0));
      gradLine = ctx.createLinearGradient(0, 0, cssW, 0);
      gradLine.addColorStop(0, rgba(palette.accent2, 0.12));
      gradLine.addColorStop(0.28, rgba(palette.accent, 0.62));
      gradLine.addColorStop(0.5, rgba(mix(palette.accent2, [255, 255, 255], 0.35), 0.92));
      gradLine.addColorStop(0.72, rgba(palette.accent, 0.62));
      gradLine.addColorStop(1, rgba(palette.accent2, 0.12));
    }

    function isActive() {
      return !!(np.classList.contains('open') && !np.classList.contains('np-focus') && !document.hidden && box.isConnected);
    }

    function computeTargets(now) {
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
          for (var i = 0; i < BARS; i++) {
            var d = BARS > 1 ? Math.abs(i - (BARS - 1) / 2) / ((BARS - 1) / 2) : 0;
            /* 低频在中心、高频向两侧铺开，形成左右对称的声浪 */
            var bin = 1 + Math.floor(Math.pow(d, 1.5) * (maxBin - 1));
            var v = (spec[bin] * 1.0 + (spec[bin + 1] || 0) * 0.5 + (spec[bin - 1] || 0) * 0.5) / 2;
            var raw = Math.max(0, v / 255 - 0.11) / 0.89;
            var shaped = Math.min(1, Math.pow(raw, 1.5) * (1.06 - d * 0.3) * 1.2);
            targets[i] = shaped;
          }
          return;
        }
      }
      if (playing) {
        /* 独占输出 / DSD / 一起听接收等拿不到音频图时，用对称的柔和律动模拟频谱 */
        var beat = 0.5 + 0.5 * Math.sin(t * 4.4);
        var beat2 = 0.5 + 0.5 * Math.sin(t * 2.1 + 1.3);
        var bass = Math.pow(beat, 2.5) * (0.58 + 0.26 * beat2);
        for (var j = 0; j < BARS; j++) {
          var dj = BARS > 1 ? Math.abs(j - (BARS - 1) / 2) / ((BARS - 1) / 2) : 0;
          var center = Math.exp(-Math.pow(dj / 0.52, 2));
          var w1 = 0.5 + 0.5 * Math.sin(t * (2.25 + dj * 2.0) + dj * 5.4);
          var w2 = 0.5 + 0.5 * Math.sin(t * (3.7 + dj * 2.4) - dj * 4.1 + 1.1);
          var val = 0.07 + bass * center * 0.7 + w1 * 0.19 * (1 - dj * 0.34) + w2 * 0.1 * (1 - dj * 0.2);
          targets[j] = Math.max(0.05, Math.min(0.96, val));
        }
        return;
      }
      /* 暂停：贴着底边轻微呼吸的一条低浪 */
      for (var k = 0; k < BARS; k++) {
        var dk = BARS > 1 ? Math.abs(k - (BARS - 1) / 2) / ((BARS - 1) / 2) : 0;
        var g = 0.5 + 0.5 * Math.sin(t * 1.25 + dk * 4.2);
        targets[k] = (0.032 + g * 0.03) * (0.55 + 0.45 * (1 - dk * 0.7));
      }
    }

    function draw(now) {
      resize();
      computeTargets(now);
      ensureGradients();
      var w = cssW, h = cssH;
      ctx.clearRect(0, 0, w, h);
      var gap = w > 920 ? 2.6 : w > 520 ? 2 : 1.5;
      var bw = Math.max(1.4, (w - gap * (BARS - 1)) / BARS);
      var radius = Math.min(bw * 0.46, 3.4);
      var maxH = h * 0.88;
      var minH = 1.6;
      var rise = playing ? 0.4 : 0.13;
      var fall = playing ? 0.14 : 0.09;
      var grad = playing ? gradFill : gradIdle;

      /* 贴着窗口底边的柔和泛光 + 一条地平线光带：都没有边框和容器 */
      if (gradGlow) {
        ctx.fillStyle = gradGlow;
        ctx.fillRect(0, h - 78, w, 78);
      }

      ctx.globalAlpha = playing ? 1 : 0.78;
      if (!playing) {
        /* 暂停 / 空曲：不画一根根柱体，改为贴着底边轻轻呼吸的一条连续细浪 */
        for (var q = 0; q < BARS; q++) {
          levels[q] += (targets[q] - levels[q]) * 0.12;
        }
        ctx.beginPath();
        for (var s = 0; s < BARS; s++) {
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
      for (var i = 0; i < BARS; i++) {
        var cur = levels[i];
        var tar = targets[i];
        cur += (tar - cur) * (tar > cur ? rise : fall);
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
        ctx.fillStyle = gradLine;
        ctx.globalAlpha = playing ? 0.9 : 0.5;
        ctx.fillRect(0, h - 1.5, w, 1.5);
        ctx.globalAlpha = 1;
      }
    }

    function loop(ts) {
      raf = 0;
      if (!running) return;
      if (!isActive()) {
        running = false;
        return;
      }
      /* 暂停时降到约 20fps，减少空闲占用；播放时保持 60fps 流畅律动 */
      if (!playing && lastTs && ts - lastTs < 46) {
        raf = requestAnimationFrame(loop);
        return;
      }
      lastTs = ts;
      draw(ts);
      raf = requestAnimationFrame(loop);
    }
    function startLoop() {
      if (running || !isActive()) return;
      running = true;
      lastTs = 0;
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
        try { ctx.clearRect(0, 0, cssW, cssH); } catch (err) { /* ignore */ }
      }
    }

    var npObs = new MutationObserver(function () { syncRun(); });
    npObs.observe(np, { attributes: true, attributeFilter: ['class'] });

    var themeObs = new MutationObserver(function () { refreshPalette(); });
    themeObs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-fairy-theme', 'data-fairy-theme-kind', 'data-fairy-theme-tone', 'style'] });

    var ro = null;
    if (window.ResizeObserver) {
      ro = new ResizeObserver(function () { resize(); if (playing) refreshPalette(); });
      ro.observe(box);
    }
    function onWinResize() { resize(); }
    window.addEventListener('resize', onWinResize);
    function onVis() { syncRun(); }
    document.addEventListener('visibilitychange', onVis);

    var offState = api.on('state', function (s) {
      playing = !!(s && s.playing);
      if (isActive()) startLoop();
    });
    var offTrack = api.on('track', function () { refreshPalette(); });
    var offTheme = api.theme.onChange(function () { refreshPalette(); });

    refreshPalette();
    resize();
    syncRun();

    host._specCleanup = function () {
      running = false;
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      try { offState(); } catch (e1) { /* ignore */ }
      try { offTrack(); } catch (e2) { /* ignore */ }
      try { offTheme(); } catch (e3) { /* ignore */ }
      try { npObs.disconnect(); } catch (e4) { /* ignore */ }
      try { themeObs.disconnect(); } catch (e5) { /* ignore */ }
      try { if (ro) ro.disconnect(); } catch (e6) { /* ignore */ }
      window.removeEventListener('resize', onWinResize);
      document.removeEventListener('visibilitychange', onVis);
      try { probe.remove(); } catch (e7) { /* ignore */ }
      try { box.remove(); } catch (e8) { /* ignore */ }
    };
  },

  onDisable() {
    if (this._specCleanup) this._specCleanup();
    this._specCleanup = null;
  },
});