import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTogetherSourceTransfer } from '../../src/desktop/modules/together-source.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (fn, timeout = 1500) => {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > timeout) throw new Error('timeout');
    await wait(5);
  }
};

function makeAudio() {
  const a = {
    src: '', srcObject: null, muted: false, volume: 0.8, paused: true, currentTime: 0, duration: 180, readyState: 4, playbackRate: 1,
    playCalls: 0, listeners: {},
    pause() { this.paused = true; },
    load() { this.readyState = 4; const fns = this.listeners.loadedmetadata || []; fns.forEach((fn) => fn()); },
    play() { this.paused = false; this.playCalls++; return Promise.resolve(); },
    addEventListener(ev, fn) { (this.listeners[ev] || (this.listeners[ev] = [])).push(fn); },
    removeEventListener(ev, fn) { const arr = this.listeners[ev] || []; const i = arr.indexOf(fn); if (i >= 0) arr.splice(i, 1); },
    removeAttribute(n) { if (n === 'src') this.src = ''; },
  };
  return a;
}

test('一起听音源直传：房主通过 DataChannel 分片发送完整音源，听众收齐缓存并按时钟对齐播放', async () => {
  const size = 40 * 1024 + 123;
  const data = new Uint8Array(size);
  for (let i = 0; i < size; i++) data[i] = (i * 31 + 7) & 0xff;
  const hostMsgs = [];
  const hostBins = [];
  const hostConn = {
    open: true,
    send(obj) { hostMsgs.push(obj); },
    sendBinary(buf) { hostBins.push(new Uint8Array(buf)); },
    bufferedAmount() { return 0; },
  };
  const guestReqs = [];
  const guestConn = { open: true, sendBinary() {}, send(obj) { guestReqs.push(obj); } };
  let guestUid = 'u1';
  let active = true;
  let playing = true;
  let target = 42;
  const audio = makeAudio();
  const remote = { getAudioTracks: () => [{ readyState: 'live' }] };
  audio.srcObject = remote;
  const created = [];
  const revoked = [];
  let uidSeq = 0;
  const cachedCalls = [];
  const toasts = [];
  const hostMod = createTogetherSourceTransfer({
    getHostSource: () => ({ uid: 'u1', url: 'http://127.0.0.1:1/s/tok', quality: 'FLAC', qualityTier: 'lossless', qualityDetail: 'FLAC 96kHz', name: '测试曲' }),
    fetch: async () => {
      const chunks = [data.subarray(0, 9000), data.subarray(9000, 31000), data.subarray(31000)];
      let idx = 0;
      return {
        ok: true, status: 200,
        headers: { get: (k) => (k === 'content-length' ? String(size) : k === 'content-type' ? 'audio/flac' : null) },
        body: { getReader: () => ({ read: async () => (idx < chunks.length ? { done: false, value: chunks[idx++] } : { done: true, value: undefined }), cancel: async () => {} }) },
      };
    },
  });
  const guestMod = createTogetherSourceTransfer({
    getGuestSongUid: () => guestUid,
    isGuestActive: () => active,
    isGuestPlaying: () => playing,
    getGuestConn: () => guestConn,
    getGuestAudio: () => audio,
    getGuestPositionSec: () => target,
    applyGuestVolume: (a) => { a.volume = 0.77; },
    routeGuestAudio: () => {},
    refreshTogetherUi: () => {},
    toast: (msg) => toasts.push(msg),
    createProbeAudio: () => ({}),
    startProbe: (probe, url) => setTimeout(() => { probe.src = url; probe.onloadedmetadata && probe.onloadedmetadata(); }, 0),
    createObjectUrl: () => `blob:test-${++uidSeq}`,
    revokeObjectUrl: (url) => revoked.push(url),
    onGuestCached: (entry) => cachedCalls.push(entry),
  });

  hostMod.hostOnRequest({ conn: hostConn }, { t: 'src-req', uid: 'u1' });
  await until(() => hostMsgs.some((m) => m.t === 'src-end'));
  const meta = hostMsgs.find((m) => m.t === 'src-meta');
  const end = hostMsgs.find((m) => m.t === 'src-end');
  assert.ok(meta && meta.sid && meta.uid === 'u1');
  assert.equal(meta.size, size);
  assert.equal(meta.mime, 'audio/flac');
  assert.equal(meta.qualityDetail, 'FLAC 96kHz');
  assert.ok(hostBins.length > 1);
  assert.ok(hostBins.every((b) => b.byteLength <= 16 * 1024), '分片不应超过 16KB');
  const joined = new Uint8Array(size);
  let off = 0;
  for (const b of hostBins) { joined.set(b, off); off += b.byteLength; }
  assert.equal(off, size);
  assert.deepEqual(joined, data);
  assert.equal(end.bytes, size);
  assert.equal(end.size, size);

  hostMod.reset();

  guestMod.guestOnState({ uid: 'u1' }, true);
  assert.deepEqual(guestReqs[0], { t: 'src-req', uid: 'u1' });
  guestMod.guestOnControl({ t: 'src-meta', ...meta });
  guestMod.guestOnBinary(joined.slice(0, 10000).buffer);
  assert.match(guestMod.guestStatusText(), /完整音源缓存 \d+%/);
  guestMod.guestOnBinary(joined.slice(10000, 30000).buffer);
  guestMod.guestOnBinary(joined.slice(30000).buffer);
  guestMod.guestOnControl({ t: 'src-end', ...end });
  await until(() => cachedCalls.length === 1);
  assert.equal(created.length, 0);
  assert.equal(audio.src, 'blob:test-1');
  assert.equal(audio.srcObject, null);
  assert.equal(audio.paused, false);
  assert.equal(audio.playCalls, 1);
  assert.equal(audio.volume, 0.77);
  assert.ok(Math.abs(audio.currentTime - 42) < 0.06);
  assert.match(guestMod.guestStatusText(), /完整音源已缓存/);
  assert.equal(guestMod.guestUsingCached(), true);
  assert.match(guestMod.guestFooterHint(), /完整音源/);
  assert.equal(cachedCalls[0].quality, 'FLAC');
  assert.equal(cachedCalls[0].qualityTier, 'lossless');
  assert.equal(toasts.length, 0);

  // 房主每 400ms 广播状态时不应硬重置正在播放的 currentTime
  audio.currentTime = 42.4;
  assert.equal(guestMod.guestSetPlaying(audio, true), true);
  assert.ok(Math.abs(audio.currentTime - 42.4) < 0.06, '重复状态广播不应重设进度');

  // 明显漂移直接对齐，小漂移用播放速率平滑修正
  audio.currentTime = 43.4;
  guestMod.guestTick();
  assert.ok(Math.abs(audio.currentTime - 42) < 0.06);
  audio.currentTime = 42.2;
  guestMod.guestTick();
  assert.ok(audio.playbackRate < 1 && audio.playbackRate >= 0.96);

  // 暂停/恢复由时钟状态驱动本地缓存
  playing = false;
  assert.equal(guestMod.guestSetPlaying(audio, false), true);
  assert.equal(audio.paused, true);
  playing = true;
  assert.equal(guestMod.guestSetPlaying(audio, true), true);
  assert.equal(audio.paused, false);

  // 切歌：释放旧缓存、恢复实时流、重新请求新歌音源
  guestUid = 'u2';
  guestMod.guestOnState({ uid: 'u2' }, true);
  assert.ok(revoked.includes('blob:test-1'));
  assert.equal(audio.srcObject, remote);
  assert.equal(audio.src, '');
  assert.equal(guestReqs[guestReqs.length - 1].uid, 'u2');
  guestMod.reset();
});

