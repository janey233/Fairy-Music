/* ======================================================================
 * v5.58 主题同步助手（托盘迷你播放器 / 桌面悬浮小组件共用）
 * 主界面通过 tray:theme 上报主题风格、明暗、皮肤变量，这里统一写入窗口根元素。
 * ====================================================================== */
(function () {
  'use strict';
  if (window.FairyThemeSync) return;

  const KEYS = [
    '--accent', '--accent-2', '--accent-rgb', '--accent-deep', '--accent-soft', '--accent-glow',
    '--pa-bg', '--pa-bg2', '--pa-accent', '--pa-accent2', '--pa-card', '--pa-border',
    '--pa-text', '--pa-text2', '--pa-on-accent', '--pa-radius', '--pa-accent-soft', '--pa-accent-glow',
    '--pa-font', '--pa-icon-stroke',
  ];
  let applied = [];

  function clearVars() {
    const rs = document.documentElement.style;
    for (const key of applied) {
      try { rs.removeProperty(key); } catch { /* ignore */ }
    }
    applied = [];
  }

  function applyFont(font) {
    const f = String(font == null ? '' : font).replace(/[\r\n]/g, '').trim().slice(0, 80);
    const rs = document.documentElement.style;
    if (!f) {
      rs.removeProperty('--font');
      return;
    }
    const safe = f.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    rs.setProperty('--font', `"${safe}", "Microsoft YaHei UI", "Segoe UI", sans-serif`);
  }

  /* v5.33：液态玻璃主题色；扁平风皮肤的强调色随后由 applyThemeInfo 覆盖 */
  function applyAccent(ac) {
    if (!ac) return;
    const hexRe = /^#[0-9a-fA-F]{6}$/;
    const prim = hexRe.test(String(ac.primary || '')) ? ac.primary : '#fa2d48';
    const sec = hexRe.test(String(ac.secondary || '')) ? ac.secondary : '#ff5f73';
    const n = parseInt(prim.slice(1), 16);
    const mix = (a, b, t) => Math.round(a + (b - a) * t);
    const deep = '#' + [
      mix((n >> 16) & 255, 0, 0.24),
      mix((n >> 8) & 255, 0, 0.24),
      mix(n & 255, 0, 0.24),
    ].map((v) => v.toString(16).padStart(2, '0')).join('');
    const rs = document.documentElement.style;
    rs.setProperty('--accent', prim);
    rs.setProperty('--accent-hi', sec);
    rs.setProperty('--accent-rgb', `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`);
    rs.setProperty('--accent-deep', deep);
  }

  function applyThemeInfo(info, fallbackMode) {
    const root = document.documentElement;
    const tone = info && (info.tone === 'light' || info.tone === 'dark') ? info.tone : '';
    const mode = tone || (info && (info.mode === 'light' || info.mode === 'dark')
      ? info.mode
      : (fallbackMode === 'light' ? 'light' : 'dark'));
    root.dataset.theme = mode;
    const clean = (v, max) => String(v == null ? '' : v).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, max);
    const style = info ? clean(info.style, 48) : '';
    const kind = info ? clean(info.kind, 24) : '';
    if (style && style !== 'glass') root.dataset.fairyTheme = style; else delete root.dataset.fairyTheme;
    if (kind && kind !== 'glass') root.dataset.fairyThemeKind = kind; else delete root.dataset.fairyThemeKind;
    if (tone) root.dataset.fairyThemeTone = tone; else delete root.dataset.fairyThemeTone;
    if (!info || !info.vars || typeof info.vars !== 'object') return;
    const rs = root.style;
    for (const key of KEYS) {
      const val = info.vars[key];
      if (typeof val !== 'string' || !val || val.length > 260) continue;
      try {
        rs.setProperty(key, val);
        applied.push(key);
      } catch { /* ignore */ }
    }
    // 两个窗口的样式变量名不同：主界面叫 --accent-2，托盘 / 小组件用 --accent-hi
    const hi = info.vars['--accent-2'];
    if (typeof hi === 'string' && hi && hi.length <= 200) {
      try {
        rs.setProperty('--accent-hi', hi);
        applied.push('--accent-hi');
      } catch { /* ignore */ }
    }
  }

  window.FairyThemeSync = { KEYS, clearVars, applyFont, applyAccent, applyThemeInfo };
})();