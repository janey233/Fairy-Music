/* ======================================================================
 * v5.58 扁平风主题 · 内置预设与皮肤解析
 * 原「Poweramp 风格皮肤」正式并入应用：保留 pa-* 兼容能力，对外统一为「扁平风主题」。
 * 支持：内置 4 套配色 + 导入皮肤（配色 JSON / XML / ZIP / APK 资源表）。
 * ====================================================================== */
(function () {
  'use strict';
  if (window.FlatSkins) return;

  const HEX6 = /^#[0-9a-fA-F]{6}$/;
  const FONT_STACKS = {
    sans: '"SF Pro Display", "SF Pro Text", -apple-system, "PingFang SC", "HarmonyOS Sans SC", "Microsoft YaHei UI", "Segoe UI", sans-serif',
    serif: '"Noto Serif SC", "Source Han Serif SC", "Songti SC", Georgia, "Times New Roman", serif',
    mono: '"JetBrains Mono", "Cascadia Mono", Consolas, "Microsoft YaHei UI", monospace',
    rounded: '"SF Pro Rounded", "Nunito", "PingFang SC", "Microsoft YaHei UI", "Segoe UI", sans-serif',
  };
  const ICON_STROKES = { thin: 1.55, line: 1.85, regular: 1.85, bold: 2.15, solid: 2.05, rounded: 1.95 };

  const PRESETS = [
    {
      id: 'sand', legacyId: 'pa-preset-sand', name: '暖沙唱片', author: 'Fairy Music',
      description: '暖米色纸感搭配陶土红，午后唱片封套',
      bg: '#f3ece1', bg2: '#e8dece', accent: '#c8553d', accent2: '#e07a5f', card: '#fbf6ec',
      border: '#d5c7b2', text: '#2b2620', text2: '#6f6252', radius: 12, light: true, iconStyle: 'rounded',
    },
    {
      id: 'amber', legacyId: 'pa-preset-amber', name: '琥珀电台', author: 'Fairy Music',
      description: '暖炭底色与琥珀橙，像深夜电台的调谐灯',
      bg: '#121110', bg2: '#1c1916', accent: '#ff9f1c', accent2: '#ffc857', card: '#1d1a16',
      border: '#3a332a', text: '#f5efe2', text2: '#b3a68f', radius: 14, light: false, iconStyle: 'rounded',
    },
    {
      id: 'ocean', legacyId: 'pa-preset-ocean', name: '深海蓝调', author: 'Fairy Music',
      description: '深蓝底色与清透海蓝，冷静而干净',
      bg: '#0c1420', bg2: '#112033', accent: '#3da9fc', accent2: '#7fd4ff', card: '#132235',
      border: '#27415f', text: '#eaf4ff', text2: '#8fa9c4', radius: 12, light: false, iconStyle: 'line',
    },
    {
      id: 'mono', legacyId: 'pa-preset-mono', name: '墨黑磁带', author: 'Fairy Music',
      description: '纯黑白与硬朗小圆角，复古磁带机质感',
      bg: '#0f0f10', bg2: '#17171a', accent: '#f2f2f2', accent2: '#bdbdbd', card: '#1a1a1d',
      border: '#34343a', text: '#fafafa', text2: '#a0a0a8', radius: 6, light: false, iconStyle: 'bold',
    },
  ];

  function hexToRgb(hex) {
    const s = String(hex || '').trim().replace('#', '');
    if (!/^[0-9a-fA-F]{6}$/.test(s)) return null;
    return { r: parseInt(s.slice(0, 2), 16), g: parseInt(s.slice(2, 4), 16), b: parseInt(s.slice(4, 6), 16) };
  }
  function rgbStr(hex, fb) {
    const c = hexToRgb(hex) || hexToRgb(fb) || { r: 250, g: 45, b: 72 };
    return `${c.r}, ${c.g}, ${c.b}`;
  }
  function rgba(hex, a, fb) {
    const c = hexToRgb(hex) || hexToRgb(fb) || { r: 250, g: 45, b: 72 };
    return `rgba(${c.r}, ${c.g}, ${c.b}, ${a})`;
  }
  function toHex(c) {
    return '#' + [c.r, c.g, c.b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
  }
  function mix(a, b, t) {
    const x = hexToRgb(a);
    const y = hexToRgb(b);
    if (!x || !y) return a || b || '#888888';
    return toHex({ r: x.r + (y.r - x.r) * t, g: x.g + (y.g - x.g) * t, b: x.b + (y.b - x.b) * t });
  }
  function lum(hex) {
    const c = hexToRgb(hex);
    if (!c) return 0;
    return (0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b) / 255;
  }
  function validBgImage(v) {
    const s = String(v || '');
    return /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]{64,}$/.test(s) && s.length <= 900000 ? s : '';
  }

  /** 把主进程解析出的原始皮肤补齐成可直接渲染的调色板 */
  function enrich(raw, imported) {
    const sk = Object.assign({}, raw || {});
    sk.bg = HEX6.test(sk.bg || '') ? sk.bg : '#101114';
    sk.bg2 = HEX6.test(sk.bg2 || '') ? sk.bg2 : mix(sk.bg, '#ffffff', 0.06);
    sk.accent = HEX6.test(sk.accent || '') ? sk.accent : '#ff9f1c';
    sk.accent2 = HEX6.test(sk.accent2 || '') ? sk.accent2 : mix(sk.accent, '#ffffff', 0.25);
    sk.card = HEX6.test(sk.card || '') ? sk.card : mix(sk.bg, '#ffffff', 0.05);
    sk.border = HEX6.test(sk.border || '') ? sk.border : mix(sk.bg, '#ffffff', 0.16);
    sk.light = typeof sk.light === 'boolean' ? sk.light : lum(sk.bg) > 0.55;
    sk.text = HEX6.test(sk.text || '') ? sk.text : (sk.light ? '#1b1c1f' : '#f3f4f6');
    sk.text2 = HEX6.test(sk.text2 || '') ? sk.text2 : mix(sk.text, sk.bg, 0.42);
    sk.radius = Math.max(0, Math.min(28, parseInt(sk.radius, 10) || 12));
    sk.font = FONT_STACKS[sk.font] ? sk.font : '';
    sk.iconStyle = ICON_STROKES[sk.iconStyle] ? sk.iconStyle : '';
    sk.density = ['compact', 'normal', 'spacious'].includes(sk.density) ? sk.density : 'normal';
    sk.bgImage = validBgImage(sk.bgImage);
    sk.name = String(sk.name || '未命名皮肤').replace(/[\r\n<>]/g, '').slice(0, 40);
    sk.author = String(sk.author || '导入的皮肤').replace(/[\r\n<>]/g, '').slice(0, 40);
    sk.description = String(sk.description || '').replace(/[\r\n<>]/g, '').slice(0, 120);
    sk.id = String(sk.id || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) || 'pa-imported';
    sk.imported = !!imported;
    sk.onAccent = lum(sk.accent) > 0.62 ? '#111214' : '#ffffff';
    sk.accentRgb = rgbStr(sk.accent);
    sk.accentSoft = rgba(sk.accent, sk.light ? 0.13 : 0.18, sk.accent);
    sk.accentGlow = rgba(sk.accent, 0.32, sk.accent);
    return sk;
  }

  /** 皮肤 → 写入 <html> 行内的 --pa-* / 全局主题变量 */
  function themeVars(sk, withBgImage) {
    const stroke = ICON_STROKES[sk.iconStyle] || '';
    const out = {
      '--pa-bg': sk.bg,
      '--pa-bg2': sk.bg2,
      '--pa-accent': sk.accent,
      '--pa-accent2': sk.accent2,
      '--pa-card': sk.card,
      '--pa-border': sk.border,
      '--pa-text': sk.text,
      '--pa-text2': sk.text2,
      '--pa-on-accent': sk.onAccent,
      '--pa-radius': `${sk.radius}px`,
      '--pa-accent-soft': sk.accentSoft,
      '--pa-accent-glow': sk.accentGlow,
      '--pa-font': sk.font ? FONT_STACKS[sk.font] : FONT_STACKS.sans,
      '--pa-icon-stroke': String(stroke || 1.85),
      '--pa-gap': sk.density === 'compact' ? '4px' : sk.density === 'spacious' ? '8px' : '6px',
      /* 让全局主题色 / 文字色也跟随皮肤 */
      '--accent': sk.accent,
      '--accent-2': sk.accent2,
      '--accent-rgb': sk.accentRgb,
      '--accent-soft': sk.accentSoft,
      '--accent-glow': sk.accentGlow,
      '--accent-deep': mix(sk.accent, '#000000', 0.22),
      '--text': sk.text,
      '--text-2': sk.text2,
      '--text-3': rgba(sk.text2, 0.72, sk.text),
    };
    if (withBgImage) out['--pa-bg-image'] = sk.bgImage ? `url("${sk.bgImage}")` : 'none';
    return out;
  }

  function all(importedList) {
    const presets = PRESETS.map((p) => enrich(p, false));
    const seen = new Set(presets.map((p) => p.id));
    const imported = (Array.isArray(importedList) ? importedList : [])
      .filter((s) => s && typeof s === 'object' && /^pa-[a-zA-Z0-9_-]{2,40}$/.test(String(s.id || '')) && !seen.has(s.id))
      .slice(0, 40)
      .map((s) => enrich(s, true));
    return presets.concat(imported);
  }

  function find(id, importedList) {
    const key = String(id || '');
    if (!key) return null;
    const list = all(importedList);
    const preset = PRESETS.find((p) => p.id === key);
    if (preset) return list.find((s) => s.id === key) || null;
    return list.find((s) => s.id === key) || null;
  }

  /** 旧版 themeStyle（pa-preset-* / 导入的 pa-xxxx）迁移到 { flatSkin } */
  function fromLegacyStyle(style, importedList) {
    const key = String(style || '');
    if (!key || key === 'flat' || key === 'glass') return '';
    const preset = PRESETS.find((p) => p.legacyId === key || p.id === key);
    if (preset) return preset.id;
    if (/^pa-[a-zA-Z0-9_-]{2,40}$/.test(key)) {
      return find(key, importedList) ? key : '';
    }
    return '';
  }

  /** 清洗从磁盘读回的导入皮肤数组（只保留已知字段） */
  function normalizeImported(raw) {
    const out = [];
    const seen = new Set();
    for (const s of Array.isArray(raw) ? raw : []) {
      if (!s || typeof s !== 'object') continue;
      const id = String(s.id || '');
      if (!/^pa-[a-zA-Z0-9_-]{2,40}$/.test(id) || seen.has(id)) continue;
      seen.add(id);
      const sk = {};
      for (const k of ['bg', 'bg2', 'accent', 'accent2', 'card', 'border', 'text', 'text2']) {
        if (HEX6.test(String(s[k] || ''))) sk[k] = String(s[k]).toLowerCase();
      }
      for (const k of ['name', 'author', 'description']) sk[k] = String(s[k] || '').slice(0, k === 'description' ? 120 : 40);
      sk.id = id;
      sk.light = !!s.light;
      sk.radius = Math.max(0, Math.min(28, parseInt(s.radius, 10) || 12));
      for (const k of ['font', 'iconStyle', 'density']) {
        if (typeof s[k] === 'string') sk[k] = s[k].slice(0, 24);
      }
      const img = validBgImage(s.bgImage);
      if (img) sk.bgImage = img;
      out.push(sk);
      if (out.length >= 40) break;
    }
    return out;
  }

  window.FlatSkins = {
    PRESETS,
    FONT_STACKS,
    ICON_STROKES,
    enrich,
    themeVars,
    all,
    find,
    fromLegacyStyle,
    normalizeImported,
    validBgImage,
    mix,
  };
})();