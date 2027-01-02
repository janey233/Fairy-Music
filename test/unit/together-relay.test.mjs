import test from 'node:test';
import assert from 'node:assert/strict';
import { createTogetherSourceTransfer } from '../../src/desktop/modules/together-source.js';
import { createTogetherRelay, normalizeRelayBase } from '../../src/desktop/modules/together-relay.js';

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (fn, timeout = 2500) => {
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

function okJson(obj) {
  return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => obj, text: async () => JSON.stringify(obj) };
}
function okEmpty() {
  return { ok: true, status: 200, headers: { get: () => null }, text: async () => '' };
}

function makeRelayServer(opts = {}) {
  const sources = new Map();
  const puts = [];
  const stats = { begins: 0, completes: 0, gets: 0 };
  const failGet = opts.failGet || (() => false);
  const fetchRelay = async (url, init = {}) => {
    const u = new URL(String(url));
    const method = String(init.method || 'GET').toUpperCase();
    const m = /^\/v1\/tg\/([^/]+)\/sources(?:\/([^/]+)(?:\/(chunks|complete|head)\/?(\d+)?)?)?\/?$/.exec(u.pathname);
    if (!m) return { ok: false, status: 404, headers: { get: () => null }, text: async () => '', json: async () => null };
    const room = decodeURIComponent(m[1]);
    const sid = m[2] ? decodeURIComponent(m[2]) : '';
    const action = m[3] || '';
    const idx = m[4] != null ? Number(m[4]) : -1;
    const key = `${room}/${sid}`;
    if (!sid && method === 'POST') {
      const body = JSON.parse(String(init.body || '{}'));
      const id = String(body.sid || '');
      if (!id) return { ok: false, status: 400, headers: { get: () => null }, text: async () => '' };
      stats.begins++;
      sources.set(`${room}/${id}`, { meta: body, chunks: new Map(), complete: false, chunksCount: 0 });
      return okJson({ ok: true, sid: id });
    }
    const src = sources.get(key);
    if (method === 'DELETE') {
      sources.delete(key);
      return okEmpty();
    }
    if (!src) return { ok: false, status: 404, headers: { get: () => null }, text: async () => '', json: async () => null };
    if (method === 'PUT' && action === 'chunks') {
      if (opts.delayPutMs) await wait(opts.delayPutMs);
      const body = init.body instanceof Uint8Array ? init.body : new Uint8Array(init.body || 0);
      const copy = new Uint8Array(body.byteLength);
      copy.set(body);
      src.chunks.set(idx, copy);
      puts.push({ room, sid, idx, body: copy });
      return okEmpty();
    }
    if (method === 'POST' && action === 'complete') {
      const body = JSON.parse(String(init.body || '{}'));
      src.complete = true;
      src.chunksCount = Math.max(Number(body.chunks) || 0, src.chunks.size);
      stats.completes++;
      return okJson({ ok: true });
    }
    if (method === 'GET' && action === 'head') {
      return okJson({ ok: true, chunks: src.complete ? Math.max(src.chunksCount, src.chunks.size) : src.chunks.size, complete: src.complete, size: Number(src.meta.size) || 0 });
    }
    if (method === 'GET' && action === 'chunks') {
      if (opts.delayGetMs) await wait(opts.delayGetMs);
      if (failGet(room, sid, idx, src)) return { ok: false, status: 503, headers: { get: () => null }, text: async () => '' };
      const c = src.chunks.get(idx);
      if (!c) return { ok: false, status: 404, headers: { get: () => null }, arrayBuffer: async () => new ArrayBuffer(0) };
      stats.gets++;
      return { ok: true, status: 200, headers: { get: () => 'application/octet-stream' }, arrayBuffer: async () => c.slice().buffer };
    }
    return { ok: false, status: 404, headers: { get: () => null }, text: async () => '', json: async () => null };
  };
  return { sources, puts, stats, fetchRelay };
}

