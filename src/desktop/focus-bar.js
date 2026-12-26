/* ==========================================================================
 * Fairy Music — 歌词页收起布局（np-focus）多形态播放栏
 * 6 套可切换方案：流光胶囊 / 发丝地平线 / 封面圆环 / 袖珍液柱轨 / 圆角码头坞 / 经典波浪（旧版）
 * 核心原则：切歌、播放、爱心、循环、音量、恢复界面全部复用原 DOM 节点（原位记录 + 移入槽位 + 退出还原），
 * 不重新绑定底层播放函数，不改变节点 id 与内部事件，退出收起或切回经典波浪时 100% 原样还原。
 * ========================================================================== */

export const NP_FOCUS_BAR_STYLES = Object.freeze(['capsule', 'horizon', 'cover-ring', 'pod', 'island', 'wave']);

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

    styleMenu = document.createElement('div');
    styleMenu.className = 'np-fb-style-menu';
    styleMenu.setAttribute('role', 'menu');
    styleMenu.setAttribute('aria-label', '收起播放栏样式');
    styleMenu.hidden = true;
    styleMenu.innerHTML = `<div class="np-fb-menu-head">收起播放栏样式</div>` + NP_FOCUS_BAR_STYLES.map((k) => {
      const m = NP_FOCUS_BAR_META[k];
      return `<button type="button" class="np-fb-menu-item" role="menuitemradio" aria-checked="false" data-bar-style="${k}">
        <span class="np-fb-menu-ic">${iconFn(m.icon)}</span>
        <span class="np-fb-menu-txt"><b>${m.label}</b><small>${m.desc}</small></span>
        <span class="np-fb-menu-check">${iconFn('check')}</span>
      </button>`;
    }).join('');
    barEl.appendChild(styleMenu);

    rootEl.appendChild(barEl);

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
  function updateRingGeometry() {
    if (!ringLayer || ringLayer.hidden) return;
    const wrap = document.getElementById('npArt');
    if (!wrap) return;
    const w = wrap.clientWidth || wrap.getBoundingClientRect().width;
    const h = wrap.clientHeight || wrap.getBoundingClientRect().height;
    if (w < 20 || h < 20) return;
    const cs = getComputedStyle(wrap);
    let br = parseFloat(cs.borderTopLeftRadius);
    if (!Number.isFinite(br) || br <= 0) br = cs.borderTopLeftRadius.includes('%') ? Math.min(w, h) / 2 : 24;
    const pad = 6;
    const bw = Math.max(8, w - pad * 2);
    const bh = Math.max(8, h - pad * 2);
    const rx = Math.max(6, Math.min(bw / 2, bh / 2, br - pad * 0.5));
    ringSvg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    for (const r of [ringBaseRect, ringFillRect]) {
      r.setAttribute('x', String(pad));
      r.setAttribute('y', String(pad));
      r.setAttribute('width', String(bw));
      r.setAttribute('height', String(bh));
      r.setAttribute('rx', String(rx));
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
    let br = parseFloat(getComputedStyle(wrap).borderTopLeftRadius);
    if (!Number.isFinite(br) || br <= 0) br = Math.min(w, h) / 2;
    const pad = 6;
    const rx = Math.max(6, Math.min(w - 2 * pad, h - 2 * pad, Math.min(w, h) / 2, br - pad * 0.5));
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
  }

  function updateProgress(p, t, d) {
    const ratio = clampRatio((Number(p) || 0) / 1000);
    currentRatio = ratio;
    if (!active || styleKey === 'wave' || seekDrag || ringDrag) return;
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
    if (styleMenu) {
      styleMenu.querySelectorAll('[data-bar-style]').forEach((b) => {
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
    styleMenu.hidden = true;
    styleBtn.setAttribute('aria-expanded', 'false');
    if (!isFocusOpen()) active = false;
    rootEl.dataset.npBar = styleKey;
    barEl.dataset.style = styleKey;

    // 硬保护：不在收起态或选择经典波浪时，绝不搬移按钮、绝不显示新栏
    if (!active || !isFocusOpen() || styleKey === 'wave') {
      active = false;
      clearTimeout(idleTimer);
      restoreSlots();
      syncRingVisibility();
      barEl.classList.remove('np-fb-idle');
      barEl.hidden = true;
    } else {
      barEl.hidden = false;
      mountSlots();
      syncRingVisibility();
      drawProgress(currentRatio, true);
      syncVolumeUi();
    }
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
      return;
    }
    active = want;
    if (active) {
      styleKey = readPreferredStyle();
      applyVisualStyle();
      pokeIdle();
    } else {
      clearTimeout(idleTimer);
      closeMenu();
      restoreSlots();
      syncRingVisibility();
      barEl.classList.remove('np-fb-idle');
      rootEl.dataset.npBar = styleKey;
      barEl.hidden = true;
      if (bridge.scheduleRealign) bridge.scheduleRealign();
    }
  }

  /* ---------------- 自动弱化（不消失到找不到，鼠标移到底部立即回来） ---------------- */
  function pokeIdle() {
    if (!barEl) return;
    barEl.classList.remove('np-fb-idle');
    clearTimeout(idleTimer);
    if (!active || styleKey === 'wave') return;
    idleTimer = setTimeout(() => {
      if (!active) return;
      if (barEl.matches(':hover') || barEl.contains(document.activeElement) || !styleMenu.hidden || seekDrag || ringSeekDrag) {
        pokeIdle();
        return;
      }
      barEl.classList.add('np-fb-idle');
    }, 3200);
  }

  /* ---------------- 样式菜单 ---------------- */
  function openMenu() {
    styleMenu.hidden = false;
    styleBtn.setAttribute('aria-expanded', 'true');
    pokeIdle();
    if (!menuEscHandler) {
      menuEscHandler = (e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          e.preventDefault();
          closeMenu();
          styleBtn.focus({ preventScroll: true });
        }
      };
      window.addEventListener('keydown', menuEscHandler, true);
    }
    document.addEventListener('pointerdown', onDocPointerDown, true);
  }

  function closeMenu() {
    if (!styleMenu || styleMenu.hidden) return;
    styleMenu.hidden = true;
    styleBtn.setAttribute('aria-expanded', 'false');
    if (menuEscHandler) {
      window.removeEventListener('keydown', menuEscHandler, true);
      menuEscHandler = null;
    }
    document.removeEventListener('pointerdown', onDocPointerDown, true);
  }

  function onDocPointerDown(e) {
    if (!styleMenu || styleMenu.hidden) return;
    if (!barEl.contains(e.target)) closeMenu();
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

    // 样式菜单
    styleBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (styleMenu.hidden) openMenu(); else closeMenu();
    });
    styleMenu.addEventListener('click', (e) => {
      const b = e.target && e.target.closest ? e.target.closest('[data-bar-style]') : null;
      if (!b) return;
      e.stopPropagation();
      setStyle(b.dataset.barStyle, { persist: true });
      closeMenu();
    });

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
    rootEl.addEventListener('pointermove', () => {
      if (!active || styleKey === 'wave') return;
      const now = performance.now();
      if (now - lastPoke < 350) return;
      lastPoke = now;
      if (barEl.classList.contains('np-fb-idle')) pokeIdle();
    }, { passive: true });
    barEl.addEventListener('pointerenter', pokeIdle, { passive: true });
    barEl.addEventListener('focusin', pokeIdle);
    barEl.addEventListener('pointerdown', (e) => {
      // 阻止在空白槽位上按下时冒泡触发歌词页空白拖动/切歌手势
      if (e.target === barEl || e.target === shellEl) e.stopPropagation();
    });

    // 监听 np-focus 开关、布局与封面形态变化
    const mo = new MutationObserver(() => syncActiveFromDom());
    mo.observe(rootEl, { attributes: true, attributeFilter: ['class', 'data-focus-layout', 'data-cover-shape'] });

    window.addEventListener('resize', () => {
      if (active && styleKey === 'cover-ring') updateRingGeometry();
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
  }

  return {
    updateProgress,
    setStyle: (key, opts) => setStyle(key, opts),
    getStyle: () => styleKey,
    refresh: () => { styleKey = readPreferredStyle(); syncActiveFromDom(); if (active) applyVisualStyle(); },
  };
}
