/* ==========================================================================
   Sona Music — Liquid Glass 折射引擎（v5.17）
   参考 iOS 26 Liquid Glass 的「边缘透镜」形态与开源实现 yichen08092025/liquid-glass（MIT）：
   - 玻璃中心保持清透不扭曲，仅在圆角外缘 6–15px 的窄边里做凸透镜式折射
   - 按元素实际圆角尺寸用圆角矩形 SDF 生成位移贴图（圆形弧面剖面：越靠外缘弯折越强，向内迅速衰减）
   - 每个几何只生成一次滤镜（feImage + feDisplacementMap），尺寸变化时自动重建；元素移除后清理滤镜
   - v5.24：去掉指针跟随的径向镜面高光（移动时整块大面板都会重绘 + 重算 backdrop-filter），
     只保留静态的边缘高光与内阴影；同时跳过隐藏/已移除元素的滤镜构建与扫描
   只作用于侧栏、播放条、当前打开的浮层/弹窗面板；搜索框、普通内容卡片、按钮与列表行不折射、不套毛玻璃。
   ========================================================================== */
(function () {
  'use strict';

  const NS = 'http://www.w3.org/2000/svg';
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  /* 需要液态玻璃的元素与档位（毛玻璃预算：只保留侧栏、顶栏、底部播放栏与当前打开的浮层/菜单/弹窗壳；
     与 glass.css 末尾的白名单模糊规则保持一致，关闭态与列表/卡片/按钮绝不写入内联 backdrop-filter） */
  const TARGETS = [
    { sel: '#sidebar, #topbar, #playerbar', kind: 'chrome' },
    { sel: '#menuLayer.open .popmenu, .queue-panel.open, #nowplaying .np-queue.open, #nowplaying .np-tools-panel.open, .np-lt.open .np-lt-panel, #nowplaying .np-more-menu.open, .search-suggest:not([hidden]), .font-pick-pop:not([hidden])', kind: 'float' },
    { sel: '#accountLayer.open .acct-dialog, #dlPickLayer.open .dlp-dialog, #songInfoLayer.open .si-dialog, #cmtLayer.open .cmt-dialog, #togetherLayer.open .tg-dialog, #lpLayer.open .tg-dialog, #shareLayer.open .sh-dialog, #profileLayer .pf-dialog', kind: 'float' },
  ];
  const WATCH_SEL = TARGETS.map((t) => t.sel).join(',');

  /* 超级性能模式（.perf-mode）、关闭玻璃档位或 Poweramp 扁平皮肤下绝不写入内联 backdrop-filter 或恢复 SVG 折射 */
  function perfModeActive() {
    const el = document.documentElement;
    return !!(el && (el.classList.contains('perf-mode') || el.getAttribute('data-perf') === 'super'));
  }

  function isGlassBlocked() {
    const root = document.documentElement;
    if (!root) return true;
    return perfModeActive()
      || G.level === 'off'
      || root.getAttribute('data-glass') === 'off'
      || root.getAttribute('data-fairy-theme-kind') === 'poweramp';
  }

  function kindForElement(el) {
    for (const t of TARGETS) {
      try { if (el.matches(t.sel)) return t.kind; } catch { /* ignore */ }
    }
    return null;
  }

  function isVisibleNow(el) {
    try {
      if (!el || !el.isConnected || el.hidden) return false;
      if (el.getAttribute('aria-hidden') === 'true') return false;
      if (el.closest('[hidden]')) return false;
      if (!el.getClientRects().length) return false;
      // 白名单本身已限定 .open / :not([hidden])，此处不再卡 cs.visibility：
      // 抽屉/浮层的 visibility 常带过渡延迟，首帧仍为 hidden，等过渡结束不会触发 MutationObserver。
      return getComputedStyle(el).display !== 'none';
    } catch { return false; }
  }

  /* 档位 → 几何参数（bezel 边缘透镜宽度，disp 最大位移像素，blur 背景虚化，sat 饱和度）
     v5.23：向 iOS 26 的「中心清透、边缘折射」靠拢——中心几乎不糊，只保留极轻的模糊，
     折射与高光集中在窄边里；浮层为了文字可读性仍保留较深的模糊。 */
  const KINDS = {
    chrome: (w, h) => {
      const m = Math.min(w, h);
      const bezel = clamp(m * 0.10, 9, 14);
      return { bezel, disp: clamp(bezel * 1.25, 10, 17), blur: 24, sat: 140 };
    },
    float: (w, h) => {
      const m = Math.min(w, h);
      const bezel = clamp(m * 0.085, 10, 15);
      return { bezel, disp: clamp(bezel * 0.85, 8, 12), blur: 32, sat: 140 };
    },
    pill: (w, h) => {
      const m = Math.min(w, h);
      const bezel = clamp(m * 0.18, 7, 11);
      return { bezel, disp: clamp(bezel * 0.8, 6, 9), blur: 7, sat: 126 };
    },
    button: (w, h) => {
      const m = Math.min(w, h);
      const bezel = clamp(m * 0.17, 6, 8);
      return { bezel, disp: clamp(bezel * 0.62, 3.5, 5), blur: 8, sat: 115 };
    },
  };

  /* 第三阶段 Design Token：完整档透镜模糊读取 :root 的 --glass-l1-blur / --glass-l2-blur（默认 blur(24px) saturate(140%) / blur(32px)），
     使边缘折射与 Token 模糊值一致；balanced / lite 档位按比例缩放，性能模式仍完全关闭模糊。500ms 缓存且每次 scan 时失效。 */
  const TOKEN_BLUR_CACHE = { t: 0, chrome: null, float: null };
  function readTokenBlurSat(kind) {
    const now = Date.now();
    const hit = kind === 'chrome' ? TOKEN_BLUR_CACHE.chrome : TOKEN_BLUR_CACHE.float;
    if (hit && now - TOKEN_BLUR_CACHE.t < 500) return hit;
    let out = kind === 'chrome' ? { blur: 24, sat: 140 } : { blur: 32, sat: 140 };
    try {
      const raw = getComputedStyle(document.documentElement).getPropertyValue(kind === 'chrome' ? '--glass-l1-blur' : '--glass-l2-blur') || '';
      const mb = raw.match(/blur\(\s*([0-9.]+)px\s*\)/i);
      const ms = raw.match(/saturate\(\s*([0-9.]+)%\s*\)/i);
      if (mb) out = { blur: clamp(parseFloat(mb[1]), 1, 64), sat: ms ? clamp(parseFloat(ms[1]), 50, 250) : out.sat };
    } catch (_) { /* keep fallback */ }
    if (kind === 'chrome') TOKEN_BLUR_CACHE.chrome = out; else TOKEN_BLUR_CACHE.float = out;
    TOKEN_BLUR_CACHE.t = now;
    return out;
  }

  const G = {
    inited: false,
    entries: new Map(), // el -> { kind, w, h, key, ro, el }
    filters: new Map(), // key -> { id, url, disp }
    ro: null,
    mo: null,
    scanRaf: 0,
    buildRaf: 0,
    queue: new Set(),
    seq: 0,
    suspended: false,
    // v5.32：毛玻璃档位 —— full 完整 / balanced 均衡 / lite 轻量（只模糊不折射）/ off 关闭（纯色面板）
    level: 'full',
  };
  const GLASS_LEVELS = ['full', 'balanced', 'lite', 'off'];

  function getDefs() {
    let defs = document.getElementById('sgFilterDefs');
    if (defs) return defs;
    let svg = document.getElementById('sgDefs');
    if (!svg) {
      svg = document.createElementNS(NS, 'svg');
      svg.setAttribute('id', 'sgDefs');
      svg.setAttribute('width', '0');
      svg.setAttribute('height', '0');
      svg.setAttribute('aria-hidden', 'true');
      document.body.appendChild(svg);
    }
    defs = document.createElementNS(NS, 'defs');
    defs.setAttribute('id', 'sgFilterDefs');
    svg.appendChild(defs);
    return defs;
  }

  /* v5.91：位移贴图按 0.5× 分辨率生成（feImage 会拉伸回元素尺寸）。
     边缘折射只取法线方向，半分辨率足以保持平滑；像素量 / PNG 体积 / 显存占用降到约 1/4。 */
  const MAP_SCALE = 0.5;
  function buildMapUrl(w, h, radius, bezel) {
    const W = Math.max(8, Math.round(w * MAP_SCALE));
    const H = Math.max(8, Math.round(h * MAP_SCALE));
    const cv = document.createElement('canvas');
    cv.width = W;
    cv.height = H;
    const ctx = cv.getContext('2d');
    const img = ctx.createImageData(W, H);
    const data = img.data;
    const r = clamp(radius * MAP_SCALE, 0, Math.min(W, H) / 2);
    const bez = Math.max(1.5, bezel * MAP_SCALE);
    const a = W / 2 - r;
    const b = H / 2 - r;
    const cx = W / 2;
    const cy = H / 2;
    const k = 127.5;
    for (let y = 0; y < H; y++) {
      const qy = y + 0.5 - cy;
      const dy = Math.abs(qy) - b;
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        const qx = x + 0.5 - cx;
        const dx = Math.abs(qx) - a;
        const vx = dx > 0 ? (qx > 0 ? dx : -dx) : 0;
        const vy = dy > 0 ? (qy > 0 ? dy : -dy) : 0;
        const dist = Math.sqrt(vx * vx + vy * vy);
        const depth = r - dist;
        if (depth <= 0 || depth >= bez || dist < 1e-5) {
          data[i] = 128;
          data[i + 1] = 128;
          data[i + 2] = 128;
          data[i + 3] = 255;
          continue;
        }
        // t=0 在最外缘，t=1 在镜边内侧边界；圆形弧面剖面在最外缘斜率最大，向内侧迅速衰减到 0
        const t = depth / bez;
        const s = 1 - t;
        const mag = 1 - Math.sqrt(Math.max(0, 1 - s * s));
        // 向内法线 = -(vx, vy) / dist
        const nx = -vx / dist;
        const ny = -vy / dist;
        data[i] = k + nx * mag * k;
        data[i + 1] = k + ny * mag * k;
        data[i + 2] = 128;
        data[i + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    return cv.toDataURL('image/png');
  }

  function createFilter(key, geom, mapUrl) {
    const defs = getDefs();
    const id = `sgLens${++G.seq}`;
    const f = document.createElementNS(NS, 'filter');
    f.setAttribute('id', id);
    f.setAttribute('x', '0');
    f.setAttribute('y', '0');
    f.setAttribute('width', '100%');
    f.setAttribute('height', '100%');
    f.setAttribute('color-interpolation-filters', 'sRGB');
    const img = document.createElementNS(NS, 'feImage');
    img.setAttribute('x', '0');
    img.setAttribute('y', '0');
    img.setAttribute('width', '100%');
    img.setAttribute('height', '100%');
    img.setAttribute('preserveAspectRatio', 'none');
    img.setAttribute('result', 'map');
    img.setAttribute('href', mapUrl);
    const dm = document.createElementNS(NS, 'feDisplacementMap');
    dm.setAttribute('in', 'SourceGraphic');
    dm.setAttribute('in2', 'map');
    dm.setAttribute('scale', String((geom.disp * 2).toFixed(2)));
    dm.setAttribute('xChannelSelector', 'R');
    dm.setAttribute('yChannelSelector', 'G');
    f.appendChild(img);
    f.appendChild(dm);
    defs.appendChild(f);
    const entry = { id, url: mapUrl, disp: geom.disp, key, node: f };
    G.filters.set(key, entry);
    return entry;
  }

  function removeFilter(key) {
    const flt = G.filters.get(key);
    if (!flt) return;
    if (flt.node && flt.node.parentNode) flt.node.parentNode.removeChild(flt.node);
    G.filters.delete(key);
  }

  function gcFilters() {
    const used = new Set();
    for (const st of G.entries.values()) if (st.key) used.add(st.key);
    for (const key of Array.from(G.filters.keys())) {
      if (!used.has(key)) removeFilter(key);
    }
  }

  function unregister(el) {
    if (!el) return;
    G.queue.delete(el);
    if (G.ro) { try { G.ro.unobserve(el); } catch { /* ignore */ } }
    try {
      el.style.removeProperty('-webkit-backdrop-filter');
      el.style.removeProperty('backdrop-filter');
      el.classList.remove('sg-liquid');
      el.removeAttribute('data-sg-kind');
    } catch { /* ignore */ }
    G.entries.delete(el);
  }

  /* 清理已经离开 DOM 或不再符合白名单/可见条件的浮层：取消监听、清掉内联模糊并回收不再引用的滤镜 */
  function prune() {
    for (const el of Array.from(G.entries.keys())) {
      if (!el.isConnected || !kindForElement(el) || !isVisibleNow(el)) unregister(el);
    }
    gcFilters();
  }

  function applyTo(el) {
    if (G.suspended || isGlassBlocked()) return;
    const st = G.entries.get(el);
    if (!st || !el.isConnected) return;
    if (!kindForElement(el) || !isVisibleNow(el)) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    if (w < 8 || h < 8) return;
    const cs = getComputedStyle(el);
    const rawR = parseFloat(cs.borderTopLeftRadius) || 0;
    const radius = clamp(rawR, 0, Math.min(w, h) / 2);
    const cfgFn = KINDS[st.kind] || KINDS.float;
    let geom = cfgFn(w, h);
    if (st.kind === 'chrome' || st.kind === 'float') { const tb = readTokenBlurSat(st.kind); geom = { ...geom, blur: tb.blur, sat: tb.sat }; }
    const lv = G.level || 'full';
    if (lv === 'lite') {
      // 轻量档：不做边缘折射贴图与 SVG 滤镜，只保留一层很轻的背景模糊
      const lb = clamp(Math.round(geom.blur * 0.42), 3, 7);
      const value = `blur(${lb}px) saturate(108%)`;
      if (el.style.getPropertyValue('backdrop-filter') === value) return;
      st.key = '';
      el.style.setProperty('-webkit-backdrop-filter', value);
      el.style.setProperty('backdrop-filter', value);
      return;
    }
    if (!G.svgLensEnabled) {
      // 渲染减负：常驻与浮层玻璃直接使用 Token 模糊（L1 blur(24px) saturate(140%) / L2 blur(32px) saturate(140%)），
      // 不挂载实时 SVG 位移折射滤镜，避免背景变化时整面 feDisplacementMap 重采样；边缘高光由静态 inset 描边承载。
      const value = 'blur(' + geom.blur + 'px) saturate(' + geom.sat + '%)';
      st.w = w; st.h = h;
      const tkKey = 'token:' + value;
      st.key = tkKey;
      if (el.style.getPropertyValue('backdrop-filter') !== value) {
        el.style.setProperty('-webkit-backdrop-filter', value);
        el.style.setProperty('backdrop-filter', value);
      }
      return;
    }
    if (lv === 'balanced') {
      // 均衡档：边缘折射宽度 / 位移与模糊都适当收敛，观感接近完整档但 GPU 负担更低
      geom = {
        bezel: geom.bezel * 0.86,
        disp: geom.disp * 0.55,
        blur: Math.max(4, Math.round(geom.blur * 0.8)),
        sat: geom.sat,
      };
    }
    const bezel = Math.round(geom.bezel * 2) / 2;
    const disp = Math.round(geom.disp * 10) / 10;
    // 尺寸 / 圆角按 2px、0.5px 量化后再做缓存键：同档浮层（不同文案宽度的菜单）尽量复用同一张位移图
    const qw = Math.max(8, Math.round(w / 2) * 2);
    const qh = Math.max(8, Math.round(h / 2) * 2);
    const qr = Math.round(radius * 2) / 2;
    const key = `${qw}x${qh}|${qr.toFixed(1)}|${bezel}|${disp}|${geom.blur}|${geom.sat}`;
    if (st.key === key) return;
    let flt = G.filters.get(key);
    if (!flt) {
      const url = buildMapUrl(qw, qh, qr, bezel);
      flt = createFilter(key, { disp }, url);
    }
    st.key = key;
    st.w = w;
    st.h = h;
    st.bezel = bezel;
    st.disp = disp;
    const value = `url(#${flt.id}) blur(${geom.blur}px) saturate(${geom.sat}%)`;
    el.style.setProperty('-webkit-backdrop-filter', value);
    el.style.setProperty('backdrop-filter', value);
  }

  function scheduleBuild(el) {
    if (G.suspended || isGlassBlocked() || !el.isConnected) return;
    G.queue.add(el);
    if (G.buildRaf) return;
    G.buildRaf = requestAnimationFrame(() => {
      G.buildRaf = 0;
      if (G.suspended || isGlassBlocked()) { G.queue.clear(); return; }
      const list = Array.from(G.queue);
      G.queue.clear();
      for (const node of list) applyTo(node);
    });
  }

  function register(el, kind) {
    if (G.suspended || isGlassBlocked() || !kind) return;
    const prev = G.entries.get(el);
    if (prev) {
      if (prev.kind !== kind) { prev.kind = kind; prev.key = ''; scheduleBuild(el); }
      return;
    }
    el.classList.add('sg-liquid');
    el.setAttribute('data-sg-kind', kind);
    G.entries.set(el, { kind, w: 0, h: 0, key: '', ro: null });
    if (G.ro) {
      try { G.ro.observe(el); } catch { /* ignore */ }
    }
    scheduleBuild(el);
  }

  function scan() {
    G.scanRaf = 0;
    TOKEN_BLUR_CACHE.t = 0;
    if (G.suspended || isGlassBlocked()) return;
    prune();
    const list = document.querySelectorAll(WATCH_SEL);
    for (const el of list) {
      if (!isVisibleNow(el)) continue;
      const kind = kindForElement(el);
      if (kind) register(el, kind);
    }
    gcFilters();
  }

  function scheduleScan() {
    if (G.suspended || G.scanRaf) return;
    if (isGlassBlocked()) {
      // 进入性能模式 / 关玻璃 / Poweramp 时若已有注册项，兜底清理一次内联模糊
      if (G.entries.size) {
        for (const el of Array.from(G.entries.keys())) unregister(el);
        gcFilters();
      }
      return;
    }
    G.scanRaf = requestAnimationFrame(scan);
  }

  /* v5.25：后台低内存模式 —— 断开监听、清空队列并回收所有透镜滤镜 / 内联 backdrop-filter，恢复时重新扫描重建
     监听 class / hidden / aria-hidden / data-fairy-theme-kind 属性变化，确保面板关闭或切皮肤时立即撤销内联模糊 */
  function observeMutations() {
    try {
      if (G.mo) G.mo.disconnect();
    } catch { /* ignore */ }
    try {
      G.mo = new MutationObserver((muts) => {
        if (G.suspended) return;
        let hit = false;
        for (const m of muts) {
          if (m.type === 'attributes') { hit = true; break; }
          for (const n of m.addedNodes) {
            if (n.nodeType === 1 && mayContainGlass(n)) { hit = true; break; }
          }
          if (hit) break;
          for (const n of m.removedNodes) {
            if (n.nodeType === 1 && mayContainGlass(n)) { hit = true; break; }
          }
          if (hit) break;
        }
        if (hit) scheduleScan();
      });
      G.mo.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['class', 'hidden', 'aria-hidden', 'data-fairy-theme-kind'],
      });
    } catch { /* ignore */ }
  }

  function suspend() {
    if (G.suspended) return;
    G.suspended = true;
    if (G.scanRaf) { cancelAnimationFrame(G.scanRaf); G.scanRaf = 0; }
    if (G.buildRaf) { cancelAnimationFrame(G.buildRaf); G.buildRaf = 0; }
    G.queue.clear();
    if (G.mo) {
      try { G.mo.disconnect(); } catch { /* ignore */ }
      G.mo = null;
    }
    for (const el of Array.from(G.entries.keys())) unregister(el);
    for (const key of Array.from(G.filters.keys())) removeFilter(key);
  }

  function resume() {
    if (!G.suspended || isGlassBlocked()) return;
    // 「关闭」档位下不恢复液态玻璃（由 CSS 接管为纯色面板）
    if (G.level === 'off') return;
    G.suspended = false;
    observeMutations();
    scan();
  }

  /* v5.32：切换毛玻璃档位。返回本次实际生效的档位 */
  function setLevel(level) {
    const lv = GLASS_LEVELS.includes(level) ? level : 'full';
    const prev = G.level;
    G.level = lv;
    document.documentElement.dataset.glass = lv;
    if (isGlassBlocked()) { suspend(); return lv; }
    if (lv === prev) return lv;
    if (lv === 'off') {
      suspend();
      return lv;
    }
    if (prev === 'off') {
      // 从「关闭」切回：重新扫描并注册（若此时仍处于后台低内存暂停，则由 app 恢复时再 resume）
      G.suspended = false;
      observeMutations();
      scan();
      scheduleScan();
      return lv;
    }
    // 完整 ⇄ 均衡 ⇄ 轻量：清掉旧滤镜缓存与内联值后按新参数重算
    for (const key of Array.from(G.filters.keys())) removeFilter(key);
    for (const el of G.entries.keys()) {
      try {
        el.style.removeProperty('-webkit-backdrop-filter');
        el.style.removeProperty('backdrop-filter');
      } catch { /* ignore */ }
      scheduleBuild(el);
    }
    return lv;
  }

  /* 轻量判断一个新增 / 移除的子树里是否可能有玻璃目标。
     不直接用 querySelector 扫整棵子树：打开 500 首歌单时一次性插入 1.7 万个节点，
     逐节点 querySelector 会把 MutationObserver 回调本身拖成明显长帧。
     小范围浮层走完整遍历；遇到歌曲行 / 大列表直接跳过（列表里不会出现玻璃浮层）。 */
  function mayContainGlass(root) {
    if (!root || root.nodeType !== 1) return false;
    if (root.matches && (root.matches(WATCH_SEL) || (root.classList && root.classList.contains('sg-liquid')))) return true;
    if (root.closest && root.closest('.song-row')) return false;
    let budget = 140;
    const stack = [root];
    while (stack.length && budget > 0) {
      const el = stack.pop();
      for (let c = el.firstElementChild; c; c = c.nextElementSibling) {
        if (c.classList && c.classList.contains('song-row')) continue;
        if (c.matches && (c.matches(WATCH_SEL) || (c.classList && c.classList.contains('sg-liquid')))) return true;
        if (c.firstElementChild) stack.push(c);
        if (--budget <= 0) return false;
      }
    }
    return false;
  }

  function init() {
    if (G.inited) return;
    G.inited = true;
    G.ro = new ResizeObserver((entries) => {
      for (const e of entries) {
        if (G.entries.has(e.target)) scheduleBuild(e.target);
      }
    });
    if (isGlassBlocked()) {
      G.suspended = true; // 首帧即 perf-mode / 关玻璃 / Poweramp：不扫描、不挂 MutationObserver，直到恢复再 resume
      document.documentElement.dataset.glass = document.documentElement.dataset.glass || 'full';
      return;
    }
    scan();
    observeMutations();
    // 兜底：应用启动完成后延迟补扫一次（捕获初始化后才插入的浮层）
    setTimeout(scheduleScan, 500);
    setTimeout(scheduleScan, 2000);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();

  window.SonaGlass = {
    scan: scheduleScan,
    suspend,
    resume,
    setLevel,
    getLevel() { return G.level; },
    setLens(on) {
      G.svgLensEnabled = !!on;
      for (const [el, st] of G.entries.entries()) {
        st.key = '';
        if (!G.svgLensEnabled) {
          // 切回纯 Token 模糊时清理可能残留的位移滤镜引用缓存
          st.disp = 0;
        }
      }
      scheduleScan();
      for (const el of Array.from(G.entries.keys())) scheduleBuild(el);
      if (!G.svgLensEnabled) {
        for (const key of Array.from(G.filters.keys())) removeFilter(key);
      }
    },
    refresh() {
      if (G.suspended) return;
      for (const el of G.entries.keys()) scheduleBuild(el);
      scheduleScan();
    },
    debug() {
      return Array.from(G.entries.entries()).map(([el, st]) => ({
        sel: el.id ? `#${el.id}` : `.${Array.from(el.classList).filter((c) => c !== 'sg-liquid').join('.')}`,
        kind: st.kind,
        w: st.w, h: st.h, bezel: st.bezel, disp: st.disp,
        filter: st.key ? (G.filters.get(st.key) || {}).id : '',
        bf: el.style.backdropFilter || '',
      }));
    },
    get filters() { return G.filters.size; },
    get suspended() { return G.suspended; },
  };
})();