function makeSourceFetch(data, opts = {}) {
  const mime = opts.mime || 'audio/flac';
  const ranges = [];
  const fetchSource = async (url, init = {}) => {
    const headers = (init && init.headers) || {};
    const range = headers.Range || headers.range || '';
    let offset = 0;
    let partial = false;
    const rm = /bytes=(\d+)-/.exec(String(range));
    if (rm) { offset = Number(rm[1]) || 0; partial = true; }
    ranges.push(offset);
    const rest = data.subarray(offset);
    const pieces = opts.piece ? opts.piece(rest) : [rest];
    let i = 0;
    const headersMap = {
      'content-type': mime,
      'content-length': String(rest.byteLength),
    };
    if (partial) headersMap['content-range'] = `bytes ${offset}-${Math.max(offset, data.byteLength - 1)}/${data.byteLength}`;
    return {
      ok: true, status: partial ? 206 : 200,
      headers: { get: (k) => headersMap[String(k).toLowerCase()] || null },
      body: {
        getReader: () => ({
          read: async () => {
            if (i >= pieces.length) return { done: true, value: undefined };
            await wait(opts.delay || 0);
            return { done: false, value: pieces[i++] };
          },
          cancel: async () => {},
        }),
      },
    };
  };
  return { fetchSource, ranges };
}

test('一起听分片中转：base 归一化、AES-GCM 信封可逆且密文不含明文', async () => {
  assert.equal(normalizeRelayBase('relay.example.com/'), 'https://relay.example.com');
  assert.equal(normalizeRelayBase('http://127.0.0.1:8787/api///'), 'http://127.0.0.1:8787/api');
  assert.equal(normalizeRelayBase('ftp://x'), '');
  const relay = createTogetherRelay({ getBaseUrl: () => 'https://relay.example.com', fetch: async () => { throw new Error('unused'); } });
  const plain = new Uint8Array(16384);
  for (let i = 0; i < plain.length; i++) plain[i] = (i * 17 + 3) & 0xff;
  const sealed = await relay.sealBytes(plain, 'room-secret');
  assert.equal(sealed[0], 1);
  assert.equal(sealed.byteLength, plain.byteLength + 1 + 12 + 16);
  assert.notDeepEqual(sealed.subarray(13, 13 + 64), plain.subarray(0, 64));
  const opened = await relay.openBytes(sealed, 'room-secret');
  assert.deepEqual(opened, plain);
  await assert.rejects(() => relay.openBytes(sealed, 'wrong-secret'));
  sealed[sealed.byteLength - 1] ^= 0xff;
  await assert.rejects(() => relay.openBytes(sealed, 'room-secret'));
});

