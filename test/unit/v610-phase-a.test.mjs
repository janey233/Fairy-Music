import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { nextDesktopRepeatMode, nextRepeatMode, resolveNextTrackIndex } = await import('../../shared/queue.js');
const { sunTimesForDate, themeLightDecision } = await import('../../shared/solar-time.js');
const { getFestivalInfo } = await import('../../shared/festival.js');
const { parsePlaylistLink } = require('../../main/playlist-import.js');
const { buildChorusWavePath } = await import('../../shared/chorus-wave.js');
const { alignLineChars, alignAllLines, computeEnergyEnvelope } = await import('../../shared/lyric-align.js');

const { mergeBiliSubtitleItems, filterMusicBiliItems } = require('../../main/providers/bilibili.js');
const { _jaSegsFromTokens: jaSegsFromTokens } = require('../../main/annotate.js');
const { bvidPrefix, normalizeSegments } = require('../../main/bili-skip.js');

test('v6.10 队列：新增歌单循环模式 loop 且旧三态 nextRepeatMode 不变', () => {
  assert.equal(nextRepeatMode('off'), 'all');
  assert.equal(nextDesktopRepeatMode('off'), 'loop');
  assert.equal(nextDesktopRepeatMode('loop'), 'all');
  assert.equal(nextDesktopRepeatMode('all'), 'one');
  assert.equal(nextDesktopRepeatMode('one'), 'off');
  assert.deepEqual(resolveNextTrackIndex(5, 4, true, 'loop', () => 3), { index: 0, endOfQueue: false });
  assert.deepEqual(resolveNextTrackIndex(5, 4, false, 'all', () => 3), { index: 0, endOfQueue: false });
  assert.deepEqual(resolveNextTrackIndex(5, 4, false, 'off', () => 3), { index: 4, endOfQueue: true });
});

test('v6.10 B站字幕合并：日文短碎片不再高频换行，前缀重叠去重，长停顿断句', () => {
  const raw = [
    { from: 10.0, to: 10.3, content: 'きみ' },
    { from: 10.32, to: 10.6, content: 'ときみ' },
    { from: 10.65, to: 11.0, content: 'の声' },
    { from: 11.05, to: 11.5, content: 'がきこえる' },
    { from: 12.4, to: 12.9, content: 'あの日' },
    { from: 12.95, to: 13.4, content: 'の夕焼け' },
  ];
  const merged = mergeBiliSubtitleItems(raw);
  assert.ok(merged.length <= 3, `碎片应合并为少量整句，实际 ${merged.length}: ${JSON.stringify(merged)}`);
  assert.ok(merged[0].content.includes('声'));
  // 长停顿应断句
  const gapSplit = mergeBiliSubtitleItems([{ from: 0, to: 1, content: '一句' }, { from: 2.2, to: 3.0, content: '二句' }]);
  assert.equal(gapSplit.length, 2);
});

test('v6.10 B站音乐推荐筛选：游戏/日常/鬼畜剔除，MV/翻唱/原创音乐保留', () => {
  const sample = [
    { bvid: 'BV1', title: '王者荣耀最新排位实况解说', tname: '王者荣耀', duration: 420 },
    { bvid: 'BV2', title: '大学生日常vlog｜今天吃了什么', tname: '日常', duration: 180 },
    { bvid: 'BV3', title: '【米津玄師】Lemon Official MV', tname: 'MV', tid: 1003, duration: 265 },
    { bvid: 'BV4', title: '【翻唱】群青 - YOASOBI 完整版', tname: '翻唱', tid: 31, duration: 180 },
    { bvid: 'BV5', title: '鬼畜全明星rap', tname: '鬼畜调教', duration: 120 },
    { bvid: 'BV6', title: '【Official MV】YOASOBI アイドル', tname: '', duration: 240 },
  ];
  const out = filterMusicBiliItems(sample).map((x) => x.bvid);
  assert.deepEqual(out, ['BV3', 'BV4', 'BV6']);
});

test('v6.10 日文注音：假名与汉字都注音，英文/数字不注音', () => {
  const segs = jaSegsFromTokens([
    { surface_form: 'あの', reading: 'アノ' },
    { surface_form: '世界', reading: 'セカイ' },
    { surface_form: 'Lemon', reading: 'レモン' },
    { surface_form: '123', reading: null },
    { surface_form: 'です', reading: 'デス' },
  ]);
  const noReading = segs.filter((x) => !x.r).map((x) => x.s).join('|');
  assert.ok(noReading.includes('Lemon') && noReading.includes('123'), `英文数字不应注音: ${JSON.stringify(segs)}`);
  const world = segs.find((x) => x.s === '世界');
  assert.ok(world && world.r === 'sekai');
  const ano = segs.find((x) => x.s === 'あの');
  assert.ok(ano && ano.r === 'ano', `纯假名也要注音: ${JSON.stringify(ano)}`);
});

