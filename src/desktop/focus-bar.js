/* ==========================================================================
 * Fairy Music — 歌词页收起布局（np-focus）多形态播放栏
 * 7 套可切换方案：流光胶囊 / 发丝地平线 / 封面圆环 / 封面水瓶 / 袖珍液柱轨 / 圆角码头坞 / 经典波浪（旧版）
 * 核心原则：切歌、播放、爱心、循环、音量、恢复界面全部复用原 DOM 节点（原位记录 + 移入槽位 + 退出还原），
 * 不重新绑定底层播放函数，不改变节点 id 与内部事件，退出收起或切回经典波浪时 100% 原样还原。
 * ========================================================================== */

export const NP_FOCUS_BAR_STYLES = Object.freeze(['capsule', 'horizon', 'cover-ring', 'bottle', 'pod', 'island', 'wave']);

export const NP_FOCUS_BAR_META = Object.freeze({
  capsule: {
    label: '流光胶囊',
    fullName: '底线流光胶囊',
    desc: '底部居中细胶囊，平时精简、悬停展开音量与队列控制',
    icon: 'sliders',
  },
  horizon: {
    label: '发丝地平线',
    fullName: '地平线发丝线',
    desc: '一条细线配时间读数，鼠标靠近才浮现圆形播放键',
    icon: 'lyrics',
  },
  'cover-ring': {
    label: '封面圆环',
    fullName: '封面圆环控制',
    desc: '封面外圈圆环就是进度条，点击圆环可直接跳转播放进度',
    icon: 'disc',
  },
  bottle: {
    label: '封面水瓶',
    fullName: '封面液体水瓶',
    desc: '液体随进度在封面里不断上升，点击或上下拖动封面水位即可跳进度，控制栏放在封面外',
    icon: 'bottle',
  },
  pod: {
    label: '袖珍液柱轨',
    fullName: '袖珍液柱轨',
    desc: '停靠屏幕右缘的竖向液体进度轨，不占歌词与封面之间空间',
    icon: 'wave',
  },
  island: {
    label: '码头坞',
    fullName: '圆角码头坞',
    desc: '底部宽控制台，歌名歌手、进度、音量与队列一目了然',
    icon: 'grid',
  },
  wave: {
    label: '经典波浪',
    fullName: '经典液体波浪（旧版）',
    desc: '原有位于封面与歌词之间的竖向液体波浪进度与悬浮胶囊',
    icon: 'more',
  },
});

