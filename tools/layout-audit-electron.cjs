'use strict';
/* Layout audit Electron entry.
 * Run through tools/layout-audit.mjs so SONA_USER_DATA, LAYOUT_AUDIT_OUT and
 * LAYOUT_AUDIT_OPTS are always set. Uses the app's real main process / preload /
 * renderer with an isolated temporary userData directory.
 */
const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow, ipcMain } = require('electron');

const ROOT = path.resolve(__dirname, '..');
const OUT = process.env.LAYOUT_AUDIT_OUT || path.join(ROOT, 'layout-audit', 'baseline');
const OPTS = (() => {
  try { return JSON.parse(process.env.LAYOUT_AUDIT_OPTS || '{}'); } catch { return {}; }
})();
const USER_DATA = process.env.SONA_USER_DATA || '';
if (!USER_DATA) {
  console.error('[layout-audit] missing SONA_USER_DATA');
  process.exit(2);
}
fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(path.join(OUT, 'json'), { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...args) => console.log('[layout-audit]', ...args);

/* ---------- mock search providers (only in isolated test DB) ---------- */
const MOCK_TITLES = [
  '夜曲', '夜的第七章', '夜空中最亮的星（现场版）', '这一生关于你的风景（超长歌名测试：当标题过长时是否仍然保持优雅的截断与间距）',
  '晴天', '稻香', '以父之名', '青花瓷', '七里香', '慢慢喜欢你', '一路向北', '平凡之路',
  'Fairy Tale', 'Moonlight Sonata', 'River Flows in You',
];
const PLATFORMS = ['netease', 'qq', 'kugou', 'bilibili', 'qishui'];
function mocksFor(platform, limit = 8) {
  const idx = PLATFORMS.indexOf(platform);
  return MOCK_TITLES.slice(0, limit).map((title, i) => ({
    id: `${platform}-${1000 + i}`,
    uid: `${platform}:${platform}-${1000 + i}`,
    platform,
    title,
    artist: i % 3 === 0 ? '周杰伦' : (i % 3 === 1 ? 'Fairy 测试歌手' : '一个名字比较长的测试歌手组合'),
    album: i % 2 ? '十一月的萧邦' : 'Test Album',
    duration: 180 + i * 17,
    vip: i % 4 === 0,
    local: false,
    cover: '',
  }));
}
function installMockSearchIpc() {
  const channels = ['search', 'search:aggregate', 'search:ext', 'search:aggregateExt', 'search:suggest'];
  for (const ch of channels) {
    try { ipcMain.removeHandler(ch); } catch { /* ignore */ }
  }
  ipcMain.handle('search', (_e, { platform, limit } = {}) => ({ ok: true, list: mocksFor(platform || 'netease', limit || 8) }));
  ipcMain.handle('search:aggregate', () => {
    const results = {};
    PLATFORMS.forEach((p) => { results[p] = { ok: true, list: mocksFor(p, p === 'netease' ? 8 : 5) }; });
    return { ok: true, results };
  });
  ipcMain.handle('search:ext', () => ({ ok: true, list: [], unsupported: false }));
  ipcMain.handle('search:aggregateExt', () => ({ ok: true, results: {} }));
  ipcMain.handle('search:suggest', () => ({ ok: true, list: [] }));
}

/* ======================================================================
 * In-page audit function. It is stringified and injected through
 * webContents.executeJavaScript (no Node access inside the page).
 * ====================================================================== */
function pageAudit() {
  const VW = window.innerWidth;
  const VH = window.innerHeight;
  const clean = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  const short = (s, n) => { const a = Array.from(clean(s)); return a.slice(0, n).join(''); };
  const cssEscape = (s) => {
    try { if (window.CSS && CSS.escape) return CSS.escape(String(s)); } catch { /* ignore */ }
    return String(s).replace(/[^a-zA-Z0-9_-]/g, '\\$&');
  };
  const STATE_CLASS = /^(active|open|show|hidden|visible|focused|hover|selected|is-|has-|on$|off$)/;
  const selectorFor = (el) => {
    if (!el || el.nodeType !== 1) return '';
    if (el.id) return '#' + cssEscape(el.id);
    const tag = el.tagName.toLowerCase();
    const cls = Array.from(el.classList || []).filter((c) => !STATE_CLASS.test(c)).slice(0, 3);
    let own = tag + (cls.length ? '.' + cls.map(cssEscape).join('.') : '');
    let p = el.parentElement;
    for (let depth = 0; p && depth < 3; depth++, p = p.parentElement) {
      if (p.id) return '#' + cssEscape(p.id) + ' > ' + own;
    }
    return own;
  };
  const rectOf = (el) => {
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.left * 10) / 10, y: Math.round(r.top * 10) / 10, w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10, r: Math.round(r.right * 10) / 10, b: Math.round(r.bottom * 10) / 10 };
  };
  const inViewport = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width <= 0.1 || r.height <= 0.1) return false;
    return r.right > 0 && r.bottom > 0 && r.left < VW && r.top < VH;
  };
  const isVisible = (el) => {
    if (!el || el.nodeType !== 1 || !inViewport(el)) return false;
    if (el.closest('script,style,noscript,template,[hidden],.view:not(.active),.st-panel:not(.active)')) return false;
    let node = el;
    while (node && node.nodeType === 1) {
      const cs = getComputedStyle(node);
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse' || Number(cs.opacity) === 0) return false;
      if (node === document.body || node === document.documentElement) break;
      node = node.parentElement;
    }
    return true;
  };
  const directText = (el) => {
    let out = '';
    for (const n of el.childNodes || []) {
      if (n.nodeType === 3 && n.nodeValue && n.nodeValue.trim()) out += ' ' + n.nodeValue;
    }
    return clean(out);
  };
  const isButtonLike = (el) => !!(el && el.matches && el.matches('button, .btn, [role="button"], input[type="button"], input[type="submit"], input[type="reset"]'));
  const isControl = (el) => !!(el && el.matches && el.matches('button, input:not([type="hidden"]), select, textarea, .btn, [role="button"]'));
  const controlDesc = (el) => ({
    selector: selectorFor(el),
    tag: el.tagName.toLowerCase(),
    id: el.id || '',
    cls: Array.from(el.classList || []).slice(0, 4).join(' '),
    type: el.getAttribute('type') || '',
    role: el.getAttribute('role') || '',
    fontSize: getComputedStyle(el).fontSize || '',
    width: Math.round(el.getBoundingClientRect().width * 10) / 10,
    height: Math.round(el.getBoundingClientRect().height * 10) / 10,
    text: short(el.innerText || el.getAttribute('aria-label') || el.getAttribute('title') || '', 18),
  });
  const CONTROL_SEL = 'button, input:not([type="hidden"]), select, textarea, .btn, [role="button"]';
  const scrollerStyles = new Set(['auto', 'scroll']);
  const clippedStyles = new Set(['hidden', 'auto', 'scroll', 'clip']);

  // Audit only the topmost visible layer, so an open full-screen player / dialog is not
  // polluted by occluded elements behind it.
  const scopeRoot = (() => {
    const layerVisible = (el) => {
      if (!el) return false;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 1 && r.height > 1;
    };
    const modalLayers = [
      ['#shareLayer', '#shDialog'], ['#songInfoLayer', '#siDialog'], ['#dlPickLayer', '#dlpDialog'],
      ['#togetherLayer', '#tgDialog'], ['#lpLayer', '#lpDialog'], ['#coverLayer', '#cvDialog'],
      ['#acctLayer', '#acctDialog'], ['#cmtLayer', '#cmtDialog'],
    ];
    for (const [layerSel, dialogSel] of modalLayers) {
      const layer = document.querySelector(layerSel);
      if (layer && layer.classList.contains('open') && layerVisible(layer)) {
        const dlg = document.querySelector(dialogSel);
        return dlg && layerVisible(dlg) ? dlg : layer;
      }
    }
    const np = document.querySelector('#nowplaying');
    if (np && np.classList.contains('open') && layerVisible(np)) return np;
    for (const sel of ['#queuePanel', '#npQueue', '#npToolsPanel']) {
      const p = document.querySelector(sel);
      if (p && p.classList.contains('open') && layerVisible(p)) return p;
    }
    const fontPop = document.querySelector('#gfFontPop');
    if (fontPop && !fontPop.hidden && layerVisible(fontPop)) return fontPop;
    const toolPop = document.querySelector('#npToolsPanel');
    if (toolPop && layerVisible(toolPop) && toolPop.getAttribute('aria-hidden') === 'false') return toolPop;
    return document.body;
  })();
  const isInsideScope = (el) => scopeRoot === document.body || el === scopeRoot || scopeRoot.contains(el);

  function hasScrollerAncestor(el) {
    let p = el;
    let n = 0;
    while (p && p.nodeType === 1 && n < 14) {
      const cs = getComputedStyle(p);
      if (scrollerStyles.has(cs.overflowX) || scrollerStyles.has(cs.overflowY)) return true;
      p = p.parentElement; n++;
    }
    return false;
  }
  function clippedBy(el, boundary, er) {
    let p = el.parentElement;
    let n = 0;
    while (p && p.nodeType === 1 && p !== boundary && n < 18) {
      const cs = getComputedStyle(p);
      if (clippedStyles.has(cs.overflowX) || clippedStyles.has(cs.overflowY)) {
        const pr = p.getBoundingClientRect();
        if (er.right > pr.right + 1.5 || er.left < pr.left - 1.5 || er.bottom > pr.bottom + 1.5 || er.top < pr.top - 1.5) return true;
      }
      p = p.parentElement; n++;
    }
    const bcs = getComputedStyle(boundary);
    if (clippedStyles.has(bcs.overflowX) || clippedStyles.has(bcs.overflowY)) {
      const br = boundary.getBoundingClientRect();
      if (er.right > br.right + 1.5 || er.left < br.left - 1.5 || er.bottom > br.bottom + 1.5 || er.top < br.top - 1.5) return true;
    }
    return false;
  }

  const allEls = Array.from(scopeRoot.querySelectorAll('*')).filter((el) => isVisible(el));
  const directTextEls = [];
  const histMap = new Map();
  const halfSamples = [];
  const smallCn = [];
  let halfPixelTotal = 0;
  let smallCnTotal = 0;

  /* ---- 1. font size histogram ---- */
  for (const el of allEls) {
    const txt = directText(el);
    if (!txt) continue;
    const cs = getComputedStyle(el);
    const fontSize = cs.fontSize || '';
    const px = Number.parseFloat(fontSize) || 0;
    if (px <= 0) continue;
    directTextEls.push({ el, txt, cs, px });
    const key = (Math.round(px * 100) / 100).toString();
    histMap.set(key, (histMap.get(key) || 0) + 1);
    // "Half-pixel" strictly means a .5 step (e.g. 11.5px / 13.5px). Other fractional
    // values (28.57px from rem/vw math) still appear in the histogram but are not counted here.
    const isHalf = Math.abs((px - Math.floor(px)) - 0.5) < 0.06;
    if (isHalf) {
      halfPixelTotal++;
      if (halfSamples.length < 80) halfSamples.push({ selector: selectorFor(el), text: short(txt, 14), fontSize });
    }
    if (px < 11 - 0.01 && /[\u3400-\u9fff]/.test(txt)) {
      smallCnTotal++;
      if (smallCn.length < 120) smallCn.push({ selector: selectorFor(el), text: short(txt, 12), fontSize, color: cs.color });
    }
  }
  const histogram = Array.from(histMap.entries()).map(([size, count]) => ({ size: Number(size), count })).sort((a, b) => a.size - b.size);

  /* ---- 2. overflow ---- */
  const overflowX = [];
  const overflowY = [];
  const boundaryOverflow = [];
  const marqueeExcluded = [];
  let overflowXTotal = 0;
  let overflowYTotal = 0;
  let boundaryOverflowTotal = 0;
  const marqueeRe = /marquee|ticker|np-lyric-line|np-lyric-rail|lyrics-inner|np-wave-svg/i;
  for (const el of allEls) {
    if (!(el.matches && (el.matches('button, input, select, textarea, a, .btn, [role="button"], [role="tab"]') || directText(el)))) continue;
    if (el === document.body || el === document.documentElement) continue;
    const txt = directText(el) || short(el.innerText || '', 30);
    if (!txt) continue;
    const cs = getComputedStyle(el);
    const sw = el.scrollWidth; const cw = el.clientWidth;
    const sh = el.scrollHeight; const ch = el.clientHeight;
    const hOver = cw > 0 && sw > cw + 1;
    const vOver = ch > 0 && sh > ch + 1;
    if (!hOver && !vOver) continue;
    if (hasScrollerAncestor(el)) continue;
    const isEllipsis = cs.textOverflow === 'ellipsis';
    const lineClamp = cs.webkitLineClamp && cs.webkitLineClamp !== 'none';
    if ((hOver && isEllipsis) || (vOver && lineClamp)) continue;
    const eclass = (el.className && typeof el.className === 'string') ? el.className : '';
    const rec = {
      selector: selectorFor(el),
      tag: el.tagName.toLowerCase(),
      id: el.id || '',
      cls: eclass.split(/\s+/).filter(Boolean).slice(0, 4).join(' '),
      text: short(txt, 30),
      scrollWidth: sw, clientWidth: cw, scrollHeight: sh, clientHeight: ch,
      overflowX: cs.overflowX, overflowY: cs.overflowY,
      rect: rectOf(el),
    };
    if (marqueeRe.test(eclass + ' ' + selectorFor(el))) {
      if (marqueeExcluded.length < 40) marqueeExcluded.push({ ...rec, reason: 'marquee/animated lyric track (excluded)' });
      continue;
    }
    if (hOver) {
      overflowXTotal++;
      if (overflowX.length < 140) overflowX.push({ ...rec, delta: sw - cw });
    }
    if (vOver) {
      overflowYTotal++;
      if (overflowY.length < 140) overflowY.push({ ...rec, delta: sh - ch });
    }
  }

  const BOUNDARY_SEL = '[role="dialog"], .st-panel.active, .np-tools-panel, #npToolsPanel, .queue-panel.open, .np-queue.open, .np-side-panel.open, .font-pick-pop:not([hidden]), .search-suggest:not([hidden]), .ctx-menu, .np-more-menu.open';
  const boundaries = Array.from(document.querySelectorAll(BOUNDARY_SEL)).filter((b) => isVisible(b) && isInsideScope(b));
  const seenBoundary = new Set();
  for (const boundary of boundaries) {
    if (seenBoundary.has(boundary)) continue;
    seenBoundary.add(boundary);
    const br = boundary.getBoundingClientRect();
    if (br.width < 40 || br.height < 30) continue;
    if (br.width > VW * 0.94 && br.height > VH * 0.94) continue; // full-screen layer, not a dialog/panel
    const bName = selectorFor(boundary);
    const candidates = Array.from(boundary.querySelectorAll('*')).filter((el) => {
      if (!isVisible(el)) return false;
      return !!(directText(el) || isControl(el) || el.matches('label, .set-row, .set-title, .set-desc, .set-val, .row-title, .row-sub, .pl-card-name, .pl-card-meta, img, canvas'));
    });
    for (const el of candidates) {
      if (el === boundary) continue;
      const er = el.getBoundingClientRect();
      const left = br.left - er.left;
      const right = er.right - br.right;
      const top = br.top - er.top;
      const bottom = er.bottom - br.bottom;
      if (Math.max(left, right, top, bottom) <= 1.2) continue;
      if (clippedBy(el, boundary, er)) continue;
      boundaryOverflowTotal++;
      if (boundaryOverflow.length < 140) {
        boundaryOverflow.push({
          boundary: bName,
          selector: selectorFor(el),
          tag: el.tagName.toLowerCase(),
          id: el.id || '',
          cls: (typeof el.className === 'string' ? el.className : '').split(/\s+/).filter(Boolean).slice(0, 4).join(' '),
          text: short(directText(el) || el.innerText || '', 28),
          out: { left: Math.round(Math.max(0, left)), right: Math.round(Math.max(0, right)), top: Math.round(Math.max(0, top)), bottom: Math.round(Math.max(0, bottom)) },
          rect: rectOf(el),
        });
      }
    }
  }

  /* ---- 3. same-row control height / center mismatch ---- */
  const controlMismatch = [];
  let controlMismatchTotal = 0;
  const containers = allEls.filter((el) => {
    const cs = getComputedStyle(el);
    return /(^|-)flex$|grid$/.test(cs.display) && el.getBoundingClientRect().height >= 16;
  });
  const seenMismatch = new Set();
  for (const container of containers) {
    // Only controls that belong directly to THIS flex/grid formatting context
    // (nearest flex/grid ancestor === container); avoids pairing controls from
    // unrelated nested rows in large layout wrappers.
    const nearestFg = (el) => {
      let p = el.parentElement;
      while (p && p !== document.body && p !== document.documentElement) {
        const d = getComputedStyle(p).display;
        if (/(^|-)flex$|grid$/.test(d)) return p;
        p = p.parentElement;
      }
      return null;
    };
    const controls = Array.from(container.querySelectorAll(CONTROL_SEL)).filter((c) => {
      if (!isVisible(c)) return false;
      return nearestFg(c) === container;
    });
    if (controls.length < 2) continue;
    const withRect = controls.map((c) => {
      const r = c.getBoundingClientRect();
      return { c, r, cy: r.top + r.height / 2, ot: c.offsetTop };
    }).sort((a, b) => a.r.left - b.r.left);
    // cluster by visual row
    const rows = [];
    for (const item of withRect) {
      let row = rows.find((rw) => {
        const rep = rw[0];
        return Math.abs(item.cy - rep.cy) <= Math.max(8, Math.min(item.r.height, rep.r.height) * 0.42) || Math.abs(item.ot - rep.ot) <= 4;
      });
      if (!row) { row = []; rows.push(row); }
      row.push(item);
    }
    for (const row of rows) {
      if (row.length < 2) continue;
      row.sort((a, b) => a.r.left - b.r.left);
      for (let i = 0; i < row.length - 1; i++) {
        const a = row[i]; const b = row[i + 1];
        if (a.c.contains(b.c) || b.c.contains(a.c)) continue;
        const hd = Math.abs(a.r.height - b.r.height);
        const cd = Math.abs(a.cy - b.cy);
        if (!(hd > 1.5 || cd > 2)) continue;
        const gap = b.r.left - a.r.right;
        if (gap > 720) continue; // same flex row wrapped far apart? avoid page-edge pairs
        const key = selectorFor(a.c) + '|' + selectorFor(b.c);
        if (seenMismatch.has(key)) continue;
        seenMismatch.add(key);
        controlMismatchTotal++;
        if (controlMismatch.length < 140) {
          controlMismatch.push({
            container: selectorFor(container),
            containerCls: (typeof container.className === 'string' ? container.className : '').split(/\s+/).filter(Boolean).slice(0, 4).join(' '),
            row: short(container.innerText || '', 24).replace(/\n/g, ' '),
            left: { ...controlDesc(a.c), height: Math.round(a.r.height * 10) / 10, centerY: Math.round(a.cy * 10) / 10 },
            right: { ...controlDesc(b.c), height: Math.round(b.r.height * 10) / 10, centerY: Math.round(b.cy * 10) / 10 },
            heightDiff: Math.round(hd * 10) / 10,
            centerDiff: Math.round(cd * 10) / 10,
            reason: hd > 1.5 ? (cd > 2 ? 'height+center' : 'height') : 'center',
          });
        }
      }
    }
  }

  /* ---- 4. unexpected overlap: buttons vs independent text blocks ---- */
  const buttons = allEls.filter((el) => isButtonLike(el) && !el.closest('svg')).map((el) => ({ el, r: el.getBoundingClientRect(), sel: selectorFor(el) }));
  const OVERLAY_RE = /(^|\s)(badge|badge-vip|src-pill|fmt-tag|dl-tag|tooltip|popover|dropdown|np-more-menu|np-tools-panel|np-side-panel|queue-panel|np-queue|font-pick-pop|search-suggest|ctx-menu|toast|res-dot|ext-badge|pl-card-play|row-play|rp-play|rp-eq|cover-sheen|sw-menu|ts-check|ts-kind|ts-pay|ts-arrow)/;
  const FLOAT_SEL = '[role="menu"], [role="listbox"], .np-more-menu, .ctx-menu, .font-pick-pop, .search-suggest, .toast, .np-tools-panel, .queue-panel, .np-queue';
  const textBlocks = directTextEls.filter(({ el, txt }) => {
    if (isButtonLike(el)) return false;
    if (el.closest(CONTROL_SEL)) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 6 || r.height < 6) return false;
    if (txt.length < 1) return false;
    if (el.closest(FLOAT_SEL)) return false;
    const cls = (typeof el.className === 'string' ? el.className : '');
    if (OVERLAY_RE.test(cls)) return false;
    const cs = getComputedStyle(el);
    if (cs.position === 'fixed') return false;
    return true;
  }).map(({ el, txt }) => ({ el, txt, r: el.getBoundingClientRect(), sel: selectorFor(el) }));
  const overlaps = [];
  let overlapTotal = 0;
  const seenOverlap = new Set();
  for (const b of buttons) {
    for (const t of textBlocks) {
      if (b.el.contains(t.el) || t.el.contains(b.el)) continue;
      // The bottom player bar is deliberate fixed chrome floating over the scrolled view.
      const bInBar = !!b.el.closest('#playerbar');
      const tInBar = !!t.el.closest('#playerbar');
      if (bInBar !== tInBar) continue;
      const ix = Math.min(b.r.right, t.r.right) - Math.max(b.r.left, t.r.left);
      const iy = Math.min(b.r.bottom, t.r.bottom) - Math.max(b.r.top, t.r.top);
      if (ix <= 1 || iy <= 1) continue;
      const ia = ix * iy;
      const ba = b.r.width * b.r.height;
      const ta = t.r.width * t.r.height;
      if (!ba || !ta) continue;
      const rb = ia / ba; const rt = ia / ta;
      if (!(rb > 0.15 && rt > 0.15)) continue;
      const key = b.sel + '|' + t.sel + '|' + short(t.txt, 12);
      if (seenOverlap.has(key)) continue;
      seenOverlap.add(key);
      overlapTotal++;
      if (overlaps.length < 120) {
        overlaps.push({
          button: { selector: b.sel, text: short(b.el.innerText || b.el.getAttribute('title') || '', 20), cls: (typeof b.el.className === 'string' ? b.el.className : '').split(/\s+/).slice(0, 4).join(' '), rect: rectOf(b.el) },
          text: { selector: t.sel, text: short(t.txt, 24), cls: (typeof t.el.className === 'string' ? t.el.className : '').split(/\s+/).slice(0, 4).join(' '), rect: rectOf(t.el) },
          overlapArea: Math.round(ia),
          ratioButton: Math.round(rb * 100) / 100,
          ratioText: Math.round(rt * 100) / 100,
        });
      }
    }
  }

  /* ---- 5. nowrap truncation without ellipsis ---- */
  const truncations = [];
  let truncationTotal = 0;
  for (const { el, txt, cs } of directTextEls) {
    if (cs.whiteSpace !== 'nowrap') continue;
    if (cs.textOverflow === 'ellipsis') continue;
    if (el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 0) {
      truncationTotal++;
      if (truncations.length < 100) {
        truncations.push({
          selector: selectorFor(el),
          tag: el.tagName.toLowerCase(),
          id: el.id || '',
          cls: (typeof el.className === 'string' ? el.className : '').split(/\s+/).filter(Boolean).slice(0, 4).join(' '),
          text: short(txt, 26),
          clientWidth: el.clientWidth,
          scrollWidth: el.scrollWidth,
          delta: el.scrollWidth - el.clientWidth,
          rect: rectOf(el),
        });
      }
    }
  }

  /* ---- standalone widget/tray control inventory ---- */
  const controls = [];
  for (const el of allEls) {
    if (!isControl(el)) continue;
    if (controls.length >= 80) break;
    controls.push(controlDesc(el));
  }

  const root = document.documentElement;
  return {
    meta: {
      viewport: { w: VW, h: VH },
      dpr: window.devicePixelRatio || 1,
      theme: root.dataset.fairyTheme || 'glass',
      themeKind: root.dataset.fairyThemeKind || 'glass',
      title: document.title || '',
      scope: scopeRoot.id ? '#' + scopeRoot.id : (scopeRoot.tagName ? scopeRoot.tagName.toLowerCase() : 'body'),
      fullPage: scopeRoot === document.body,
      visibleElements: allEls.length,
      directTextElements: directTextEls.length,
      buttons: buttons.length,
      textBlocks: textBlocks.length,
      controls: controls.length,
      capturedAt: new Date().toISOString(),
    },
    counts: {
      halfPixelFont: halfPixelTotal,
      smallChineseFont: smallCnTotal,
      overflowX: overflowXTotal,
      overflowY: overflowYTotal,
      boundaryOverflow: boundaryOverflowTotal,
      controlMismatch: controlMismatchTotal,
      overlap: overlapTotal,
      truncation: truncationTotal,
      marqueeExcluded: marqueeExcluded.length,
    },
    histogram,
    halfPixelSamples: halfSamples,
    smallChinese: smallCn,
    overflowX,
    overflowY,
    boundaryOverflow,
    marqueeExcluded,
    controlMismatch,
    overlaps,
    truncations,
    controls,
  };
}

