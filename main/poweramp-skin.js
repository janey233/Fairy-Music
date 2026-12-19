'use strict';

/**
 * v5.38：Poweramp 风格主题皮肤解析
 * Poweramp 的皮肤本质是 Android 原生 APK，无法直接在 Electron 中运行；
 * 这里支持导入 Poweramp 风格的配色配置（JSON / ZIP / APK 包内的配色清单 / colors.xml），
 * 把配色转换为 Fairy Music 的主题变量。内置预设由插件内置，皮肤文件由用户自行导入。
 */

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');

const HEX_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

function normHex(v, fallback = '') {
  if (typeof v !== 'string') return fallback;
  let s = v.trim();
  if (!s.startsWith('#')) s = '#' + s;
  if (!HEX_RE.test(s)) return fallback;
  if (s.length === 4) s = '#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3];
  if (s.length === 9) {
    // #AARRGGBB → 丢弃 alpha（主题颜色不需要半透明，透明度由界面统一控制）
    const a = parseInt(s.slice(1, 3), 16);
    const rgb = '#' + s.slice(3);
    if (a === 0) return fallback || 'transparent';
    s = rgb;
  }
  return s.toLowerCase();
}

function hexToRgb(hex) {
  const s = normHex(hex, '#000000').slice(1);
  return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)];
}

