import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import * as Lyrics from '../../shared/lyrics.js';
import * as Queue from '../../shared/queue.js';
import * as Search from '../../shared/search.js';
import * as Library from '../../shared/library.js';
import * as Utils from '../../shared/utils.js';
import * as Model from '../../shared/data-model.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function makeRng(seed = 123456789) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

test('lyrics：parseLyricText 与现有 renderer/js/lyrics.js window.Lyrics.parse 完全一致（50+ 语料差分）', () => {
  // 直接在 vm 沙箱里运行仓库现有 lyrics.js，获取原版 window.Lyrics.parse 做基准对照
  const code = fs.readFileSync(path.join(ROOT, 'renderer/js/lyrics.js'), 'utf8');
  const sandbox = { window: {}, console };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  const baselineParse = sandbox.window.Lyrics.parse;
  assert.equal(typeof baselineParse, 'function');

  const corpus = [
    ['', ''],
    ['[ti:晴天]\n[ar:周杰伦]\n[00:01.00]故事的小黄花\n[00:05.50]从出生那年就飘着', '[00:01.02]Story begins\n[00:05.48]From birth'],
    ['[00:10.5]分秒两位小数\n[01:02]整分秒\n[00:00.123]毫秒三位', '[00:10.40]翻译1\n[01:02.10]翻译2'],
    ['[00:10.00][00:20.00]多时间标签\n[00:03.00]普通行', '[00:20.03]二十秒翻译'],
    ['[00:10.00]相同歌词文本\n[00:12.00]相同歌词文本', '[00:10.00]相同歌词文本'],
    ['\n\n[00:00.001]  前后空格  \n  [00:00.20]B\n[100:59.999]边界分钟\n[0:0.1]零位秒', ''],
    ['[00:00.00]a\n[00:00.02]b\n[00:00.20]c', '[00:00.05]t0.05\n[00:00.18]t0.18'],
    ['[00:01:23]冒号毫秒分隔符测试\n[00:02:45]第二行', ''],
    ['纯文本没有时间标签\n[ti:metadata only]\n[00:01]有标签', '[00:01.3]translate'],
  ];
  // 再追加随机 LRC 语料直到 60 组
  const rng = makeRng(777);
  for (let i = corpus.length; i < 60; i++) {
    const genLrc = (withTrans) => {
      const arr = [];
      for (let k = 0; k < 15; k++) {
        const sec = Math.floor(rng() * 120);
        const frac = Math.floor(rng() * 1000);
        const tags = rng() < 0.2 ? `[00:${String(sec).padStart(2, '0')}.${frac}]` : '';
        const mainTag = `[${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}.${String(frac).slice(0, 2)}]`;
        const txt = withTrans ? `翻译${k}` : (rng() < 0.1 ? '' : `歌词${k}`);
        arr.push(`${tags}${mainTag}${txt}`);
      }
      return arr.join(rng() < 0.5 ? '\r\n' : '\n');
    };
    corpus.push([genLrc(false), genLrc(true)]);
  }
  for (const [lrc, tlyric] of corpus) {
    const expected = JSON.parse(JSON.stringify(baselineParse(lrc, tlyric)));
    const actual = JSON.parse(JSON.stringify(Lyrics.parseLyricText(lrc, tlyric)));
    assert.deepEqual(actual, expected);
  }
  assert.deepEqual(Lyrics.parseLrcTimestampLines(null), []);
});