/* ======================================================================
 * Electron orchestration
 * ====================================================================== */
let mainWin = null;
let mainReadyResolve = null;
const mainReady = new Promise((res) => { mainReadyResolve = res; });
let searchMocked = false;

app.on('browser-window-created', (_e, win) => {
  if (!searchMocked) {
    searchMocked = true;
    installMockSearchIpc();
  }
  const isMain = win && win.getParentWindow && win.getParentWindow() === null;
  if (!mainWin && isMain) {
    mainWin = win;
    win.webContents.once('did-finish-load', () => mainReadyResolve(win));
    // main window may already be loaded if event fired late (unlikely)
    if (!win.webContents.isLoading()) mainReadyResolve(win);
  }
});

// The app's real main process registers all IPC and creates the real window.
require(path.join(ROOT, 'main', 'main.js'));

async function evalJs(win, code) {
  return win.webContents.executeJavaScript(code, true);
}
const js = (fn, ...args) => `(${fn.toString()})(${args.map((a) => JSON.stringify(a)).join(',')})`;

async function waitFor(win, expr, timeout = 6000, interval = 120) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try {
      const ok = await evalJs(win, `(() => { try { return !!(${expr}); } catch { return false; } })()`);
      if (ok) return true;
    } catch { /* navigation/transient */ }
    await sleep(interval);
  }
  return false;
}

