/* ======================================================================
 * v6.6.0 内置视觉风格包：墨黑声场 Hi-Fi / 奶油纸感杂志（v6.7.1 移除暗夜黑胶）
 * - 通过 FairyThemes 注册为正式内置主题，支持色板预览、勾选态与重启持久化；
 * - 对应独立样式 themes/<kind>.css 按需挂载 <link>，切回玻璃/扁平立即卸载；
 * - 同时封装极光液态玻璃 2.0（封面主色/副色采样 + 双光斑交叉淡化）与歌词页空闲淡出。
 * ====================================================================== */

export const STUDIO_STYLESHEET_ID = 'studioThemeStylesheet';
export const STUDIO_THEME_KINDS = ['hifi', 'paper'];

export const STUDIO_THEME_DEFS = [
  {
    id: 'hifi',
    name: '墨黑声场 · Hi-Fi 硬件台',
    author: 'Fairy Music',
    description: '深炭灰实色机身、硬朗圆角与刻度线、零模糊无泛光的硬件控制台质感。',
    kind: 'hifi',
    tone: 'dark',
    builtin: true,
    swatch: ['#101114', '#1a1b20', '#2d3038', '#d8a657'],
    vars: { '--base-solid': '#101114', '--glass-panel': '#1a1b20', '--glass-stroke': '#2a2c34', '--card-2': '#202229' },
  },
  {
    id: 'paper',
    name: '奶油纸感 · 杂志编辑风',
    author: 'Fairy Music',
    description: '暖米白纸底、衬线大标题、细墨线分隔与纸面浅阴影的杂志阅读感。',
    kind: 'paper',
    tone: 'light',
    builtin: true,
    swatch: ['#f3efe6', '#fbf8f2', '#26221c', '#c96a4b'],
    vars: {
      '--base-solid': '#f3efe6', '--glass-panel': '#fbf8f2', '--glass-stroke': 'rgba(38, 34, 28, 0.11)',
      '--card-2': '#efeae0', '--chip-bg': '#fbf8f2', '--chip-bg-hover': '#fffdf8',
    },
  },
];

export function registerStudioThemes(ft) {
  if (!ft || typeof ft.register !== 'function') return false;
  for (const def of STUDIO_THEME_DEFS) {
    try {
      if (typeof ft.get === 'function' && ft.get(def.id) && typeof ft.update === 'function') ft.update(def);
      else ft.register(def);
    } catch (e) { /* 忽略单个主题注册异常 */ }
  }
  return true;
}

export function studioStylesheetHref(kind) {
  return `dist-web/themes/${kind}.css`;
}

export function syncStudioStylesheet(doc) {
  const d = doc || (typeof document !== 'undefined' ? document : null);
  if (!d || !d.head || !d.documentElement) return false;
  const kind = d.documentElement.getAttribute('data-fairy-theme-kind') || '';
  const active = STUDIO_THEME_KINDS.includes(kind);
  let link = d.getElementById(STUDIO_STYLESHEET_ID);
  if (!active) {
    if (link && link.parentNode) link.parentNode.removeChild(link);
    return false;
  }
  const href = studioStylesheetHref(kind);
  if (!link) {
    link = d.createElement('link');
    link.rel = 'stylesheet';
    link.id = STUDIO_STYLESHEET_ID;
    link.href = href;
    link.setAttribute('data-studio-theme', kind);
    d.head.appendChild(link);
  } else {
    if (link.getAttribute('href') !== href) link.setAttribute('href', href);
    link.setAttribute('data-studio-theme', kind);
  }
  return true;
}

/* ---------------- 极光液态玻璃 2.0：封面取色与 A/B 交叉淡化 ---------------- */
const colorCache = new Map();
let auroraState = { layerA: null, layerB: null, front: 'a', lastSrc: '', timer: 0, fromPalette: false };

function coverHslCss(h, s, l, alpha) {
  const hh = ((Number(h) || 0) % 360 + 360) % 360;
  const ss = Math.max(20, Math.min(96, Number(s) || 50));
  const ll = Math.max(20, Math.min(88, Number(l) || 55));
  return `hsl(${hh.toFixed(1)} ${ss.toFixed(1)}% ${ll.toFixed(1)}% / ${alpha})`;
}