test('一起听音源直传：不支持/过长/失败时回落实时流且不无限重试', async () => {
  const toasts = [];
  const msgs = [];
  const mod = createTogetherSourceTransfer({
    getGuestSongUid: () => 'u1',
    isGuestActive: () => true,
    isGuestPlaying: () => true,
    getGuestConn: () => ({ open: true, sendBinary() {}, send() {} }),
    getGuestAudio: () => makeAudio(),
    getGuestPositionSec: () => 10,
    toast: (m) => toasts.push(m),
  });
  mod.guestOnControl({ t: 'src-fail', uid: 'u1', reason: 'unsupported', fatal: true });
  assert.equal(mod.guestStatusText(), '');
  assert.equal(toasts.length, 1);
  // 被标记为不支持后不会再请求
  const reqs = [];
  const mod2 = createTogetherSourceTransfer({
    getGuestSongUid: () => 'u1',
    isGuestActive: () => true,
    isGuestPlaying: () => true,
    getGuestConn: () => ({ open: true, sendBinary() {}, send(o) { reqs.push(o); } }),
    getGuestAudio: () => makeAudio(),
    getGuestPositionSec: () => 10,
    toast: () => {},
  });
  mod2.guestOnState({ uid: 'u1' }, true);
  const n0 = reqs.length;
  mod2.guestOnControl({ t: 'src-fail', uid: 'u1', reason: 'unsupported', fatal: true });
  for (let i = 0; i < 4; i++) mod2.guestTick();
  assert.equal(reqs.length, n0, 'fatal 后不应再发请求');
  mod2.reset();

  const am = createTogetherSourceTransfer({
    getGuestSongUid: () => 'u1',
    isGuestActive: () => true,
    isGuestPlaying: () => true,
    getGuestConn: () => ({ open: true, sendBinary() {}, send(o) { msgs.push(o); } }),
    getGuestAudio: () => makeAudio(),
    getGuestPositionSec: () => 10,
  });
  am.guestOnControl({ t: 'src-meta', sid: 's1', uid: 'u1', size: 100, mime: 'audio/mpeg' });
  am.guestOnBinary(new Uint8Array(200).buffer);
  assert.match(am.guestStatusText(), /连接|缓存|^$/);
  am.reset();
  mod.reset();
});