async function setViewport(win, w, h) {
  try { win.setMinimumSize(760, 560); } catch { /* ignore */ }
  try { win.setResizable(true); } catch { /* ignore */ }
  // frame is disabled in the app, so bounds == content bounds
  win.setBounds({ x: 0, y: 0, width: w, height: h });
  await sleep(110);
  let actual = await evalJs(win, '({ w: innerWidth, h: innerHeight })');
  if (actual.w !== w || actual.h !== h) {
    try { win.setContentSize(w, h); } catch { /* ignore */ }
    await sleep(90);
    actual = await evalJs(win, '({ w: innerWidth, h: innerHeight })');
  }
  return actual;
}

async function setTheme(win, themeId) {
  await evalJs(win, `(() => { try { window.FairyThemes && window.FairyThemes.setActive(${JSON.stringify(themeId)}, { persist: false }); } catch (e) { return String(e); } return document.documentElement.dataset.fairyTheme || 'glass'; })()`);
  await sleep(110);
  // wait studio stylesheet or flat skin stylesheet to settle
  await waitFor(win, `(() => { const k = document.documentElement.dataset.fairyThemeKind || 'glass'; if (k === 'hifi' || k === 'paper') { const l = document.getElementById('studioThemeStylesheet'); return !l || !!l.sheet; } return true; })()`, 3000, 70);
  await sleep(70);
}