test('lyrics：computeLyricLineDur / computeLyricProgressValue 与原桌面公式逐点一致', () => {
  const refDur = (lines, i, duration) => {
    if (!lines.length || i < 0 || !lines[i]) return 0;
    const start = lines[i].t;
    let dur = lines[i + 1] ? lines[i + 1].t - start : 0;
    if (!(dur > 0.05)) dur = duration > start ? Math.min(Math.max(duration - start, 1.5), 10) : 4;
    else if (duration > 0 && dur > 14) dur = 14;
    return dur;
  };
  const lines = [
    { t: 1.5, text: 'A' },
    { t: 1.52, text: 'B' }, // 间隔 < 0.05 -> 间奏逻辑
    { t: 30.0, text: 'C' }, // 间隔 > 14 -> 封顶 14
    { t: 35.0, text: 'D' }, // 最后一行
  ];
  for (const duration of [0, 5, 40, 200]) {
    for (let i = -1; i <= 4; i++) {
      const d = Lyrics.computeLyricLineDur(lines, i, duration);
      assert.equal(d, refDur(lines, i, duration));
      for (const pos of [0, 1.5, 2.0, 15.0, 100.0]) {
        const expected = lines.length && i >= 0 && lines[i] ? Math.max(0, Math.min(1, (pos - lines[i].t) / d)) : 0;
        assert.equal(Lyrics.computeLyricProgressValue(lines, i, duration, pos), expected);
      }
    }
  }
  assert.equal(Lyrics.resolveLyricViewMode('three'), 'three');
  assert.equal(Lyrics.resolveLyricViewMode('weird'), 'one');
  assert.equal(Lyrics.resolveDesktopLyricLines('one'), 'one');
  assert.equal(Lyrics.resolveDesktopLyricLines('three'), 'three');
  assert.equal(Lyrics.clampLyricScaleValue('abc', 0.8, 2.0, 1.0), 1.0);
  assert.equal(Lyrics.clampLyricScaleValue(1.234, 0.8, 2.0, 1.0), 1.23);
  assert.equal(Lyrics.clampLyricScaleValue(5, 0.8, 2.0, 1.0), 2.0);
});

test('lyrics：安卓 parseLrcTimeMap 与 parseMobileLyricPayload（毫秒、10ms 量化与 ±容差）', () => {
  const map = Lyrics.parseLrcTimeMap('[00:01.05]第一句\n[00:02.5]两位小数\n[00:03]无小数');
  assert.equal(map.get(1050), '第一句');
  assert.equal(map.get(2500), '两位小数');
  assert.equal(map.get(3000), '无小数');

  const out = Lyrics.parseMobileLyricPayload({
    lrc: { lyric: '[00:01.00]A\n[00:02.00]B\n[00:05.00]C' },
    tlyric: { lyric: '[00:01.06]A译\n[00:02.45]B译' },
  });
  assert.deepEqual(out, [
    { t: 1000, text: 'A', tr: 'A译' }, // dt=+60 在 [-30,30,-60,60,-100,100] 容差内命中 1060ms 翻译
    { t: 2000, text: 'B', tr: '' }, // 2450 - 2000 = 450ms 超出所有容差
    { t: 5000, text: 'C', tr: '' },
  ]);
  // 重新核对 ±60ms 确实命中：dt 列表是 [-30, 30, -60, 60, -100, 100]，t+60=1060 -> trans.get(1060)
  const out2 = Lyrics.parseMobileLyricPayload({
    lrc: { lyric: '[00:01.00]A\n[00:02.00]B' },
    tlyric: { lyric: '[00:01.06]A译\n[00:02.00]B译' },
  });
  assert.equal(out2[0].tr, 'A译', 'dt=+60 容差应命中 1060ms 翻译');
  assert.equal(out2[1].tr, 'B译');
  assert.deepEqual(Lyrics.parseMobileLyricPayload(null), []);
  assert.deepEqual(Lyrics.parseMobileLyricPayload({ lrc: { lyric: '' } }), []);
});

test('queue：insertNextInQueue 与桌面原 quoteNextInQueue splice 逻辑 1000 组随机差分一致', () => {
  const rng = makeRng(42);
  for (let iter = 0; iter < 1000; iter++) {
    const n = Math.floor(rng() * 35);
    const original = Array.from({ length: n }, (_, i) => ({ uid: 'u' + i }));
    const pool = Array.from({ length: 45 }, (_, i) => ({ uid: 'u' + i, marker: 'm' + i }));
    const song = pool[Math.floor(rng() * pool.length)];
    let queueIndex = n ? Math.floor(rng() * n) : -1;

    // 基准：原 quoteNextInQueue 的 splice 代码段
    if (n) {
      const q2 = original.map((s) => ({ ...s }));
      let idx2 = queueIndex;
      const ex2 = q2.findIndex((s) => s.uid === song.uid);
      if (ex2 >= 0) {
        const [item] = q2.splice(ex2, 1);
        if (ex2 <= idx2) idx2--;
        q2.splice(idx2 + 1, 0, item);
      } else {
        q2.splice(idx2 + 1, 0, song);
      }
      const actualQ = original.map((s) => ({ ...s }));
      const actualIdx = Queue.insertNextInQueue(actualQ, queueIndex, song);
      assert.deepEqual(actualQ.map((x) => x.uid), q2.map((x) => x.uid));
      assert.equal(actualIdx, idx2);
      if (ex2 >= 0) {
        assert.deepEqual(actualQ.find((x) => x.uid === song.uid), q2.find((x) => x.uid === song.uid));
      }
    } else {
      // 空队列 quoteNextInQueue 不会进 splice 段（wrapper 只处理非空队列）
      const actualQ = [];
      const nextIdx = Queue.insertNextInQueue(actualQ, queueIndex, song);
      assert.deepEqual(actualQ, [song]);
      assert.equal(nextIdx, queueIndex);
    }
  }
});

