import test from 'node:test';
import assert from 'node:assert/strict';
import { scoreTrackMatch, pickBestMatch, splitTitleSuffixes } from '../../shared/track-match.js';

const studio = {
  title: '晴天',
  artist: '周杰伦',
  album: '叶惠美',
  duration: 269,
};

test('track-match：原唱完全一致得满分档', () => {
  const r = scoreTrackMatch({ ...studio }, studio);
  assert.ok(r.score >= 98, `score=${r.score}`);
  assert.ok(r.reason.includes('标题 完全一致'));
  assert.ok(r.reason.includes('完全命中'));
});

test('track-match：原唱 vs 同名翻唱（带 Cover 标记且歌手不同）大幅低分', () => {
  const cover = { title: '晴天 (Cover)', artist: '隔壁女声', album: '', duration: 270 };
  const r = scoreTrackMatch(cover, studio);
  assert.ok(r.score < 45, `score=${r.score}, reason=${r.reason}`);
  assert.match(r.reason, /版本 extra:/);
  const picked = pickBestMatch([cover, { ...studio }], studio);
  assert.equal(picked.index, 1);
  assert.ok(picked.score >= 98);
});

test('track-match：录音室版 vs DJ 版 / 变速版（后缀连字符和括号均可识别）', () => {
  for (const title of ['晴天 - DJ版', '晴天（DJ版）', '晴天 [变速版]', '晴天 - 变速版', '晴天(伴奏)']) {
    const cand = { title, artist: '周杰伦', album: '叶惠美', duration: 269 };
    const r = scoreTrackMatch(cand, studio);
    assert.ok(r.score <= 58, `${title}: score=${r.score}, reason=${r.reason}`);
    assert.ok(r.breakdown.version.startsWith('extra:'), `${title}: ${r.breakdown.version}`);
  }
});

test('track-match：前奏长现场版时长偏差十几秒，明显低于录音室版', () => {
  const live = { title: '晴天 (Live)', artist: '周杰伦', album: '', duration: 296 };
  const rl = scoreTrackMatch(live, studio);
  const rs = scoreTrackMatch({ ...studio }, studio);
  assert.ok(rl.score < rs.score - 25, `live=${rl.score} studio=${rs.score}`);
  assert.ok(rl.score < 60, `live=${rl.score}`);
  assert.match(rl.breakdown.duration, /off>12/);
});

test('track-match：目标本身是 Live 时，同 Live 版本比录音室版更匹配', () => {
  const target = { title: '晴天 (Live)', artist: '周杰伦', duration: 296 };
  const live = { title: '晴天 [Live]', artist: '周杰伦', duration: 295 };
  const studioCand = { ...studio };
  const sLive = scoreTrackMatch(live, target);
  const sStudio = scoreTrackMatch(studioCand, target);
  assert.ok(sLive.score > sStudio.score, `live=${sLive.score} studio=${sStudio.score}`);
  assert.ok(sLive.score >= 90, `live=${sLive.score}`);
  assert.equal(sLive.breakdown.version, 'same:live');
});

test('track-match：多歌手乱序 / 分隔符混用仍完全命中', () => {
  const target = { title: '光年之外', artist: '邓紫棋 / G.E.M.', duration: 235 };
  for (const artist of ['G.E.M.、邓紫棋', 'g.e.m.，邓紫棋', '邓紫棋 feat. G.E.M.']) {
    const r = scoreTrackMatch({ title: '光年之外', artist, duration: 236 }, target);
    assert.equal(r.breakdown.artist, 'full', `artist=${artist}: ${r.reason}`);
    assert.ok(r.score >= 90, `artist=${artist}: ${r.score}`);
  }
});