async function closeOverlays(win) {
  await evalJs(win, `(() => {
    const click = (sel) => { const el = document.querySelector(sel); if (el && el.offsetParent !== null) { try { el.click(); } catch {} } };
    for (const sel of ['#siClose', '#dlpCancel', '#shX', '#tgX', '#lpCancel', '#qpClose', '#npQpClose']) click(sel);
    const gf = document.querySelector('#gfFontPop'); if (gf && !gf.hidden) { try { document.querySelector('#gfFontBtn')?.click(); } catch {} }
    try { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); } catch {}
    try { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); } catch {}
    return true;
  })()`);
  await sleep(75);
}

async function goHome(win) {
  await closeOverlays(win);
  await evalJs(win, `(() => {
    const b = document.querySelector('#nav .nav-item[data-route="home"], .nav-item[data-route="home"]'); if (b) b.click();
    const inp = document.querySelector('#searchInput');
    if (inp) {
      try { inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true })); } catch {}
      inp.blur();
      inp.value = '';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    }
    const sug = document.querySelector('#searchSuggest'); if (sug) sug.hidden = true;
    const c = document.querySelector('#content'); if (c) c.scrollTop = 0;
    return true;
  })()`);
  await waitFor(win, `document.querySelector('#view-home')?.classList.contains('active')`, 3500);
  await sleep(150);
  await evalJs(win, `(() => { const sug = document.querySelector('#searchSuggest'); if (sug) sug.hidden = true; const inp = document.querySelector('#searchInput'); if (inp) inp.blur(); return true; })()`);
  await sleep(35);
}