test('queue：next / prev 索引规划与 repeat 循环、随机差分一致且懒调用 randomIndex', () => {
  // repeat 循环
  assert.equal(Queue.nextRepeatMode('off'), 'all');
  assert.equal(Queue.nextRepeatMode('all'), 'one');
  assert.equal(Queue.nextRepeatMode('one'), 'off');
  assert.equal(Queue.nextRepeatMode('unknown'), 'off');

  // next 索引（含不触发随机时不调用 rng）
  let rngCalls = 0;
  const fakeRng = () => { rngCalls++; return 0.25; };
  const r1 = Queue.resolveNextTrackIndex(10, 8, false, 'all', fakeRng);
  assert.deepEqual(r1, { index: 9, endOfQueue: false });
  assert.equal(rngCalls, 0, '非随机模式不得调用随机函数');

  const r2 = Queue.resolveNextTrackIndex(10, 9, false, 'off', fakeRng);
  assert.equal(r2.endOfQueue, true);
  assert.equal(r2.index, 9);

  const r3 = Queue.resolveNextTrackIndex(10, 9, false, 'all', fakeRng);
  assert.deepEqual(r3, { index: 0, endOfQueue: false });

  // shuffle 且长度 1 不随机
  Queue.resolveNextTrackIndex(1, 0, true, 'all', fakeRng);
  assert.equal(rngCalls, 0);

  // randomOtherIndex 保证避开当前索引（注入固定序列）
  let seq = [0.1, 0.1, 0.1, 0.55];
  let si = 0;
  const idxAvoid = Queue.randomOtherIndex(1, 10, () => seq[Math.min(si++, seq.length - 1)]);
  assert.equal(idxAvoid, 5, '第 4 次抽到非 cur 索引后应停止');

  // prev 随机回溯历史（跳过当前 uid，找到队列里最近的上一首；找不到再随机）
  const queue = [{ uid: '1' }, { uid: '2' }, { uid: '3' }];
  const p1 = Queue.resolvePrevTrackIndex(queue, 1, true, 'off', ['3', '1', '2'], { uid: '2' }, () => 0);
  assert.equal(p1, 0, '历史里应优先回溯到 uid=1（索引 0）而非重复当前 uid=2');

  // prev 非随机跨首尾 repeat
  assert.equal(Queue.resolvePrevTrackIndex(queue, 0, false, 'all', [], null, () => 0), 2);
  assert.equal(Queue.resolvePrevTrackIndex(queue, 0, false, 'off', [], null, () => 0), 0);

  // 随机 1000 组对照原 prev 内联算法
  const rng = makeRng(999);
  for (let k = 0; k < 1000; k++) {
    const len = 2 + Math.floor(rng() * 20);
    const q = Array.from({ length: len }, (_, i) => ({ uid: String(i) }));
    const qi = Math.floor(rng() * len);
    const sh = rng() < 0.5;
    const rep = rng() < 0.5 ? 'all' : 'off';
    const hist = Array.from({ length: 10 }, () => String(Math.floor(rng() * len)));
    const cur = { uid: String(qi) };
    // ref
    let refIdx = qi - 1;
    if (sh && q.length > 1) {
      let picked = -1;
      for (let i = hist.length - 1; i >= 0; i--) {
        const uid = hist[i];
        if (cur && uid === String(cur.uid)) continue;
        picked = q.findIndex((s) => s && String(s.uid) === uid);
        if (picked >= 0) break;
      }
      refIdx = picked >= 0 ? picked : -2; // 标记走 randomOtherIndex 分支
      if (refIdx === -2) refIdx = 'RANDOM';
    }
    if (typeof refIdx === 'number' && refIdx < 0) refIdx = rep === 'all' ? q.length - 1 : 0;

    let randVal = 0;
    const actual = Queue.resolvePrevTrackIndex(q, qi, sh, rep, hist, cur, () => { randVal = 0; return randVal; });
    if (refIdx === 'RANDOM') assert.equal(actual, randVal);
    else assert.equal(actual, refIdx);
  }
});

