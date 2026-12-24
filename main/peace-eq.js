'use strict';

/**
 * Peace / Equalizer APO 设备调音方案读取与解析（桌面端）
 *
 * 支持：
 *  - Peace 的 .peace 预设（ANSI/GBK INI，[Frequencies]/[Gains]/[Qualities]/[Filters]/[General]）
 *  - Peace 当前生效的 peace.txt（Device: ... / Preamp: ... / Filter n: ON PK Fc ...）
 *  - 通用 Equalizer APO / AutoEQ ParametricEQ.txt 文本配置
 *
 * 只读取配置，不修改 Peace 或 Equalizer APO 的任何文件。
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const FILTER_ID_MAP = {
  14: 'lowshelf',
  15: 'highshelf',
};

const APO_TYPE_MAP = {
  PK: 'peaking',
  PEQ: 'peaking',
  MODAL: 'peaking',
  LP: 'lowpass',
  LPQ: 'lowpass',
  HP: 'highpass',
  HPQ: 'highpass',
  BP: 'bandpass',
  NO: 'notch',
  NOTCH: 'notch',
  AP: 'allpass',
  LS: 'lowshelf',
  LSC: 'lowshelf',
  LSQ: 'lowshelf',
  HS: 'highshelf',
  HSC: 'highshelf',
  HSQ: 'highshelf',
};

function decodeConfigBuffer(buf) {
  if (!buf || !buf.length) return '';
  // peace.txt 可能是 UTF-8；.peace 预设是系统 ANSI（中文 Windows 为 GBK）
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^\uFEFF/, '');
  } catch {
    try {
      return new TextDecoder('gbk').decode(buf).replace(/^\uFEFF/, '');
    } catch {
      return buf.toString('utf8').replace(/^\uFEFF/, '');
    }
  }
}

function num(v, d = 0) {
  const n = parseFloat(String(v == null ? '' : v).replace(',', '.'));
  return Number.isFinite(n) ? n : d;
}

function clampFilter(f) {
  const type = f.type || 'peaking';
  const freq = Math.max(10, Math.min(24000, num(f.freq, 1000)));
  const gain = type === 'lowpass' || type === 'highpass' || type === 'bandpass' || type === 'notch' || type === 'allpass'
    ? 0
    : Math.max(-30, Math.min(30, num(f.gain, 0)));
  const q = Math.max(0.05, Math.min(30, num(f.q, 0.7)));
  return { type, freq, gain, q };
}

function isTestPresetName(name, desc, file) {
  const s = `${name || ''} ${desc || ''} ${file || ''}`.toLowerCase();
  if (/hearing test|test your headphones|测试耳机|听力测试/.test(s)) return true;
  if (/^test\b|\btest\.peace$/.test(s)) return true;
  return false;
}

/** 解析 peace.txt / Equalizer APO 文本：可能包含多个 Device 块 */
function parseApoText(text, source = 'apo') {
  const lines = String(text || '').split(/\r?\n/);
  const blocks = [];
  let cur = { device: '', deviceGuid: '', preamp: 0, filters: [], description: '' };
  let started = false;
  const flush = () => {
    if (started || cur.filters.length || cur.preamp) {
      blocks.push(cur);
      started = false;
      cur = { device: '', deviceGuid: '', preamp: 0, filters: [], description: '' };
    }
  };
  for (const raw of lines) {
    const line = raw.replace(/#.*$/, '').replace(/;.*$/, '').trim();
    if (!line) continue;
    let m = /^Device\s*:\s*(.+)$/i.exec(line);
    if (m) {
      // 同一 Device 块被多处 Include 重复出现时合并，而不是生成重复方案
      const devFull = m[1].trim();
      const gm = /\{([0-9a-f-]{36})\}\s*$/i.exec(devFull);
      const devName = devFull.replace(/\s*\{[0-9a-f-]{36}\}\s*$/i, '').trim();
      const prev = blocks.find((b) => b.device === devName && b.deviceGuid === (gm ? `{${gm[1].toLowerCase()}}` : ''));
      if (prev) {
        cur = prev;
        started = true; // 复用已有块，不重复 push
        cur._merged = true;
      } else {
        flush();
        cur.device = devName;
        cur.deviceGuid = gm ? `{${gm[1].toLowerCase()}}` : '';
        started = true;
      }
      continue;
    }
    m = /^Preamp\s*:\s*(-?[\d.]+)\s*dB/i.exec(line);
    if (m) {
      cur.preamp = Math.max(-30, Math.min(30, num(m[1], 0)));
      started = true;
      continue;
    }
    m = /^Filter\s*(\d+)\s*:\s*(ON|OFF)?\s*([A-Za-z]+)\s*(.*)$/i.exec(line);
    if (m) {
      if ((m[2] || 'ON').toUpperCase() === 'OFF') continue;
      const code = m[3].toUpperCase();
      const type = APO_TYPE_MAP[code] || 'peaking';
      const rest = m[4] || '';
      const fFc = /\bFc\s+(-?[\d.]+)\s*Hz/i.exec(rest);
      const fGain = /\bGain\s+(-?[\d.]+)\s*dB/i.exec(rest);
      const fQ = /\bQ\s+(-?[\d.]+)/i.exec(rest);
      cur.filters.push(clampFilter({
        type,
        freq: fFc ? num(fFc[1], 1000) : 1000,
        gain: fGain ? num(fGain[1], 0) : 0,
        q: fQ ? num(fQ[1], 0.7) : 0.7,
      }));
      started = true;
    }
  }
  if (started || cur.filters.length) blocks.push(cur);
  return blocks.map((b) => ({
    source,
    file: '',
    name: b.device ? `Peace 当前生效 · ${b.device.split(',')[0]}` : 'Peace 当前生效配置',
    description: `Equalizer APO 文本 · ${b.filters.length} 段`,
    device: b.device || '',
    deviceGuid: b.deviceGuid || '',
    preamp: Math.max(-30, Math.min(30, num(b.preamp, 0))),
    filters: b.filters.map((f) => ({ ...f })),
    test: false,
    lastConfig: false,
  }));
}

/** 解析单个 .peace 预设文件 */
function parsePeaceFile(filePath) {
  const buf = fs.readFileSync(filePath);
  const text = decodeConfigBuffer(buf);
  const sections = {};
  let sec = '';
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith(';') || line.startsWith('#')) continue;
    const m = /^\[([^\]]+)\]$/.exec(line);
    if (m) {
      // 只读取主段，忽略 [Frequencies1] 等非首声道副本
      sec = /^[A-Za-z]+$/.test(m[1]) ? m[1].toLowerCase() : '';
      if (sec) sections[sec] = sections[sec] || {};
      continue;
    }
    if (!sec) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const k = line.slice(0, eq).trim();
    const v = line.slice(eq + 1).trim();
    sections[sec][k] = v;
  }
  const freqs = sections.frequencies || {};
  const gains = sections.gains || {};
  const quals = sections.qualities || {};
  const fts = sections.filters || {};
  const gen = sections.general || {};
  const indices = new Set();
  for (const k of Object.keys(freqs)) {
    const m = /^Frequency(\d+)$/i.exec(k);
    if (m) indices.add(Number(m[1]));
  }
  for (const k of Object.keys(gains)) {
    const m = /^Gain(\d+)$/i.exec(k);
    if (m) indices.add(Number(m[1]));
  }
  const filters = [];
  Array.from(indices).sort((a, b) => a - b).forEach((n) => {
    const freq = num(freqs[`Frequency${n}`], 1000);
    const gain = num(gains[`Gain${n}`], 0);
    const q = num(quals[`Quality${n}`], 0.7);
    const typeCode = Number(fts[`Filter${n}`] || 0);
    const type = FILTER_ID_MAP[typeCode] || 'peaking';
    if (Math.abs(gain) < 0.001 && type === 'peaking') return; // 0dB 峰值滤波器不参与处理
    filters.push(clampFilter({ type, freq, gain, q }));
  });
  const base = path.basename(filePath, path.extname(filePath));
  const desc = gen.Description || '';
  const device = gen.Device || '';
  const deviceGuid = (gen['Device GUID'] || '').trim();
  return {
    source: 'peace',
    file: filePath,
    name: base,
    description: desc || `${filters.length} 段参数均衡`,
    device,
    deviceGuid: /^\{?[0-9a-f-]{36}\}?$/i.test(deviceGuid)
      ? (deviceGuid.startsWith('{') ? deviceGuid.toLowerCase() : `{${deviceGuid.toLowerCase()}}`)
      : '',
    preamp: Math.max(-30, Math.min(30, num(gen.PreAmp, 0))),
    filters,
    test: isTestPresetName(base, desc, filePath),
    lastConfig: /^last configuration$/i.test(base),
  };
}

