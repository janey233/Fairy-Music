import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LOUDNESS_TARGET_LUFS,
  LOUDNESS_MAX_BOOST_DB,
  LOUDNESS_MIN_CUT_DB,
  LOUDNESS_RAMP_MS,
  clampLoudnessDb,
  gainDbFromLoudness,
  gainDbFromReplayGain,
  resolveTrackGainDb,
  createLoudnessAccumulator,
  accumulateLoudness,
  finishLoudness,
  measureLoudness,
  normalizeRampMs,
  loudnessCacheKey,
  formatGainDb,
} from '../../shared/loudness.js';

function sine(freq, amp, seconds = 2, sampleRate = 48000) {
  const n = Math.floor(seconds * sampleRate);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = amp * Math.sin((2 * Math.PI * freq * i) / sampleRate);
  return out;
}

test('loudness：增益目标与上下限', () => {
  assert.equal(LOUDNESS_TARGET_LUFS, -14);
  assert.equal(LOUDNESS_MAX_BOOST_DB, 6);
  assert.equal(LOUDNESS_MIN_CUT_DB, -18);
  assert.equal(gainDbFromLoudness(-14), 0);
  assert.equal(gainDbFromLoudness(-20), 6);
  assert.equal(gainDbFromLoudness(-10), -4);
  assert.equal(gainDbFromLoudness(-40), 6, '安静曲目正增益封顶 +6dB');
  assert.equal(gainDbFromLoudness(-2), -12);
  assert.equal(gainDbFromLoudness(10), -18, '极响曲目衰减下限 -18dB');
  assert.equal(gainDbFromLoudness(null), 0, '缺失 / 无效响度不抬升');
  assert.equal(gainDbFromLoudness(-100), 0, '静音 / 无效不抬升');
  assert.equal(gainDbFromLoudness(NaN), 0);
  assert.equal(clampLoudnessDb(99, { maxBoostDb: 3 }), 3);
});

test('loudness：ReplayGain 标签按 -18 LUFS 参考换算到 -14 LUFS', () => {
  assert.equal(gainDbFromReplayGain(0), 4);
  assert.equal(gainDbFromReplayGain(-6), -2);
  assert.equal(gainDbFromReplayGain(4), 6, '换算后正增益封顶 +6dB');
  assert.equal(gainDbFromReplayGain(-30), -18);
  assert.equal(gainDbFromReplayGain(null), 0);
});

test('loudness：resolveTrackGainDb 优先 ReplayGain，其次实测 LUFS', () => {
  assert.equal(resolveTrackGainDb({ replayGainDb: -5, loudnessLufs: -20 }), -1); // -5+4=-1
  assert.equal(resolveTrackGainDb({ loudnessLufs: -18 }), 4);
  assert.equal(resolveTrackGainDb({ loudnessLufs: -18, gainDb: 2 }), 4);
  assert.equal(resolveTrackGainDb({ gainDb: 2 }), 2);
  assert.equal(resolveTrackGainDb({}), 0);
  assert.equal(resolveTrackGainDb(null), 0);
});

test('loudness：静音 / 空样本返回 null，正弦波可估算出有限 LUFS', () => {
  const acc = createLoudnessAccumulator(48000);
  accumulateLoudness(acc, new Float32Array(48000));
  assert.equal(finishLoudness(acc), null);
  assert.equal(measureLoudness([], 48000), null);

  const tone = sine(1000, 0.1, 2);
  const mono = measureLoudness(tone, 48000);
  assert.ok(Number.isFinite(mono) && mono < -12 && mono > -26, `mono=${mono}`);

  const acc2 = createLoudnessAccumulator(48000);
  accumulateLoudness(acc2, tone);
  const first = finishLoudness(acc2);
  // 同一信号双声道功率相加应约 +3dB
  const stereo = measureLoudness([tone, tone], 48000);
  assert.ok(Math.abs((stereo - first) - 3.01) < 0.05, `stereo=${stereo}, mono=${first}`);
});

test('loudness：分块累积与一次性测量一致', () => {
  const sr = 48000;
  const tone = sine(440, 0.2, 1, sr);
  const whole = measureLoudness(tone, sr);
  const acc = createLoudnessAccumulator(sr);
  for (let off = 0; off < tone.length; off += 4096) {
    accumulateLoudness(acc, tone.subarray(off, Math.min(tone.length, off + 4096)));
  }
  const chunked = finishLoudness(acc);
  assert.ok(Math.abs(whole - chunked) < 1.2, `whole=${whole}, chunked=${chunked}`);
});

test('loudness：Ramp 时长限制在 250~400ms，缓存键包含 uid 与音质档位', () => {
  assert.equal(LOUDNESS_RAMP_MS, 320);
  assert.equal(normalizeRampMs(10), 250);
  assert.equal(normalizeRampMs(999), 400);
  assert.equal(normalizeRampMs(320), 320);
  assert.equal(loudnessCacheKey('netease:1', 'lossless'), 'netease:1|lossless');
  assert.equal(loudnessCacheKey('netease:1', ''), 'netease:1|default');
  assert.equal(formatGainDb(3.2), '+3.2 dB');
  assert.equal(formatGainDb(-2.46), '-2.5 dB');
});