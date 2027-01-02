import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ICE_STUN_SERVERS,
  expandTurnServers,
  expandIceServers,
  hasTurnServers,
  buildIceOptions,
  normalizeLineMode,
  tuneOpusLowLatencySdp,
  IceCandidateInbox,
  computeReconnectPlan,
  reconnectStatusText,
} from '../../shared/together-transport.js';

test('共享 ICE STUN 常量只保留 3 个毫秒级响应节点', () => {
  assert.equal(ICE_STUN_SERVERS.length, 3);
  const urls = ICE_STUN_SERVERS.map((s) => s.urls);
  assert.deepEqual(urls, ['stun:stun.chat.bilibili.com:3478', 'stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302']);
  assert.ok(!urls.some((u) => /miwifi|qq\.com/.test(u)), '不得混入拖慢 ICE 收集的慢 STUN');
});

test('expandTurnServers 每个 URL 独立展开并过滤无效/缺凭据条目', () => {
  const out = expandTurnServers([
    { urls: ['turn:a.example.com:3478?transport=udp', 'turns:a.example.com:443?transport=tcp'], username: 'u', credential: 'p' },
    { urls: 'turn:b.example.com:3478?transport=tcp', username: 'u2', credential: 'p2' },
    { urls: 'stun:stun.bad.example.com:3478', username: 'u3', credential: 'p3' },
    { urls: 'turn:noauth.example.com:3478' },
    null,
  ]);
  assert.equal(out.length, 3);
  assert.deepEqual(out[0], { urls: 'turn:a.example.com:3478?transport=udp', username: 'u', credential: 'p' });
  assert.deepEqual(out[1], { urls: 'turns:a.example.com:443?transport=tcp', username: 'u', credential: 'p' });
  assert.equal(out[2].urls, 'turn:b.example.com:3478?transport=tcp');
});

test('buildIceOptions 合并 STUN 与 TURN 并保持 iceTransportPolicy 与返回结构兼容', () => {
  const empty = buildIceOptions([], '');
  assert.equal(empty.debug, 0);
  assert.equal(empty.config.iceCandidatePoolSize, 4);
  assert.equal(empty.config.iceServers.length, 3);
  assert.equal('iceTransportPolicy' in empty.config, false);

  const turnList = [{ urls: ['turn:x.com:3478?transport=udp', 'turn:x.com:80?transport=tcp'], username: 'a', credential: 'b' }];
  const relay = buildIceOptions(turnList, 'relay');
  assert.equal(relay.config.iceTransportPolicy, 'relay');
  assert.equal(relay.config.iceServers.length, 5);
  assert.equal(relay.config.iceServers[3].urls, 'turn:x.com:3478?transport=udp');
  assert.equal(relay.config.iceServers[4].urls, 'turn:x.com:80?transport=tcp');

  // 房客线路方式：direct 完全排除 TURN、不强制 relay；relay 强制中继；auto 保持全部候选
  assert.equal(normalizeLineMode('direct'), 'direct');
  assert.equal(normalizeLineMode('RELAY'), 'relay');
  assert.equal(normalizeLineMode('unknown'), 'auto');
  const direct = buildIceOptions(turnList, 'direct');
  assert.equal(direct.config.iceServers.length, 3, 'P2P 直连不得向 WebRTC 注入任何 TURN 凭据');
  assert.ok(direct.config.iceServers.every((s) => !/^turns?:/i.test(String(s.urls))));
  assert.equal('iceTransportPolicy' in direct.config, false, 'direct 不应强制 relay 策略');
  const auto = buildIceOptions(turnList, 'auto');
  assert.equal(auto.config.iceServers.length, 5);
  assert.equal('iceTransportPolicy' in auto.config, false, 'auto 必须保持全候选且不设置非法 iceTransportPolicy');
});

test('自建 STUN/TURN 优先：STUN 无需凭据，TURN 必须有用户名密码并按顺序排在内置 STUN 之前', () => {
  const expanded = expandIceServers([
    { urls: 'stun:custom.example.com:3478' },
    { urls: 'turns:custom.example.com:443?transport=tcp', username: 'u', credential: 'p' },
    { urls: 'turn:noauth.example.com:3478' },
    { urls: 'stun:custom.example.com:3478' },
    null,
  ]);
  assert.deepEqual(expanded, [
    { urls: 'stun:custom.example.com:3478' },
    { urls: 'turns:custom.example.com:443?transport=tcp', username: 'u', credential: 'p' },
  ]);
  assert.equal(hasTurnServers(expanded), true);
  assert.equal(hasTurnServers([{ urls: 'stun:custom.example.com:3478' }]), false);
  assert.equal(hasTurnServers([{ urls: 'turn:noauth.example.com:3478' }]), false);
  const auto = buildIceOptions(expanded, 'auto');
  assert.equal(auto.config.iceServers[0].urls, 'stun:custom.example.com:3478', '自建 STUN 必须排在内置 STUN 前面');
  assert.equal(auto.config.iceServers.length, 5);
  assert.equal(auto.config.iceServers[4].urls, 'turns:custom.example.com:443?transport=tcp');
  const direct = buildIceOptions(expanded, 'direct');
  assert.ok(direct.config.iceServers.some((s) => s.urls === 'stun:custom.example.com:3478'));
  assert.ok(direct.config.iceServers.every((s) => !/^turns?:/i.test(String(s.urls))), 'P2P 直连仍不得注入 TURN');
  const relay = buildIceOptions(expanded, 'relay');
  assert.equal(relay.config.iceTransportPolicy, 'relay');
  assert.ok(relay.config.iceServers.some((s) => /^turns?:/i.test(String(s.urls))));
});