test('一起听分片中转：房主加密上传不透明分片，听众经中转拉取收齐并按时钟对齐', async () => {
  const size = 41 * 1024 + 7;
  const data = new Uint8Array(size);
  for (let i = 0; i < size; i++) data[i] = (i * 29 + 11) & 0xff;
  const srv = makeRelayServer();
  const { fetchSource } = makeSourceFetch(data, { piece: (rest) => { const out = []; for (let p = 0; p < rest.length; p += 9000) out.push(rest.subarray(p, p + 9000)); return out; } });
  const fetchAll = (url, init) => String(url).startsWith('https://relay.test') ? srv.fetchRelay(url, init) : fetchSource(url, init);
  const hostRelay = createTogetherRelay({ getBaseUrl: () => 'https://relay.test', fetch: fetchAll });
  const guestRelay = createTogetherRelay({ getBaseUrl: () => 'https://relay.test', fetch: fetchAll });
  const hostMsgs = [];
  const hostBins = [];
  const hostConn = { open: true, send(o) { hostMsgs.push(o); }, sendBinary(b) { hostBins.push(new Uint8Array(b)); }, bufferedAmount: () => 0 };
  const guestReqs = [];
  const guestConn = { open: true, sendBinary() {}, send(o) { guestReqs.push(o); } };
  const audio = makeAudio();
  const cachedCalls = [];
  const created = new Map();
  let seq = 0;
  const hostMod = createTogetherSourceTransfer({
    getHostSource: () => ({ uid: 'u1', url: 'http://source.test/song.flac', quality: 'FLAC', qualityTier: 'lossless', qualityDetail: 'FLAC 96kHz', name: 'song.flac', duration: 180 }),
    getHostRoom: () => 'room-1', getHostRoomKey: () => 'secret-room',
    relay: hostRelay, fetch: fetchAll,
  });
  const guestMod = createTogetherSourceTransfer({
    getGuestSongUid: () => 'u1', isGuestActive: () => true, isGuestPlaying: () => true,
    getGuestConn: () => guestConn, getGuestAudio: () => audio, getGuestPositionSec: () => 0,
    getGuestRoomKey: () => 'secret-room', relay: guestRelay,
    applyGuestVolume: () => {}, refreshTogetherUi: () => {}, toast: () => {},
    createProbeAudio: () => ({}),
    startProbe: (probe, url) => setTimeout(() => { probe.src = url; probe.onloadedmetadata && probe.onloadedmetadata(); }, 0),
    createObjectUrl: (obj) => { const url = `blob:relay-${++seq}`; created.set(url, obj); return url; },
    revokeObjectUrl: () => {},
    onGuestCached: (e) => cachedCalls.push(e),
  });
  const hostPeer = { conn: hostConn };
  hostMod.hostOnRequest(hostPeer, { t: 'src-req', uid: 'u1' });
  await until(() => hostMsgs.some((m) => m.t === 'src-meta'));
  const meta = hostMsgs.find((m) => m.t === 'src-meta');
  assert.deepEqual(meta.relay, { sid: meta.sid, base: 'https://relay.test', chunkSize: 16384, room: 'room-1', key: 'secret-room' });
  assert.equal(meta.offset, 0);
  assert.equal(meta.duration, 180);
  guestMod.guestOnState({ uid: 'u1' }, true);
  guestMod.guestOnControl(meta);
  await until(() => guestReqs.some((m) => m.t === 'src-relay-ack' && m.sid === meta.sid));
  hostMod.hostOnRelayAck(hostPeer, guestReqs.find((m) => m.t === 'src-relay-ack'));
  await until(() => cachedCalls.length === 1, 4000);
  assert.ok(srv.puts.length >= Math.ceil(size / 16384));
  const firstPut = srv.puts[0];
  assert.equal(firstPut.body[0], 1);
  assert.equal(firstPut.body.byteLength, 16384 + 29);
  assert.notDeepEqual(firstPut.body.subarray(13, 77), data.subarray(0, 64), '中转站保存的应是密文而非明文音频');
  const opened = await hostRelay.openBytes(firstPut.body, 'secret-room');
  assert.deepEqual(opened, data.subarray(0, 16384));
  assert.equal(created.size, 1);
  assert.equal(audio.src, 'blob:relay-1');
  assert.equal(audio.paused, false);
  assert.equal(audio.playCalls, 1);
  const blob = created.get('blob:relay-1');
  assert.equal(blob.size, size);
  const got = new Uint8Array(await blob.arrayBuffer());
  assert.deepEqual(got, data);
  assert.equal(cachedCalls[0].mime, 'audio/flac');
  guestMod.reset();
  hostMod.hostOnRequest.cancel ? hostMod.hostOnRequest.cancel() : null;
  hostMod.reset();
});