export function clampRatio(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

export function ratioToSeconds(ratio, duration) {
  const d = Number(duration);
  if (!Number.isFinite(d) || d <= 0) return 0;
  return clampRatio(ratio) * d;
}

/** 封面水瓶：由光标相对封面顶部的纵向位置换算水位比例（越靠上水位越高） */
export function bottleRatioFromClientY(clientY, coverTop, coverHeight) {
  const h = Number(coverHeight);
  const y = Number(clientY);
  const t = Number(coverTop);
  if (!Number.isFinite(h) || h <= 0 || !Number.isFinite(y) || !Number.isFinite(t)) return 0;
  return clampRatio(1 - (y - t) / h);
}

/**
 * 正弦水波路径生成（标准 cubic Hermite 精确导数匹配转三次贝塞尔，4 段每波长）：
 * 建模思路参考 BSD-3-Clause ecomfe/echarts-liquidfill（Baidu Inc.，https://github.com/ecomfe/echarts-liquidfill）
 * 的 wavelength/phase/amplitude 参数化水波；这里按 Hermite 插值恒等式 P1=P0+d/3, P2=P3-m1/3 独立实现，
 * 波峰/波谷圆润光滑，且 amp/phase 连续可插值，左右端点严格周期闭合。
 */
export function buildSineWavePaths({ amplitude = 7.2, phase = 0, wavelength = 80, viewWidth = 480, baseY = 16, bottomY = 32 } = {}) {
  const L = Math.max(8, Number(wavelength) || 80);
  const W = Math.max(L * 2, Number(viewWidth) || 480);
  const amp = Math.max(0, Number(amplitude) || 0);
  const ph = Number(phase) || 0;
  const base = Number(baseY) || 0;
  const k = (Math.PI * 2) / L;
  const count = Math.max(4, Math.round(W / (L / 4)));
  const sx = W / count; // 精确整除 W，保证相邻 C 段首尾相接
  const f2 = (n) => Math.round(n * 100) / 100;
  const yAt = (x) => base - amp * Math.sin(ph + k * x);
  const dyAt = (x) => -amp * k * Math.cos(ph + k * x); // dy/dx
  let lineD = '';
  for (let i = 0; i < count; i++) {
    const x0 = i * sx;
    const x1 = i === count - 1 ? W : (i + 1) * sx;
    const y0 = yAt(x0);
    const y1 = yAt(x1);
    const c1x = x0 + sx / 3;
    const c1y = y0 + (dyAt(x0) * sx) / 3;
    const c2x = x1 - sx / 3;
    const c2y = y1 - (dyAt(x1) * sx) / 3;
    if (i === 0) lineD += `M${f2(x0)} ${f2(y0)}`;
    lineD += `C${f2(c1x)} ${f2(c1y)} ${f2(c2x)} ${f2(c2y)} ${f2(x1)} ${f2(y1)}`;
  }
  const fillD = `${lineD}L${f2(W)} ${f2(bottomY)}L0 ${f2(bottomY)}Z`;
  return { fillD, lineD };
}

/* 3 层不同屏幕波长（viewBox 宽 480，半宽 240 均为各自波长整数倍，保证 translateX(-50%) 循环无缝）
 * 7.3s / 11.9s / 5.3s 互质级周期让波峰干涉图样长时间不重复；层深配色由浅浪沫到主色水体递进 */
const BOTTLE_WAVE_LAYERS = [
  { cls: 'np-fb-bw-back', wavelength: 120, phase: 1.35, ampScale: 0.78, dur: 11.9 }, // 长涌浅浪沫层（慢速、最大波长）
  { cls: 'np-fb-bw-mid', wavelength: 80, phase: 2.7, ampScale: 0.92, dur: 7.3 },      // 中层过渡浪（中速、中波长）
  { cls: 'np-fb-bw-front', wavelength: 60, phase: 0, ampScale: 1.0, dur: 5.3, glint: true }, // 前景主浪（快、细高光描边与 liquid 主体同色无缝衔接）
];

/**
 * 与 SVG <rect> 的 stroke-dasharray 起点对齐的周长比例计算：
 * 起点为左上圆角末端 (pad + r, pad)，沿上边向右顺时针绕行一周。
 * 用于点击封面圆环任意位置跳转对应进度。
 */
export function rectRingSeekRatio(localX, localY, width, height, pad = 6, radius = 24) {
  const W = Math.max(8, width - 2 * pad);
  const H = Math.max(8, height - 2 * pad);
  const r = Math.max(0, Math.min(radius, W / 2, H / 2));
  const straightT = Math.max(0, W - 2 * r);
  const straightR = Math.max(0, H - 2 * r);
  const arc = (Math.PI * r) / 2;
  const P = 2 * (straightT + straightR) + 4 * arc;
  if (P <= 0) return 0;

  const px = Number(localX) - pad;
  const py = Number(localY) - pad;
  if (!Number.isFinite(px) || !Number.isFinite(py)) return 0;

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  // 线段投影：起止点 (x1,y1)->(x2,y2)，返回线段内参数 u (0..1) 与距离平方
  const lineDist = (x1, y1, x2, y2) => {
    const dx = x2 - x1, dy = y2 - y1;
    const len2 = dx * dx + dy * dy || 1;
    const u = clamp(((px - x1) * dx + (py - y1) * dy) / len2, 0, 1);
    const qx = x1 + u * dx, qy = y1 + u * dy;
    return { u, d2: (px - qx) ** 2 + (py - qy) ** 2 };
  };
  // 圆弧投影：圆心 (cx,cy)，角度 a0->a1（顺时针递增，范围 <= π/2），返回弧内参数 u 与距离平方
  const arcDist = (cx, cy, a0, a1) => {
    let a = Math.atan2(py - cy, px - cx);
    const TAU = Math.PI * 2;
    while (a < a0) a += TAU;
    while (a > a0 + TAU) a -= TAU;
    const span = a1 - a0;
    let u = Math.max(0, Math.min(1, (a - a0) / (span || 1)));
    if (a < a0 || a > a1) {
      const dS = (px - (cx + r * Math.cos(a0))) ** 2 + (py - (cy + r * Math.sin(a0))) ** 2;
      const dE = (px - (cx + r * Math.cos(a1))) ** 2 + (py - (cy + r * Math.sin(a1))) ** 2;
      u = dS <= dE ? 0 : 1;
    }
    const ang = a0 + u * span;
    const qx = cx + r * Math.cos(ang), qy = cy + r * Math.sin(ang);
    return { u, d2: (px - qx) ** 2 + (py - qy) ** 2 };
  };

  const pieces = [
    { start: 0, len: straightT, fn: () => lineDist(r, 0, W - r, 0) },
    { start: straightT, len: arc, fn: () => arcDist(W - r, r, -Math.PI / 2, 0) },
    { start: straightT + arc, len: straightR, fn: () => lineDist(W, r, W, H - r) },
    { start: straightT + arc + straightR, len: arc, fn: () => arcDist(W - r, H - r, 0, Math.PI / 2) },
    { start: straightT + 2 * arc + straightR, len: straightT, fn: () => lineDist(W - r, H, r, H) },
    { start: 2 * straightT + 2 * arc + straightR, len: arc, fn: () => arcDist(r, H - r, Math.PI / 2, Math.PI) },
    { start: 2 * straightT + 3 * arc + straightR, len: straightR, fn: () => lineDist(0, H - r, 0, r) },
    { start: 2 * straightT + 3 * arc + 2 * straightR, len: arc, fn: () => arcDist(r, r, Math.PI, Math.PI * 1.5) },
  ];
  let best = { d2: Infinity, s: 0 };
  for (const p of pieces) {
    const hit = p.fn();
    const sFinal = Math.max(0, Math.min(p.len, hit.u * p.len));
    if (hit.d2 < best.d2) best = { d2: hit.d2, s: p.start + sFinal };
  }
  return clampRatio(best.s / P);
}

export function formatTimeText(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const pad = (v) => String(v).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(r)}` : `${m}:${pad(r)}`;
}

export function createNpFocusBarController(bridge) {
  const rootEl = bridge.rootEl;
  if (!rootEl) throw new Error('npFocusBar 缺少 #nowplaying 根节点');
  const $ = (sel, base = document) => (base || document).querySelector(sel);

  let active = false;
  let mounted = false;
  let styleKey = 'capsule';
  let barEl = null;
  let shellEl = null;
  let seekEl = null;
  let railEl = null;
  let tcurEl = null;
  let tdurEl = null;
  let styleBtn = null;
  let styleMenu = null;
  let waveSwitch = null;
  let waveMenu = null;
  let openMenuEl = null;
  let volWrap = null;
  let volRange = null;
  let metaTitle = null;
  let metaArtist = null;
  let metaCover = null;
  let ringLayer = null;
  let ringSvg = null;
  let ringBaseRect = null;
  let ringFillRect = null;
  let ringHitPath = null;
  let ringRO = null;
  let ringSettleTimer = 0;
  let ringDrag = null;
  let bottleLayer = null;
  let bottleWater = null;
  let bottleHit = null;
  let bottleRO = null;
  let bottleSettleTimer = 0;
  let bottleFrameTimer = 0;
  let bottleDrag = null;
  let bottleWaveItems = [];
  let bottleAmp = 2.6;
  let bottleAmpRaf = 0;
  let bottleAmpAfterImpulse = false;
  let bottlePlayObserver = null;

  const savedNodes = []; // { key, el, parent, nextSibling }
  let moveRecords = []; // 当次移入时的还原点（与 savedNodes 同步记录）

  let idleTimer = 0;
  let menuEscHandler = null;
  let currentRatio = 0;
  let drawnRatio = 0;
  let seekDrag = null;

  const readPreferredStyle = () => {
    const s = bridge.getSettings ? bridge.getSettings() : {};
    const v = s && s.npFocusBarStyle;
    return NP_FOCUS_BAR_STYLES.includes(v) ? v : 'capsule';
  };

  /* ---------------- 构建模块自有 DOM ---------------- */
  function buildBarDom() {
    barEl = document.createElement('div');
    barEl.id = 'npFocusBar';
    barEl.className = 'np-fb';
    barEl.dataset.style = styleKey;
    barEl.setAttribute('aria-label', '收起布局播放栏');

    shellEl = document.createElement('div');
    shellEl.className = 'np-fb-shell';
    shellEl.setAttribute('role', 'toolbar');
    shellEl.setAttribute('aria-label', '播放控制');
    shellEl.innerHTML = `
      <div class="np-fb-meta">
        <span class="np-fb-meta-cover"><img class="np-fb-meta-img" alt="" draggable="false"></span>
        <span class="np-fb-meta-text"><b class="np-fb-meta-title"></b><small class="np-fb-meta-artist"></small></span>
      </div>
      <span class="np-fb-slot np-fb-s-prev" data-slot="prev"></span>
      <span class="np-fb-slot np-fb-s-play" data-slot="play"></span>
      <span class="np-fb-slot np-fb-s-next" data-slot="next"></span>
      <div class="np-fb-seek" role="slider" tabindex="0" aria-label="播放进度" aria-valuemin="0" aria-valuemax="1000" aria-valuenow="0">
        <span class="np-fb-tcur">0:00</span>
        <span class="np-fb-rail"><i class="np-fb-rail-fill"></i><b class="np-fb-rail-dot"></b></span>
        <span class="np-fb-tdur">0:00</span>
      </div>
      <span class="np-fb-slot np-fb-s-heart" data-slot="heart"></span>
      <span class="np-fb-slot np-fb-s-repeat" data-slot="repeat"></span>
      <span class="np-fb-vol-wrap">
        <span class="np-fb-slot np-fb-s-vol" data-slot="vol"></span>
        <span class="np-fb-vol-pop" role="group" aria-label="音量调节"><input type="range" class="np-fb-vol-range" min="0" max="100" step="1" value="85" aria-label="音量"></span>
      </span>
      <span class="np-fb-slot np-fb-s-queue" data-slot="queue"></span>
      <button type="button" class="np-fb-style-btn" title="切换收起播放栏样式" aria-label="切换收起播放栏样式" aria-haspopup="true" aria-expanded="false"></button>
      <span class="np-fb-slot np-fb-s-restore" data-slot="restore"></span>
    `;
    barEl.appendChild(shellEl);

    styleBtn = $('.np-fb-style-btn', shellEl);
    const iconFn = typeof window.icon === 'function' ? window.icon : () => '';
    styleBtn.innerHTML = iconFn('palette') || iconFn('sliders') || iconFn('settings');

    const buildMenuHtml = () => `<div class="np-fb-menu-head">收起播放栏样式</div>` + NP_FOCUS_BAR_STYLES.map((k) => {
      const m = NP_FOCUS_BAR_META[k];
      return `<button type="button" class="np-fb-menu-item" role="menuitemradio" aria-checked="false" data-bar-style="${k}">
        <span class="np-fb-menu-ic">${iconFn(m.icon)}</span>
        <span class="np-fb-menu-txt"><b>${m.label}</b><small>${m.desc}</small></span>
        <span class="np-fb-menu-check">${iconFn('check')}</span>
      </button>`;
    }).join('');

    styleMenu = document.createElement('div');
    styleMenu.className = 'np-fb-style-menu';
    styleMenu.setAttribute('role', 'menu');
    styleMenu.setAttribute('aria-label', '收起播放栏样式');
    styleMenu.hidden = true;
    styleMenu.innerHTML = buildMenuHtml();
    barEl.appendChild(styleMenu);

    rootEl.appendChild(barEl);

    /* 经典波浪外置切换入口：wave 模式下原 8 个按钮原位保留，单独给一枚常驻可见的样式胶囊 + 菜单，
       不再藏在隐藏的 #npFocusBar 或悬停才显示的 #npWaveHud 里，彻底根治「切到经典波浪就切不走」。 */
    waveSwitch = document.createElement('button');
    waveSwitch.type = 'button';
    waveSwitch.id = 'npFbWaveBtn';
    waveSwitch.className = 'np-fb-wave-btn';
    waveSwitch.setAttribute('aria-haspopup', 'true');
    waveSwitch.setAttribute('aria-expanded', 'false');
    waveSwitch.setAttribute('aria-label', '切换收起播放栏样式');
    waveSwitch.title = '当前为经典波浪，点击切换其他收起播放栏样式';
    waveSwitch.innerHTML = `${iconFn('palette') || iconFn('sliders') || iconFn('settings')}<span>经典波浪 · 换样式</span>`;
    waveSwitch.hidden = true;
    rootEl.appendChild(waveSwitch);

    waveMenu = document.createElement('div');
    waveMenu.id = 'npFbWaveMenu';
    waveMenu.className = 'np-fb-style-menu np-fb-wave-menu';
    waveMenu.setAttribute('role', 'menu');
    waveMenu.setAttribute('aria-label', '收起播放栏样式');
    waveMenu.hidden = true;
    waveMenu.innerHTML = buildMenuHtml();
    rootEl.appendChild(waveMenu);

    /* 封面水瓶液体层：插入 #npArt 内部随封面圆角裁切，水位纯 transform: translate3d 驱动 */
    bottleLayer = document.createElement('div');
    bottleLayer.className = 'np-fb-bottle-layer';
    bottleLayer.hidden = true;
    bottleLayer.innerHTML = `
      <div class="np-fb-bottle-water" aria-hidden="true">
        <div class="np-fb-bottle-slosh">
          <div class="np-fb-bottle-body">
            <i class="np-fb-bub np-fb-bub-1"></i>
            <i class="np-fb-bub np-fb-bub-2"></i>
            <i class="np-fb-bub np-fb-bub-3"></i>
            <i class="np-fb-bub np-fb-bub-4"></i>
            <i class="np-fb-bub np-fb-bub-5"></i>
            <i class="np-fb-bub np-fb-bub-6"></i>
            <i class="np-fb-bub np-fb-bub-7"></i>
            <i class="np-fb-bub np-fb-bub-8"></i>
          </div>
          <div class="np-fb-bottle-depth"></div>
          <div class="np-fb-bottle-sheen"></div>
          <svg class="np-fb-bottle-wave np-fb-bw-back" viewBox="0 0 480 32" preserveAspectRatio="none"><path/></svg>
          <svg class="np-fb-bottle-wave np-fb-bw-mid" viewBox="0 0 480 32" preserveAspectRatio="none"><path/></svg>
          <svg class="np-fb-bottle-wave np-fb-bw-front" viewBox="0 0 480 32" preserveAspectRatio="none"><path/></svg>
          <svg class="np-fb-bottle-wave np-fb-bw-glint" viewBox="0 0 480 32" preserveAspectRatio="none">
            <path vector-effect="non-scaling-stroke" fill="none" d=""/>
          </svg>
        </div>
      </div>
      <div class="np-fb-bottle-hit" role="slider" tabindex="0" aria-label="封面水位播放进度" aria-valuemin="0" aria-valuemax="1000" aria-valuenow="0" title="点击或上下拖动水位调整播放进度"></div>
    `;
    bottleWater = bottleLayer.querySelector('.np-fb-bottle-water');
    bottleHit = bottleLayer.querySelector('.np-fb-bottle-hit');
    initBottleWaveSurfaces();

    seekEl = $('.np-fb-seek', barEl);
    railEl = $('.np-fb-rail', barEl);
    tcurEl = $('.np-fb-tcur', barEl);
    tdurEl = $('.np-fb-tdur', barEl);
    volWrap = $('.np-fb-vol-wrap', barEl);
    volRange = $('.np-fb-vol-range', barEl);
    metaTitle = $('.np-fb-meta-title', barEl);
    metaArtist = $('.np-fb-meta-artist', barEl);
    metaCover = $('.np-fb-meta-img', barEl);

    /* 封面圆环层：插入到 #npArtwrap 内部，自动跟随封面缩放与 FLIP 位移动画 */
    ringLayer = document.createElement('div');
    ringLayer.className = 'np-fb-ring-layer';
    ringLayer.hidden = true;
    ringSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    ringSvg.setAttribute('class', 'np-fb-ring-svg');
    ringSvg.setAttribute('aria-hidden', 'true');
    ringBaseRect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    ringFillRect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    ringHitPath = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    ringBaseRect.setAttribute('class', 'np-fb-ring-base');
    ringFillRect.setAttribute('class', 'np-fb-ring-fill');
    ringFillRect.setAttribute('pathLength', '100');
    ringFillRect.setAttribute('stroke-dasharray', '100');
    ringFillRect.setAttribute('stroke-dashoffset', '100');
    ringHitPath.setAttribute('class', 'np-fb-ring-hit');
    ringHitPath.setAttribute('fill-rule', 'evenodd');
    ringHitPath.setAttribute('d', '');
    ringSvg.append(ringBaseRect, ringFillRect, ringHitPath);
    ringLayer.appendChild(ringSvg);
    ringLayer.hidden = true;
    bindRingEvents();
    bindBottleEvents();

    bindEvents();
  }

  function buildSettingsDom() {
    const anchorGroup = document.querySelector('.set-group-np-layout');
    if (!anchorGroup || !anchorGroup.parentElement) return;
    if (document.getElementById('setNpFocusBarGroup')) return;
    const group = document.createElement('div');
    group.className = 'set-group set-group-np-layout set-group-np-bar';
    group.id = 'setNpFocusBarGroup';
    const seg = document.createElement('div');
    seg.className = 'segmented focus-layout-seg';
    seg.id = 'setNpFocusBarStyle';
    seg.setAttribute('role', 'radiogroup');
    seg.setAttribute('aria-label', '收起播放栏样式');
    seg.innerHTML = NP_FOCUS_BAR_STYLES.map((k) => `<button type="button" data-bar-style="${k}" title="${NP_FOCUS_BAR_META[k].desc}">${NP_FOCUS_BAR_META[k].label}</button>`).join('');
    group.innerHTML = `
      <div class="set-row">
        <div class="set-grow">
          <div class="set-title">收起播放栏样式 <span class="set-state" id="setNpBarState"></span></div>
          <div class="set-desc">歌词页收起后的底部控制形式；在收起页面悬停底栏点调色板图标也能随时切换</div>
        </div>
      </div>`;
    group.appendChild(seg);
    anchorGroup.insertAdjacentElement('afterend', group);
    seg.addEventListener('click', (ev) => {
      const b = ev.target && ev.target.closest ? ev.target.closest('[data-bar-style]') : null;
      if (!b) return;
      setStyle(b.dataset.barStyle, { persist: true });
    });
  }

  /* ---------------- 原位移动与还原 ---------------- */
  const SLOT_SELECTOR_MAP = {
    prev: '[data-slot="prev"]',
    play: '[data-slot="play"]',
    next: '[data-slot="next"]',
    heart: '[data-slot="heart"]',
    repeat: '[data-slot="repeat"]',
    vol: '[data-slot="vol"]',
    queue: '[data-slot="queue"]',
    restore: '[data-slot="restore"]',
  };

  function captureInitialParents() {
    if (savedNodes.length) return;
    const ids = {
      prev: '#npFPrev',
      play: '#npFPlay',
      next: '#npFNext',
      heart: '#npFHeart',
      repeat: '#npRepeat',
      vol: '#npVolBtn',
      queue: '#npQueueBtn',
      restore: '#npRestoreBtn',
    };
    for (const key of Object.keys(ids)) {
      const el = document.querySelector(ids[key]);
      if (!el || !el.parentNode) continue;
      savedNodes.push({ key, el, parent: el.parentNode, nextSibling: el.nextSibling });
    }
  }

  function mountSlots() {
    captureInitialParents();
    if (mounted || !shellEl) return;
    moveRecords = savedNodes.map((r) => ({ el: r.el, parent: r.el.parentNode || r.parent, nextSibling: r.el.nextSibling }));
    for (const rec of savedNodes) {
      const slot = $(SLOT_SELECTOR_MAP[rec.key], shellEl);
      if (slot) slot.appendChild(rec.el);
    }
    mounted = true;
    syncMeta(true);
    syncVolumeUi();
  }

  function restoreSlots() {
    if (!mounted) return;
    for (let i = moveRecords.length - 1; i >= 0; i--) {
      const r = moveRecords[i];
      try {
        if (r.parent && r.el) {
          if (r.nextSibling && r.nextSibling.parentNode === r.parent) r.parent.insertBefore(r.el, r.nextSibling);
          else r.parent.appendChild(r.el);
        }
      } catch { /* ignore */ }
    }
    moveRecords = [];
    mounted = false;
  }

  /* ---------------- 封面圆环 ---------------- */
  function resolveRingCornerRadius(cs, w, h) {
    const raw = String(cs && cs.borderTopLeftRadius || '');
    const val = parseFloat(raw);
    if (!Number.isFinite(val) || val <= 0) return Math.min(w, h) / 2;
    if (raw.includes('%')) return Math.min(w, h) * Math.min(50, val) / 100;
    return val;
  }

  function updateRingGeometry() {
    if (!ringLayer || ringLayer.hidden) return;
    const wrap = document.getElementById('npArt');
    if (!wrap) return;
    const w = wrap.clientWidth || wrap.getBoundingClientRect().width;
    const h = wrap.clientHeight || wrap.getBoundingClientRect().height;
    if (w < 20 || h < 20) return;
    const cs = getComputedStyle(wrap);
    const isVinyl = document.documentElement.dataset.coverShape === 'vinyl';
    const brPx = isVinyl ? Math.min(w, h) / 2 : resolveRingCornerRadius(cs, w, h);
    const pad = 6;
    const bw = Math.max(8, w - pad * 2);
    const bh = Math.max(8, h - pad * 2);
    const rx = Math.max(6, Math.min(bw / 2, brPx - pad * 0.5));
    const ry = Math.max(6, Math.min(bh / 2, brPx - pad * 0.5));
    ringSvg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    for (const r of [ringBaseRect, ringFillRect]) {
      r.setAttribute('x', String(pad));
      r.setAttribute('y', String(pad));
      r.setAttribute('width', String(bw));
      r.setAttribute('height', String(bh));
      r.setAttribute('rx', String(rx));
      r.setAttribute('ry', String(ry));
    }
    // 命中区域只覆盖圆环外侧一圈环带（环内点击穿透到封面本身）
    const innerPad = pad + 10;
    const iw = Math.max(4, w - innerPad * 2);
    const ih = Math.max(4, h - innerPad * 2);
    const irx = Math.max(2, rx - 10);
    const outerPad = Math.max(-6, pad - 9);
    const ow = w - outerPad * 2;
    const oh = h - outerPad * 2;
    const orx = rx + (pad - outerPad);
    const dOuter = `M ${outerPad + orx} ${outerPad} H ${outerPad + ow - orx} A ${orx} ${orx} 0 0 1 ${outerPad + ow} ${outerPad + orx} V ${outerPad + oh - orx} A ${orx} ${orx} 0 0 1 ${outerPad + ow - orx} ${outerPad + oh} H ${outerPad + orx} A ${orx} ${orx} 0 0 1 ${outerPad} ${outerPad + oh - orx} V ${outerPad + orx} A ${orx} ${orx} 0 0 1 ${outerPad + orx} ${outerPad} Z`;
    const dInner = `M ${innerPad + irx} ${innerPad} V ${innerPad + ih - irx} A ${irx} ${irx} 0 0 0 ${innerPad + irx} ${innerPad + ih} H ${innerPad + iw - irx} A ${irx} ${irx} 0 0 0 ${innerPad + iw} ${innerPad + ih - irx} V ${innerPad + irx} A ${irx} ${irx} 0 0 0 ${innerPad + iw - irx} ${innerPad} H ${innerPad + irx} A ${irx} ${irx} 0 0 0 ${innerPad} ${innerPad + irx} Z`;
    ringHitPath.setAttribute('d', `${dOuter} ${dInner}`);
    ringHitPath.dataset.geom = JSON.stringify({ w, h, pad, rx });
  }

  function isCoverVisibleNow() {
    if (document.documentElement.dataset.coverShape === 'bg') return false;
    const art = document.getElementById('npArt');
    if (!art || !art.isConnected) return false;
    // clientWidth/clientHeight 取布局尺寸，不受进入收起态 FLIP scale 变换影响
    if ((art.clientWidth || 0) < 40 || (art.clientHeight || 0) < 40) return false;
    let node = art;
    while (node && node !== rootEl) {
      const cs = getComputedStyle(node);
      if (cs.display === 'none' || cs.visibility === 'hidden') return false;
      node = node.parentElement;
    }
    return true;
  }

  function ringRatioFromEvent(e) {
    const wrap = document.getElementById('npArt');
    if (!wrap || !ringSvg) return 0;
    const r = ringSvg.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return 0;
    const w = parseFloat(ringSvg.getAttribute('viewBox').split(' ')[2]) || wrap.clientWidth;
    const h = parseFloat(ringSvg.getAttribute('viewBox').split(' ')[3]) || wrap.clientHeight;
    const x = (e.clientX - r.left) * (w / r.width);
    const y = (e.clientY - r.top) * (h / r.height);
    const cs = getComputedStyle(wrap);
    const brPx = document.documentElement.dataset.coverShape === 'vinyl' ? Math.min(w, h) / 2 : resolveRingCornerRadius(cs, w, h);
    const pad = 6;
    const rx = Math.max(6, Math.min(w - 2 * pad, h - 2 * pad, Math.min(w, h) / 2, brPx - pad * 0.5));
    return rectRingSeekRatio(x, y, w, h, pad, rx);
  }

  function bindRingEvents() {
    if (!ringHitPath) return;
    ringHitPath.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const d = bridge.getDuration ? Number(bridge.getDuration()) || 0 : 0;
      if (d <= 0) return;
      e.preventDefault();
      e.stopPropagation();
      ringDrag = { pointerId: e.pointerId, ratio: ringRatioFromEvent(e) };
      try { ringHitPath.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      ringFillRect.style.strokeDashoffset = (100 - ringDrag.ratio * 100).toFixed(3);
      pokeIdle();
    });
    ringHitPath.addEventListener('pointermove', (e) => {
      if (!ringDrag || e.pointerId !== ringDrag.pointerId) return;
      ringDrag.ratio = ringRatioFromEvent(e);
      ringFillRect.style.strokeDashoffset = (100 - ringDrag.ratio * 100).toFixed(3);
    });
    const finishRing = (e, commit) => {
      if (!ringDrag || e.pointerId !== ringDrag.pointerId) return;
      const ratio = ringRatioFromEvent(e);
      const d = bridge.getDuration ? Number(bridge.getDuration()) || 0 : 0;
      ringDrag = null;
      try { ringHitPath.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
      if (commit && d > 0 && bridge.seekTo) {
        bridge.seekTo(ratioToSeconds(ratio, d));
        currentRatio = ratio;
      }
      drawProgress(commit ? ratio : currentRatio, true);
      pokeIdle();
    };
    ringHitPath.addEventListener('pointerup', (e) => finishRing(e, true));
    ringHitPath.addEventListener('pointercancel', (e) => finishRing(e, false));
    // 防止圆环指针事件冒泡触发封面点击或拖动位移
    ringHitPath.addEventListener('click', (e) => { e.stopPropagation(); e.preventDefault(); });
    ringHitPath.addEventListener('dblclick', (e) => { e.stopPropagation(); e.preventDefault(); });
  }

  function syncRingVisibility() {
    const shouldShow = active && styleKey === 'cover-ring';
    if (!ringLayer || !ringSvg) return;
    clearTimeout(ringSettleTimer);
    if (shouldShow) {
      const wrap = document.getElementById('npArt');
      if (wrap && ringLayer.parentNode !== wrap) wrap.appendChild(ringLayer);
      const visible = isCoverVisibleNow();
      ringLayer.hidden = !visible;
      barEl.dataset.ringFallback = visible ? '0' : '1';
      if (visible) {
        updateRingGeometry();
        drawProgress(seekDrag ? seekDrag.ratio : currentRatio, true);
        if (!ringRO && typeof ResizeObserver !== 'undefined') {
          ringRO = new ResizeObserver(() => { if (active && styleKey === 'cover-ring') updateRingGeometry(); });
          if (wrap) ringRO.observe(wrap);
        }
      } else if (ringRO) {
        ringRO.disconnect();
        ringRO = null;
      }
      // 进入收起态布局过渡结束后复检一次，避免尺寸晚到导致漏判
      ringSettleTimer = setTimeout(() => {
        if (active && styleKey === 'cover-ring') syncRingVisibility();
      }, 480);
    } else {
      ringLayer.hidden = true;
      if (barEl) barEl.dataset.ringFallback = '0';
      if (ringRO) { ringRO.disconnect(); ringRO = null; }
    }
  }

  /* ---------------- 封面水瓶（液体上升 + 封面外控制栏） ---------------- */
  function ratioFromBottleEvent(e) {
    if (!bottleLayer) return 0;
    const host = bottleLayer.parentElement || bottleLayer;
    const r = host.getBoundingClientRect();
    return bottleRatioFromClientY(e.clientY, r.top, r.height);
  }

  function applyBottleRatio(r) {
    const ratio = clampRatio(r);
    if (bottleLayer) bottleLayer.style.setProperty('--bp', `${(ratio * 100).toFixed(2)}%`);
    if (bottleHit) {
      const d = bridge.getDuration ? Number(bridge.getDuration()) || 0 : 0;
      bottleHit.setAttribute('aria-valuenow', String(Math.round(ratio * 1000)));
      bottleHit.setAttribute('aria-valuetext', `${fmt(ratio * d)} / ${d > 0 ? fmt(d) : '0:00'}`);
    }
  }

  function bindBottleEvents() {
    if (!bottleHit || !bottleLayer) return;
    bottleHit.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const d = bridge.getDuration ? Number(bridge.getDuration()) || 0 : 0;
      if (d <= 0) return;
      e.preventDefault();
      e.stopPropagation();
      bottleDrag = { pointerId: e.pointerId, ratio: ratioFromBottleEvent(e) };
      try { bottleHit.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      bottleHit.classList.add('is-dragging');
      applyBottleRatio(bottleDrag.ratio);
      pokeIdle();
    });
    bottleHit.addEventListener('pointermove', (e) => {
      if (!bottleDrag || e.pointerId !== bottleDrag.pointerId) return;
      bottleDrag.ratio = ratioFromBottleEvent(e);
      applyBottleRatio(bottleDrag.ratio);
      const d = bridge.getDuration ? Number(bridge.getDuration()) || 0 : 0;
      if (tcurEl) tcurEl.textContent = fmt(bottleDrag.ratio * d);
    });
    const finishBottle = (e, commit) => {
      if (!bottleDrag || e.pointerId !== bottleDrag.pointerId) return;
      const ratio = ratioFromBottleEvent(e);
      const d = bridge.getDuration ? Number(bridge.getDuration()) || 0 : 0;
      bottleDrag = null;
      bottleHit.classList.remove('is-dragging');
      try { bottleHit.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
      if (commit && d > 0 && bridge.seekTo) {
        bridge.seekTo(ratioToSeconds(ratio, d));
        currentRatio = ratio;
      }
      drawProgress(commit ? ratio : currentRatio, true);
      if (commit) triggerBottleSlosh(true);
      pokeIdle();
    };
    bottleHit.addEventListener('pointerup', (e) => finishBottle(e, true));
    bottleHit.addEventListener('pointercancel', (e) => finishBottle(e, false));
    // 拦截封面自身 click / dblclick，避免拖水位或点水位时弹出封面大图查看器
    bottleHit.addEventListener('click', (e) => { e.stopPropagation(); e.preventDefault(); });
    bottleHit.addEventListener('dblclick', (e) => { e.stopPropagation(); e.preventDefault(); });
    bottleHit.addEventListener('keydown', (e) => {
      const d = bridge.getDuration ? Number(bridge.getDuration()) || 0 : 0;
      if (d <= 0) return;
      let sec = null;
      const cur = bridge.getCurrentTime ? Number(bridge.getCurrentTime()) || 0 : currentRatio * d;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') sec = Math.max(0, cur - 5);
      else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') sec = Math.min(d, cur + 5);
      else if (e.key === 'Home') sec = 0;
      else if (e.key === 'End') sec = d;
      if (sec !== null) {
        e.preventDefault();
        e.stopPropagation();
        if (bridge.seekTo) bridge.seekTo(sec);
        triggerBottleSlosh(true);
      }
    });
  }

  /** 封面外控制栏跟随定位：正常放在封面正下方 14px（用 top/left 视口坐标避开祖先 transform）；封面不可见时由 CSS 回退底部居中 */
  function syncBottleDockPosition() {
    if (!barEl || styleKey !== 'bottle' || !active) return;
    const wrap = document.getElementById('npArt');
    const visible = wrap && isCoverVisibleNow() && barEl.dataset.bottleFallback !== '1';
    barEl.dataset.bottleFallback = visible ? '0' : '1';
    if (!visible) {
      barEl.style.left = '';
      barEl.style.top = '';
      barEl.style.bottom = '';
      return;
    }
    const r = wrap.getBoundingClientRect();
    const bw = barEl.offsetWidth || 360;
    const bh = barEl.offsetHeight || 52;
    const halfW = bw / 2;
    const cx = Math.max(14 + halfW, Math.min(window.innerWidth - 14 - halfW, r.left + r.width / 2));
    let topY = r.bottom + 14;
    if (topY + bh > window.innerHeight - 12) topY = Math.max(12, window.innerHeight - bh - 14);
    barEl.style.left = `${Math.round(cx)}px`;
    barEl.style.top = `${Math.round(topY)}px`;
    barEl.style.bottom = 'auto';
  }

  function scheduleBottleFollow() {
    clearTimeout(bottleSettleTimer);
    clearInterval(bottleFrameTimer);
    let ticks = 0;
    syncBottleDockPosition();
    // 封面展开/换位 FLIP 过渡期间每 40ms 轻量跟位一次，过渡结束即彻底停止定时器（无长期后台轮询）
    bottleFrameTimer = setInterval(() => {
      ticks++;
      syncBottleDockPosition();
      if (ticks >= 18) clearInterval(bottleFrameTimer);
    }, 40);
    if (bottleFrameTimer && typeof bottleFrameTimer.unref === 'function') bottleFrameTimer.unref();
    bottleSettleTimer = setTimeout(() => { if (active && styleKey === 'bottle') syncBottleDockPosition(); }, 760);
  }

  function syncBottleVisibility() {
    const shouldShow = active && styleKey === 'bottle';
    if (!bottleLayer) return;
    if (shouldShow) {
      const wrap = document.getElementById('npArt');
      if (wrap && bottleLayer.parentNode !== wrap) wrap.appendChild(bottleLayer);
      const visible = !!(wrap && isCoverVisibleNow());
      bottleLayer.hidden = !visible;
      if (barEl) barEl.dataset.bottleFallback = visible ? '0' : '1';
      if (wrap) wrap.dataset.bottle = visible ? '1' : '0';
      drawProgress(bottleDrag ? bottleDrag.ratio : currentRatio, true);
      if (visible) {
        scheduleBottleFollow();
        if (!bottleAmpAfterImpulse && Math.abs(bottleAmp - currentTargetBottleAmp()) > 0.4) {
          tweenBottleAmp(currentTargetBottleAmp(), 620);
        }
        if (!bottleRO && typeof ResizeObserver !== 'undefined') {
          bottleRO = new ResizeObserver(() => { if (active && styleKey === 'bottle') scheduleBottleFollow(); });
          if (wrap) bottleRO.observe(wrap);
        }
      } else {
        if (barEl) { barEl.style.left = ''; barEl.style.top = ''; barEl.style.bottom = ''; }
        if (bottleRO) { bottleRO.disconnect(); bottleRO = null; }
        clearInterval(bottleFrameTimer);
        bottleSettleTimer = setTimeout(() => {
          if (active && styleKey === 'bottle' && isCoverVisibleNow()) syncBottleVisibility();
        }, 480);
      }
    } else {
      clearTimeout(bottleSettleTimer);
      clearInterval(bottleFrameTimer);
      if (bottleAmpRaf) { cancelAnimationFrame(bottleAmpRaf); bottleAmpRaf = 0; }
      bottleAmpAfterImpulse = false;
      bottleLayer.hidden = true;
      if (barEl) {
        barEl.dataset.bottleFallback = '0';
        barEl.style.left = '';
        barEl.style.top = '';
        barEl.style.bottom = '';
      }
      const wrap = document.getElementById('npArt');
      if (wrap && wrap.dataset.bottle === '1') wrap.dataset.bottle = '0';
      if (bottleRO) { bottleRO.disconnect(); bottleRO = null; }
    }
  }

  function syncWaveSwitch() {
    if (!waveSwitch) return;
    const show = isFocusOpen() && styleKey === 'wave';
    waveSwitch.hidden = !show;
    if (!show && waveMenu) {
      waveMenu.hidden = true;
      waveSwitch.setAttribute('aria-expanded', 'false');
      if (openMenuEl === waveMenu) openMenuEl = null;
    }
  }

  /* ---------------- 进度与信息渲染 ---------------- */
  function fmt(sec) {
    if (bridge.fmtTime) {
      try { return bridge.fmtTime(Math.max(0, sec)); } catch { /* fallback */ }
    }
    return formatTimeText(sec);
  }

  function drawProgress(ratio, force = false) {
    if (!railEl || !tcurEl || !tdurEl || !seekEl) return;
    const r = clampRatio(ratio);
    const d = bridge.getDuration ? Number(bridge.getDuration()) || 0 : 0;
    if (!force && Math.abs(r - drawnRatio) < 0.00001) return;
    drawnRatio = r;
    const pct = `${(r * 100).toFixed(2)}%`;
    seekEl.style.setProperty('--p', pct);
    railEl.style.setProperty('--wp', pct);
    tcurEl.textContent = fmt(r * d);
    tdurEl.textContent = d > 0 ? fmt(d) : '0:00';
    seekEl.setAttribute('aria-valuenow', String(Math.round(r * 1000)));
    seekEl.setAttribute('aria-valuetext', `${fmt(r * d)} / ${d > 0 ? fmt(d) : '0:00'}`);
    seekEl.setAttribute('aria-disabled', d > 0 ? 'false' : 'true');
    if (ringFillRect && ringLayer && !ringLayer.hidden && !ringDrag) {
      ringFillRect.style.strokeDashoffset = (100 - r * 100).toFixed(3);
    }
    if (bottleLayer && !bottleLayer.hidden && !bottleDrag) applyBottleRatio(r);
  }

  let bottleSloshTimer = 0;
  let lastBottleSloshAt = 0;
  /* ==========================================================================
     v6.9.8 GitHub 开源灵感仿真水波：
     - 播放/暂停活跃度沉降（running vs settled）：概念参考 MIT 许可 fibril-motion（Fibril contributors）
       的材料参数过渡（https://github.com/pradeepxkapoor/fibril-motion）——播放时活跃涌浪、暂停时退潮微澜；
     - 平时横移交给 CSS GPU 关键帧，仅播放状态切换/点跳松手冲量时做短暂 path d 属性插值，插值完立即停 rAF。
     ========================================================================== */
  function currentTargetBottleAmp() {
    let playing = false;
    try {
      playing = typeof bridge.getPlaying === 'function' ? !!bridge.getPlaying() : false;
    } catch { playing = false; }
    return playing ? 7.4 : 2.4;
  }

  function bottleCalmInstant() {
    try {
      return document.documentElement.dataset.motion === 'reduced'
        || document.documentElement.dataset.perf === 'super'
        || !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch { return false; }
  }

  function applyBottleAmpPaths() {
    for (const it of bottleWaveItems) {
      const d = buildSineWavePaths({
        amplitude: bottleAmp * it.ampScale,
        phase: it.phase,
        wavelength: it.wavelength,
        viewWidth: 480,
        baseY: 16,
        bottomY: 32,
      });
      if (it.fillPath) it.fillPath.setAttribute('d', d.fillD);
      if (it.glintPath) it.glintPath.setAttribute('d', d.lineD);
    }
  }

  function tweenBottleAmp(target, durMs) {
    const to = Math.max(0.4, Number(target) || 2.4);
    if (bottleAmpRaf) { cancelAnimationFrame(bottleAmpRaf); bottleAmpRaf = 0; }
    if (bottleCalmInstant() || !bottleWaveItems.length || !(durMs > 0)) {
      bottleAmp = to;
      applyBottleAmpPaths();
      bottleAmpAfterImpulse = false;
      return;
    }
    const from = bottleAmp;
    const dur = durMs;
    const t0 = performance.now();
    const step = (now) => {
      bottleAmpRaf = 0;
      if (!active || styleKey !== 'bottle' || !bottleLayer || bottleLayer.hidden) return;
      const p = Math.min(1, (now - t0) / dur);
      const e = 1 - Math.pow(1 - p, 3);
      bottleAmp = from + (to - from) * e;
      applyBottleAmpPaths();
      if (p < 1) {
        bottleAmpRaf = requestAnimationFrame(step);
      } else if (bottleAmpAfterImpulse) {
        bottleAmpAfterImpulse = false;
        tweenBottleAmp(currentTargetBottleAmp(), 880);
      }
    };
    bottleAmpRaf = requestAnimationFrame(step);
  }

  function kickBottleAmp(strong) {
    if (!active || styleKey !== 'bottle') return;
    bottleAmpAfterImpulse = true;
    tweenBottleAmp(currentTargetBottleAmp() + (strong ? 5.4 : 2.6), strong ? 180 : 250);
  }

  function initBottleWaveSurfaces() {
    bottleWaveItems = BOTTLE_WAVE_LAYERS.map((cfg) => {
      const svg = bottleLayer.querySelector('.' + cfg.cls);
      const fillPath = svg ? svg.querySelector('path') : null;
      const glintSvg = cfg.glint ? bottleLayer.querySelector('.np-fb-bw-glint') : null;
      const glintPath = glintSvg ? glintSvg.querySelector('path') : null;
      return { ...cfg, fillPath, glintPath };
    });
    bottleAmp = currentTargetBottleAmp();
    applyBottleAmpPaths();
    /* 只监听主播放键 data-key 一个属性，播放/暂停切换时触发一次潮起潮落过渡，无常驻轮询 */
    try {
      const pbPlayBtn = document.getElementById('pbPlay');
      if (pbPlayBtn && typeof MutationObserver !== 'undefined' && !bottlePlayObserver) {
        bottlePlayObserver = new MutationObserver(() => {
          if (!active || styleKey !== 'bottle') return;
          tweenBottleAmp(currentTargetBottleAmp(), 680);
        });
        bottlePlayObserver.observe(pbPlayBtn, { attributes: true, attributeFilter: ['data-key'] });
      }
    } catch { /* ignore */ }
  }

  function triggerBottleSlosh(strong) {
    if (!bottleLayer || styleKey !== 'bottle' || !active) return;
    const now = Date.now();
    if (!strong && now - lastBottleSloshAt < 1400) return;
    lastBottleSloshAt = now;
    kickBottleAmp(!!strong);
    bottleLayer.classList.remove('is-sloshing', 'is-sloshing-soft');
    void bottleLayer.offsetWidth;
    bottleLayer.classList.add(strong ? 'is-sloshing' : 'is-sloshing-soft');
    clearTimeout(bottleSloshTimer);
    bottleSloshTimer = setTimeout(() => {
      bottleSloshTimer = 0;
      if (bottleLayer) bottleLayer.classList.remove('is-sloshing', 'is-sloshing-soft');
    }, 1050);
  }

  function updateProgress(p, t, d) {
    const ratio = clampRatio((Number(p) || 0) / 1000);
    // 外部大跨度跳转（非拖动过程中）触发一次柔和液面晃动反馈
    if (styleKey === 'bottle' && !bottleDrag && Math.abs(ratio - currentRatio) > 0.045) triggerBottleSlosh(false);
    currentRatio = ratio;
    if (!active || styleKey === 'wave' || seekDrag || ringDrag || bottleDrag) return;
    drawProgress(ratio);
    void t;
    syncMeta(false);
  }

  function syncMeta(force) {
    const title = (document.getElementById('pbTitle') || {}).textContent || '';
    const artist = (document.getElementById('pbArtist') || {}).textContent || '';
    if (metaTitle && (force || metaTitle.textContent !== title)) metaTitle.textContent = title;
    if (metaArtist && (force || metaArtist.textContent !== artist)) metaArtist.textContent = artist;
    const coverImg = document.getElementById('npCover');
    if (metaCover && coverImg) {
      const src = coverImg.currentSrc || coverImg.src || '';
      if (force || metaCover.dataset.src !== src) {
        metaCover.dataset.src = src;
        if (src) metaCover.src = src; else metaCover.removeAttribute('src');
      }
    }
  }

  function syncVolumeUi() {
    if (!volRange || !bridge.getVolume) return;
    const v = Math.round(clampRatio(bridge.getVolume()) * 100);
    volRange.value = String(v);
    volRange.style.setProperty('--p', `${v}%`);
  }

  /* ---------------- 样式切换与激活 ---------------- */
  function syncStyleMenuUi() {
    for (const menu of [styleMenu, waveMenu]) {
      if (!menu) continue;
      menu.querySelectorAll('[data-bar-style]').forEach((b) => {
        const on = b.dataset.barStyle === styleKey;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-checked', String(on));
      });
    }
    const st = document.getElementById('setNpBarState');
    if (st) st.textContent = NP_FOCUS_BAR_META[styleKey].fullName;
    const seg = document.getElementById('setNpFocusBarStyle');
    if (seg) {
      seg.querySelectorAll('[data-bar-style]').forEach((b) => {
        const on = b.dataset.barStyle === styleKey;
        b.classList.toggle('is-active', on);
        b.classList.toggle('active', on);
        b.setAttribute('aria-checked', String(on));
      });
    }
  }

  function applyVisualStyle() {
    if (!barEl) return;
    closeMenus();
    if (!isFocusOpen()) active = false;
    rootEl.dataset.npBar = styleKey;
    barEl.dataset.style = styleKey;

    // 硬保护：不在收起态或选择经典波浪时，绝不搬移按钮、绝不显示新栏；经典波浪改由外置切换胶囊负责可切出
    if (!active || !isFocusOpen() || styleKey === 'wave') {
      if (!isFocusOpen()) active = false;
      clearTimeout(idleTimer);
      restoreSlots();
      syncRingVisibility();
      syncBottleVisibility();
      barEl.classList.remove('np-fb-idle');
      rootEl.classList.remove('np-fb-idle');
      barEl.hidden = true;
      pokeIdle();
    } else {
      barEl.hidden = false;
      mountSlots();
      syncRingVisibility();
      syncBottleVisibility();
      drawProgress(currentRatio, true);
      syncVolumeUi();
    }
    syncWaveSwitch();
    syncStyleMenuUi();
    if (bridge.scheduleRealign) bridge.scheduleRealign();
  }

  function setStyle(key, opts = {}) {
    const next = NP_FOCUS_BAR_STYLES.includes(key) ? key : 'capsule';
    styleKey = next;
    applyVisualStyle();
    if (opts.persist && bridge.saveSettings) bridge.saveSettings({ npFocusBarStyle: key });
    if (active) pokeIdle();
    return styleKey;
  }

  function isFocusOpen() {
    return rootEl.classList.contains('np-focus') && rootEl.classList.contains('open');
  }

  function syncActiveFromDom() {
    const want = isFocusOpen();
    if (!want && mounted) {
      // 兜底：只要不在收起态但仍有节点在新栏里，立即放回原位
      restoreSlots();
      barEl.hidden = true;
      syncRingVisibility();
      syncBottleVisibility();
    }
    if (want === active) {
      // 非激活状态但样式设置外部变化时仅同步菜单选中态
      if (!active) {
        const pref = readPreferredStyle();
        if (pref !== styleKey) {
          styleKey = pref;
          rootEl.dataset.npBar = styleKey;
          barEl.dataset.style = styleKey;
          syncStyleMenuUi();
        }
      }
      syncWaveSwitch();
      return;
    }
    active = want;
    if (active) {
      styleKey = readPreferredStyle();
      applyVisualStyle();
      pokeIdle();
    } else {
      clearTimeout(idleTimer);
      closeMenus();
      restoreSlots();
      syncRingVisibility();
      syncBottleVisibility();
      barEl.classList.remove('np-fb-idle');
      rootEl.classList.remove('np-fb-idle');
      rootEl.dataset.npBar = styleKey;
      barEl.hidden = true;
      syncWaveSwitch();
      if (bridge.scheduleRealign) bridge.scheduleRealign();
    }
  }

  /* ---------------- 自动弱化（不消失到找不到，鼠标移到底部立即回来） ---------------- */
  function pokeIdle() {
    if (!barEl) return;
    barEl.classList.remove('np-fb-idle');
    rootEl.classList.remove('np-fb-idle');
    clearTimeout(idleTimer);
    if (!active || !isFocusOpen()) return;
    idleTimer = setTimeout(() => {
      if (!active || !isFocusOpen()) return;
      const waveHud = document.getElementById('npWaveHud');
      const waveRail = document.getElementById('npWaveRail');
      if (barEl.matches(':hover') || barEl.querySelector(':focus-visible')
        || (waveSwitch && waveSwitch.matches(':hover'))
        || (waveHud && waveHud.matches(':hover')) || (waveRail && waveRail.matches(':hover'))
        || (styleMenu && !styleMenu.hidden) || (waveMenu && !waveMenu.hidden)
        || seekDrag || ringDrag || bottleDrag) {
        pokeIdle();
        return;
      }
      barEl.classList.add('np-fb-idle');
      rootEl.classList.add('np-fb-idle');
    }, 4200);
  }

  /* ---------------- 样式菜单（收起栏内菜单 + 经典波浪外置菜单共用一套逻辑） ---------------- */
  function openMenu(targetMenu, btnEl) {
    const m = targetMenu || styleMenu;
    const b = btnEl || styleBtn;
    if (!m || !b) return;
    closeMenus();
    m.hidden = false;
    openMenuEl = m;
    b.setAttribute('aria-expanded', 'true');
    pokeIdle();
    if (!menuEscHandler) {
      menuEscHandler = (e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          e.preventDefault();
          closeMenus();
          const focusTarget = m === waveMenu ? waveSwitch : styleBtn;
          try { if (focusTarget) focusTarget.focus({ preventScroll: true }); } catch { /* ignore */ }
        }
      };
      window.addEventListener('keydown', menuEscHandler, true);
    }
    document.addEventListener('pointerdown', onDocPointerDown, true);
  }

  function closeMenus() {
    if (styleMenu) styleMenu.hidden = true;
    if (waveMenu) waveMenu.hidden = true;
    if (styleBtn) styleBtn.setAttribute('aria-expanded', 'false');
    if (waveSwitch) waveSwitch.setAttribute('aria-expanded', 'false');
    openMenuEl = null;
    if (menuEscHandler) {
      window.removeEventListener('keydown', menuEscHandler, true);
      menuEscHandler = null;
    }
    document.removeEventListener('pointerdown', onDocPointerDown, true);
  }

  // 兼容内部旧命名
  const closeMenu = closeMenus;

  function onDocPointerDown(e) {
    if (!openMenuEl) return;
    if (openMenuEl.contains(e.target)) return;
    if (styleBtn && styleBtn.contains(e.target)) return;
    if (waveSwitch && waveSwitch.contains(e.target)) return;
    closeMenus();
  }

  /* ---------------- 事件绑定 ---------------- */
  function ratioFromPointerOnRail(e) {
    if (!railEl) return 0;
    const r = railEl.getBoundingClientRect();
    if (styleKey === 'pod') {
      if (r.height <= 0) return 0;
      return clampRatio(1 - (e.clientY - r.top) / r.height);
    }
    if (r.width <= 0) return 0;
    return clampRatio((e.clientX - r.left) / r.width);
  }

  function bindEvents() {
    // 水平/竖向进度条拖拽
    seekEl.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const d = bridge.getDuration ? Number(bridge.getDuration()) || 0 : 0;
      if (d <= 0) return;
      e.preventDefault();
      e.stopPropagation();
      seekDrag = { pointerId: e.pointerId, ratio: ratioFromPointerOnRail(e) };
      try { seekEl.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      seekEl.classList.add('is-dragging');
      drawProgress(seekDrag.ratio, true);
      pokeIdle();
    });
    seekEl.addEventListener('pointermove', (e) => {
      if (!seekDrag || e.pointerId !== seekDrag.pointerId) return;
      seekDrag.ratio = ratioFromPointerOnRail(e);
      drawProgress(seekDrag.ratio, true);
    });
    const endSeek = (e, commit) => {
      if (!seekDrag || e.pointerId !== seekDrag.pointerId) return;
      const ratio = ratioFromPointerOnRail(e);
      const d = bridge.getDuration ? Number(bridge.getDuration()) || 0 : 0;
      seekDrag = null;
      seekEl.classList.remove('is-dragging');
      try { seekEl.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
      if (commit && d > 0 && bridge.seekTo) {
        bridge.seekTo(ratioToSeconds(ratio, d));
        currentRatio = ratio;
      }
      drawProgress(commit ? ratio : currentRatio, true);
      pokeIdle();
    };
    seekEl.addEventListener('pointerup', (e) => endSeek(e, true));
    seekEl.addEventListener('pointercancel', (e) => endSeek(e, false));
    seekEl.addEventListener('keydown', (e) => {
      const d = bridge.getDuration ? Number(bridge.getDuration()) || 0 : 0;
      if (d <= 0) return;
      let sec = null;
      const cur = bridge.getCurrentTime ? Number(bridge.getCurrentTime()) || 0 : currentRatio * d;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') sec = Math.max(0, cur - 5);
      else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') sec = Math.min(d, cur + 5);
      else if (e.key === 'Home') sec = 0;
      else if (e.key === 'End') sec = d;
      if (sec !== null) {
        e.preventDefault();
        e.stopPropagation();
        if (bridge.seekTo) bridge.seekTo(sec);
      }
    });

    // 样式菜单（收起栏内 + 经典波浪外置两套按钮与菜单）
    const bindMenuPair = (btn, menu) => {
      if (!btn || !menu) return;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        e.preventDefault();
        if (menu.hidden) openMenu(menu, btn); else closeMenus();
      });
      menu.addEventListener('click', (e) => {
        const b = e.target && e.target.closest ? e.target.closest('[data-bar-style]') : null;
        if (!b) return;
        e.stopPropagation();
        e.preventDefault();
        setStyle(b.dataset.barStyle, { persist: true });
        closeMenus();
      });
    };
    bindMenuPair(styleBtn, styleMenu);
    bindMenuPair(waveSwitch, waveMenu);

    // 音量浮条
    if (volWrap && volRange) {
      volWrap.addEventListener('pointerenter', () => { syncVolumeUi(); pokeIdle(); });
      volRange.addEventListener('input', () => {
        const v = clampRatio(Number(volRange.value) / 100);
        volRange.style.setProperty('--p', `${Math.round(v * 100)}%`);
        if (bridge.setVolume) bridge.setVolume(v);
      });
      volRange.addEventListener('change', () => { if (bridge.persistVolume) bridge.persistVolume(); });
    }

    // 鼠标活动唤回（节流，仅活动态监听）
    let lastPoke = 0;
    rootEl.addEventListener('pointermove', (e) => {
      if (!active || !barEl) return;
      const isIdle = barEl.classList.contains('np-fb-idle') || rootEl.classList.contains('np-fb-idle');
      if (!isIdle) return;
      const now = performance.now();
      if (now - lastPoke < 120) return;
      const r = barEl.getBoundingClientRect();
      const pad = 56;
      if (e.clientX < r.left - pad || e.clientX > r.right + pad || e.clientY < r.top - pad || e.clientY > r.bottom + pad) return;
      lastPoke = now;
      pokeIdle();
    }, { passive: true });
    rootEl.addEventListener('pointerdown', () => {
      if (active && (barEl.classList.contains('np-fb-idle') || rootEl.classList.contains('np-fb-idle'))) pokeIdle();
    }, { passive: true });
    rootEl.addEventListener('keydown', () => {
      if (active && (barEl.classList.contains('np-fb-idle') || rootEl.classList.contains('np-fb-idle'))) pokeIdle();
    });
    barEl.addEventListener('pointerenter', pokeIdle, { passive: true });
    barEl.addEventListener('focusin', pokeIdle);
    barEl.addEventListener('pointerdown', (e) => {
      // 阻止在空白槽位上按下时冒泡触发歌词页空白拖动/切歌手势
      if (e.target === barEl || e.target === shellEl) e.stopPropagation();
    });

    // 监听 np-focus 开关与布局变化（data-cover-shape 挂在 <html> 上，额外观察 documentElement；不监听 data-np-bar 防止写属性自触发循环）
    let lastLayoutAttr = rootEl.dataset.focusLayout || '';
    const mo = new MutationObserver(() => {
      const lay = rootEl.dataset.focusLayout || '';
      const layoutChanged = lay !== lastLayoutAttr;
      lastLayoutAttr = lay;
      syncActiveFromDom();
      // 布局变化时同步一次当前样式挂载状态（例如 classic 切 corner 后重算封面外控制栏位置）
      if (layoutChanged && active && (styleKey === 'cover-ring' || styleKey === 'bottle')) applyVisualStyle();
    });
    mo.observe(rootEl, { attributes: true, attributeFilter: ['class', 'data-focus-layout'] });
    const moHtml = new MutationObserver(() => {
      if (active && styleKey === 'cover-ring') syncRingVisibility();
      if (active && styleKey === 'bottle') syncBottleVisibility();
    });
    moHtml.observe(document.documentElement, { attributes: true, attributeFilter: ['data-cover-shape'] });

    window.addEventListener('resize', () => {
      if (active && styleKey === 'cover-ring') updateRingGeometry();
      if (active && styleKey === 'bottle') syncBottleDockPosition();
    }, { passive: true });
  }

  /* ---------------- 初始化 ---------------- */
  buildBarDom();
  captureInitialParents();
  buildSettingsDom();
  styleKey = readPreferredStyle();
  rootEl.dataset.npBar = styleKey;
  syncStyleMenuUi();
  // 如果启动时就已经处于收起态则立即接管，否则确保隐藏与旧按钮在原位
  if (isFocusOpen()) {
    active = true;
    applyVisualStyle();
  } else {
    barEl.hidden = true;
    syncWaveSwitch();
  }

  return {
    updateProgress,
    setStyle: (key, opts) => setStyle(key, opts),
    getStyle: () => styleKey,
    refresh: () => { styleKey = readPreferredStyle(); syncActiveFromDom(); if (active) applyVisualStyle(); },
  };
}