async function runSearch(win) {
  await goHome(win);
  await evalJs(win, `(() => {
    const inp = document.querySelector('#searchInput');
    inp.focus();
    inp.value = '夜曲';
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
    return true;
  })()`);
  const ok = await waitFor(win, `!document.querySelector('#searchBody')?.hidden && document.querySelectorAll('#searchBody .song-row').length > 0`, 7000, 150);
  await evalJs(win, `(() => {
    const inp = document.querySelector('#searchInput');
    if (inp) {
      try { inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true })); } catch {}
      inp.blur();
    }
    const sug = document.querySelector('#searchSuggest'); if (sug) sug.hidden = true;
    return true;
  })()`);
  await sleep(170);
  return ok;
}

async function openFavoritesIndex(win) {
  await closeOverlays(win);
  await evalJs(win, `(() => { const b = document.querySelector('#nav .nav-item[data-route="favorites"], .nav-item[data-route="favorites"]'); if (b) b.click(); return true; })()`);
  await waitFor(win, `document.querySelector('#view-favorites')?.classList.contains('active')`, 3500);
  await sleep(120);
  await evalJs(win, `(() => { const back = document.querySelector('#favBack'); const det = document.querySelector('#favDetail'); if (back && det && !det.hidden) back.click(); const idx = document.querySelector('#favIndex'); if (idx) idx.scrollIntoView({ block: 'start' }); return true; })()`);
  await sleep(100);
}

async function openLocalPlaylist(win) {
  await openFavoritesIndex(win);
  const clicked = await evalJs(win, `(() => {
    const card = document.querySelector('.pl-card[data-id="lp_demo"]') || document.querySelector('.pl-card[data-act="lp-open"]:not([data-local-fav="1"])');
    if (!card) return false;
    card.click();
    return true;
  })()`);
  await waitFor(win, `document.querySelector('#favDetail') && !document.querySelector('#favDetail').hidden && document.querySelectorAll('#favList .song-row').length > 0`, 4500);
  await sleep(130);
  return clicked;
}

async function ensureCurrentSong(win) {
  const hasRealCurrent = () => evalJs(win, `(() => {
    const t = document.querySelector('#pbTitle');
    const v = t ? t.textContent.trim() : '';
    return !!v && v !== '—' && v !== '搜索一首歌开始吧' && v !== '未播放';
  })()`);
  if (await hasRealCurrent()) return true;
  // Open lp_demo and click the first local song row (silent local WAV + LRC from isolated seed)
  await openLocalPlaylist(win);
  const info = await evalJs(win, `(() => {
    const row = document.querySelector('#favList .song-row[data-local-music="1"]') || document.querySelector('#favList .song-row');
    if (!row) return null;
    const title = (row.querySelector('.row-title-text') || {}).textContent || '';
    row.click();
    return { title: title.trim(), uid: row.dataset.uid || '' };
  })()`);
  if (!info) return false;
  const expect = info.title.slice(0, 8);
  const ok = await waitFor(win, `(() => {
    const t = document.querySelector('#pbTitle');
    const v = t ? t.textContent.trim() : '';
    return !!v && v !== '—' && v !== '搜索一首歌开始吧';
  })()`, 4500);
  await waitFor(win, `(() => { const l = document.querySelector('#lyricsInner'); return !!l && (l.querySelectorAll('.lyric-line, .ly-line').length > 0 || (!l.textContent.includes('歌词加载') && !l.textContent.includes('暂无歌词') && l.children.length > 0)); })()`, 5000, 140);
  // give the player state / lyrics one beat to settle
  await sleep(220);
  return ok;
}