test('一起听断点续传：直连卡顿后保留已收分片，向房主请求 offset 并只补发剩余部分', async () => {
  const size = 50 * 1024 + 333;
  const data = new Uint8Array(size);
  for (let i = 0; i < size; i++) data[i] = (i * 13 + 5) & 0xff;
  let clock = 100000;
  let guestUid = 'u1';
  const hostMsgs = [];
  const hostBins = [];
  const hostConn = { open: true, send(o) { hostMsgs.push(o); }, sendBinary(b) { hostBins.push(new Uint8Array(b)); }, bufferedAmount: () => 0 };
  const guestReqs = [];
  const guestConn = { open: true, sendBinary() {}, send(o) { guestReqs.push(o); } };
  const { fetchSource, ranges } = makeSourceFetch(data, { mime: 'audio/flac', piece: (rest) => { const out = []; for (let p = 0; p < rest.length; p += 11000) out.push(rest.subarray(p, p + 11000)); return out; } });
  const audio = makeAudio();
  const cachedCalls = [];
  const created = new Map();
  let seq = 0;
  const hostMod = createTogetherSourceTransfer({
    now: () => clock,
    getHostSource: () => ({ uid: 'u1', url: 'http://source.test/song.flac', quality: 'FLAC', qualityTier: 'lossless', qualityDetail: 'FLAC', name: 'song.flac', duration: 200 }),
    fetch: fetchSource,
  });
  const guestMod = createTogetherSourceTransfer({
    now: () => clock,
    getGuestSongUid: () => guestUid, isGuestActive: () => true, isGuestPlaying: () => true,
    getGuestConn: () => guestConn, getGuestAudio: () => audio, getGuestPositionSec: () => 0,
    applyGuestVolume: () => {}, refreshTogetherUi: () => {}, toast: () => {},
    createProbeAudio: () => ({}),
    startProbe: (probe, url) => setTimeout(() => { probe.src = url; probe.onloadedmetadata && probe.onloadedmetadata(); }, 0),
    createObjectUrl: (obj) => { const url = `blob:resume-${++seq}`; created.set(url, obj); return url; },
    revokeObjectUrl: () => {},
    onGuestCached: (e) => cachedCalls.push(e),
  });
  const hostPeer = { conn: hostConn };
  hostMod.hostOnRequest(hostPeer, { t: 'src-req', uid: 'u1' });
  await until(() => hostMsgs.some((m) => m.t === 'src-end'));
  const meta1 = hostMsgs.find((m) => m.t === 'src-meta');
  const bins1 = hostBins.slice();
  guestMod.guestOnState({ uid: 'u1' }, true);
  guestMod.guestOnControl(meta1);
  // 只投递前两个分片（32768 字节），模拟后续链路卡住
  guestMod.guestOnBinary(bins1[0].buffer);
  guestMod.guestOnBinary(bins1[1].buffer);
  assert.match(guestMod.guestStatusText(), /完整音源缓存 \d+%/);
  hostMsgs.length = 0;
  hostBins.length = 0;
  clock += 20000;
  guestMod.guestTick();
  const resumeReq = guestReqs.find((m) => m.t === 'src-req' && m.offset === 32768);
  assert.ok(resumeReq, '卡顿后应携带 offset 请求续传');
  assert.equal(resumeReq.uid, 'u1');
  assert.equal(resumeReq.direct, undefined);
  // 房主收到续传请求：从 offset 处 Range 拉取，只发送剩余字节
  hostMod.hostOnRequest(hostPeer, resumeReq);
  await until(() => hostMsgs.some((m) => m.t === 'src-meta' && m.offset === 32768) && hostMsgs.some((m) => m.t === 'src-end'));
  const meta2 = hostMsgs.find((m) => m.t === 'src-meta');
  const end2 = hostMsgs.find((m) => m.t === 'src-end');
  assert.ok(ranges.includes(32768), '房主应对源发起 bytes=32768- 的 Range 请求');
  assert.equal(meta2.size, size);
  let sentRest = 0;
  for (const b of hostBins) sentRest += b.byteLength;
  assert.equal(sentRest, size - 32768, '续传只补发剩余部分');
  guestMod.guestOnControl(meta2);
  for (const b of hostBins) guestMod.guestOnBinary(b.buffer);
  guestMod.guestOnControl(end2);
  await until(() => cachedCalls.length === 1);
  assert.equal(end2.bytes, size);
  assert.equal(audio.src, 'blob:resume-1');
  const got = new Uint8Array(await created.get('blob:resume-1').arrayBuffer());
  assert.deepEqual(got, data);
  guestMod.reset();
  hostMod.reset();
});