test('queue：安卓 queueAddTrack / queueRemoveUid 计划与原地执行 1000 组差分等价', () => {
  const rng = makeRng(31415);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  for (let iter = 0; iter < 1000; iter++) {
    const n = 1 + Math.floor(rng() * 20);
    const base = Array.from({ length: n }, (_, i) => ({ uid: 'id' + i, title: 't' + i }));
    const copy = { uid: 'id' + Math.floor(rng() * 24), title: 'copy', extra: 1 };
    const pi = Math.floor(rng() * n);
    const where = rng() < 0.5 ? 'next' : 'end';
    const curUid = base[pi].uid;

    // --- 基准原 queueAddTrack 内部执行模型 ---
    let refBranch = '';
    let refQ = base.map((t) => ({ ...t }));
    let refIdx = pi;
    (function ref(q, playerIndex) {
      const qRef = refQ;
      let playerIndexRef = playerIndex;
      const existing = qRef.findIndex((t) => t.uid === copy.uid);
      if (existing === playerIndexRef) { refBranch = 'isPlaying'; return; }
      if (where === 'next') {
        const nextIdx = (playerIndexRef + 1) % qRef.length;
        if (existing === nextIdx) { refBranch = 'alreadyNext'; return; }
        if (existing >= 0) qRef.splice(existing, 1);
        const curIdx = qRef.findIndex((t) => t.uid === curUid);
        playerIndexRef = curIdx >= 0 ? curIdx : 0;
        qRef.splice(playerIndexRef + 1, 0, copy);
        refIdx = playerIndexRef;
        refBranch = 'next';
        return;
      }
      if (existing >= 0) { refBranch = 'alreadyInQueue'; return; }
      qRef.push(copy);
      refBranch = 'push';
    })(refQ, pi);

    const action = Queue.classifyMobileQueueAdd(base, pi, copy.uid, where);
    assert.equal(action, refBranch);
    const actQ = base.map((t) => ({ ...t }));
    let actIdx = pi;
    if (action === 'next') actIdx = Queue.applyMobilePlayNextInPlace(actQ, pi, curUid, copy);
    else if (action === 'push') actQ.push(copy);
    assert.deepEqual(actQ, refQ);
    assert.equal(actIdx, refIdx);

    // --- queueRemoveUid 对照 ---
    const removeIdx = Math.floor(rng() * (n + 3)) - 1;
    const rk = Queue.classifyMobileQueueRemove(n, removeIdx);
    if (removeIdx < 0) assert.equal(rk, 'notFound');
    else if (n === 1) assert.equal(rk, 'clearAll');
    else {
      assert.equal(rk, 'other');
      if (removeIdx === pi) {
        const nextQueue = base.filter((t) => t.uid !== base[pi].uid);
        const refNextIdx = clamp(removeIdx, 0, nextQueue.length - 1);
        assert.equal(Queue.nextIndexAfterMobileCurrentRemove(removeIdx, nextQueue.length), refNextIdx);
      } else {
        const afterQ = base.map((t) => ({ ...t }));
        afterQ.splice(removeIdx, 1);
        const curIdx = afterQ.findIndex((t) => t.uid === curUid);
        const refNextIdx = curIdx >= 0 ? curIdx : clamp(pi, 0, afterQ.length - 1);
        assert.equal(Queue.resolveIndexAfterMobileOtherRemove(afterQ, curUid, pi), refNextIdx);
      }
    }
  }
});

