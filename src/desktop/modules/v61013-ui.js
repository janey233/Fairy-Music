/* Fairy Music 6.10.13 UI 增强模块
 * 包含：界面字体颜色、封面图片瞬时失败自动重试、收起布局 FLIP 过渡动画。
 * 约束：不使用 emoji；不写 backdrop-filter；行内尺寸由 CSS 决定。
 */

const HEX_RE = /^#[0-9a-fA-F]{6}$/;

export function applyUiTextColor(settings, root) {
  const r = root || document.documentElement;
  if (!r) return;
  const st = settings || {};
  const color = HEX_RE.test(String(st.uiTextColor || '')) ? String(st.uiTextColor) : '';
  if (!color) {
    r.style.removeProperty('--text');
    r.style.removeProperty('--text-2');
    r.style.removeProperty('--text-3');
    r.style.removeProperty('--text-soft');
    delete r.dataset.uiText;
    return;
  }
  r.style.setProperty('--text', color);
  r.style.setProperty('--text-2', `color-mix(in srgb, ${color} 72%, transparent)`);
  r.style.setProperty('--text-3', `color-mix(in srgb, ${color} 52%, transparent)`);
  r.style.setProperty('--text-soft', `color-mix(in srgb, ${color} 60%, transparent)`);
  r.dataset.uiText = 'custom';
}

function rgbToHex(v) {
  const m = /^rgba?\((\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(String(v || ''));
  if (!m) return '';
  return '#' + [m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, '0')).join('');
}

export function syncUiTextColorUi(settings) {
  const st = settings || {};
  const input = document.getElementById('setUiTextColor');
  const hex = document.getElementById('setUiTextColorVal');
  const reset = document.getElementById('setUiTextColorReset');
  const custom = HEX_RE.test(String(st.uiTextColor || '')) ? String(st.uiTextColor) : '';
  if (input && document.activeElement !== input) {
    input.value = custom || rgbToHex(getComputedStyle(document.documentElement).getPropertyValue('--text')) || '#eef0f6';
  }
  if (hex) hex.textContent = custom ? custom.toUpperCase() : '跟随主题';
  if (reset) reset.disabled = !custom;
}

/* 封面等图片因网络抖动/后台裁剪瞬时失败时，自动带退避重试，避免整页封面同时空白 */
function installImageRetry() {
  if (window.__fmImgRetryInstalled) return;
  window.__fmImgRetryInstalled = true;
  document.addEventListener('error', (e) => {
    const im = e.target;
    if (!im || im.tagName !== 'IMG') return;
    const raw = im.getAttribute('src') || '';
    if (!raw || raw.startsWith('data:') || raw.startsWith('blob:')) return;
    const tries = Number(im.dataset.rt || 0);
    if (tries >= 2) return;
    im.dataset.rt = String(tries + 1);
    let href = raw;
    try {
      const u = new URL(raw, location.href);
      u.searchParams.set('_rt', String(Date.now()));
      href = u.href;
    } catch { /* 保持原地址 */ }
    setTimeout(() => {
      if (!im.isConnected) return;
      try { im.src = href; } catch { /* ignore */ }
    }, tries === 0 ? 420 : 1400);
  }, true);
}

const FLIP_TARGETS = [
  ['#npArt', 'art'],
  ['.np-left', 'left'],
  ['.np-right', 'right'],
  ['.np-lyrics-col', 'lyrics'],
  ['.np-art-col', 'artcol'],
  ['.np-layout', 'layout'],
  ['.np-controls', 'controls'],
  ['.np-top', 'top'],
];

/* 记录收起布局切换前的几何位置 */
export function captureLayout(np) {
  const host = np || document.getElementById('nowplaying');
  if (!host) return null;
  const map = {};
  for (const [sel, key] of FLIP_TARGETS) {
    const el = host.matches(sel) ? host : host.querySelector(sel);
    if (!el) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) continue;
    map[key] = { el, x: r.left, y: r.top, w: r.width, h: r.height };
  }
  return map;
}

/* 仅对位移/缩放做 FLIP，不覆盖元素自身的透明度/位移过渡 */
export function playLayoutFlip(np, snap) {
  if (!snap) return;
  const reduced = document.documentElement.dataset.motion === 'reduced' || (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  if (reduced) return;
  for (const key of Object.keys(snap)) {
    const from = snap[key];
    const el = from && from.el;
    if (!el || !el.isConnected) continue;
    const to = el.getBoundingClientRect();
    if (to.width < 2 || to.height < 2) continue;
    const dx = from.x - to.left;
    const dy = from.y - to.top;
    const sw = from.w / to.width;
    const sh = from.h / to.height;
    if (Math.abs(dx) < 1.5 && Math.abs(dy) < 1.5 && Math.abs(sw - 1) < 0.01 && Math.abs(sh - 1) < 0.01) continue;
    if (el.__fmFlipAnim) { try { el.__fmFlipAnim.cancel(); } catch { /* ignore */ } }
    const isArtLike = key === 'art' || key === 'artcol';
    const kx = Math.min(1.25, Math.max(0.78, sw));
    const ky = Math.min(1.25, Math.max(0.78, sh));
    const frames = isArtLike
      ? [{ transform: `translate(${dx}px, ${dy}px) scale(${kx}, ${ky})` }, { transform: 'translate(0px, 0px) scale(1, 1)' }]
      : [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0px, 0px)' }];
    try {
      const anim = el.animate(frames, {
        duration: key === 'art' || key === 'artcol' ? 520 : 440,
        easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
        fill: 'none',
      });
      el.__fmFlipAnim = anim;
      anim.addEventListener('finish', () => { if (el.__fmFlipAnim === anim) el.__fmFlipAnim = null; });
    } catch { /* ignore */ }
  }
}

export function initV61013Ui(deps) {
  const { state, persistSettings, toast } = deps || {};
  installImageRetry();

  try { applyUiTextColor(state && state.settings); } catch { /* ignore */ }
  try { window.__fmApplyUiTextColor = () => applyUiTextColor(state && state.settings); } catch { /* ignore */ }
  try { syncUiTextColorUi(state && state.settings); } catch { /* ignore */ }

  const root = document.getElementById('view-settings');
  if (root && !root.dataset.v61013Init) {
    root.dataset.v61013Init = '1';
    const input = document.getElementById('setUiTextColor');
    const reset = document.getElementById('setUiTextColorReset');
    let timer = 0;
    const commit = (val, immediate) => {
      const v = HEX_RE.test(String(val || '')) ? String(val) : '';
      if (state && state.settings) state.settings.uiTextColor = v;
      try { applyUiTextColor(state && state.settings); } catch { /* ignore */ }
      try { syncUiTextColorUi(state && state.settings); } catch { /* ignore */ }
      clearTimeout(timer);
      const save = () => { try { if (persistSettings) persistSettings({ uiTextColor: v }); } catch { /* ignore */ } };
      if (immediate) save(); else timer = setTimeout(save, 140);
    };
    if (input) {
      input.addEventListener('input', () => commit(input.value, false));
      input.addEventListener('change', () => commit(input.value, true));
    }
    if (reset) reset.addEventListener('click', () => {
      commit('', true);
      try { toast && toast('已恢复主题默认字体颜色', 'info', null, 1800); } catch { /* ignore */ }
    });
  }
}

export default { initV61013Ui, applyUiTextColor, syncUiTextColorUi, captureLayout, playLayoutFlip };
