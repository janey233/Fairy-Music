/**
 * Fairy Music — 智能响度均衡核心（v2 第二阶段）
 * 纯 JS、无副作用、无 Node / DOM 依赖，桌面端与安卓端经 tools/build-web.mjs 共用，
 * 主进程也可以动态 import 用于单元测试与缓存校验。
 *
 * 目标参考响度约 -14 LUFS（BS.1770 K 加权近似），正增益封顶 +6dB（联动现有防削波限幅），
 * 最大衰减 -18dB；切歌 / 增益更新使用 250~400ms 平滑 Ramp。
 */

export const LOUDNESS_TARGET_LUFS = -14;
export const LOUDNESS_MAX_BOOST_DB = 6;
export const LOUDNESS_MIN_CUT_DB = -18;
export const LOUDNESS_RAMP_MS = 320;
export const LOUDNESS_MIN_RAMP_MS = 250;
export const LOUDNESS_MAX_RAMP_MS = 400;
export const LOUDNESS_SAMPLE_MIN_MS = 15000;
export const LOUDNESS_SAMPLE_MAX_MS = 20000;
export const LOUDNESS_CACHE_LIMIT = 5000;
export const REPLAYGAIN_REFERENCE_LUFS = -18; // ReplayGain 2.0 常用参考电平

function strictNumber(v) {
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return NaN;
  return Number(v);
}

export function clampNumber(v, lo, hi, fallback = 0) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(lo, Math.min(hi, n));
}

/** 把任意目标增益限制在 [-18, +6] dB */
export function clampLoudnessDb(db, opts = {}) {
  const maxBoost = clampNumber(opts.maxBoostDb, 0, 12, LOUDNESS_MAX_BOOST_DB);
  const minCut = clampNumber(opts.minCutDb, -36, 0, LOUDNESS_MIN_CUT_DB);
  return clampNumber(db, minCut, maxBoost, 0);
}

/**
 * 按近似积分响度计算应施加的增益（dB）。
 * @param {number} loudnessLufs 当前曲目积分响度（LUFS 或等效 RMS 目标）
 * @param {{target?:number, maxBoostDb?:number, minCutDb?:number}} opts
 */
export function gainDbFromLoudness(loudnessLufs, opts = {}) {
  const lufs = strictNumber(loudnessLufs);
  if (!Number.isFinite(lufs) || lufs <= -70) return 0; // 静音 / 无效采样不抬升
  const target = clampNumber(opts.target, -24, -8, LOUDNESS_TARGET_LUFS);
  return clampLoudnessDb(target - lufs, opts);
}

/**
 * ReplayGain 标签值换算到当前目标参考响度（ReplayGain 2.0 默认 -18 LUFS）。
 */
export function gainDbFromReplayGain(tagDb, opts = {}) {
  const raw = strictNumber(tagDb);
  if (!Number.isFinite(raw)) return 0;
  const target = clampNumber(opts.target, -24, -8, LOUDNESS_TARGET_LUFS);
  return clampLoudnessDb(raw + (target - REPLAYGAIN_REFERENCE_LUFS), opts);
}

/** 统一入口：从本地元数据 / 缓存条目得到增益 dB */
export function resolveTrackGainDb(song, opts = {}) {
  if (!song || typeof song !== 'object') return 0;
  const rg = strictNumber(song.replayGainDb);
  if (Number.isFinite(rg) && Math.abs(rg) < 40) return gainDbFromReplayGain(rg, opts);
  const lufs = strictNumber(song.loudnessLufs != null ? song.loudnessLufs : song.loudness);
  if (Number.isFinite(lufs) && lufs < 0) return gainDbFromLoudness(lufs, opts);
  const cached = strictNumber(song.gainDb);
  if (Number.isFinite(cached)) return clampLoudnessDb(cached, opts);
  return 0;
}

/**
 * BS.1770 K 加权两级双二阶滤波器系数。
 * 48kHz 时与标准系数一致（high shelf 约 +4dB@1.68kHz，high pass 约 38Hz）。
 */
export function kWeightingCoeffs(sampleRate = 48000) {
  const fs = clampNumber(sampleRate, 8000, 192000, 48000);
  // Stage 1: high shelf
  const f0 = 1681.974450955533;
  const G = 3.999843853973347;
  const Q = 0.7071752369554196;
  const K = Math.tan(Math.PI * f0 / fs);
  const Vh = Math.pow(10, G / 20);
  const Vb = Math.pow(Vh, 0.4996667741545416);
  const a0 = 1 + K / Q + K * K;
  const shelf = {
    b: [
      (Vh + Vb * K / Q + K * K) / a0,
      2 * (K * K - Vh) / a0,
      (Vh - Vb * K / Q + K * K) / a0,
    ],
    a: [
      1,
      2 * (K * K - 1) / a0,
      (1 - K / Q + K * K) / a0,
    ],
  };
  // Stage 2: high pass（标准实现分子不除以 a0）
  const f1 = 38.13547087602444;
  const Q1 = 0.5003270373238773;
  const K1 = Math.tan(Math.PI * f1 / fs);
  const a0p = 1 + K1 / Q1 + K1 * K1;
  const hp = {
    b: [1, -2, 1],
    a: [
      1,
      2 * (K1 * K1 - 1) / a0p,
      (1 - K1 / Q1 + K1 * K1) / a0p,
    ],
  };
  return { shelf, hp };
}

function makeBiquadState() {
  return { z1: 0, z2: 0 };
}