/** 把封面色板写到主界面四向环境光（#ambient 行内变量，仅覆盖本容器，不改主题强调色） */
export function applyCoverPaletteToAmbient(detail, doc) {
  const d = doc || (typeof document !== 'undefined' ? document : null);
  if (!d || !d.getElementById || !detail || !detail.c1 || !detail.c2 || !detail.c3) return false;
  const root = d.documentElement;
  const kind = root.getAttribute('data-fairy-theme-kind') || '';
  const amb = d.getElementById('ambient');
  if (!amb) return false;
  if (kind === 'poweramp') {
    for (const k of ['--amb-1', '--amb-2', '--amb-3', '--amb-4', '--amb-glow']) amb.style.removeProperty(k);
    return false;
  }
  const dark = root.getAttribute('data-theme') !== 'light' || kind === 'glass';
  const c1 = detail.c1, c2 = detail.c2, c3 = detail.c3;
  amb.style.setProperty('--amb-1', coverHslCss(c1.h, Math.max(50, c1.s), dark ? 50 : 62, dark ? 0.46 : 0.52));
  amb.style.setProperty('--amb-2', coverHslCss(c3.h, Math.max(54, c3.s), dark ? 52 : 64, dark ? 0.4 : 0.46));
  amb.style.setProperty('--amb-3', coverHslCss(c2.h, Math.max(48, c2.s), dark ? 46 : 60, dark ? 0.44 : 0.5));
  amb.style.setProperty('--amb-4', coverHslCss(c1.h, Math.max(46, c1.s * 0.9), dark ? 48 : 62, dark ? 0.34 : 0.42));
  amb.style.setProperty('--amb-glow', coverHslCss(c1.h, c1.s, dark ? 44 : 64, dark ? 0.22 : 0.26));
  if (detail.final) {
    auroraState.fromPalette = true;
    applyAuroraPair(coverHslCss(c1.h, c1.s, 58, 1), coverHslCss(c3.h, c3.s, 60, 1));
  }
  return true;
}

export function clearCoverPaletteFromAmbient(doc) {
  const d = doc || (typeof document !== 'undefined' ? document : null);
  const amb = d && d.getElementById && d.getElementById('ambient');
  if (!amb) return;
  auroraState.fromPalette = false;
  for (const k of ['--amb-1', '--amb-2', '--amb-3', '--amb-4', '--amb-glow']) amb.style.removeProperty(k);
}

function rgbStr(r, g, b) { return `${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}`; }

function sampleCoverColors(img, cb) {
  try {
    if (!img || !img.complete || !img.naturalWidth) return cb(null);
    const key = img.currentSrc || img.src;
    if (colorCache.has(key)) { cb(colorCache.get(key)); return; }
    const c = document.createElement('canvas');
    c.width = 24; c.height = 24;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, 24, 24);
    const data = ctx.getImageData(0, 0, 24, 24).data;
    let tr = 0, tg = 0, tb = 0, tn = 0;
    let sr = 0, sg = 0, sb = 0, sn = 0, bestScore = -1;
    const px = [];
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      if (lum > 22 && lum < 232) { tr += r; tg += g; tb += b; tn++; }
      px.push([r, g, b, lum]);
    }
    // 副色选与主色色相差明显、饱和适中的像素群（简单取四角偏亮样本做点缀）
    for (let i = 0; i < px.length; i += 5) {
      const [r, g, b, lum] = px[i];
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      const sat = mx ? (mx - mn) / mx : 0;
      if (lum > 60 && lum < 215 && sat > 0.32) { const s = sat * 100 - Math.abs(lum - 130) * 0.2; sr += r; sg += g; sb += b; sn++; if (s > bestScore) bestScore = s; }
    }
    const out = tn >= 12 ? {
      c1: rgbStr(tr / tn, tg / tn, tb / tn),
      c2: sn >= 6 ? rgbStr(sr / sn, sg / sn, sb / sn) : rgbStr(tr / tn * 0.85, tg / tn * 0.85, tb / tn * 1.08),
    } : null;
    if (colorCache.size > 16) colorCache.delete(colorCache.keys().next().value);
    colorCache.set(key, out);
    cb(out);
  } catch (e) { cb(null); }
}

function applyAuroraPair(c1, c2) {
  if (!auroraState.layerA || !auroraState.layerB) return;
  const showA = auroraState.front !== 'a';
  const frontEl = showA ? auroraState.layerA : auroraState.layerB;
  const backEl = showA ? auroraState.layerB : auroraState.layerA;
  frontEl.style.background = `radial-gradient(ellipse 62% 56% at 22% 24%, rgba(${c1}, 0.34), transparent 72%), radial-gradient(ellipse 58% 52% at 80% 78%, rgba(${c2}, 0.28), transparent 74%)`;
  frontEl.classList.add('is-front');
  backEl.classList.remove('is-front');
  auroraState.front = showA ? 'a' : 'b';
}

function syncAuroraFromCover() {
  const root = document.documentElement;
  const kind = root.getAttribute('data-fairy-theme-kind') || '';
  if (kind && kind !== 'glass') return;
  const img = document.getElementById('pbCover');
  const src = img && img.currentSrc || (img && img.src) || '';
  const rs = getComputedStyle(root);
  const fallback1 = (rs.getPropertyValue('--accent-rgb') || '250,45,72').trim();
  const fallback2 = (rs.getPropertyValue('--accent-2-rgb') || '255,95,115').trim();
  if (!src || src === auroraState.lastSrc) return;
  auroraState.lastSrc = src;
  auroraState.fromPalette = false;
  sampleCoverColors(img, (res) => {
    if (auroraState.fromPalette) return;
    applyAuroraPair(res ? res.c1 : fallback1, res ? res.c2 : fallback2);
  });
}

