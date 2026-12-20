/* v5.67 歌词频谱：支持三种播放页形态（底部沉浸 / 封面内 / 播放条吸附）与收起界面安全区形态
   透明度与高度全面可调；收起界面把频谱排进封面下方，角落沉浸贴窗口底部，不遮挡歌词
   无背景、无边框、无泛光矩形；封面内形态在唱片型封面下自动禁用；兼容玻璃风格 / 扁平风 / 自制主题 */
define({
  onEnable(api) {
    var host = this;
    var np = document.getElementById('nowplaying');
    if (!np) return;

    var old = np.querySelector('.np-spec[data-fp-owner="' + api.id + '"]');
    if (old) old.remove();
    var oldArt = document.querySelector('#npArt .np-spec[data-fp-owner="' + api.id + '"]');
    if (oldArt) oldArt.remove();

    var box = document.createElement('div');
    box.className = 'np-spec';
    box.setAttribute('data-fp-owner', api.id);
    box.setAttribute('aria-hidden', 'true');
    var canvas = document.createElement('canvas');
    canvas.className = 'np-spec-canvas';
    box.appendChild(canvas);
    np.appendChild(box);
    var ctx = canvas.getContext('2d');

    function clampNum(v, lo, hi, def) {
      var n = Number(v);
      if (!Number.isFinite(n)) return def;
      return Math.max(lo, Math.min(hi, n));
    }
    function normalizeMode(m) {
      return m === 'cover' || m === 'bar' ? m : 'bottom';
    }

    var cfg = {
      mode: normalizeMode(api.storage.get('mode', 'bottom')),
      opacity: clampNum(api.storage.get('opacity', 0.92), 0.15, 1, 0.92),
      height: clampNum(api.storage.get('height', 1), 0.5, 1.8, 1),
      focus: api.storage.get('focus', true) !== false,
    };

    var MAX_BARS = 96;
    var barCount = MAX_BARS;
    var levels = new Float32Array(MAX_BARS);
    var targets = new Float32Array(MAX_BARS);
    var raf = 0;
    var running = false;
    var lastTs = 0;
    var cssW = 0;
    var cssH = 0;
    var dpr = 1;
    var palette = { accent: [250, 45, 72], accent2: [255, 95, 115], glass: true };
    var gradFill = null;
    var gradIdle = null;
    var gradLine = null;
    var playing = !!(api.player.get() && api.player.get().playing);
    var panelSync = null;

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
      gradLine = null;
    }

    /* 当前封面形状是否允许把频谱叠进封面：唱片型 / 全屏背景型不可用 */
    function coverAllowed() {
      var shape = document.documentElement.getAttribute('data-cover-shape') || 'square';
      if (shape === 'vinyl' || shape === 'bg') return false;
      var col = document.querySelector('#nowplaying .np-art-col');
      if (col && getComputedStyle(col).display === 'none') return false;
      return true;
    }

    function artColVisible() {
      var col = np.querySelector('.np-art-col');
      if (!col) return null;
      if (getComputedStyle(col).display === 'none') return null;
      return col;
    }
    function inFocus() {
      return !!(np.classList.contains('open') && np.classList.contains('np-focus'));
    }
    function focusShown() {
      return inFocus() && cfg.focus;
    }
    function seatFor(mode) {
      if (mode === 'focus') {
        /* 角落沉浸（封面收在左上、歌词居中）不挂封面下方，直接贴窗口底部安全区 */
        if (np.dataset.focusLayout === 'corner') return np;
        return artColVisible() || np;
      }
      if (mode === 'cover') return document.getElementById('npArt') || np;
      if (mode === 'bar') return np.querySelector('.np-progress') || np;
      return np;
    }

    function applyLook() {
      box.style.setProperty('--spec-opacity', String(cfg.opacity));
      box.style.setProperty('--spec-scale', String(cfg.height));
      /* 收起界面的频谱是配角：高度最多放大到 135%，避免中轴 / 舞台被挤出安全区 */
      box.style.setProperty('--spec-focus-scale', String(Math.min(1.35, cfg.height)));
    }

    function syncPlacement(forceResize) {
      var focus = focusShown();
      if (focus) np.setAttribute('data-spec-focus', '1');
      else np.removeAttribute('data-spec-focus');
      var mode = focus ? 'focus' : cfg.mode;
      var seat = seatFor(mode);
      var changed = box.dataset.mode !== mode || box.parentNode !== seat;
      if (box.dataset.mode !== mode) box.dataset.mode = mode;
      if (seat && box.parentNode !== seat) seat.appendChild(box);
      applyLook();
      if (forceResize || changed) {
        cssW = 0;
        cssH = 0;
        resize();
      }
      return changed;
    }

    function applyMode(silent) {
      syncPlacement(true);
      if (!silent) syncRun();
    }

    function setMode(mode, persist) {
      var next = normalizeMode(mode);
      if (next === 'cover' && !coverAllowed()) next = 'bottom';
      cfg.mode = next;
      if (persist !== false) api.storage.set('mode', next);
      applyMode(false);
      if (panelSync) { try { panelSync(); } catch (err) { /* ignore */ } }
    }

    function resize() {
      var r = box.getBoundingClientRect();
      var w = Math.max(1, Math.round(canvas.clientWidth || r.width || 1280));
      var h = Math.max(1, Math.round(canvas.clientHeight || r.height || 140));
      if (r.width < 2 || r.height < 2) return false;
      dpr = Math.min(2, window.devicePixelRatio || 1);
      if (w === cssW && h === cssH && canvas.width === Math.round(w * dpr)) return true;
      cssW = w;
      cssH = h;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      gradFill = null;
      gradIdle = null;
      gradLine = null;
      return true;
    }

    function ensureGradients() {
      if (gradFill) return;
      var hot = mix(palette.accent, [255, 255, 255], 0.22);
      var viewMode = box.dataset.mode || cfg.mode;
      var k = viewMode === 'cover' ? 0.82 : viewMode === 'focus' ? 0.9 : 1;
      /* 柱体从底向上淡出：底部最亮、顶部融进背景，看不见盒子的边界 */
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
      /* v5.66：去掉整块矩形底光——柱体本身就是透明画布，任何全宽 fillRect 都会在播放条 / 封面内露出泛光方框 */
      gradLine = ctx.createLinearGradient(0, 0, cssW, 0);
      gradLine.addColorStop(0, rgba(palette.accent2, 0.12 * k));
      gradLine.addColorStop(0.28, rgba(palette.accent, 0.62 * k));
      gradLine.addColorStop(0.5, rgba(mix(palette.accent2, [255, 255, 255], 0.35), 0.92 * k));
      gradLine.addColorStop(0.72, rgba(palette.accent, 0.62 * k));
      gradLine.addColorStop(1, rgba(palette.accent2, 0.12 * k));
    }

    function isActive() {
      if (!(np.classList.contains('open') && !document.hidden && box.isConnected)) return false;
      if (np.classList.contains('np-focus')) return !!(cfg.focus && box.dataset.mode === 'focus');
      if (cfg.mode === 'cover' && !coverAllowed()) return false;
      return true;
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
          for (var i = 0; i < barCount; i++) {
            var d = barCount > 1 ? Math.abs(i - (barCount - 1) / 2) / ((barCount - 1) / 2) : 0;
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
      /* 暂停：贴着底边轻微呼吸的一条低浪 */
      for (var k = 0; k < barCount; k++) {
        var dk = barCount > 1 ? Math.abs(k - (barCount - 1) / 2) / ((barCount - 1) / 2) : 0;
        var g = 0.5 + 0.5 * Math.sin(t * 1.25 + dk * 4.2);
        targets[k] = (0.032 + g * 0.03) * (0.55 + 0.45 * (1 - dk * 0.7));
      }
    }

    function draw(now) {
      if (!resize()) return;
      var viewMode = box.dataset.mode || cfg.mode;
      var focusWide = viewMode === 'focus' && cssW >= 700;
      var cap = viewMode === 'cover' ? 56 : viewMode === 'focus' ? (focusWide ? MAX_BARS : 48) : MAX_BARS;
      var minBars = viewMode === 'focus' ? (focusWide ? 64 : 16) : 24;
      var fitBars = Math.floor(cssW / (viewMode === 'focus' ? (focusWide ? 7.8 : 4.4) : 3.4));
      barCount = Math.max(minBars, Math.min(cap, fitBars));
      computeTargets(now);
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
      var maxH = h * (viewMode === 'cover' ? 0.78 : viewMode === 'bar' ? 0.92 : viewMode === 'focus' ? 0.88 : 0.88);
      var minH = 1.6;
      var rise = playing ? 0.4 : 0.13;
      var fall = playing ? 0.14 : 0.09;
      var grad = playing ? gradFill : gradIdle;

      /* v5.66：只画柱体与地平线，不再铺整块矩形泛光，避免任何形态下出现方框边界 */
      ctx.globalAlpha = playing ? 1 : 0.78;
      if (!playing) {
        /* 暂停 / 空曲：不画一根根柱体，改为贴着底边轻轻呼吸的一条连续细浪 */
        for (var q = 0; q < barCount; q++) {
          levels[q] += (targets[q] - levels[q]) * 0.12;
        }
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

    /* ---------- 设置面板：形态切换 / 收起界面 / 透明度 / 高度 ---------- */
    function buildPanel(body) {
      body.innerHTML =
        '<div class="fp-spec-panel">' +
          '<div class="fp-spec-modes" role="group" aria-label="频谱形态">' +
            '<button class="fp-spec-mode" type="button" data-spec-mode="bottom">底部沉浸</button>' +
            '<button class="fp-spec-mode" type="button" data-spec-mode="cover">封面内</button>' +
            '<button class="fp-spec-mode" type="button" data-spec-mode="bar">播放条</button>' +
          '</div>' +
          '<div class="fp-spec-hint"></div>' +
          '<label class="fp-spec-switch-row"><span>收起界面频谱</span><span class="fp-spec-switch"><input type="checkbox" data-spec-focus aria-label="在收起后的歌词界面显示频谱"><i aria-hidden="true"></i></span></label>' +
          '<label class="fp-spec-row"><span>透明度</span><input class="fp-spec-range" type="range" data-spec-op min="15" max="100" step="5"><em data-spec-opv></em></label>' +
          '<label class="fp-spec-row"><span>高度</span><input class="fp-spec-range" type="range" data-spec-ht min="50" max="180" step="5"><em data-spec-htv></em></label>' +
        '</div>';
      var modeBtns = Array.prototype.slice.call(body.querySelectorAll('[data-spec-mode]'));
      var hint = body.querySelector('.fp-spec-hint');
      var focusChk = body.querySelector('[data-spec-focus]');
      var opRange = body.querySelector('[data-spec-op]');
      var opVal = body.querySelector('[data-spec-opv]');
      var htRange = body.querySelector('[data-spec-ht]');
      var htVal = body.querySelector('[data-spec-htv]');
      function paint() {
        var allowCover = coverAllowed();
        modeBtns.forEach(function (btn) {
          var m = btn.dataset.specMode;
          var on = m === cfg.mode;
          btn.classList.toggle('is-on', on);
          btn.setAttribute('aria-pressed', String(on));
          var dis = m === 'cover' && !allowCover;
          btn.disabled = dis;
          btn.title = dis ? '唱片型封面不支持封面内频谱' : '';
        });
        focusChk.checked = !!cfg.focus;
        var op = Math.round(cfg.opacity * 100);
        var ht = Math.round(cfg.height * 100);
        opRange.value = String(op);
        opVal.textContent = op + '%';
        htRange.value = String(ht);
        htVal.textContent = ht + '%';
        var baseHint = !allowCover
          ? '当前唱片型封面不支持封面内频谱，切换为其他封面形状后可用。'
          : cfg.mode === 'cover'
            ? '频谱叠在封面底部，唱片型封面不可用。'
            : cfg.mode === 'bar'
              ? '频谱吸附在播放页歌曲进度条上方。'
              : '频谱铺满播放页窗口底部，无背景无边框。';
        hint.textContent = baseHint + (cfg.focus
          ? ' 收起界面时自动排在封面下方或窗口底部安全区，不遮挡歌词。'
          : ' 收起界面时隐藏频谱。');
      }
      modeBtns.forEach(function (btn) {
        btn.addEventListener('click', function () {
          if (btn.disabled) return;
          setMode(btn.dataset.specMode, true);
          paint();
        });
      });
      focusChk.addEventListener('change', function () {
        cfg.focus = !!focusChk.checked;
        api.storage.set('focus', cfg.focus);
        applyMode(false);
        paint();
      });
      opRange.addEventListener('input', function () {
        cfg.opacity = clampNum(Number(opRange.value) / 100, 0.15, 1, 0.92);
        api.storage.set('opacity', cfg.opacity);
        applyLook();
        opVal.textContent = Math.round(cfg.opacity * 100) + '%';
      });
      htRange.addEventListener('input', function () {
        cfg.height = clampNum(Number(htRange.value) / 100, 0.5, 1.8, 1);
        api.storage.set('height', cfg.height);
        applyLook();
        htVal.textContent = Math.round(cfg.height * 100) + '%';
        if (cssW > 0) { cssH = 0; resize(); }
      });
      panelSync = paint;
      paint();
    }

    var offPanel = api.panel({ title: '频谱设置', render: buildPanel });

    var npObs = new MutationObserver(function () {
      syncPlacement(false);
      syncRun();
    });
    npObs.observe(np, { attributes: true, attributeFilter: ['class', 'data-focus-layout'] });
    /* 播放页 --np-c1-rgb 等取色变量会写在行内 style 上；首次取色晚于插件挂载时补一次刷新 */
    var npStyleObs = new MutationObserver(function () { refreshPalette(); });
    npStyleObs.observe(np, { attributes: true, attributeFilter: ['style'] });

    var themeObs = new MutationObserver(function () {
      if (cfg.mode === 'cover' && !coverAllowed()) setMode('bottom', true);
      refreshPalette();
      syncPlacement(false);
      if (panelSync) { try { panelSync(); } catch (err) { /* ignore */ } }
      syncRun();
    });
    themeObs.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-fairy-theme', 'data-fairy-theme-kind', 'data-fairy-theme-tone', 'data-cover-shape', 'style'],
    });

    var ro = null;
    if (window.ResizeObserver) {
      ro = new ResizeObserver(function () {
        resize();
        syncRun();
      });
      ro.observe(box);
      var artCol = document.querySelector('#nowplaying .np-art-col');
      if (artCol) ro.observe(artCol);
    }
    function onWinResize() { syncPlacement(false); resize(); syncRun(); }
    window.addEventListener('resize', onWinResize);
    function onVis() { syncRun(); }
    document.addEventListener('visibilitychange', onVis);

    var offState = api.on('state', function (s) {
      playing = !!(s && s.playing);
      if (isActive()) startLoop();
      else syncRun();
    });
    var offTrack = api.on('track', function () { refreshPalette(); });
    var offTheme = api.theme.onChange(function () {
      if (cfg.mode === 'cover' && !coverAllowed()) setMode('bottom', true);
      refreshPalette();
      syncPlacement(false);
      if (panelSync) { try { panelSync(); } catch (err) { /* ignore */ } }
      syncRun();
    });

    refreshPalette();
    applyMode(true);
    resize();
    syncRun();

    host._specCleanup = function () {
      running = false;
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      panelSync = null;
      try { offPanel(); } catch (e0) { /* ignore */ }
      try { offState(); } catch (e1) { /* ignore */ }
      try { offTrack(); } catch (e2) { /* ignore */ }
      try { offTheme(); } catch (e3) { /* ignore */ }
      try { npObs.disconnect(); } catch (e4) { /* ignore */ }
      try { npStyleObs.disconnect(); } catch (e4b) { /* ignore */ }
      try { themeObs.disconnect(); } catch (e5) { /* ignore */ }
      try { if (ro) ro.disconnect(); } catch (e6) { /* ignore */ }
      window.removeEventListener('resize', onWinResize);
      document.removeEventListener('visibilitychange', onVis);
      try { np.removeAttribute('data-spec-focus'); } catch (e6b) { /* ignore */ }
      try { probe.remove(); } catch (e7) { /* ignore */ }
      try { box.remove(); } catch (e8) { /* ignore */ }
    };
  },

  onDisable() {
    if (this._specCleanup) this._specCleanup();
    this._specCleanup = null;
  },
});