function runBiquad(b, a, s, x) {
  const y = b[0] * x + s.z1;
  s.z1 = b[1] * x - a[1] * y + s.z2;
  s.z2 = b[2] * x - a[2] * y;
  return y;
}

/**
 * 创建积分响度累加器。支持任意声道数；每个声道两级 K 加权后累计均方值。
 * 每帧（一次回调 chunk）若能量低于 -55dBFS 则作为静音跳过，避免长前奏/尾奏把估算拖低。
 */
export function createLoudnessAccumulator(sampleRate = 48000) {
  const coeffs = kWeightingCoeffs(sampleRate);
  return {
    sampleRate: clampNumber(sampleRate, 8000, 192000, 48000),
    coeffs,
    channels: [],
    channelSums: [],
    channelCounts: [],
    sumSquares: 0,
    sampleCount: 0,
    frames: 0,
  };
}

/**
 * 累积一段 PCM 音频。
 * @param {object} acc createLoudnessAccumulator 返回的累加器
 * @param {Float32Array|number[]|Float32Array[]|number[][]} data 单声道样本，或 [ch0, ch1, ...]
 */
export function accumulateLoudness(acc, data) {
  if (!acc || !data) return acc;
  const channels = Array.isArray(data) && (Array.isArray(data[0]) || ArrayBuffer.isView(data[0])) ? data : [data];
  const len = channels.reduce((m, ch) => (ch && ch.length ? Math.max(m, ch.length) : m), 0);
  if (!len) return acc;
  // 先按绝对电平做静音门限：低于 -55 dBFS 的 chunk 跳过
  let rawSum = 0;
  let rawCount = 0;
  for (const ch of channels) {
    if (!ch || !ch.length) continue;
    for (let i = 0; i < ch.length; i += 4) {
      const v = Number(ch[i]) || 0;
      rawSum += v * v;
      rawCount++;
    }
  }
  const rawMean = rawCount ? rawSum / rawCount : 0;
  if (rawMean < 1e-5) return acc; // -50dBFS 以下视为静音

  const coeffs = acc.coeffs;
  while (acc.channels.length < channels.length) {
    acc.channels.push({ shelf: makeBiquadState(), hp: makeBiquadState() });
    acc.channelSums.push(0);
    acc.channelCounts.push(0);
  }
  let frameSum = 0;
  for (let c = 0; c < channels.length; c++) {
    const ch = channels[c];
    if (!ch || !ch.length) continue;
    const st = acc.channels[c];
    let chSum = 0;
    for (let i = 0; i < ch.length; i++) {
      const x = Number(ch[i]) || 0;
      const s1 = runBiquad(coeffs.shelf.b, coeffs.shelf.a, st.shelf, x);
      const y = runBiquad(coeffs.hp.b, coeffs.hp.a, st.hp, s1);
      chSum += y * y;
    }
    acc.channelSums[c] = (acc.channelSums[c] || 0) + chSum;
    acc.channelCounts[c] = (acc.channelCounts[c] || 0) + ch.length;
    frameSum += chSum;
  }
  acc.sumSquares += frameSum;
  acc.sampleCount += len * channels.length;
  acc.frames++;
  return acc;
}

/**
 * 完成估算，返回近似积分响度（LUFS）。样本不足或静音返回 null。
 */
export function finishLoudness(acc) {
  if (!acc || !acc.sampleCount) return null;
  if (!Array.isArray(acc.channelSums) || !acc.channelSums.length) return null;
  let channelPowerSum = 0;
  for (let c = 0; c < acc.channelSums.length; c++) {
    const cnt = acc.channelCounts && acc.channelCounts[c];
    if (cnt > 0) channelPowerSum += acc.channelSums[c] / cnt;
  }
  if (!(channelPowerSum > 0)) return null;
  const lufs = -0.691 + 10 * Math.log10(channelPowerSum);
  return Number.isFinite(lufs) ? Math.round(lufs * 100) / 100 : null;
}

/** 一次性从 PCM 计算近似积分响度 */
export function measureLoudness(channels, sampleRate = 48000) {
  const acc = createLoudnessAccumulator(sampleRate);
  accumulateLoudness(acc, channels);
  return finishLoudness(acc);
}

/** 平滑 Ramp 时间限制在 250~400ms */
export function normalizeRampMs(ms) {
  return clampNumber(ms, LOUDNESS_MIN_RAMP_MS, LOUDNESS_MAX_RAMP_MS, LOUDNESS_RAMP_MS);
}

/** LRU 键：曲目 uid + 音质档位 */
export function loudnessCacheKey(uid, tier) {
  return `${String(uid || '').slice(0, 180)}|${String(tier || 'default').slice(0, 40)}`;
}

export function formatGainDb(db) {
  const n = clampNumber(db, -60, 60, 0);
  const rounded = Math.round(n * 10) / 10;
  return `${rounded > 0 ? '+' : ''}${rounded.toFixed(1)} dB`;
}

export default {
  LOUDNESS_TARGET_LUFS,
  LOUDNESS_MAX_BOOST_DB,
  LOUDNESS_MIN_CUT_DB,
  LOUDNESS_RAMP_MS,
  clampLoudnessDb,
  gainDbFromLoudness,
  gainDbFromReplayGain,
  resolveTrackGainDb,
  kWeightingCoeffs,
  createLoudnessAccumulator,
  accumulateLoudness,
  finishLoudness,
  measureLoudness,
  normalizeRampMs,
  loudnessCacheKey,
  formatGainDb,
};