test('一起听分片中转降级：中转不可用时自动回落直连 offset 续传并收齐', async () => {
  const size = 34 * 1024 + 5;
  const data = new Uint8Array(size);
  for (let i = 0; i < size; i++) data[i] = (i * 7 + 1) & 0xff;
  const srv = makeRelayServer({ failGet: () => true });
  const { fetchSource } = makeSourceFetch(data, { mime: 'audio/flac' });
  const fetchAll = (url, init) => String(url).startsWith('https://relay.test') ? srv.fetchRelay(url, init) : fetchSource(url, init);
  const hostRelay = createTogetherRelay({ getBaseUrl: () => 'https://relay.test', fetch: fetchAll });
  const guestRelay = createTogetherRelay({ getBaseUrl: () => 'https://relay.test', fetch: fetchAll });
  const hostMsgs = [];
  const hostBins = [];
  const hostConn = { open: true, send(o) { hostMsgs.push(o); }, sendBinary(b) { hostBins.push(new Uint8Array(b)); }, bufferedAmount: () => 0 };
  const guestReqs = [];
  const guestConn = { open: true, sendBinary() {}, send(o) { guestReqs.push(o); } };
  const audio = makeAudio();
  const cachedCalls = [];
  let seq = 0;
  const created = new Map();
  const hostMod = createTogetherSourceTransfer({
    getHostSource: () => ({ uid: 'u1', url: 'http://source.test/song.flac', quality: 'FLAC', qualityTier: 'lossless', qualityDetail: 'FLAC', name: 'song.flac', duration: 120 }),
    getHostRoom: () => 'room-2', getHostRoomKey: () => 'secret-2', relay: hostRelay, fetch: fetchAll,
  });
  const guestMod = createTogetherSourceTransfer({
    getGuestSongUid: () => 'u1', isGuestActive: () => true, isGuestPlaying: () => true,
    getGuestConn: () => guestConn, getGuestAudio: () => audio, getGuestPositionSec: () => 0,
    getGuestRoomKey: () => 'secret-2', relay: guestRelay,
    applyGuestVolume: () => {}, refreshTogetherUi: () => {}, toast: () => {},
    createProbeAudio: () => ({}),
    startProbe: (probe, url) => setTimeout(() => { probe.src = url; probe.onloadedmetadata && probe.onloadedmetadata(); }, 0),
    createObjectUrl: (obj) => { const url = `blob:fallback-${++seq}`; created.set(url, obj); return url; },
    revokeObjectUrl: () => {},
    onGuestCached: (e) => cachedCalls.push(e),
  });
  const hostPeer = { conn: hostConn };
  hostMod.hostOnRequest(hostPeer, { t: 'src-req', uid: 'u1' });
  await until(() => hostMsgs.some((m) => m.t === 'src-meta'));
  const meta = hostMsgs.find((m) => m.t === 'src-meta');
  guestMod.guestOnState({ uid: 'u1' }, true);
  guestMod.guestOnControl(meta);
  await until(() => guestReqs.some((m) => m.t === 'src-relay-ack'));
  hostMod.hostOnRelayAck(hostPeer, guestReqs.find((m) => m.t === 'src-relay-ack'));
  await until(() => guestReqs.some((m) => m.t === 'src-req' && m.direct === true), 5000);
  const directReq = guestReqs.find((m) => m.t === 'src-req' && m.direct === true);
  assert.equal(directReq.uid, 'u1');
  assert.equal(directReq.offset === undefined || directReq.offset === 0, true);
  hostMsgs.length = 0;
  hostBins.length = 0;
  hostMod.hostOnRequest(hostPeer, directReq);
  await until(() => hostMsgs.some((m) => m.t === 'src-meta' && !m.relay) && hostMsgs.some((m) => m.t === 'src-end'));
  const meta2 = hostMsgs.find((m) => m.t === 'src-meta');
  const end2 = hostMsgs.find((m) => m.t === 'src-end');
  assert.equal(meta2.relay, undefined, '降级直连后不应再走中转');
  guestMod.guestOnControl(meta2);
  for (const b of hostBins) guestMod.guestOnBinary(b.buffer);
  guestMod.guestOnControl(end2);
  await until(() => cachedCalls.length === 1);
  const got = new Uint8Array(await created.get('blob:fallback-1').arrayBuffer());
  assert.deepEqual(got, data);
  guestMod.reset();
  hostMod.reset();
});