/* ---------------- 歌词页 3 秒无操作空闲淡出 ---------------- */
let npIdleTimer = 0;
function scheduleNpIdle(np) {
  clearTimeout(npIdleTimer);
  np.classList.remove('fm-np-idle');
  npIdleTimer = setTimeout(() => {
    if (!np.classList.contains('open') && np.getAttribute('aria-hidden') !== 'false') return;
    if (np.matches(':hover') && np.querySelector('.np-controls:hover')) return;
    np.classList.add('fm-np-idle');
  }, 3000);
}

let studioRuntimeInit = false;
export function initStudioStylesheetLoader(doc, win) {
  const d = doc || (typeof document !== 'undefined' ? document : null);
  const w = win || (typeof window !== 'undefined' ? window : null);
  if (!d || studioRuntimeInit) { syncStudioStylesheet(d); return true; }
  studioRuntimeInit = true;
  syncStudioStylesheet(d);

  const MO = (w && w.MutationObserver) || (typeof MutationObserver !== 'undefined' ? MutationObserver : null);
  if (MO && d.documentElement) {
    const mo = new MO(() => { syncStudioStylesheet(d); });
    mo.observe(d.documentElement, { attributes: true, attributeFilter: ['data-fairy-theme-kind'] });
  }

  // 仅在浏览器/DOM 环境挂载视觉增强（单测 mock document 无 getElementById 自动跳过）
  if (typeof d.getElementById !== 'function' || typeof d.querySelector !== 'function' || !d.body) return true;
  const amb = d.getElementById('ambient');
  if (amb) {
    const wrap = d.createElement('div');
    wrap.className = 'amb-aurora-wrap';
    const a = d.createElement('div');
    a.className = 'amb-aurora';
    const b = d.createElement('div');
    b.className = 'amb-aurora is-front';
    wrap.appendChild(a); wrap.appendChild(b);
    amb.insertBefore(wrap, amb.firstChild || null);
    auroraState.layerA = a; auroraState.layerB = b; auroraState.front = 'b';
  }

  if (MO) {
    const pb = d.getElementById('pbCover');
    if (pb) {
      const obs = new MO(() => {
        clearTimeout(auroraState.timer);
        auroraState.timer = setTimeout(syncAuroraFromCover, 180);
      });
      obs.observe(pb, { attributes: true, attributeFilter: ['src'] });
    }
    if (d.documentElement) {
      const moTheme = new MO(() => { setTimeout(syncAuroraFromCover, 60); });
      moTheme.observe(d.documentElement, { attributes: true, attributeFilter: ['data-fairy-theme-kind', 'data-theme'] });
    }
  }

  let lastCoverPalette = null;
  if (w && typeof w.addEventListener === 'function') {
    w.addEventListener('sona:cover-palette', (ev) => {
      if (ev && ev.detail) {
        lastCoverPalette = ev.detail;
        applyCoverPaletteToAmbient(ev.detail, d);
      }
    });
    // 主题 / 明暗切换会由 applyAccentColors 重写根变量；下一帧重新叠回封面环境色
    const moAmb = MO && d.documentElement ? new MO(() => {
      clearTimeout(auroraState._reapplyT);
      auroraState._reapplyT = setTimeout(() => {
        if (lastCoverPalette) applyCoverPaletteToAmbient(lastCoverPalette, d);
      }, 120);
    }) : null;
    if (moAmb) moAmb.observe(d.documentElement, { attributes: true, attributeFilter: ['data-fairy-theme-kind', 'data-theme'] });
  }

  const np = d.getElementById('nowplaying');
  if (np && typeof np.addEventListener === 'function') {
    let lastMove = 0;
    const wake = () => scheduleNpIdle(np);
    np.addEventListener('pointermove', () => {
      const now = Date.now();
      if (now - lastMove < 350) return;
      lastMove = now;
      wake();
    }, { passive: true });
    np.addEventListener('pointerdown', wake, { passive: true });
    np.addEventListener('wheel', wake, { passive: true });
    np.addEventListener('transitionend', (e) => {
      if (e.propertyName === 'opacity' || e.propertyName === 'transform') {
        if (np.classList.contains('open') || np.getAttribute('aria-hidden') === 'false') scheduleNpIdle(np);
        else { clearTimeout(npIdleTimer); np.classList.remove('fm-np-idle'); }
      }
    });
  }

  setTimeout(syncAuroraFromCover, 1200);
  return true;
}

// ESM 导入即挂载样式加载器（与 poweramp-theme.js 行为一致）
if (typeof document !== 'undefined') {
  try { initStudioStylesheetLoader(document, typeof window !== 'undefined' ? window : undefined); } catch (e) { /* 忽略非浏览器环境 */ }
}