/** 通过注册表或常见路径定位 Peace 的 config 目录 */
function locatePeaceDirs() {
  const dirs = [];
  const push = (d) => {
    if (!d) return;
    const p = path.resolve(String(d));
    if (!dirs.includes(p) && fs.existsSync(p)) dirs.push(p);
  };
  if (process.env.FAIRY_PEACE_DIR) push(process.env.FAIRY_PEACE_DIR);
  // 注册表卸载项 DisplayIcon → <dir>\Peace.exe
  const regRoots = [
    'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Peace',
    'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Peace',
    'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Peace',
  ];
  for (const root of regRoots) {
    try {
      const out = execFileSync('reg', ['query', root, '/v', 'DisplayIcon'], { windowsHide: true, timeout: 1500, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      const m = /DisplayIcon\s+REG_SZ\s+(.+)/i.exec(out || '');
      if (m) {
        const icon = m[1].trim().replace(/^"|"$/g, '').replace(/,\d+$/, '');
        push(path.dirname(icon));
      }
    } catch { /* ignore */ }
  }
  const pf = process.env.ProgramFiles || 'C:\\Program Files';
  const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const pd = process.env.ProgramData || 'C:\\ProgramData';
  [
    path.join(pf, 'EqualizerAPO', 'config'),
    path.join(pf86, 'EqualizerAPO', 'config'),
    path.join(pd, 'EqualizerAPO', 'config'),
  ].forEach(push);
  return dirs;
}

/** 扫描目录中的所有 .peace 预设与 peace.txt 当前配置 */
function scanPeaceDir(dir, extraDirs = []) {
  const dirs = [];
  const add = (d) => { if (d && !dirs.includes(d) && fs.existsSync(d)) dirs.push(d); };
  if (dir) add(path.resolve(String(dir)));
  for (const d of locatePeaceDirs()) add(d);
  for (const d of extraDirs) add(d);
  const presets = [];
  const liveBlocks = [];
  const errors = [];
  const filterKey = (p) => JSON.stringify([+Number(p.preamp).toFixed(2), p.filters.map((f) => [f.type, +f.freq.toFixed(2), +f.gain.toFixed(2), +f.q.toFixed(2)])]);
  for (const d of dirs) {
    let names = [];
    try { names = fs.readdirSync(d); } catch (e) { errors.push(`${d}: ${e.message}`); continue; }
    // 先读 peace.txt（当前生效配置），再读各 .peace 预设
    const txt = names.find((n) => /^peace\.txt$/i.test(n));
    if (txt) {
      try {
        const text = decodeConfigBuffer(fs.readFileSync(path.join(d, txt)));
        const blocks = parseApoText(text, 'live');
        blocks.forEach((b) => {
          if (!b.filters.length) return;
          b.id = `live:${crypto.createHash('sha1').update(`${b.device}|${b.filters.length}`).digest('hex').slice(0, 10)}`;
          b.file = path.join(d, txt);
          b._key = filterKey(b);
          liveBlocks.push(b);
        });
      } catch (e) { errors.push(`${txt}: ${e.message}`); }
    }
    for (const n of names) {
      if (!/\.peace$/i.test(n)) continue;
      const full = path.join(d, n);
      try {
        const p = parsePeaceFile(full);
        p.id = `file:${n.toLowerCase()}`;
        p.dir = d;
        p._key = filterKey(p);
        const live = liveBlocks.find((q) => q._key === p._key);
        if (live) {
          live.matched = p.id;
          p.live = true;
          if (live.device && !p.device) p.device = live.device;
          if (live.deviceGuid && !p.deviceGuid) p.deviceGuid = live.deviceGuid;
        }
        presets.push(p);
      } catch (e) { errors.push(`${n}: ${e.message}`); }
    }
  }
  // peace.txt 里的生效配置若找不到对应 .peace 预设，则单独作为可选方案
  for (const live of liveBlocks) {
    if (live.matched) continue;
    presets.push(live);
  }
  presets.forEach((p) => { delete p._key; });
  // 排序：非测试、非“上次配置”优先；已绑定设备的方案优先；有滤波段的优先
  const weight = (p) => (p.test ? 3 : 0) + (p.lastConfig ? 2 : 0) + (p.filters.length ? 0 : 1);
  presets.sort((a, b) => weight(a) - weight(b) || String(a.name).localeCompare(String(b.name), 'zh-Hans-CN'));
  return { dirs, presets, errors };
}

/** 解析用户导入的单个文件（.peace 或 APO 文本），返回预设数组 */
function parseImportedFile(filePath) {
  const name = path.basename(filePath);
  if (/\.peace$/i.test(name)) {
    const p = parsePeaceFile(filePath);
    p.source = 'import';
    p.id = `import:${crypto.createHash('sha1').update(name + '|' + p.preamp + '|' + p.filters.length).digest('hex').slice(0, 10)}`;
    return [{ ...p, file: name }];
  }
  const text = decodeConfigBuffer(fs.readFileSync(filePath));
  const base = path.basename(filePath, path.extname(filePath));
  const blocks = parseApoText(text, 'import');
  return blocks
    .filter((b) => b.filters.length)
    .map((b, i) => {
      const out = { ...b, id: `import:${crypto.createHash('sha1').update(name + '|' + i + '|' + b.filters.length).digest('hex').slice(0, 10)}`, file: name };
      out.name = blocks.length > 1 ? `${base} · ${b.device || `配置 ${i + 1}`}` : base;
      if (!out.description || /^Equalizer APO 文本/.test(out.description)) out.description = `导入参数均衡 · ${b.filters.length} 段`;
      return out;
    });
}

module.exports = {
  locatePeaceDirs,
  scanPeaceDir,
  parsePeaceFile,
  parseApoText,
  parseImportedFile,
  decodeConfigBuffer,
};