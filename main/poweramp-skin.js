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

function colorsFromXml(xml) {
  const out = {};
  const re = /<color\b[^>]*\bname\s*=\s*["']([^"']+)["'][^>]*>([^<]+)<\/color>/gi;
  let m;
  while ((m = re.exec(String(xml || '')))) {
    const val = normHex(m[2], '');
    if (!val || val === 'transparent') continue;
    const role = roleOfName(m[1]);
    if (role && !out[role]) out[role] = val;
    if (!out._all) out._all = {};
    out._all[m[1]] = val;
  }
  // 也支持 <item name="xxx" type="color">#...</item>
  const re2 = /<item\b[^>]*\bname\s*=\s*["']([^"']+)["'][^>]*\btype\s*=\s*["']color["'][^>]*>([^<]+)<\/item>/gi;
  while ((m = re2.exec(String(xml || '')))) {
    const val = normHex(m[2], '');
    if (!val || val === 'transparent') continue;
    const role = roleOfName(m[1]);
    if (role && !out[role]) out[role] = val;
  }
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
  const flatRaw = o.flat != null ? o.flat : (metaSrc.flat != null ? metaSrc.flat : (o.style && /flat/i.test(String(o.style))));
  const flat = typeof flatRaw === 'boolean' ? flatRaw : /^(1|true|yes|flat)$/i.test(String(flatRaw || ''));
  const gradRaw = o.gradient != null ? o.gradient : metaSrc.gradient;
  const gradient = gradRaw === true || /^(1|true|yes|gradient)$/i.test(String(gradRaw || '')) || !flat;
  const radiusNum = Number(o.radius != null ? o.radius : metaSrc.radius);
  return { name, author, description, colors, flat, gradient, radius: Number.isFinite(radiusNum) && radiusNum >= 0 && radiusNum <= 64 ? Math.round(radiusNum) : null };
}

function finalizeSkin(meta, fallbackName, sourceFile) {
  const c = meta.colors || {};
  const bg = normHex(c.bg, '#121212');
  const light = luminance(bg) > 0.55;
  const bg2 = normHex(c.bg2, light ? mix(bg, '#ffffff', 0.35) : mix(bg, '#ffffff', 0.07));
  const accent = normHex(c.accent, light ? '#e0342f' : '#ff5a52');
  const accent2 = normHex(c.accent2, light ? mix(accent, '#000000', 0.18) : mix(accent, '#ffffff', 0.22));
  const card = normHex(c.card, light ? '#ffffff' : mix(bg2, '#ffffff', 0.06));
  const border = normHex(c.border, light ? mix(bg, '#000000', 0.14) : mix(bg, '#ffffff', 0.16));
  const text = normHex(c.text, light ? '#111111' : '#f5f5f7');
  const text2 = normHex(c.text2, light ? '#5f5f66' : mix(text, bg, 0.38));
  const base = {
    name: safeName(meta.name, fallbackName),
    author: meta.author || '',
    description: meta.description || '',
    bg, bg2, accent, accent2, card, border, text, text2,
    accentSoft: alpha(accent, light ? 0.12 : 0.18),
    accentGlow: alpha(accent, 0.28),
    radius: meta.radius != null ? meta.radius : 14,
    gradient: !!meta.gradient,
    flat: !!meta.flat,
    light,
    sourceFile: sourceFile ? path.basename(sourceFile) : '',
  };
  base.id = 'pa-' + crypto.createHash('sha1').update(JSON.stringify([base.name, base.bg, base.accent, base.bg2, base.card, base.text])).digest('hex').slice(0, 8);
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
    const colors = colorsFromXml(buf.toString('utf8'));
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
        if (Object.keys(meta.colors).length) return finalizeSkin(meta, baseName, fileName);
      } catch { /* 尝试下一个 */ }
    }
    // 2) 找 colors.xml（Android 资源或 Poweramp 风格配色）
    const xmlCandidates = entries.filter((e) => /(^|\/)colors\.xml$/i.test(e.name) || /(^|\/)(theme|skin|palette|poweramp)\.xml$/i.test(e.name));
    for (const e of xmlCandidates) {
      if (!looksLikeXmlText(e.data)) continue;
      const colors = colorsFromXml(e.data.toString('utf8'));
      if (Object.keys(colors).some((k) => k !== '_all')) {
        const resName = baseName;
        return finalizeSkin({ name: resName, colors }, baseName, fileName);
      }
    }
    // 3) 任意文本 JSON
    for (const e of entries) {
      if (!/\.json$/i.test(e.name) || e.data.length > 400 * 1024) continue;
      try {
        const obj = JSON.parse(e.data.toString('utf8').replace(/^\uFEFF/, ''));
        const meta = metaFromJson(obj, baseName);
        if (Object.keys(meta.colors).length) return finalizeSkin(meta, baseName, fileName);
      } catch { /* ignore */ }
    }
    throw new Error('压缩包里没有找到可识别的皮肤配色（支持 theme.json / colors.xml）。Poweramp 的 APK 皮肤为安卓编译资源，不能直接运行，请导出或填写一份配色 JSON 导入。');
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
  normHex,
  mix,
  alpha,
  luminance,
};