test('track-match：歌名 / 歌手名含 live 字母不误伤（不靠 includes("live")）', () => {
  const target = { title: 'Alive', artist: 'Alive Band', duration: 210 };
  const cand = { title: 'Alive', artist: 'Alive Band', duration: 211 };
  const r = scoreTrackMatch(cand, target);
  assert.equal(r.breakdown.version, 'none');
  assert.ok(r.score >= 98, `score=${r.score}`);
  // 括号内是 "Alive" 不应被误判成 Live 版本
  const bracketed = { title: 'Alive (Alive)', artist: 'Alive Band', duration: 211 };
  const rb = scoreTrackMatch(bracketed, target);
  assert.equal(rb.breakdown.version, 'none', rb.reason);
  assert.ok(rb.score >= 98, `bracketed score=${rb.score}`);
  // "Olive Tree" / "Deliver" 也绝不能被识别为 live 标签
  assert.equal(splitTitleSuffixes('Olive Tree - Deliver').tags.size, 0);
});

test('track-match：缺失时长字段不一票否决但降权', () => {
  const target = { title: '稻香', artist: '周杰伦', duration: 223 };
  const withDur = scoreTrackMatch({ title: '稻香', artist: '周杰伦', duration: 223 }, target);
  const noCandDur = scoreTrackMatch({ title: '稻香', artist: '周杰伦' }, target);
  const noBothDur = scoreTrackMatch({ title: '稻香', artist: '周杰伦' }, { title: '稻香', artist: '周杰伦' });
  assert.equal(noCandDur.breakdown.duration, 'missing:one');
  assert.ok(noCandDur.score >= 80 && noCandDur.score < withDur.score, `noCandDur=${noCandDur.score} with=${withDur.score}`);
  assert.equal(noBothDur.breakdown.duration, 'missing:both');
  assert.ok(noBothDur.score >= 80);
});

test('track-match：括号全半角混合与尾部连字符版本修饰均可识别', () => {
  const target = { title: '夜曲（Live）', artist: '周杰伦', duration: 240 };
  const half = { title: '夜曲[Live]', artist: '周杰伦', duration: 239 };
  const hyphen = { title: '夜曲 - Live版', artist: '周杰伦', duration: 239 };
  for (const c of [half, hyphen]) {
    const r = scoreTrackMatch(c, target);
    assert.equal(r.breakdown.version, 'same:live', `${c.title}: ${r.reason}`);
    assert.ok(r.score >= 88, `${c.title}: ${r.score}`);
  }
});

test('track-match：歌名核心不一致直接进入低分区，不会被歌手与时长带高', () => {
  const other = { title: '稻香', artist: '周杰伦', album: '魔杰座', duration: 269 };
  const r = scoreTrackMatch(other, studio);
  assert.ok(r.score <= 28, `score=${r.score}, reason=${r.reason}`);
});

test('track-match：专辑名一致只加分不否决', () => {
  const target = { title: '七里香', artist: '周杰伦 / 方文山', album: '七里香', duration: 299 };
  const a = scoreTrackMatch({ title: '七里香', artist: '周杰伦', album: '七里香', duration: 299 }, target);
  const b = scoreTrackMatch({ title: '七里香', artist: '周杰伦', album: '其他专辑', duration: 299 }, target);
  assert.ok(a.score > b.score, `a=${a.score} b=${b.score}`);
  assert.ok(b.score >= 80);
  assert.equal(a.breakdown.album, 'match');
  assert.equal(b.breakdown.album, 'none');
});

test('track-match：pickBestMatch 过滤低分并支持 exclude / minScore', () => {
  const cands = [
    { id: 'dj', title: '晴天 (DJ版)', artist: '周杰伦', duration: 269 },
    { id: 'cover', title: '晴天', artist: '翻唱歌手', duration: 269 },
    { id: 'orig', title: '晴天', artist: '周杰伦', duration: 269 },
  ];
  const best = pickBestMatch(cands, studio);
  assert.equal(best.candidate.id, 'orig');
  assert.ok(best.score >= 98);
  const excluded = pickBestMatch(cands, studio, { exclude: (c) => c.id === 'orig' });
  assert.equal(excluded, null, '排除原唱后，DJ/翻唱均不应达到默认 70 分');
  assert.equal(pickBestMatch([], studio), null);
  assert.equal(pickBestMatch(cands, studio, { minScore: 101 }), null);
});