async function openNowPlayingNormal(win) {
  await closeOverlays(win);
  const open = await evalJs(win, `!!document.querySelector('#nowplaying')?.classList.contains('open')`);
  if (!open) {
    await evalJs(win, `(() => { const b = document.querySelector('#pbCoverBtn'); if (b) b.click(); return true; })()`);
    await waitFor(win, `document.querySelector('#nowplaying')?.classList.contains('open')`, 3000);
    await sleep(280);
  }
  await evalJs(win, `(() => { const el = document.querySelector('#nowplaying'); if (el && el.classList.contains('np-focus')) { document.querySelector('#npRestoreBtn')?.click(); } return true; })()`);
  await sleep(180);
}

async function moveMouse(win, x, y) {
  try {
    win.webContents.sendInputEvent({ type: 'mouseMove', x: Math.round(x), y: Math.round(y) });
    win.webContents.sendInputEvent({ type: 'mouseEnter', x: Math.round(x), y: Math.round(y) });
  } catch { /* ignore */ }
  await sleep(70);
}

async function probeNpHover(win) {
  const pos = await evalJs(win, `(() => {
    const bar = document.querySelector('.np-controls') || document.querySelector('#npPrev')?.parentElement;
    const r = bar ? bar.getBoundingClientRect() : null;
    if (!r) return null;
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, rect: { x: r.left, y: r.top, w: r.width, h: r.height } };
  })()`);
  if (!pos) return null;
  await moveMouse(win, pos.x, pos.y);
  await sleep(110);
  const probe = await evalJs(win, `(() => {
    const ids = ['npPrev', 'npPlay', 'npNext'];
    const out = {};
    for (const id of ids) {
      const el = document.getElementById(id);
      if (!el) { out[id] = { exists: false }; continue; }
      const cs = getComputedStyle(el); const r = el.getBoundingClientRect();
      out[id] = { exists: true, opacity: cs.opacity, visibility: cs.visibility, pointerEvents: cs.pointerEvents, display: cs.display, w: Math.round(r.width*10)/10, h: Math.round(r.height*10)/10, cx: Math.round((r.left+r.width/2)*10)/10, cy: Math.round((r.top+r.height/2)*10)/10, hovered: el.matches(':hover') };
    }
    const bar = document.querySelector('.np-controls');
    const bcs = bar ? getComputedStyle(bar) : null;
    const br = bar ? bar.getBoundingClientRect() : null;
    const topEl = br ? document.elementFromPoint(${JSON.stringify(Math.round(pos.x))}, ${JSON.stringify(Math.round(pos.y))}) : null;
    const hitBtn = topEl && topEl.closest ? topEl.closest('button, [role="button"], .btn') : null;
    const hitLabel = topEl ? (((hitBtn && hitBtn.id) ? '#' + hitBtn.id + ' > ' : '') + String(topEl.id || (typeof topEl.tagName === 'string' ? topEl.tagName.toLowerCase() : '') || (typeof topEl.className === 'string' ? topEl.className : ''))) : '';
    return { controls: out, bar: bar ? { opacity: bcs.opacity, visibility: bcs.visibility, pointerEvents: bcs.pointerEvents, rect: { x: Math.round(br.left), y: Math.round(br.top), w: Math.round(br.width), h: Math.round(br.height) } } : null, hitAtCenter: hitLabel };
  })()`);
  return { point: pos, ...probe };
}

async function navigateSettings(win, tab) {
  await closeOverlays(win);
  await evalJs(win, `(() => { const b = document.querySelector('.sidebar-foot .nav-item[data-route="settings"]'); if (b) b.click(); return true; })()`);
  await waitFor(win, `document.querySelector('#view-settings')?.classList.contains('active')`, 3500);
  await sleep(90);
  await evalJs(win, `(() => { const b = document.querySelector('#stNav .st-nav-item[data-st="${tab}"]'); if (b) b.click(); const c = document.querySelector('#view-settings'); if (c) c.scrollTop = 0; return true; })()`);
  await waitFor(win, `document.querySelector('#stPanels .st-panel[data-panel="${tab}"]')?.classList.contains('active')`, 2500);
  await sleep(120);
}

async function openDialog(win, kind) {
  await closeOverlays(win);
  let ok = false;
  if (kind === 'font-picker') {
    await navigateSettings(win, 'appearance');
    await evalJs(win, `document.querySelector('#gfFontBtn')?.scrollIntoView({ block: 'center' })`);
    await sleep(90);
    await evalJs(win, `document.querySelector('#gfFontBtn')?.click()`);
    ok = await waitFor(win, `(() => { const p = document.querySelector('#gfFontPop'); return p && !p.hidden; })()`, 2200);
  } else if (kind === 'song-info') {
    await ensureCurrentSong(win);
    await openNowPlayingNormal(win);
    await evalJs(win, `document.querySelector('#npInfo')?.click()`);
    ok = await waitFor(win, `document.querySelector('#songInfoLayer')?.classList.contains('open')`, 2200);
  } else if (kind === 'download-picker') {
    await openFavoritesIndex(win);
    await evalJs(win, `(() => { const card = document.querySelector('.pl-card[data-id="__favorites__"]'); if (card) card.click(); return !!card; })()`);
    await waitFor(win, `document.querySelector('#favDetail') && !document.querySelector('#favDetail').hidden`, 3000);
    await sleep(110);
    await evalJs(win, `(() => { const rows = Array.from(document.querySelectorAll('#favList .song-row')).filter((r) => r.dataset.localMusic !== '1'); const btn = rows[0] && rows[0].querySelector('[data-act="dl"]'); if (btn) btn.scrollIntoView({ block: 'center' }); if (btn) btn.click(); return !!btn; })()`);
    ok = await waitFor(win, `(() => { const l = document.querySelector('#dlPickLayer'); return l && l.classList.contains('open'); })()`, 2500);
  } else if (kind === 'share') {
    await ensureCurrentSong(win);
    await openNowPlayingNormal(win);
    await evalJs(win, `document.querySelector('#npMoreBtn')?.click()`);
    await sleep(110);
    await evalJs(win, `document.querySelector('#npShare')?.click()`);
    ok = await waitFor(win, `document.querySelector('#shareLayer')?.classList.contains('open')`, 2200);
  } else if (kind === 'together') {
    await goHome(win);
    await evalJs(win, `document.querySelector('#sideTogether')?.click()`);
    ok = await waitFor(win, `document.querySelector('#togetherLayer')?.classList.contains('open')`, 2500);
  } else if (kind === 'playlist-editor') {
    await openFavoritesIndex(win);
    await evalJs(win, `document.querySelector('#favNewPl')?.click()`);
    ok = await waitFor(win, `document.querySelector('#lpLayer')?.classList.contains('open')`, 2200);
  } else if (kind === 'queue') {
    await ensureCurrentSong(win);
    await evalJs(win, `(() => { const q = document.querySelector('#pbQueueBtn'); if (q) q.click(); return true; })()`);
    ok = await waitFor(win, `document.querySelector('#queuePanel')?.classList.contains('open')`, 2200);
  }
  await sleep(130);
  return ok;
}