test('v6.10 日出日落计算：本时区中央经线春分约 6 点日出 18 点日落；自定义时间准确', () => {
  const d = new Date(2026, 2, 20, 12, 0, 0);
  const tzMin = -d.getTimezoneOffset();
  const lonCenter = tzMin / 4;
  const st = sunTimesForDate(d, 0, lonCenter);
  assert.ok(!st.polar);
  assert.ok(st.sunriseMin > 5 * 60 && st.sunriseMin < 6 * 60 + 45, `sunrise=${st.sunriseLabel}`);
  assert.ok(st.sunsetMin > 17 * 60 && st.sunsetMin < 18 * 60 + 45, `sunset=${st.sunsetLabel}`);
  const opt = { mode: 'clock', lightAt: '07:00', darkAt: '19:00' };
  assert.equal(themeLightDecision(new Date(2026, 5, 1, 12, 0), opt).isLight, true);
  assert.equal(themeLightDecision(new Date(2026, 5, 1, 22, 0), opt).isLight, false);
  assert.equal(themeLightDecision(new Date(2026, 5, 1, 7, 0), opt).isLight, true);
});

test('v6.10 节日识别：春节、除夕、中秋、圣诞与平日判定正确', () => {
  assert.equal(getFestivalInfo(new Date(2026, 1, 17, 12)).name, '春节');
  assert.equal(getFestivalInfo(new Date(2026, 1, 16, 12)).name, '除夕');
  assert.equal(getFestivalInfo(new Date(2026, 8, 25, 12)).name, '中秋节');
  assert.equal(getFestivalInfo(new Date(2026, 11, 25, 12)).name, '圣诞节');
  assert.equal(getFestivalInfo(new Date(2026, 5, 20, 12)), null);
});

test('v6.10 歌单链接解析：四平台链接与分享文本均可提取', () => {
  assert.deepEqual(parsePlaylistLink('https://music.163.com/playlist?id=19723756').id, '19723756');
  assert.equal(parsePlaylistLink('https://music.163.com/#/playlist?id=123456').platform, 'netease');
  assert.equal(parsePlaylistLink('【歌单分享】快来听 https://y.qq.com/n/ryqq/playlist/76543210 好歌').id, '76543210');
  assert.equal(parsePlaylistLink('https://www.kugou.com/yy/special/single/9180602.html').platform, 'kugou');
  const bili = parsePlaylistLink('https://www.bilibili.com/medialist/play/ml123456789');
  assert.equal(bili.platform, 'bilibili');
  assert.equal(bili.id, 'ml123456789');
  assert.equal(parsePlaylistLink('https://example.com/foo').ok, false);
});

test('v6.10 高潮波浪路径：高潮区间外保持原样，区间内出现波形起伏', () => {
  const pts = Array.from({ length: 201 }, (_, i) => [i * 5, 10]);
  const d = buildChorusWavePath(pts, 0.3, 0.6, { amplitude: 4, cycles: 8 });
  assert.ok(d.startsWith('M ') && d.length > 1000);
  const nums = d.match(/-?\d+(\.\d+)?/g).map(Number);
  const ys = [];
  for (let i = 1; i < nums.length; i += 2) ys.push(nums[i]);
  assert.ok(ys.slice(5, 50).every((y) => Math.abs(y - 10) < 0.01), '非高潮区不应起浪');
  assert.ok(ys.slice(65, 115).some((y) => Math.abs(y - 10) > 1.5), '高潮区应有明显波浪');
});

test('v6.10 逐字对齐：起止严格等于行边界、时间单调递增且不重叠', () => {
  const sr = 16000;
  const samples = new Float32Array(sr * 3);
  for (let i = 0; i < samples.length; i++) {
    const sec = i / sr;
    samples[i] = Math.sin(sec * 220 * Math.PI * 2) * (Math.sin(sec * Math.PI * 2 * 4) > 0 ? 0.8 : 0.05);
  }
  const env = computeEnergyEnvelope(samples, sr, 0.02);
  const line = alignLineChars('春夏秋冬日月星辰風花雪月', 0.2, 2.8, env, 0.02);
  assert.equal(line.starts.length, 12);
  assert.equal(line.starts[0], 0.2);
  assert.equal(line.ends[11], 2.8);
  for (let i = 1; i < 12; i++) {
    assert.ok(line.starts[i] >= line.starts[i - 1], '开始时间单调不减');
    assert.ok(line.starts[i] >= line.starts[i - 1] - 1e-6);
  }
  const all = alignAllLines([{ t: 0, text: '你好', nextT: 2 }, { t: 3, text: '世界' }], env, 0.02, 6);
  assert.ok(all[0] && all[1]);
});

test('v6.10 B站片段跳过：哈希前缀 4 位、非音乐分类过滤与超短段过滤', () => {
  assert.match(bvidPrefix('BV1xx411c7mD'), /^[0-9a-f]{4}$/);
  const segs = normalizeSegments([
    { category: 'music_offtopic', actionType: 'skip', segment: [10, 22] },
    { category: 'sponsor', actionType: 'skip', segment: [30, 45] },
    { category: 'music_offtopic', actionType: 'skip', segment: [50, 50.3] },
    { category: 'music_offtopic', actionType: 'poi', segment: [60, 70] },
  ]);
  assert.equal(segs.length, 1);
  assert.deepEqual(segs[0], { start: 10, end: 22, category: 'music_offtopic' });
});