test('search：去重、分页增量去重、聚合结果归一与分类提示', () => {
  const list = [
    { uid: 'a', t: 1 },
    null,
    { title: 'no-uid' },
    { uid: 'b', t: 2 },
    { uid: 'a', t: 3 },
    undefined,
    { uid: 'b', t: 4 },
    { uid: 'c', t: 5 },
  ];
  assert.deepEqual(Search.dedupeSongsByUid(list).map((s) => s.uid), ['a', 'b', 'c']);
  assert.deepEqual(Search.dedupeSongsByUid(null), []);

  const target = [];
  const seen = new Set();
  Search.pushUniqueSongsByUid(target, seen, [{ uid: 'x' }, { uid: 'y' }]);
  Search.pushUniqueSongsByUid(target, seen, [{ uid: 'y' }, { uid: 'z' }, null]);
  assert.deepEqual(target.map((x) => x.uid), ['x', 'y', 'z']);

  assert.deepEqual(Search.filterUniqueTracksByUid(list).map((s) => s.uid), ['a', 'b', 'c']);
  assert.deepEqual(Search.filterFreshSearchItems([{ uid: 'a' }, { uid: 'c' }, { uid: 'd' }], [{ uid: 'a' }]), [{ uid: 'c' }, { uid: 'd' }]);
  assert.deepEqual(Search.filterFreshSearchItems([{ uid: 'a' }], null), [{ uid: 'a' }]);

  assert.deepEqual(Search.buildAggregateSettleEntry({ ok: true, list: [1, 2] }), { ok: true, list: [1, 2] });
  assert.deepEqual(Search.buildAggregateSettleEntry({ ok: true }), { ok: true, list: [] });
  assert.deepEqual(Search.buildAggregateSettleEntry({ ok: false, error: { message: '限流' } }), { ok: false, list: [], error: '限流' });
  assert.deepEqual(Search.buildAggregateSettleEntry(null), { ok: false, list: [], error: '该平台暂时无法连接' });

  assert.equal(Search.searchResponseErrorMessage({ error: { message: 'm' } }, 'def'), 'm');
  assert.equal(Search.searchResponseErrorMessage({}, 'def'), 'def');
  assert.equal(Search.errorMessageOr(new Error('boom'), 'def'), 'boom');
  assert.equal(Search.errorMessageOr(null, 'def'), 'def');
  assert.equal(Search.searchHasMoreByCount(50, 50), true);
  assert.equal(Search.searchHasMoreByCount(49, 50), false);

  // searchType 真值表与原函数对照
  const refSupported = (pf, type) => {
    if (type === 'song' || type === 'artist') return true;
    if (type === 'album') return pf === 'netease';
    if (type === 'playlist') return pf === 'netease' || pf === 'kugou';
    return false;
  };
  const refTip = (pf, type) => {
    if (type === 'album') return '专辑搜索目前仅支持网易云';
    if (type === 'playlist' && pf === 'qq') return 'QQ 音乐暂不支持公开歌单搜索，可切换网易云或酷狗';
    return '当前平台暂不支持该分类';
  };
  for (const pf of ['netease', 'qq', 'kugou', 'bilibili', 'apple']) {
    for (const type of ['song', 'artist', 'album', 'playlist', 'video']) {
      assert.equal(Search.isMobileSearchTypeSupported(pf, type), refSupported(pf, type));
      assert.equal(Search.mobileSearchTypeUnsupportedTip(pf, type), refTip(pf, type));
    }
  }
});