function rgbToHex(r, g, b) {
  const c = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`;
}

function mix(a, b, t) {
  const A = hexToRgb(a);
  const B = hexToRgb(b);
  return rgbToHex(A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, A[2] + (B[2] - A[2]) * t);
}

function luminance(hex) {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const x = v / 255;
    return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function alpha(hex, a) {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}

function safeName(s, fallback) {
  const t = String(s == null ? '' : s).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  return (t || fallback || '未命名皮肤').slice(0, 40);
}

/* ---------------- 文件名启发式映射 ---------------- */

const ROLE_PATTERNS = [
  ['bg2', /^(bg_?2|background_?2|secondary_?background|background_?secondary|surface|panel_?background|window_?background|main_?background|colorBackground|background_?color)$/i],
  ['bg', /^(bg|background|colorBackground|windowBackground|mainBackground|main_bg|page_?background)$/i],
  ['accent2', /(accent.?2|secondary.?accent|gradient.?end|gradient.?2|highlight.?2|colorAccent2|colorSecondary)/i],
  ['accent', /(accent|highlight|colorAccent|colorPrimary|theme.?color|brand|primary_?color|active_?color|main_?color)/i],
  ['card', /(card|surface|panel|list_?background|item_?background|dialog_?background|popup|colorCard)/i],
  ['text2', /(text.?secondary|secondary.?text|sub.?text|text.?dim|hint|colorTextSecondary|text_?2|subtle)/i],
  ['text', /(text.?primary|primary.?text|colorText|text_?color|^text$|foreground|font_?color|main.?text)/i],
  ['border', /(divider|border|stroke|separator|outline|line_?color|colorDivider)/i],
];

function roleOfName(name) {
  const n = String(name || '').trim();
  for (const [role, re] of ROLE_PATTERNS) {
    if (re.test(n)) return role;
  }
  // 宽松回退：包含关键词
  const lower = n.toLowerCase();
  if (/(secondary|sub).*text|text.*(secondary|sub|hint)/.test(lower)) return 'text2';
  if (/text|foreground/.test(lower)) return 'text';
  if (/accent|highlight|primary/.test(lower)) return 'accent';
  if (/card|panel|surface/.test(lower)) return 'card';
  if (/border|divider|separator/.test(lower)) return 'border';
  if (/bg|background|window/.test(lower)) return 'bg';
  return '';
}

function addNamedColor(out, name, rawVal) {
  const val = normHex(rawVal, '');
  if (!val || val === 'transparent') return;
  if (!out._all) out._all = {};
  out._all[name] = val;
  const role = roleOfName(name);
  if (role && !out[role]) out[role] = val;
}

function colorsFromXml(xml) {
  const out = {};
  const re = /<color\b[^>]*\bname\s*=\s*["']([^"']+)["'][^>]*>([^<]+)<\/color>/gi;
  let m;
  while ((m = re.exec(String(xml || '')))) addNamedColor(out, m[1], m[2]);
  // 也支持 <item name="xxx" type="color">#...</item>
  const re2 = /<item\b[^>]*\bname\s*=\s*["']([^"']+)["'][^>]*\btype\s*=\s*["']color["'][^>]*>([^<]+)<\/item>/gi;
  while ((m = re2.exec(String(xml || '')))) addNamedColor(out, m[1], m[2]);
  return out;
}

function pickColorFromObject(obj, out) {
  if (!obj || typeof obj !== 'object') return;
  for (const [k, raw] of Object.entries(obj)) {
    let v = raw;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      // 允许 { colors: {...} } / { palette: {...} } 一层嵌套
      if (/^(colors|palette|theme|skin|values)$/i.test(k)) pickColorFromObject(v, out);
      continue;
    }
    if (typeof v !== 'string') continue;
    const val = normHex(v, '');
    if (!val || val === 'transparent') continue;
    const role = roleOfName(k);
    if (role && !out[role]) out[role] = val;
    if (role) continue;
    // 直接以语义键名出现
    const lk = k.toLowerCase();
    if (/^(bg|background)$/.test(lk) && !out.bg) out.bg = val;
    else if (/^(card|surface)$/.test(lk) && !out.card) out.card = val;
  }
}

const FONT_TOKENS = ['sans', 'serif', 'mono', 'rounded'];
const ICON_TOKENS = ['thin', 'line', 'regular', 'bold', 'solid', 'rounded'];
const DENSITY_TOKENS = ['compact', 'normal', 'spacious'];
function normFontToken(v) {
  const s = String(v == null ? '' : v).toLowerCase().trim();
  if (!s) return '';
  if (/serif|宋|衬线/.test(s)) return 'serif';
  if (/mono|等宽|code|consol/.test(s)) return 'mono';
  if (/round|圆/.test(s)) return 'rounded';
  if (/sans|无衬线|system|default|yahei|pingfang|黑体/.test(s)) return 'sans';
  return '';
}
function normIconToken(v) {
  const s = String(v == null ? '' : v).toLowerCase().trim();
  if (!s) return '';
  if (/thin|light|细/.test(s)) return 'thin';
  if (/bold|thick|solid|fill|粗|实心/.test(s)) return /solid|fill|实心/.test(s) ? 'solid' : 'bold';
  if (/round|圆/.test(s)) return 'rounded';
  if (/line|outline|stroke|线条|线性/.test(s)) return 'line';
  if (/regular|default|normal/.test(s)) return 'regular';
  return '';
}
function normDensityToken(v) {
  const s = String(v == null ? '' : v).toLowerCase().trim();
  if (/compact|dense|tight|紧凑/.test(s)) return 'compact';
  if (/spacious|relaxed|loose|宽松/.test(s)) return 'spacious';
  if (/normal|default|standard|标准/.test(s)) return 'normal';
  return '';
}
function normBgImage(v) {
  const s = String(v || '');
  return /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]{64,}$/.test(s) && s.length <= 900000 ? s : '';
}

/** 当资源名全部被混淆 / 匹配不到语义时，从颜色表里挑一组合适的兜底配色 */
function augmentRoles(colors) {
  const hasRole = ['bg', 'accent', 'card', 'text'].some((k) => colors[k]);
  if (hasRole) return colors;
  const all = colors._all || {};
  const vals = Array.from(new Set(Object.values(all).filter((v) => HEX_RE.test(v))));
  if (!vals.length) return colors;
  const info = vals.map((hex) => {
    const [r, g, b] = hexToRgb(hex);
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const sat = max === 0 ? 0 : (max - min) / max;
    return { hex, lum: luminance(hex), sat };
  });
  const byLum = info.slice().sort((a, b) => a.lum - b.lum);
  const darkest = byLum[0];
  const lightest = byLum[byLum.length - 1];
  const vivid = info.slice().sort((a, b) => (b.sat * (0.4 + b.lum) - a.sat * (0.4 + a.lum)))[0];
  // 多数皮肤以深色为底；如果颜色表整体偏亮，则选最暗色作文字
  const darkTheme = byLum[Math.floor(byLum.length / 2)].lum < 0.5;
  colors.bg = colors.bg || (darkTheme ? darkest.hex : lightest.hex);
  colors.text = colors.text || (darkTheme ? lightest.hex : darkest.hex);
  colors.accent = colors.accent || (vivid && vivid.sat > 0.18 ? vivid.hex : lightest.hex);
  colors.card = colors.card || mix(colors.bg, darkTheme ? '#ffffff' : '#000000', darkTheme ? 0.07 : 0.05);
  colors.border = colors.border || mix(colors.bg, darkTheme ? '#ffffff' : '#000000', darkTheme ? 0.18 : 0.14);
  colors.text2 = colors.text2 || mix(colors.text, colors.bg, 0.4);
  return colors;
}

function metaFromJson(obj, fallbackName) {
  const o = obj && typeof obj === 'object' ? obj : {};
  const metaSrc = (o.meta && typeof o.meta === 'object') ? o.meta : o;
  const name = safeName(
    metaSrc.name || metaSrc.title || metaSrc.skinName || o.name || o.title || fallbackName,
    fallbackName
  );
  const author = safeName(metaSrc.author || metaSrc.by || o.author || '', '');
  const description = safeName(metaSrc.description || metaSrc.desc || o.description || '', '');
  const colors = {};
  pickColorFromObject(o.colors || o.palette || o.theme || o, colors);
  // 明确的顶层字段覆盖启发式结果
  const explicit = {
    bg: o.bg || o.background,
    bg2: o.bg2 || o.background2 || o.surface,
    accent: o.accent || o.accentColor || o.primary,
    accent2: o.accent2 || o.secondary || o.accentSecondary,
    card: o.card || o.cardColor,
    text: o.text || o.textColor,
    text2: o.text2 || o.textSecondary || o.subText,
    border: o.border || o.borderColor,
  };
  for (const [k, v] of Object.entries(explicit)) {
    const val = normHex(v, '');
    if (val && val !== 'transparent') colors[k] = val;
  }
  augmentRoles(colors);
  const flatRaw = o.flat != null ? o.flat : (metaSrc.flat != null ? metaSrc.flat : (o.style && /flat/i.test(String(o.style))));
  const flat = typeof flatRaw === 'boolean' ? flatRaw : /^(1|true|yes|flat)$/i.test(String(flatRaw || ''));
  const gradRaw = o.gradient != null ? o.gradient : metaSrc.gradient;
  const gradient = gradRaw === true || /^(1|true|yes|gradient)$/i.test(String(gradRaw || '')) || !flat;
  const radiusNum = Number(o.radius != null ? o.radius : (metaSrc.radius != null ? metaSrc.radius : o.cornerRadius));
  const pick = (...vals) => vals.find((v) => v != null && v !== '');
  const font = normFontToken(pick(o.font, o.fontStyle, o.fontFamily, metaSrc.font, metaSrc.fontStyle, o.typeface));
  const iconStyle = normIconToken(pick(o.iconStyle, o.icons, o.iconSet, o.iconPack, metaSrc.iconStyle, metaSrc.icons));
  const density = normDensityToken(pick(o.density, o.layoutDensity, o.spacing, metaSrc.density));
  const bgImage = normBgImage(pick(o.bgImage, o.backgroundImage, o.wallpaper, o.bg_image, metaSrc.bgImage));
  return {
    name, author, description, colors, flat, gradient,
    radius: Number.isFinite(radiusNum) && radiusNum >= 0 && radiusNum <= 64 ? Math.round(radiusNum) : null,
    font, iconStyle, density, bgImage,
  };
}

function finalizeSkin(meta, fallbackName, sourceFile) {
  const c = augmentRoles(meta.colors || {});
  const bg = normHex(c.bg, '#121212');
  const light = luminance(bg) > 0.55;
  const bg2 = normHex(c.bg2, light ? mix(bg, '#ffffff', 0.35) : mix(bg, '#ffffff', 0.07));
  const accent = normHex(c.accent, light ? '#e0342f' : '#ff5a52');
  const accent2 = normHex(c.accent2, light ? mix(accent, '#000000', 0.18) : mix(accent, '#ffffff', 0.22));
  const card = normHex(c.card, light ? '#ffffff' : mix(bg2, '#ffffff', 0.06));
  const border = normHex(c.border, light ? mix(bg, '#000000', 0.14) : mix(bg, '#ffffff', 0.16));
  const text = normHex(c.text, light ? '#111111' : '#f5f5f7');
  const text2 = normHex(c.text2, light ? '#5f5f66' : mix(text, bg, 0.38));
  const radius = meta.radius != null ? Math.max(0, Math.min(28, meta.radius)) : 14;
  const font = FONT_TOKENS.includes(meta.font) ? meta.font : '';
  const iconStyle = ICON_TOKENS.includes(meta.iconStyle) ? meta.iconStyle : '';
  const density = DENSITY_TOKENS.includes(meta.density) ? meta.density : 'normal';
  const bgImage = normBgImage(meta.bgImage);
  const base = {
    name: safeName(meta.name, fallbackName),
    author: meta.author || '',
    description: meta.description || '',
    bg, bg2, accent, accent2, card, border, text, text2,
    accentSoft: alpha(accent, light ? 0.12 : 0.18),
    accentGlow: alpha(accent, 0.28),
    radius,
    gradient: !!meta.gradient,
    flat: !!meta.flat,
    light,
    font,
    iconStyle,
    density,
    sourceFile: sourceFile ? path.basename(sourceFile) : '',
  };
  if (bgImage) base.bgImage = bgImage;
  base.id = 'pa-' + crypto.createHash('sha1').update(JSON.stringify([base.name, base.bg, base.accent, base.bg2, base.card, base.text, base.radius, base.font, base.iconStyle])).digest('hex').slice(0, 8);
  return base;
}

/* ---------------- ZIP / APK 内存解包 ---------------- */

function readZipEntries(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) throw new Error('不是有效的 zip 文件');
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('不是有效的 zip 文件');
  const total = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const entries = [];
  for (let n = 0; n < total && entries.length < 600; n++) {
    if (off + 46 > buf.length || buf.readUInt32LE(off) !== 0x02014b50) break;
    const flags = buf.readUInt16LE(off + 8);
    const method = buf.readUInt16LE(off + 10);
    const csize = buf.readUInt32LE(off + 20);
    const usize = buf.readUInt32LE(off + 24);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const lho = buf.readUInt32LE(off + 42);
    const name = buf.slice(off + 46, off + 46 + nameLen).toString('utf8').replace(/\\/g, '/');
    off += 46 + nameLen + extraLen + commentLen;
    if (!name || name.endsWith('/') || name.startsWith('__MACOSX/')) continue;
    if (name.includes('..') || name.startsWith('/')) continue;
    if (flags & 0x1) continue;
    if (lho + 30 > buf.length) continue;
    if (usize > 6 * 1024 * 1024) continue; // 只关心文本配置，跳过超大资源
    const lNameLen = buf.readUInt16LE(lho + 26);
    const lExtraLen = buf.readUInt16LE(lho + 28);
    const dataStart = lho + 30 + lNameLen + lExtraLen;
    const comp = buf.slice(dataStart, dataStart + csize);
    let data;
    try {
      if (method === 0) data = comp;
      else if (method === 8) data = zlib.inflateRawSync(comp);
      else continue;
    } catch { continue; }
    entries.push({ name, data });
  }
  return entries;
}

/* ---------------- v5.58：Android resources.arsc 解析（兼容真实 Poweramp 皮肤 APK） ---------------- */

function parseStringPool(buf, offset) {
  if (offset < 0 || offset + 28 > buf.length) return null;
  if (buf.readUInt16LE(offset) !== 0x0001) return null;
  const headerSize = buf.readUInt16LE(offset + 2);
  const size = buf.readUInt32LE(offset + 4);
  const count = buf.readUInt32LE(offset + 8);
  const flags = buf.readUInt32LE(offset + 16);
  const stringsStart = buf.readUInt32LE(offset + 20);
  const utf8 = (flags & 0x100) !== 0;
  if (count > 200000 || headerSize < 28 || size < headerSize) return null;
  const dataBase = offset + stringsStart;
  const end = Math.min(buf.length, offset + size);
  const strings = new Array(count);
  for (let i = 0; i < count; i++) {
    const offPos = offset + headerSize + i * 4;
    if (offPos + 4 > end) { strings[i] = ''; continue; }
    let p = dataBase + buf.readUInt32LE(offPos);
    if (p < dataBase || p >= end) { strings[i] = ''; continue; }
    try {
      if (utf8) {
        // 先跳过 UTF-16 字符数，再读 UTF-8 字节数（都是 1–2 字节变长整数）
        let b = buf[p++];
        if (b & 0x80) p++;
        b = buf[p++];
        let len = b;
        if (b & 0x80) { len = ((b & 0x7f) << 8) | buf[p++]; }
        if (p + len > end) len = Math.max(0, end - p);
        strings[i] = buf.toString('utf8', p, p + len);
      } else {
        let len = buf.readUInt16LE(p); p += 2;
        if (len & 0x8000) { len = ((len & 0x7fff) << 16) | buf.readUInt16LE(p); p += 2; }
        if (len > 20000 || p + len * 2 > end) len = Math.max(0, Math.floor((end - p) / 2));
        strings[i] = buf.toString('utf16le', p, p + len * 2);
      }
    } catch { strings[i] = ''; }
  }
  return { strings, end: offset + size };
}

function argbFromResValue(dataType, data) {
  const hex8 = (n) => '#' + (n >>> 0).toString(16).padStart(8, '0');
  try {
    if (dataType === 0x1c) return hex8(data); // ARGB8
    if (dataType === 0x1d) return '#' + (data & 0xffffff).toString(16).padStart(6, '0'); // RGB8
    if (dataType === 0x1e) { // ARGB4
      const a = ((data >> 12) & 0xf) * 17, r = ((data >> 8) & 0xf) * 17, g = ((data >> 4) & 0xf) * 17, b = (data & 0xf) * 17;
      return '#' + [a, r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('');
    }
    if (dataType === 0x1f) { // RGBA8
      const r = (data >>> 24) & 255, g = (data >>> 16) & 255, b = (data >>> 8) & 255, a = data & 255;
      return '#' + [a, r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('');
    }
  } catch { /* ignore */ }
  return '';
}

/** 解析 resources.arsc，取出所有资源名 → 颜色值（支持字符串资源里的 #RRGGBB 与 color 值类型） */
function parseArscColors(buf) {
  const out = {};
  try {
    if (!Buffer.isBuffer(buf) || buf.length < 32) return out;
    if (buf.readUInt16LE(0) !== 0x0002) return out;
    const headerSize = buf.readUInt16LE(2);
    const total = Math.min(buf.length, buf.readUInt32LE(4) || buf.length);
    let pos = headerSize;
    let global = parseStringPool(buf, pos);
    if (!global) return out;
    const globalStrings = global.strings;
    pos = global.end;
    let guard = 0;
    while (pos + 8 <= total && guard++ < 64) {
      const type = buf.readUInt16LE(pos);
      const hs = buf.readUInt16LE(pos + 2);
      const size = buf.readUInt32LE(pos + 4);
      if (size < 8 || pos + size > total + 4) break;
      if (type !== 0x0200) { pos += size; continue; }
      // ResTable_package：类型字符串池 / 键字符串池偏移固定在 268 / 276
      if (pos + 288 > total) break;
      const typeStrOff = buf.readUInt32LE(pos + 268);
      const keyStrOff = buf.readUInt32LE(pos + 276);
      const keyPool = parseStringPool(buf, pos + keyStrOff);
      if (!keyPool) { pos += size; continue; }
      let cp = pos + Math.max(hs, 288);
      const pkgEnd = Math.min(total, pos + size);
      let tguard = 0;
      while (cp + 8 <= pkgEnd && tguard++ < 20000) {
        const ctype = buf.readUInt16LE(cp);
        const chs = buf.readUInt16LE(cp + 2);
        const csize = buf.readUInt32LE(cp + 4);
        if (csize < 8 || cp + csize > pkgEnd + 4) break;
        if (ctype === 0x0201 && cp + 20 <= pkgEnd) {
          const flags = buf[cp + 9];
          const entryCount = buf.readUInt32LE(cp + 12);
          const entriesStart = buf.readUInt32LE(cp + 16);
          const sparse = (flags & 0x01) !== 0;
          const offset16 = (flags & 0x02) !== 0;
          if (entryCount <= 20000 && chs >= 20) {
            const offTable = cp + chs;
            const entriesBase = cp + entriesStart;
            for (let i = 0; i < entryCount; i++) {
              let entryIdx = i;
              let entryOff = -1;
              try {
                if (sparse) {
                  if (offTable + i * 4 + 4 > cp + csize) break;
                  entryIdx = buf.readUInt16LE(offTable + i * 4);
                  entryOff = buf.readUInt16LE(offTable + i * 4 + 2) * 4;
                } else if (offset16) {
                  if (offTable + i * 2 + 2 > cp + csize) break;
                  const o16 = buf.readUInt16LE(offTable + i * 2);
                  entryOff = o16 === 0xffff ? -1 : o16 * 4;
                } else {
                  if (offTable + i * 4 + 4 > cp + csize) break;
                  const o32 = buf.readUInt32LE(offTable + i * 4);
                  entryOff = o32 === 0xffffffff ? -1 : o32;
                }
              } catch { continue; }
              if (entryOff < 0) continue;
              const ep = entriesBase + entryOff;
              if (ep + 8 > pkgEnd) continue;
              const esize = buf.readUInt16LE(ep);
              const eflags = buf.readUInt16LE(ep + 2);
              const keyIdx = buf.readUInt32LE(ep + 4);
              const key = keyPool.strings[keyIdx];
              if (!key) continue;
              if (eflags & 0x0001) continue; // 复杂资源（style/array）跳过
              const vp = ep + esize;
              if (vp + 8 > pkgEnd) continue;
              const dtype = buf[vp + 3];
              const data = buf.readUInt32LE(vp + 4);
              if (dtype === 0x03) {
                const sval = globalStrings[data];
                if (typeof sval === 'string' && /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(sval.trim())) {
                  addNamedColor(out, key, sval.trim());
                }
              } else if (dtype >= 0x1c && dtype <= 0x1f) {
                const hexv = argbFromResValue(dtype, data);
                if (hexv) addNamedColor(out, key, hexv);
              }
            }
          }
        }
        cp += csize;
      }
      pos += size;
    }
  } catch { /* 解析失败按无结果处理 */ }
  return out;
}
/** 从 APK / ZIP 里挑一张背景图（文件名包含 bg/background/wallpaper 且体积适中的 png/jpg/webp） */
function extractBackgroundImage(entries) {
  let best = null;
  for (const e of entries) {
    if (!/\.(png|jpe?g|webp)$/i.test(e.name)) continue;
    if (!/(^|[_\-\/])(bg|background|wallpaper|backdrop|paper)([_\-\/.]|$)/i.test(e.name)) continue;
    if (/(icon|launcher|logo|btn|knob)/i.test(e.name)) continue;
    if (e.data.length < 1024 || e.data.length > 520000) continue;
    if (!best || e.data.length > best.data.length) best = e;
  }
  if (!best) return '';
  const ext = best.name.toLowerCase().split('.').pop();
  const mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
  return `data:${mime};base64,${best.data.toString('base64')}`;
}

function looksLikeXmlText(buf) {
  const head = buf.slice(0, 64).toString('utf8').trim();
  return head.startsWith('<?xml') || head.startsWith('<resources') || head.startsWith('<');
}

function parseSkinBuffer(buf, fileName) {
  const ext = path.extname(String(fileName || '')).toLowerCase();
  const baseName = path.basename(String(fileName || '皮肤'), ext);
  if (ext === '.json') {
    let obj;
    try { obj = JSON.parse(buf.toString('utf8').replace(/^\uFEFF/, '')); } catch { throw new Error('皮肤 JSON 格式有误'); }
    return finalizeSkin(metaFromJson(obj, baseName), baseName, fileName);
  }
  if (ext === '.xml') {
    const colors = augmentRoles(colorsFromXml(buf.toString('utf8')));
    if (!Object.keys(colors).some((k) => k !== '_all')) throw new Error('XML 里没有找到可用的颜色定义');
    return finalizeSkin({ colors }, baseName, fileName);
  }
  if (ext === '.zip' || ext === '.apk') {
    const entries = readZipEntries(buf);
    // 1) 优先找 JSON 主题清单
    const jsonCandidates = entries.filter((e) => /(^|\/)(theme|poweramp|skin|theme\.config)\.json$/i.test(e.name) || (/\.json$/i.test(e.name) && !e.name.includes('/')));
    for (const e of jsonCandidates) {
      try {
        const obj = JSON.parse(e.data.toString('utf8').replace(/^\uFEFF/, ''));
        const meta = metaFromJson(obj, baseName);
        if (!meta.bgImage) meta.bgImage = extractBackgroundImage(entries);
        if (Object.keys(meta.colors).length) return finalizeSkin(meta, baseName, fileName);
      } catch { /* 尝试下一个 */ }
    }
    // 2) colors.xml（Android 资源或 Poweramp 风格配色）
    const xmlCandidates = entries.filter((e) => /(^|\/)colors\.xml$/i.test(e.name) || /(^|\/)(theme|skin|palette|poweramp)\.xml$/i.test(e.name));
    for (const e of xmlCandidates) {
      if (!looksLikeXmlText(e.data)) continue;
      const colors = augmentRoles(colorsFromXml(e.data.toString('utf8')));
      if (Object.keys(colors).some((k) => k !== '_all')) {
        const meta = { name: baseName, colors, bgImage: extractBackgroundImage(entries) };
        return finalizeSkin(meta, baseName, fileName);
      }
    }
    // 2.5) v5.58：真实 Poweramp 皮肤 APK 的编译资源表 resources.arsc
    const arsc = entries.find((e) => /(^|\/)resources\.arsc$/i.test(e.name));
    if (arsc) {
      const colors = parseArscColors(arsc.data);
      if (Object.keys(colors).some((k) => k !== '_all')) {
        augmentRoles(colors);
        // 尝试从 APK 的 AndroidManifest 字符串池里找皮肤名称（取不到则用文件名）
        const meta = {
          name: baseName,
          colors,
          bgImage: extractBackgroundImage(entries),
          description: '由 Poweramp 皮肤资源表解析',
        };
        return finalizeSkin(meta, baseName, fileName);
      }
    }
    // 3) 任意文本 JSON
    for (const e of entries) {
      if (!/\.json$/i.test(e.name) || e.data.length > 400 * 1024) continue;
      try {
        const obj = JSON.parse(e.data.toString('utf8').replace(/^\uFEFF/, ''));
        const meta = metaFromJson(obj, baseName);
        if (!meta.bgImage) meta.bgImage = extractBackgroundImage(entries);
        if (Object.keys(meta.colors).length) return finalizeSkin(meta, baseName, fileName);
      } catch { /* ignore */ }
    }
    throw new Error('压缩包里没有找到可识别的皮肤配色（支持 theme.json / colors.xml / resources.arsc）。');
  }
  // 未知扩展名：尝试按 JSON → XML 处理
  const text = buf.toString('utf8').replace(/^\uFEFF/, '').trim();
  if (text.startsWith('{')) {
    try { return finalizeSkin(metaFromJson(JSON.parse(text), baseName), baseName, fileName); } catch { /* ignore */ }
  }
  if (text.startsWith('<')) {
    const colors = colorsFromXml(text);
    if (Object.keys(colors).some((k) => k !== '_all')) return finalizeSkin({ colors }, baseName, fileName);
  }
  throw new Error('无法识别的皮肤文件，请选择 .json / .zip / .apk / .xml');
}

async function parseSkinFile(filePath) {
  const buf = await fs.promises.readFile(filePath);
  if (buf.length > 40 * 1024 * 1024) throw new Error('皮肤文件过大（超过 40MB）');
  return parseSkinBuffer(buf, filePath);
}

module.exports = {
  parseSkinFile,
  parseSkinBuffer,
  parseSkinBufferLegacy: parseSkinBuffer,
  parseColorsXml: colorsFromXml,
  parseArscColors,
  normHex,
  mix,
  alpha,
  luminance,
};