test('一起听边收边播：MP3 首段到达后通过 MSE 立即起播，后续分片持续追加', async () => {
  const size = 4 * 16384;
  const chunk = new Uint8Array(16384);
  for (let i = 0; i < chunk.length; i++) chunk[i] = (i * 3) & 0xff;
  const appended = [];
  let msInstance = null;
  let sbInstance = null;
  class MockSB {
    constructor(type) {
      this.type = type; this.updating = false; this.appended = 0; this.listeners = {};
      this.buffered = { length: 1, start: () => 0, end: () => this.appended / 8000 };
    }
    addEventListener(ev, fn) { (this.listeners[ev] || (this.listeners[ev] = [])).push(fn); }
    appendBuffer(u8) {
      this.appended += u8.byteLength;
      appended.push(u8.byteLength);
      this.updating = true;
      setTimeout(() => { this.updating = false; (this.listeners.updateend || []).forEach((fn) => fn()); }, 0);
    }
  }
  class MockMS {
    static isTypeSupported(t) { return t === 'audio/mpeg'; }
    constructor() {
      this.listeners = {}; this.readyState = 'closed';
      msInstance = this;
      setTimeout(() => { this.readyState = 'open'; (this.listeners.sourceopen || []).forEach((fn) => fn()); }, 0);
    }
    addEventListener(ev, fn) { (this.listeners[ev] || (this.listeners[ev] = [])).push(fn); }
    addSourceBuffer(type) { this.sb = new MockSB(type); sbInstance = this.sb; return this.sb; }
    endOfStream() { this.ended = true; }
  }
  const audio = makeAudio();
  let target = 0;
  const cachedCalls = [];
  const created = new Map();
  const urls = [];
  const reqs = [];
  const mod = createTogetherSourceTransfer({
    getGuestSongUid: () => 'u1', isGuestActive: () => true, isGuestPlaying: () => true,
    getGuestConn: () => ({ open: true, sendBinary() {}, send(o) { reqs.push(o); } }),
    getGuestAudio: () => audio, getGuestPositionSec: () => target,
    applyGuestVolume: () => {}, refreshTogetherUi: () => {}, toast: () => {},
    MediaSource: MockMS,
    createObjectUrl: (obj) => { const u = `blob:mse-${urls.length + 1}`; urls.push(u); created.set(u, obj); return u; },
    revokeObjectUrl: (u) => { urls.push('revoked:' + u); },
    onGuestCached: (e) => cachedCalls.push(e),
  });
  mod.guestOnState({ uid: 'u1' }, true);
  mod.guestOnControl({ t: 'src-meta', sid: 's1', uid: 'u1', size, mime: 'audio/mpeg', duration: 5, quality: '极高', qualityTier: 'exhigh', qualityDetail: 'MP3 320k' });
  // 首段不足 1.6 秒时不提前起播
  mod.guestOnBinary(chunk.slice().buffer);
  assert.equal(audio.src, '');
  assert.equal(mod.guestUsingCached(), false);
  mod.guestOnBinary(chunk.slice().buffer);
  await until(() => audio.src === 'blob:mse-1' && audio.playCalls === 1);
  assert.ok(msInstance, '应创建 MediaSource');
  assert.equal(sbInstance.type, 'audio/mpeg');
  assert.equal(mod.guestUsingCached(), true);
  assert.equal(cachedCalls.length, 1);
  assert.match(mod.guestStatusText(), /边传边播/);
  assert.ok(appended.length >= 1);
  // 再送 2 个分片并通过 src-end 收尾
  mod.guestOnBinary(chunk.slice().buffer);
  mod.guestOnBinary(chunk.slice().buffer);
  const totalSent = 4 * 16384;
  mod.guestOnControl({ t: 'src-end', sid: 's1', uid: 'u1', bytes: totalSent, size: totalSent });
  await until(() => msInstance.ended === true);
  assert.equal(mod.guestUsingCached(), true);
  assert.match(mod.guestFooterHint(), /边传边播|对齐/);
  mod.reset();
  assert.ok(urls.some((u) => u.startsWith('revoked:blob:mse-1')));
});