async function captureScene(win, scenario, opts = {}) {
  const dir = OUT;
  const name = scenario.name;
  let probe = null;
  let actionOk = true;
  try {
    if (scenario.action === 'home') await goHome(win);
    else if (scenario.action === 'search') actionOk = await runSearch(win);
    else if (scenario.action === 'playlist') { actionOk = await openLocalPlaylist(win); }
    else if (scenario.action === 'lyrics') { await openNowPlayingNormal(win); probe = await probeNpHover(win); }
    else if (scenario.action === 'lyrics-focus') {
      await openNowPlayingNormal(win);
      await evalJs(win, `document.querySelector('#npFocusBtn')?.click()`);
      await waitFor(win, `document.querySelector('#nowplaying')?.classList.contains('np-focus')`, 2500);
      await sleep(200);
      await moveMouse(win, Math.round((await evalJs(win, 'innerWidth')) / 2), Math.round((await evalJs(win, 'innerHeight')) / 2));
      probe = await probeNpHover(win);
    } else if (scenario.action === 'settings') {
      await navigateSettings(win, scenario.tab || 'appearance');
    } else if (scenario.action === 'dialog') {
      actionOk = await openDialog(win, scenario.dialog);
    }
  } catch (err) {
    actionOk = false;
    log(`action failed for ${name}: ${err && err.message}`);
  }
  await sleep(55);
  const audit = await evalJs(win, `window.__layoutAuditInspect(${JSON.stringify({ scenario: name })})`);
  const png = await win.webContents.capturePage();
  const pngPath = path.join(dir, `${name}.png`);
  fs.writeFileSync(pngPath, png.toPNG());
  const result = {
    name,
    theme: scenario.theme || audit.meta.theme,
    size: scenario.size || { w: audit.meta.viewport.w, h: audit.meta.viewport.h },
    page: scenario.page,
    action: scenario.action,
    dialog: scenario.dialog || '',
    tab: scenario.tab || '',
    actionOk,
    screenshot: path.basename(pngPath),
    screenshotBytes: fs.statSync(pngPath).size,
    hoverProbe: probe,
    audit,
  };
  fs.writeFileSync(path.join(dir, 'json', `${name}.json`), JSON.stringify(result, null, 2), 'utf8');
  log(`${name}: elements=${audit.meta.visibleElements} text=${audit.meta.directTextElements} half=${audit.counts.halfPixelFont} ov=${audit.counts.overflowX + audit.counts.overflowY + audit.counts.boundaryOverflow} ctl=${audit.counts.controlMismatch} overlap=${audit.counts.overlap} trunc=${audit.counts.truncation}${actionOk ? '' : ' [ACTION FAILED]'}`);
  return result;
}

async function auditStandalone(win, name, scenario, opts = {}) {
  const png = await win.webContents.capturePage();
  const pngPath = path.join(OUT, `${name}.png`);
  fs.writeFileSync(pngPath, png.toPNG());
  const audit = await evalJs(win, `window.__layoutAuditInspect(${JSON.stringify({ scenario: name })} )`);
  const result = {
    name,
    theme: audit.meta.theme,
    size: { w: audit.meta.viewport.w, h: audit.meta.viewport.h },
    page: name,
    action: 'standalone',
    actionOk: true,
    screenshot: path.basename(pngPath),
    screenshotBytes: fs.statSync(pngPath).size,
    hoverProbe: null,
    audit,
  };
  fs.writeFileSync(path.join(OUT, 'json', `${name}.json`), JSON.stringify(result, null, 2), 'utf8');
  log(`${name}: elements=${audit.meta.visibleElements} text=${audit.meta.directTextElements} controls=${audit.meta.controls}`);
  return result;
}