test('一起听音源直传：接线契约与 app.js 行数上限', () => {
  const app = read('src/desktop/app.js');
  const lines = app.split('\n').length;
  assert.ok(lines < 24000, `app.js 超出 24000 行上限：${lines}`);
  assert.ok(app.includes("from './modules/together-source.js'"));
  assert.ok(app.includes('sendBinary(buf)'));
  assert.ok(app.includes("shim.emit('binary', ev.data)"));
  assert.ok(app.includes("msg.t === 'src-req'"));
  assert.ok(app.includes('tgSrc.hostOnRequest(g, msg)'));
  assert.ok(app.includes("msg.t === 'src-meta' || msg.t === 'src-end' || msg.t === 'src-fail' || msg.t === 'src-busy'"));
  assert.ok(app.includes('tgSrc.guestOnBinary(buf)'));
  assert.ok(app.includes('tgSrc.guestSetPlaying(a, playing)'));
  assert.ok(app.includes('tgSrc.guestOnState(state.current, changed)'));
  assert.ok(app.includes('tgSrc.reset()'));
  assert.ok(app.includes('tgSrc.hostDropGuest(g)'));
  assert.ok(app.includes('togetherQuality: true'), '一起听进入房间/切歌应强制统一目标音质');
  assert.ok(app.includes("state.together.role || opts.togetherQuality"), 'loadCurrent 应在一听模式下传入统一音质');
  assert.ok(app.includes('tgSrc.guestUsingCached()'));
  assert.ok(app.includes("id=\"tgFootHint\""));
  assert.ok(app.includes("T.netTier === 'weak' ? '弱网省流'"));
  const streamServer = read('main/stream-server.js');
  assert.ok(streamServer.includes('!item.pre.consumed && !item.pre.serving'), '同一音频流被房主播放与听众拉取并发消费时必须绕过已被占用的预缓冲队列');
});