test('一起听分片中转：房间码加入无邀请密钥仍可经中转收齐；大源限速上传不丢片且不重复整首', async () => {
  const chunks = 130;
  const CH = 16384;
  const size = chunks * CH;
  const data = new Uint8Array(size);
  for (let i = 0; i < size; i++) data[i] = (i * 31 + 7) & 0xff;
  const srv = makeRelayServer({ delayPutMs: 2, delayGetMs: 1 });
  const { fetchSource } = makeSourceFetch(data, { mime: 'audio/flac', piece: (rest) => { const out = []; for (let p = 0; p < rest.length; p += CH) out.push(rest.subarray(p, p + CH)); return out; } });
  const fetchAll = (url, init) => String(url).startsWith('https://relay.test') ? srv.fetchRelay(url, init) : fetchSource(url, init);
  const hostRelay = createTogetherRelay({ getBaseUrl: () => 'https://relay.test', fetch: fetchAll });
  const guestRelay = createTogetherRelay({ getBaseUrl: () => '', fetch: fetchAll });
  const hostMsgs = [];
  const hostBins = [];
  const hostConn = { open: true, send(o) { hostMsgs.push(o); }, sendBinary(b) { hostBins.push(new Uint8Array(b)); }, bufferedAmount: () => 0 };
  const guestReqs = [];
  const guestConn = { open: true, sendBinary() {}, send(o) { guestReqs.push(o); } };
  const audio = makeAudio();
  const cachedCalls = [];
  const created = new Map();
  let seq = 0;
  const hostMod = createTogetherSourceTransfer({
    getHostSource: () => ({ uid: 'u1', url: 'http://source.test/song.flac', quality: 'FLAC', qualityTier: 'lossless', qualityDetail: 'FLAC', name: 'song.flac', duration: 240 }),
    getHostRoom: () => 'room-3', getHostRoomKey: () => 'secret-3', relay: hostRelay, fetch: fetchAll,
  });
  const guestMod = createTogetherSourceTransfer({
    getGuestSongUid: () => 'u1', isGuestActive: () => true, isGuestPlaying: () => true,
    getGuestConn: () => guestConn, getGuestAudio: () => audio, getGuestPositionSec: () => 0,
    getGuestRoomKey: () => '', relay: guestRelay,
    applyGuestVolume: () => {}, refreshTogetherUi: () => {}, toast: () => {},
    createProbeAudio: () => ({}),
    startProbe: (probe, url) => setTimeout(() => { probe.src = url; probe.onloadedmetadata && probe.onloadedmetadata(); }, 0),
    createObjectUrl: (obj) => { const url = `blob:relay-big-${++seq}`; created.set(url, obj); return url; },
    revokeObjectUrl: () => {},
    onGuestCached: (e) => cachedCalls.push(e),
  });
  const hostPeer = { conn: hostConn };
  hostMod.hostOnRequest(hostPeer, { t: 'src-req', uid: 'u1' });
  await until(() => hostMsgs.some((m) => m.t === 'src-meta'));
  const meta = hostMsgs.find((m) => m.t === 'src-meta');
  assert.equal(meta.relay.key, 'secret-3', '房间码加入时应随 src-meta 下发中转密钥');
  guestMod.guestOnState({ uid: 'u1' }, true);
  guestMod.guestOnControl(meta);
  const reqsAfterMeta = guestReqs.filter((m) => m.t === 'src-req').length;
  await until(() => guestReqs.some((m) => m.t === 'src-relay-ack' && m.sid === meta.sid));
  hostMod.hostOnRelayAck(hostPeer, guestReqs.find((m) => m.t === 'src-relay-ack'));
  await until(() => cachedCalls.length === 1, 6000);
  assert.equal(srv.stats.begins, 1, '只应创建一次中转源');
  assert.equal(srv.stats.completes, 1, '只应 complete 一次');
  assert.equal(srv.puts.length, chunks, '全部加密分片都应上传成功，不能被 96 队列上限截断');
  assert.equal(srv.stats.gets, chunks, '听众应全部从中转拉取');
  assert.equal(guestReqs.filter((m) => m.t === 'src-req').length, reqsAfterMeta, '中转收齐期间不应重复整首请求');
  // 模拟上一轮收齐后正在校验/装配 Blob 时，tick 不应再触发第二次整首请求
  guestMod.guestTick();
  assert.equal(guestReqs.filter((m) => m.t === 'src-req').length, reqsAfterMeta);
  const got = new Uint8Array(await created.get('blob:relay-big-1').arrayBuffer());
  assert.deepEqual(got, data);
  guestMod.reset();
  hostMod.reset();
});