async function runAudit() {
  const win = await mainReady;
  if (!win) throw new Error('main window was not created');
  await waitFor(win, `document.querySelectorAll('#nav .nav-item').length > 0 && document.querySelector('#view-home')`, 20000, 200);
  // Clean first-run profile/onboarding overlays in isolated profile only
  await evalJs(win, `(() => {
    for (const sel of ['#profileLayer', '.pf-layer', '.pf-backdrop', '#onboarding', '.ob-layer']) {
      document.querySelectorAll(sel).forEach((e) => e.remove());
    }
    document.body.classList.remove('np-open');
    return true;
  })()`);
  await evalJs(win, 'document.fonts && document.fonts.ready ? document.fonts.ready.then(() => true) : true');
  await sleep(700);

  // inject audit function once
  await evalJs(win, `window.__layoutAuditInspect = ${pageAudit.toString()}; true`);

  const runtimeThemes = await evalJs(win, `(() => { try { return window.FairyThemes.list().filter((t) => t.builtin).map((t) => ({ id: t.id, name: t.name, kind: t.kind || '' })); } catch (e) { return [{ id: 'glass', name: '玻璃风格', kind: 'glass' }]; } })()`);
  const allThemes = runtimeThemes.length ? runtimeThemes : [{ id: 'glass', name: '玻璃风格', kind: 'glass' }];
  const wanted = Array.isArray(OPTS.themes) && OPTS.themes.length ? allThemes.filter((t) => OPTS.themes.includes(t.id)) : allThemes;
  const themes = wanted.length ? wanted : allThemes;
  const sizes = [
    { w: 1440, h: 900 },
    { w: 1280, h: 760 },
    { w: 1024, h: 680 },
  ];
  const corePages = ['home', 'search', 'playlist', 'lyrics', 'lyrics-focus', 'settings-appearance'];
  const settingsTabs = ['quality', 'sound', 'output', 'lyrics', 'sync', 'background', 'plugins', 'about'];
  const dialogs = ['font-picker', 'song-info', 'download-picker', 'share', 'together', 'playlist-editor'];

  // Prepare current song once (local silent wav + LRC in isolated userData)
  const prepOk = await ensureCurrentSong(win);
  log(`seed/current song ready: ${prepOk}`);
  await closeOverlays(win);

  const quick = !!OPTS.quick;
  const report = {
    generatedAt: new Date().toISOString(),
    tool: 'tools/layout-audit.mjs',
    tag: OPTS.tag || 'baseline',
    packageVersion: (() => { try { return require(path.join(ROOT, 'package.json')).version; } catch { return ''; } })(),
    themes,
    requestedThemes: Array.isArray(OPTS.themes) ? OPTS.themes : [],
    sizes,
    corePages,
    settingsTabs,
    dialogs,
    scenarios: [],
    standalone: [],
  };

  // Core sampling: 4 themes x 3 sizes x 6 core pages = 72 (baseline)
  for (const theme of themes) {
    await setTheme(win, theme.id);
    for (const size of sizes) {
      const actual = await setViewport(win, size.w, size.h);
      const szLabel = `${size.w}x${size.h}`;
      log(`--- theme=${theme.id} size=${szLabel} actual=${actual.w}x${actual.h} ---`);
      for (const pageKey of corePages) {
        if (quick && pageKey !== 'home' && pageKey !== 'lyrics') continue;
        let scenario;
        if (pageKey === 'home') scenario = { name: `${theme.id}__${szLabel}__home`, action: 'home', page: 'home' };
        else if (pageKey === 'search') scenario = { name: `${theme.id}__${szLabel}__search`, action: 'search', page: 'search' };
        else if (pageKey === 'playlist') scenario = { name: `${theme.id}__${szLabel}__playlist`, action: 'playlist', page: 'playlist' };
        else if (pageKey === 'lyrics') scenario = { name: `${theme.id}__${szLabel}__lyrics`, action: 'lyrics', page: 'lyrics' };
        else if (pageKey === 'lyrics-focus') scenario = { name: `${theme.id}__${szLabel}__lyrics-focus`, action: 'lyrics-focus', page: 'lyrics' };
        else scenario = { name: `${theme.id}__${szLabel}__settings-appearance`, action: 'settings', page: 'settings', tab: 'appearance' };
        report.scenarios.push(await captureScene(win, { ...scenario, theme: theme.id, size }));
      }
    }
  }

  // All settings tabs at the narrowest viewport (1024x680) for every theme
  if (!quick) {
    await setViewport(win, 1024, 680);
    for (const theme of themes) {
      await setTheme(win, theme.id);
      for (const tab of settingsTabs) {
        report.scenarios.push(await captureScene(win, {
          name: `${theme.id}__1024x680__settings-${tab}`,
          action: 'settings', page: 'settings', tab, theme: theme.id, size: { w: 1024, h: 680 },
        }));
      }
    }
  }

  // Representative dialogs/popovers at 1440x900 for each theme
  if (!quick) {
    await setViewport(win, 1440, 900);
    for (const theme of themes) {
      await setTheme(win, theme.id);
      for (const dialog of dialogs) {
        report.scenarios.push(await captureScene(win, {
          name: `${theme.id}__1440x900__dialog-${dialog}`,
          action: 'dialog', dialog, page: dialog === 'queue' ? 'queue' : 'dialog', theme: theme.id, size: { w: 1440, h: 900 },
        }));
      }
      // queue overlay also at 1440
      report.scenarios.push(await captureScene(win, {
        name: `${theme.id}__1440x900__dialog-queue`,
        action: 'dialog', dialog: 'queue', page: 'queue', theme: theme.id, size: { w: 1440, h: 900 },
      }));
    }
  }

  await closeOverlays(win);
  await evalJs(win, `(() => { const el = document.querySelector('#nowplaying'); if (el && el.classList.contains('open')) window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return true; })()`);
  await sleep(250);

  // Standalone widget.html + tray-panel.html (isolated windows, same preload/IPC, real app state)
  try {
    const widgetWin = new BrowserWindow({
      width: 364, height: 174, show: false, frame: false, resizable: false,
      webPreferences: {
        preload: path.join(ROOT, 'main', 'widget-preload.js'),
        contextIsolation: true, nodeIntegration: false, sandbox: false, backgroundThrottling: false,
      },
    });
    await widgetWin.loadFile(path.join(ROOT, 'renderer', 'widget.html'));
    await sleep(900);
    await evalJs(widgetWin, `window.__layoutAuditInspect = ${pageAudit.toString()}; true`);
    report.standalone.push(await auditStandalone(widgetWin, 'widget', {}, {}));
    widgetWin.destroy();
  } catch (err) {
    log('widget standalone failed:', err && err.message);
    report.standalone.push({ name: 'widget', error: String(err && err.message || err) });
  }
  try {
    const trayWin = new BrowserWindow({
      width: 240, height: 240, show: false, frame: false, resizable: false,
      webPreferences: {
        preload: path.join(ROOT, 'main', 'tray-panel-preload.js'),
        contextIsolation: true, nodeIntegration: false, sandbox: false, backgroundThrottling: false,
      },
    });
    await trayWin.loadFile(path.join(ROOT, 'renderer', 'tray-panel.html'));
    await sleep(900);
    await evalJs(trayWin, `window.__layoutAuditInspect = ${pageAudit.toString()}; true`);
    report.standalone.push(await auditStandalone(trayWin, 'tray-panel', {}, {}));
    trayWin.destroy();
  } catch (err) {
    log('tray-panel standalone failed:', err && err.message);
    report.standalone.push({ name: 'tray-panel', error: String(err && err.message || err) });
  }

  report.finishedAt = new Date().toISOString();
  report.scenarioCount = report.scenarios.length;
  report.total = aggregateReports(report.scenarios);
  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 2), 'utf8');
  log(`done: ${report.scenarioCount} scenarios -> ${OUT}`);
}

function aggregateReports(scenarios) {
  const t = {
    scenarios: scenarios.length,
    actionFailed: 0,
    visibleElements: 0,
    directTextElements: 0,
    halfPixelFont: 0,
    smallChineseFont: 0,
    overflowX: 0,
    overflowY: 0,
    boundaryOverflow: 0,
    controlMismatch: 0,
    overlap: 0,
    truncation: 0,
    marqueeExcluded: 0,
  };
  for (const s of scenarios) {
    if (!s.actionOk) t.actionFailed++;
    t.visibleElements += s.audit.meta.visibleElements;
    t.directTextElements += s.audit.meta.directTextElements;
    for (const k of ['halfPixelFont', 'smallChineseFont', 'overflowX', 'overflowY', 'boundaryOverflow', 'controlMismatch', 'overlap', 'truncation', 'marqueeExcluded']) {
      t[k] += Number(s.audit.counts[k]) || 0;
    }
  }
  return t;
}

app.whenReady().then(() => {
  runAudit().then(() => {
    setTimeout(() => app.exit(0), 250);
  }).catch((err) => {
    console.error('[layout-audit] fatal:', err && err.stack || err);
    setTimeout(() => app.exit(1), 250);
  });
});

// Safety timeout for unattended runs
const maxMs = Number(OPTS.maxMs) || 8 * 60 * 1000;
setTimeout(() => {
  console.error('[layout-audit] global timeout reached, aborting');
  try { app.exit(2); } catch { process.exit(2); }
}, maxMs).unref?.();