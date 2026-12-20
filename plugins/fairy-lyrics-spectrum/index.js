/* 歌词频谱：跟随歌曲实时频谱在歌词栏底部绘制对称声波频谱带 */
define({
  onEnable(api) {
    var host = this;
    var np = document.getElementById('nowplaying');
    var right = np && np.querySelector('.np-right');
    if (!np || !right) return;

    var old = right.querySelector('.np-spec[data-fp-owner="' + api.id + '"]');
    if (old) old.remove();

    var box = document.createElement('div');
    box.className = 'np-spec';
    box.setAttribute('data-fp-owner', api.id);
    box.setAttribute('aria-hidden', 'true');
    var canvas = document.createElement('canvas');
    canvas.className = 'np-spec-canvas';
    box.appendChild(canvas);
    right.appendChild(box);
    var ctx = canvas.getContext('2d');

    var BARS = 56;
    var levels = new Float32Array(BARS);
    var targets = new Float32Array(BARS);
    var raf = 0;
    var running = false;
    var lastTs = 0;
    var lastSlowDraw = 0;
    var cssW = 0;
    var cssH = 0;
    var dpr = 1;
    var palette = { accent: [250, 45, 72], accent2: [255, 95, 115], glass: true };
    var gradFill = null;
    var gradIdle = null;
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
        accent2 = mix(accent, [255, 255, 255], 0.55);
      }
      palette = { accent: accent, accent2: accent2, glass: glass };
      gradFill = null;
      gradIdle = null;
    }

    function resize() {
      var r = box.getBoundingClientRect();
      var w = Math.max(1, Math.round(canvas.clientWidth || r.width || 420));
      var h = Math.max(1, Math.round(canvas.clientHeight || r.height || 52));
      dpr = Math.min(2, window.devicePixelRatio || 1);
      if (w === cssW && h === cssH && canvas.width === Math.round(w * dpr)) return;
      cssW = w;
      cssH = h;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      gradFill = null;
      gradIdle = null;
    }

    function ensureGradients() {
      if (gradFill) return;
      gradFill = ctx.createLinearGradient(0, 0, 0, cssH);
      if (palette.glass) {
        gradFill.addColorStop(0, rgba(mix(palette.accent2, [255, 255, 255], 0.28), 0.72));
        gradFill.addColorStop(0.5, rgba(palette.accent, 0.96));
        gradFill.addColorStop(1, rgba(mix(palette.accent2, [255, 255, 255], 0.28), 0.72));
      } else {
        gradFill.addColorStop(0, rgba(palette.accent2, 0.88));
        gradFill.addColorStop(0.5, rgba(palette.accent, 1));
        gradFill.addColorStop(1, rgba(palette.accent2, 0.88));
      }
      gradIdle = ctx.createLinearGradient(0, 0, 0, cssH);
      gradIdle.addColorStop(0, rgba(palette.accent, palette.glass ? 0.34 : 0.42));
      gradIdle.addColorStop(0.5, rgba(palette.accent, palette.glass ? 0.6 : 0.78));
      gradIdle.addColorStop(1, rgba(palette.accent, palette.glass ? 0.34 : 0.42));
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
        var maxBin = Math.min(spec.length - 1, 300);
        for (var i = 0; i < BARS; i++) {
          var frac = BARS > 1 ? i / (BARS - 1) : 0;
          var bin = 1 + Math.floor(Math.pow(frac, 1.65) * (maxBin - 1));
          var v = (spec[bin] * 1.0 + (spec[bin + 1] || 0) * 0.55 + (spec[bin - 1] || 0) * 0.55) / 2.1;
          // 去掉分析器的底噪并拉开动态范围，低频更饱满、高频随音乐细节起伏
          var raw = Math.max(0, v / 255 - 0.16) / 0.84;
          v = Math.min(1, Math.pow(raw, 1.55) * (1.08 - frac * 0.16) * 1.12);
          targets[i] = v;
        }
        return;
      }
      if (playing) {
        /* 独占输出 / DSD / 一起听接收等拿不到音频图时，用柔和律动模拟频谱 */
        var beat = 0.5 + 0.5 * Math.sin(t * 4.6);
        var beat2 = 0.5 + 0.5 * Math.sin(t * 2.15 + 1.3);
        var bass = Math.pow(beat, 2.6) * (0.55 + 0.3 * beat2);
        for (var j = 0; j < BARS; j++) {
          var f = j / (BARS - 1);
          var env = Math.exp(-Math.pow((f - 0.18) / 0.36, 2));
          var w1 = 0.5 + 0.5 * Math.sin(t * (2.2 + f * 1.6) + j * 0.52);
          var w2 = 0.5 + 0.5 * Math.sin(t * (3.7 + f * 2.1) - j * 0.33 + 1.1);
          var val = 0.08 + (bass * envelopePeak(env, f) * 0.72) + w1 * 0.2 * (1 - f * 0.35) + w2 * 0.12;
          targets[j] = Math.max(0.05, Math.min(0.96, val));
        }
        return;
      }
      /* 暂停：轻微呼吸的静止基线 */
      for (var k = 0; k < BARS; k++) {
        var g = 0.5 + 0.5 * Math.sin(t * 1.35 + k * 0.24);
        targets[k] = 0.035 + g * 0.03;
      }
    }
    function envelopePeak(env, f) {
      return Math.max(0.25, env) * (1 - Math.pow(f, 1.45) * 0.72);
    }

    function draw(now) {
      resize();
      computeTargets(now);
      ensureGradients();
      var w = cssW, h = cssH;
      ctx.clearRect(0, 0, w, h);
      var padX = Math.max(14, w * 0.055);
      var gap = w < 340 ? 2 : 2.8;
      var bw = Math.max(1.6, (w - padX * 2 - gap * (BARS - 1)) / BARS);
      var maxH = h * 0.34;
      var minH = 1.1;
      var cy = h / 2;
      var radius = Math.min(bw / 2, 1.9);
      var rise = playing ? 0.36 : 0.12;
      var fall = playing ? 0.13 : 0.08;
      for (var i = 0; i < BARS; i++) {
        var cur = levels[i];
        var tar = targets[i];
        cur += (tar - cur) * (tar > cur ? rise : fall);
        levels[i] = cur;
        var half = minH + cur * (maxH - minH);
        var x = padX + i * (bw + gap);
        ctx.fillStyle = playing ? gradFill : gradIdle;
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(x, cy - half, bw, half * 2, radius);
        else ctx.rect(x, cy - half, bw, half * 2);
        ctx.fill();
      }
    }

    function loop(ts) {
      raf = 0;
      if (!running) return;
      if (!isActive()) {
        running = false;
        return;
      }
      // 暂停时降到约 20fps，减少空闲占用；播放时保持 60fps 流畅律动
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
        // 离开歌词界面时清一次画布，避免再次进入闪出旧帧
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