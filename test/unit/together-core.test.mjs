import test from 'node:test';
import assert from 'node:assert/strict';
import {
  sha256HexSync,
  secureRoomTopic,
  encryptJsonEnvelope,
  decryptJsonEnvelope,
  buildTogetherInviteUrl,
  parseTogetherInvite,
  hashRoomPassword,
  isValidRoomPassword,
  TokenBucket,
  RoomRateLimiter,
  createClockEstimator,
  toggleVoteIn,
  voteCountIn,
  pruneVotesToQueue,
  buildQueueWindow,
  chunkStringSafe,
  ChunkAssembler,
} from '../../shared/together-core.js';

test('SHA-256 标准向量与房间加密 Topic 不暴露明文房间号', () => {
  assert.equal(sha256HexSync(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(sha256HexSync('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  const topic = secureRoomTopic('A2B3C4', 'deadbeef');
  assert.ok(topic.startsWith('fairymusic/listen/v3/'));
  assert.ok(!topic.includes('A2B3C4'));
  assert.notEqual(topic, secureRoomTopic('A2B3C4', 'other-key'));
});

test('AES-256-GCM 加密信封正确密钥解密、错误密钥拒解', async () => {
  const secret = 'room-secret-0123456789abcdef';
  const env = await encryptJsonEnvelope(secret, { t: 'hello', sdp: 'v=0测试' }, 'aad-1');
  assert.equal(env.enc, 1);
  assert.deepEqual(await decryptJsonEnvelope(secret, env, 'aad-1'), { t: 'hello', sdp: 'v=0测试' });
  assert.equal(await decryptJsonEnvelope(secret + 'x', env, 'aad-1'), null);
  assert.equal(await decryptJsonEnvelope(secret, env, 'aad-WRONG'), null);
});

test('邀请链接构建与多形态解析（纯码、深链、分享文案）', () => {
  const url = buildTogetherInviteUrl({ room: 'a2b3c4', key: '0123456789abcdef0123456789abcdef' });
  assert.ok(url.startsWith('fairymusic://together?room=A2B3C4'));
  assert.deepEqual(parseTogetherInvite('a2b3c4'), { room: 'A2B3C4', key: '' });
  const parsed = parseTogetherInvite('一起来 Fairy Music 听歌：' + url + '\n房间码：A2B3C4');
  assert.equal(parsed.room, 'A2B3C4');
  assert.equal(parsed.key, '0123456789abcdef0123456789abcdef');
  assert.deepEqual(parseTogetherInvite('太短'), { room: '', key: '' });
});

test('房间密码哈希按房间隔离且长度校验', () => {
  assert.equal(isValidRoomPassword('1'), false);
  assert.equal(isValidRoomPassword('ab'), true);
  assert.equal(hashRoomPassword('ABC123', '8888') !== hashRoomPassword('XYZ999', '8888'), true);
  assert.equal(hashRoomPassword('ABC123', ''), '');
});

test('令牌桶与房间聊天/点歌/播控限频', () => {
  let now = 100000;
  const b = new TokenBucket(3, 1, () => now);
  assert.equal(b.tryTake(), true);
  assert.equal(b.tryTake(), true);
  assert.equal(b.tryTake(), true);
  assert.equal(b.tryTake(), false);
  now += 2000;
  assert.equal(b.tryTake(), true);

  const rl = new RoomRateLimiter(() => now);
  assert.equal(rl.allowChat('g1').ok, true);
  assert.equal(rl.allowChat('g1').ok, false, '同一瞬间连发两条立即被间隔限流拦截');
  let allowedCount = 1;
  for (let i = 0; i < 12; i++) {
    now += 700;
    if (rl.allowChat('g1').ok) allowedCount += 1;
  }
  assert.ok(allowedCount <= 8, `持续每 0.7 秒刷屏应被令牌桶耗尽拦截，实际放行 ${allowedCount} 条`);
  assert.equal(rl.allowChat('g2').ok, true, '不同成员互不影响');
  now += 30000;
  assert.equal(rl.allowQueue('g1', 'netease:1').ok, true);
  now += 2000;
  assert.equal(rl.allowQueue('g1', 'netease:1').ok, false, '30 秒内重复点同一首应拦截');
  assert.equal(rl.allowQueue('g1', 'netease:2').ok, true);
});

test('最低 RTT 优先时钟估计不被高延迟离群样本拉偏', () => {
  const est = createClockEstimator(8);
  for (let i = 0; i < 6; i++) est.addSample(20 + i, 150, 1000 + i * 100);
  // 注入网络抖动高 RTT 样本（offset 明显偏了 200ms）
  est.addSample(900, 350, 1700);
  est.addSample(850, 360, 1800);
  const got = est.get();
  assert.ok(Math.abs(got.offset - 150) < 15, `偏移估计应接近 150ms，实际 ${got.offset.toFixed(1)}`);
});

test('投票切换/计数去重/按队列裁剪与队列窗口映射', () => {
  const votes = {};
  toggleVoteIn(votes, 'u1', 'g1');
  toggleVoteIn(votes, 'u1', 'g2');
  toggleVoteIn(votes, 'u1', 'g1');
  assert.equal(voteCountIn(votes, 'u1'), 1);
  votes.u1.push('g2'); // 模拟重复脏数据（u1 当前已有 g2）
  assert.equal(voteCountIn(votes, 'u1'), 1);
  votes.dead = ['g3'];
  const pruned = pruneVotesToQueue(votes, [{ uid: 'u1' }]);
  assert.deepEqual(Object.keys(pruned), ['u1']);
  assert.equal(pruned.u1.length, 1);

  const q = Array.from({ length: 260 }, (_, i) => ({ uid: 's' + i }));
  const win = buildQueueWindow(q, 120, 200);
  assert.equal(win.base, 40);
  assert.equal(win.index, 80);
  assert.equal(win.items.length, 200);
  assert.equal(win.items[win.index].uid, 's120');
});

test('UTF-16 代理对安全分片与乱序重组', () => {
  const emoji = '🎵';
  let s = '';
  for (let i = 0; i < 3000; i++) s += (i % 3 === 0 ? emoji : '字');
  const parts = chunkStringSafe(s, 1024);
  assert.ok(parts.length > 2);
  assert.equal(parts.join(''), s);
  for (const p of parts) {
    const first = p.charCodeAt(0), last = p.charCodeAt(p.length - 1);
    assert.ok(!(first >= 0xdc00 && first <= 0xdfff), '分片不能以低代理开头');
    assert.ok(!(last >= 0xd800 && last <= 0xdbff), '分片不能以高代理结尾');
  }
  const asm = new ChunkAssembler();
  assert.equal(asm.add('g1', 1, parts.length, parts[1]), null);
  assert.equal(asm.add('g1', 0, parts.length, parts[0]), null);
  for (let i = 2; i < parts.length - 1; i++) asm.add('g1', i, parts.length, parts[i]);
  const full = asm.add('g1', parts.length - 1, parts.length, parts[parts.length - 1]);
  assert.equal(full, s);
});