test('library：本地目录匹配、过滤排序、缺失统计与历史上限纯逻辑', () => {
  assert.equal(Library.matchLocalFolder('D:\\Music\\Rock\\a.mp3', 'D:\\Music'), true);
  assert.equal(Library.matchLocalFolder('d:\\music\\rock\\a.mp3', 'D:\\Music\\'), true, '尾部分隔符与大小写归一');
  assert.equal(Library.matchLocalFolder('d:/music/rock/a.mp3', 'D:/Music/'), true, '正斜杠路径一致匹配');
  assert.equal(Library.matchLocalFolder('d:/music/rock/a.mp3', 'D:\\Music'), false, '原实现保持混用分隔符不互认的精确语义');
  assert.equal(Library.matchLocalFolder('D:\\Music2\\a.mp3', 'D:\\Music'), false, '前缀相似但不同目录不应匹配');
  assert.equal(Library.matchLocalFolder('D:\\Music', 'D:\\Music'), true);
  assert.equal(Library.matchLocalFolder('D:\\Music\\a.mp3', ''), false);
  assert.equal(Library.matchLocalFolder('D:\\Music\\a.mp3', 'all'), false);

  assert.equal(Library.localFolderBasename('D:\\Music\\Rock\\'), 'Rock');
  assert.equal(Library.localFolderBasename('/home/user/Music/'), 'Music');
  assert.equal(Library.localFolderBasename(''), '');

  const localState = {
    folder: 'D:\\Music',
    filter: '  晴天  ',
    songs: [
      { title: '晴天', artist: '周杰伦', album: '叶惠美', fileName: '晴天.mp3', filePath: 'D:\\Music\\a.mp3' },
      { title: '稻香', artist: '周杰伦', album: '魔杰座', fileName: '稻香.mp3', filePath: 'D:\\Music\\b.mp3' },
      { title: '晴天(伴奏)', artist: '他人', album: '其他', fileName: 'c.mp3', filePath: 'E:\\Other\\c.mp3' },
    ],
  };
  const filtered = Library.filterLocalSongs(localState, Library.matchLocalFolder);
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].title, '晴天');
  assert.equal(localState.songs.length, 3, '过滤不得修改原数组');
  assert.deepEqual(Library.filterLocalSongs({ songs: null }, Library.matchLocalFolder), []);

  assert.equal(Library.countMissingLocalMeta([
    { coverFile: '', hasLyric: false },
    { coverFile: 'a.jpg', hasLyric: true },
    null,
    { coverFile: 'b.jpg', hasLyric: false },
  ]), 2);

  const entries = Array.from({ length: 200 }, (_, i) => ({ song: { uid: i } }));
  assert.equal(Library.mapHistorySongsInLimit(entries, 30).length, 60, '下限至少 60');
  assert.equal(Library.mapHistorySongsInLimit(entries, 'abc').length, 120, '非法数字默认 120');
  assert.equal(Library.mapHistorySongsInLimit(entries, 150).length, 150);

  const tracks = [
    { title: 'B', artist: '甲', album: 'a1', duration: 200 },
    { title: 'A', artist: '乙', album: 'a2', duration: 100 },
    { title: 'C', artist: '甲', album: 'b2', duration: 300 },
  ];
  assert.deepEqual(Library.filterSortMobileTracks(tracks, '甲', 'artist').map((x) => x.title), ['B', 'C']);
  assert.deepEqual(Library.filterSortMobileTracks(tracks, '', 'duration').map((x) => x.title), ['C', 'B', 'A']);
  assert.deepEqual(Library.filterSortMobileTracks(tracks, 'a2', 'default').map((x) => x.title), ['A']);
});

test('utils：转义、时间、哈希、颜色与计数格式化纯函数', () => {
  assert.equal(Utils.clamp(5, 0, 10), 5);
  assert.equal(Utils.clamp(-2, 0, 10), 0);
  assert.equal(Utils.clamp(99, 0, 10), 10);

  assert.equal(Utils.escapeHtml(`<a href="x">'</a>`), '&lt;a href=&quot;x&quot;&gt;&#39;&lt;/a&gt;');
  assert.equal(Utils.escapeHtml(null), '');
  assert.equal(Utils.cssEscapeSafe('a"b\\c', null), 'a\\"b\\\\c');
  assert.equal(Utils.cssEscapeSafe('a b', { escape: (s) => 'ESC:' + s }), 'ESC:a b');

  assert.equal(Utils.formatDurationMs(0), '0:00');
  assert.equal(Utils.formatDurationMs(-500), '0:00');
  assert.equal(Utils.formatDurationMs(65000), '1:05');
  assert.equal(Utils.formatDurationMs('abc'), '0:00');

  assert.equal(Utils.hashFnv1a('a'), Utils.hashFnv1a('a'));
  assert.notEqual(Utils.hashFnv1a('a'), Utils.hashFnv1a('b'));
  assert.ok(Number.isInteger(Utils.hashFnv1a('晴天')) && Utils.hashFnv1a('晴天') >= 0);

  assert.equal(Utils.normalizeHexColor('#ABC'), '#aabbcc');
  assert.equal(Utils.normalizeHexColor(' #FF4d6D '), '#ff4d6d');
  assert.equal(Utils.normalizeHexColor('red'), '');
  assert.equal(Utils.hexToRgbCsv('#ff0000'), '255,0,0');
  assert.equal(Utils.hexToRgbCsv('bad'), '255,77,109');
  assert.equal(Utils.hexToRgbCsv('bad', '#000000'), '0,0,0');

  assert.equal(Utils.clamp01('abc'), 0.85);
  assert.equal(Utils.clamp01(-1), 0);
  assert.equal(Utils.clamp01(2), 1);
  assert.deepEqual(Utils.hexToRgbObject('#ff8000'), { r: 255, g: 128, b: 0 });
  assert.equal(Utils.formatCompactCount(999), '999');
  assert.equal(Utils.formatCompactCount(12345), '1.2万');
  assert.equal(Utils.formatCompactCount(234567), '23万');
  assert.equal(Utils.formatCompactCount(123456789), '1.2亿');
  assert.equal(Utils.formatCompactCount(2000000000), '20亿');
});