test('tuneOpusLowLatencySdp 写入 10ms/低延迟参数、保留其他参数并规范 a=ptime', () => {
  const sdp = [
    'v=0',
    'm=audio 9 UDP/TLS/RTP/SAVPF 111 96',
    'a=rtpmap:111 opus/48000/2',
    'a=fmtp:111 maxplaybackrate=24000;useinbandfec=0;usedtx=1',
    'a=ptime:60',
    'a=rtpmap:96 opus/16000/1',
    'm=video 9 UDP/TLS/RTP/SAVPF 96',
  ].join('\r\n');
  const out = tuneOpusLowLatencySdp(sdp);
  assert.ok(out.includes('a=fmtp:111 maxplaybackrate=24000;useinbandfec=1;usedtx=0;minptime=10;ptime=10;maxaveragebitrate=160000;stereo=1;sprop-stereo=1'));
  assert.ok(out.includes('a=ptime:10\r\n'));
  assert.ok(!out.includes('a=ptime:60'));
  assert.ok(out.includes('a=rtpmap:96 opus/16000/1'));

  const noFmtp = tuneOpusLowLatencySdp('a=rtpmap:102 opus/48000/2\r\n');
  assert.ok(noFmtp.includes('a=rtpmap:102 opus/48000/2\r\na=fmtp:102 minptime=10;ptime=10;useinbandfec=1;usedtx=0;maxaveragebitrate=160000;stereo=1;sprop-stereo=1'));
  assert.equal(tuneOpusLowLatencySdp(''), '');
  assert.equal(tuneOpusLowLatencySdp(null), '');
});

test('IceCandidateInbox 去重、早到排队、上限保护与就绪后即时注入', async () => {
  const added = [];
  const fakePc = {
    remoteDescription: null,
    signalingState: 'have-local-offer',
    addIceCandidate: async (c) => { added.push(c.candidate); },
  };
  const inbox = new IceCandidateInbox({ maxSeen: 5, maxPending: 3 });
  assert.equal(inbox.add(fakePc, [{ candidate: 'c1' }, { candidate: 'c1' }, { candidate: 'c2' }, null, {}]), 2);
  assert.equal(inbox.pending.length, 2);
  assert.equal(added.length, 0);

  // maxPending=3 只保留前 3 条早到候选
  inbox.add(fakePc, [{ candidate: 'c3' }, { candidate: 'c4' }, { candidate: 'c5' }]);
  assert.deepEqual(inbox.pending.map((c) => c.candidate), ['c1', 'c2', 'c3']);

  // 超过 maxSeen=5 后新候选不再入库
  assert.equal(inbox.add(fakePc, [{ candidate: 'overflow' }]), 0);

  // 远端描述就绪且状态稳定后 flush 按到达顺序注入
  fakePc.remoteDescription = { type: 'answer' };
  fakePc.signalingState = 'stable';
  const flushed = await inbox.flush(fakePc);
  assert.equal(flushed, 3);
  assert.deepEqual(added, ['c1', 'c2', 'c3']);
  assert.equal(inbox.pending.length, 0);

  // 就绪后直接注入且不抛同步异常（使用全新 inbox 隔离去重表）
  const freshInbox = new IceCandidateInbox();
  const badPc = {
    remoteDescription: { type: 'answer' },
    signalingState: 'stable',
    addIceCandidate() { throw new Error('native boom'); },
  };
  assert.equal(freshInbox.add(badPc, [{ candidate: 'c1' }, { candidate: 'c-direct' }]), 2);
  assert.equal(freshInbox.add(badPc, [{ candidate: 'c1' }]), 0, '去重命中旧候选不重复加');
});

test('computeReconnectPlan 与 reconnectStatusText 保持跨网退避与低频保活策略', () => {
  const p0 = computeReconnectPlan(0, 40, () => 0.5);
  assert.deepEqual(p0, { nextAttempt: 1, delay: 1500, slowKeepAlive: false, baseDelay: 1500 });
  const p1 = computeReconnectPlan(1, 40, () => 0.5);
  assert.equal(p1.delay, 1200);
  const p2 = computeReconnectPlan(2, 40, () => 0.5);
  assert.equal(p2.delay, 2400);
  const p9 = computeReconnectPlan(9, 40, () => 0.5);
  assert.equal(p9.baseDelay, 15000, 'baseDelay 封顶 15 秒');
  const p40 = computeReconnectPlan(40, 40, () => 0.5);
  assert.equal(p40.slowKeepAlive, true);
  assert.equal(p40.delay, 25000);
  assert.equal(p40.nextAttempt, 41);

  // ±20% 抖动边界
  assert.equal(computeReconnectPlan(1, 40, () => 0).delay, Math.round(1200 * 0.8));
  assert.equal(computeReconnectPlan(1, 40, () => 1).delay, Math.round(1200 * 1.2));

  assert.equal(reconnectStatusText(41, true, '自定义'), '网络暂未恢复，正在后台每 25 秒自动尝试回到房间…');
  assert.equal(reconnectStatusText(3, false, ''), '正在重新连接房主（第 3 次）…');
  assert.equal(reconnectStatusText(2, false, '自定义原因'), '自定义原因');
});