test('data-model：normalizeMobileTrack / cleanMobileTrack / splitKugouFilename 精确行为', () => {
  // 网易云原始对象 -> Track
  const netease = Model.normalizeMobileTrack({
    source: 'netease',
    id: 'netease:186016',
    name: '晴天',
    ar: [{ name: '周杰伦' }, { name: '群星' }],
    al: { name: '叶惠美', id: 18915, picUrl: 'http://p1.music.126.net/x.jpg' },
    dt: 269000,
    fee: 8,
  });
  assert.equal(netease.id, '186016', '应剥离 source: 前缀');
  assert.equal(netease.uid, 'netease:186016');
  assert.equal(netease.artist, '周杰伦 / 群星');
  assert.equal(netease.album, '叶惠美');
  assert.equal(netease.albumId, 18915);
  assert.equal(netease.cover, 'https://p1.music.126.net/x.jpg?param=300y300');
  assert.equal(netease.duration, 269000);
  assert.equal(netease.url, '', '在线歌曲不写入 url 字段');

  // QQ albumMid 封面兜底与 remote uid
  const qq = Model.normalizeMobileTrack({ source: 'qq', id: 1001, title: 'A', albumMid: '002abc', duration: 180000 });
  assert.equal(qq.cover, 'https://y.qq.com/music/photo_new/T002R300x300M000002abc.jpg');
  assert.equal(qq.duration, 180000, '传入 duration 按毫秒原样使用');
  const remote = Model.normalizeMobileTrack({ source: 'remote', id: 'abc', uid: 'remote:custom' });
  assert.equal(remote.uid, 'remote:custom');
  assert.equal(Model.normalizeMobileTrack({ source: 'netease', id: '' }), null);
  assert.equal(Model.normalizeMobileTrack(null), null);
  assert.equal(Model.normalizeMobileTrack({ id: '99', title: '默认来源' }).source, 'netease');

  // cleanMobileTrack 剔除 local data: 封面、保留字段子集
  const localClean = Model.cleanMobileTrack({
    id: '1', source: 'local', uid: 'local:1', title: 'L', artist: 'A', album: 'X',
    cover: 'data:image/jpeg;base64,AAAA', url: 'file:///D:/a.mp3', duration: 12000, downloaded: true,
    albumId: undefined, hash: 'H', ignoredKey: 'DROP',
  });
  assert.equal(localClean.cover, '');
  assert.equal(localClean.url, 'file:///D:/a.mp3');
  assert.equal(localClean.hash, 'H');
  assert.equal(localClean.ignoredKey, undefined);
  assert.equal(Object.prototype.hasOwnProperty.call(localClean, 'ignoredKey'), false);

  assert.deepEqual(Model.splitKugouFilename('周杰伦 - 晴天.mp3'), { artist: '周杰伦', title: '晴天.mp3' });
  assert.deepEqual(Model.splitKugouFilename('纯歌名', '默认歌手'), { artist: '默认歌手', title: '纯歌名' });
  assert.deepEqual(Model.splitKugouFilename(''), { artist: '未知歌手', title: '未知歌曲' });
});
