import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  addPendingQueueAdd,
  settlePendingQueueAdd,
  mergePendingQueueAdds,
  resendPendingQueueAdds,
} from '../../shared/together-core.js';
import { createTogetherSourceTransfer } from '../../src/desktop/modules/together-source.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (fn, timeout = 2500) => {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > timeout) throw new Error('timeout');
    await wait(5);
  }
};

function makeAudio() {
  return {
    src: '', srcObject: null, muted: false, volume: 0.8, paused: true, currentTime: 0, duration: 180, readyState: 4, playbackRate: 1,
    playCalls: 0, listeners: {},
    pause() { this.paused = true; },
    load() { this.readyState = 4; const fns = this.listeners.loadedmetadata || []; fns.forEach((fn) => fn()); },
    play() { this.paused = false; this.playCalls++; return Promise.resolve(); },
    addEventListener(ev, fn) { (this.listeners[ev] || (this.listeners[ev] = [])).push(fn); },
    removeEventListener(ev, fn) { const arr = this.listeners[ev] || []; const i = arr.indexOf(fn); if (i >= 0) arr.splice(i, 1); },
    removeAttribute(n) { if (n === 'src') this.src = ''; },
    fire(ev) { (this.listeners[ev] || []).slice().forEach((fn) => fn()); },
  };
}

function makeSourceFetch(data, mime = 'audio/mpeg') {
  const fetchSource = async (url, init = {}) => {
    const headers = (init && init.headers) || {};
    const range = headers.Range || headers.range || '';
    const rm = /bytes=(\d+)-/.exec(String(range));
    const offset = rm ? Number(rm[1]) || 0 : 0;
    const partial = !!rm;
    const rest = data.subarray(offset);
    const pieces = [];
    for (let p = 0; p < rest.length; p += 6000) pieces.push(rest.subarray(p, p + 6000));
    let i = 0;
    const headersMap = { 'content-type': mime, 'content-length': String(rest.byteLength) };
    if (partial) headersMap['content-range'] = `bytes ${offset}-${Math.max(offset, data.byteLength - 1)}/${data.byteLength}`;
    return {
      ok: true, status: partial ? 206 : 200,
      headers: { get: (k) => headersMap[String(k).toLowerCase()] || null },
      body: { getReader: () => ({ read: async () => (i >= pieces.length ? { done: true } : { done: false, value: pieces[i++] }), cancel: async () => {} }) },
    };
  };
  return { fetchSource };
}

test('一起听听众点歌：旧队列快照不会把刚添加的乐观条目抹掉，确认快照到达后清理待确认项', () => {
  const songA = { uid: 'a', title: 'A' };
  const songB = { uid: 'b', title: 'B' };
  const songNew = { uid: 'new1', title: '新歌' };
  let pending = addPendingQueueAdd([], { id: 'q1', uid: 'new1', song: songNew, pos: 3, at: 1000 });
  const stale = [songA, songB];
  const merged = mergePendingQueueAdds(stale, pending, 0, 1100);
  assert.deepEqual(merged.map((s) => s.uid), ['a', 'b', 'new1']);
  assert.equal(pending.length, 1, '未确认前应保留待确认项');
  pending = settlePendingQueueAdd(pending, 'q1', true);
  const stillMissing = mergePendingQueueAdds(stale, pending, 0, 1200);
  assert.deepEqual(stillMissing.map((s) => s.uid), ['a', 'b', 'new1'], '收到 ack 但权威快照未到前仍保留');
  const fresh = mergePendingQueueAdds([songA, songB, songNew], pending, 0, 1300);
  assert.deepEqual(fresh.map((s) => s.uid), ['a', 'b', 'new1']);
  assert.equal(pending.length, 0, '权威快照包含该 uid 后清理待确认项');
});

test('一起听听众点歌：拒绝立即移除，超时待确认项不再遮挡界面', () => {
  let pending = addPendingQueueAdd([], { id: 'q2', uid: 'x', song: { uid: 'x', title: 'X' }, pos: 2, at: 1000 });
  pending = settlePendingQueueAdd(pending, 'q2', false);
  assert.equal(pending.length, 0);
  pending = addPendingQueueAdd([], { id: 'q3', uid: 'y', song: { uid: 'y', title: 'Y' }, pos: 2, at: 1000 });
  const cached = mergePendingQueueAdds([], pending, 0, 1200);
  assert.equal(cached.length, 1);
  const expired = mergePendingQueueAdds([], pending, 0, 1000 + 16000);
  assert.equal(expired.length, 0);
  assert.equal(pending.length, 0);
});

test('一起听听众点歌：未确认请求按同一 id 定时重发并携带队列版本，已确认项不重复发送', () => {
  const sent = [];
  let pending = addPendingQueueAdd([], { id: 'q9', uid: 'n9', song: { uid: 'n9', title: 'N9' }, pos: 4, next: false, play: false, at: 1000, baseRev: 12, lastSentAt: 1000 });
  assert.equal(pending[0].baseRev, 12);
  resendPendingQueueAdds(pending, (m) => sent.push(m), false, 2000);
  assert.equal(sent.length, 0, '未到 2.5 秒重发间隔不重复发送');
  resendPendingQueueAdds(pending, (m) => sent.push(m), false, 3600);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0], { t: 'queue-add', id: 'q9', song: { uid: 'n9', title: 'N9' }, next: false, play: false, pos: 4, rev: 12 });
  assert.equal(pending[0].lastSentAt, 3600);
  resendPendingQueueAdds(pending, (m) => sent.push(m), true, 3700);
  assert.equal(sent.length, 2, '重连后 force=true 立即重发同一 id');
  pending = settlePendingQueueAdd(pending, 'q9', true);
  resendPendingQueueAdds(pending, (m) => sent.push(m), true, 4000);
  assert.equal(sent.length, 2, '已确认项只等权威快照，不再重发');
});

test('一起听队列一致性与共享直链接线契约', () => {
  const app = fs.readFileSync(path.join(ROOT, 'src/desktop/app.js'), 'utf8');
  assert.ok(app.includes('g.seenQueueOps'), '房主应按听众点歌 id 幂等重放确认/拒绝');
  assert.ok(app.includes('const dup = id && g.seenQueueOps.get(id)'), '重复的 queue-add 必须返回首次结果而不重复执行');
  assert.ok(app.includes('rev: Number(T.qRev) || 0'), '听众点歌携带基础队列版本');
  assert.ok(app.includes('staleBase'), '房主检测到旧版本队列时按最新队列重放变更');
  assert.ok(app.includes('TogetherCore.resendPendingQueueAdds'), '未确认点歌应定时重发');
  assert.ok(app.includes("msg.t === 'src-links-req'") && app.includes('tgSrc.hostOnLinkRequest(g, msg)'), '房主应响应共享直链请求');
  assert.ok(app.includes("msg.t === 'src-links'") && app.includes('guestOnControl(msg)'), '听众应接收房主共享直链');
  assert.ok(app.includes('registerSharedStream'), '听众应通过本机代理注册房主共享直链');
});

test('房主共享直链：只返回 http(s) 候选并剥离 Cookie 等敏感头', () => {
  const sent = [];
  const mod = createTogetherSourceTransfer({
    getHostSource: () => ({
      uid: 'u1', url: 'http://source.test/a.mp3', quality: '极高', qualityTier: 'exhigh', qualityDetail: 'MP3 320k',
      share: { candidates: [
        { url: 'https://cdn.example.com/a.m4s', headers: { Referer: 'https://www.bilibili.com/', Cookie: 'SESS=secret', 'User-Agent': 'UA' } },
        { url: 'file:///etc/passwd', headers: {} },
        { url: 'https://cdn2.example.com/a.m4s', headers: {} },
        { url: 'https://cdn.example.com/a.m4s', headers: {} },
      ] },
    }),
    fetch: async () => { throw new Error('unused'); },
  });
  const conn = { open: true, send(o) { sent.push(o); } };
  mod.hostOnLinkRequest({ conn }, { t: 'src-links-req', uid: 'u2' });
  assert.deepEqual(sent.pop(), { t: 'src-links', uid: 'u2', links: [] }, '非当前歌曲不泄露直链');
  mod.hostOnLinkRequest({ conn }, { t: 'src-links-req', uid: 'u1' });
  const out = sent.pop();
  assert.equal(out.t, 'src-links');
  assert.equal(out.uid, 'u1');
  assert.deepEqual(out.links.map((l) => l.url), ['https://cdn.example.com/a.m4s', 'https://cdn2.example.com/a.m4s']);
  assert.equal(out.links[0].headers.Referer, 'https://www.bilibili.com/');
  assert.equal(out.links[0].headers['User-Agent'], 'UA');
  assert.equal(out.links[0].headers.Cookie, undefined, '共享直链不得携带 Cookie');
  assert.equal(out.qualityTier, 'exhigh');
});

test('听众共享直链：本机解析失败后请求房主直链，首个候选失败自动换下一个并走本地代理播放', async () => {
  const audio = makeAudio();
  const reqs = [];
  const registered = [];
  const cachedCalls = [];
  const conn = { open: true, send(o) { reqs.push(o); }, sendBinary() {} };
  const mod = createTogetherSourceTransfer({
    getGuestSongUid: () => 'u1', isGuestActive: () => true, isGuestPlaying: () => true,
    getGuestConn: () => conn, getGuestAudio: () => audio, getGuestPositionSec: () => 12,
    applyGuestVolume: () => {}, refreshTogetherUi: () => {}, toast: () => {},
    getGuestSong: () => ({ uid: 'u1', title: 'Song' }),
    resolveGuestSource: async () => null,
    registerSharedStream: async (link) => { registered.push(link); return `http://127.0.0.1:999/s/${registered.length}`; },
    createProbeAudio: () => ({}),
    startProbe: (probe, url) => { setTimeout(() => { if (/\/s\/1$/.test(url)) probe.onerror && probe.onerror(); else probe.onloadedmetadata && probe.onloadedmetadata(); }, 5); },
    onGuestCached: (e) => cachedCalls.push(e),
  });
  mod.guestOnState({ uid: 'u1' }, true);
  await until(() => reqs.some((m) => m.t === 'src-links-req'), 3000);
  assert.equal(reqs.find((m) => m.t === 'src-links-req').uid, 'u1');
  mod.guestOnControl({ t: 'src-links', uid: 'u1', quality: '极高', qualityTier: 'exhigh', qualityDetail: 'MP3 320k', links: [
    { url: 'https://cdn.example.com/bad.m4s', headers: { Referer: 'https://www.bilibili.com/' } },
    { url: 'https://cdn2.example.com/good.m4s', headers: {} },
  ] });
  await until(() => cachedCalls.length === 1, 3000);
  assert.deepEqual(registered.map((r) => r.url), ['https://cdn.example.com/bad.m4s', 'https://cdn2.example.com/good.m4s']);
  assert.equal(registered[0].headers.Referer, 'https://www.bilibili.com/');
  assert.equal(audio.src, 'http://127.0.0.1:999/s/2');
  assert.equal(audio.paused, false);
  assert.equal(mod.guestUsingCached(), true);
  assert.equal(cachedCalls[0].shared, true);
  assert.equal(cachedCalls[0].source, 'shared');
  assert.ok(cachedCalls[0].url.startsWith('http://127.0.0.1:999/'));
  assert.ok(mod.guestStatusText().includes('房主共享直链'));
  assert.ok(!reqs.some((m) => m.t === 'src-req'), '共享直链成功后无需再请房主分片直传');
  mod.reset();
});

test('一起听卡顿与延迟修复契约：本机可解析到的低档音源优先直连，队列确认与定位可见', () => {
  const app = fs.readFileSync(path.join(ROOT, 'src/desktop/app.js'), 'utf8');
  assert.ok(!app.includes('st.fallback === true'), '不应因本机账号回退到较低档位就拒绝本机音源');
  assert.ok(app.includes('st.trial === true'), '试听片段不能当作本机完整音源，必须回落房主完整源');
  assert.ok(app.includes('TogetherCore.addPendingQueueAdd'), '听众点歌应写入待确认队列');
  assert.ok(app.includes('TogetherCore.mergePendingQueueAdds'), '房主队列快照应叠回未确认的乐观新增');
  assert.ok(app.includes('T.queueFocusUid = clean.uid'), '听众点歌应定位新歌');
  assert.match(app, /pos: base \+ pos/, '窗口化队列应以绝对索引发送点歌位置');
  assert.match(app, /focusUid: T\.role === 'guest'/, '队列视图应向 Bento 暴露待定位歌曲');
  const bento = fs.readFileSync(path.join(ROOT, 'src/desktop/modules/together-bento.js'), 'utf8');
  assert.ok(bento.includes('tg-q-sep') && bento.includes('view.focusUid'), '队列折叠时应额外显示刚添加的歌曲行');
  assert.match(app, /app\.js 行数|T\.pathRtt/);
});

test('一起听直传：分片发送受浅水位约束，高延迟积压时不让 ping / 队列指令排在大量分片后面', async () => {
  const data = new Uint8Array(3 * 16384 + 123);
  for (let i = 0; i < data.length; i++) data[i] = (i * 7) & 0xff;
  const { fetchSource } = makeSourceFetch(data);
  let buffered = 300 * 1024;
  const msgs = [];
  const bins = [];
  const conn = { open: true, send(o) { msgs.push(o); }, sendBinary(b) { bins.push(new Uint8Array(b)); }, bufferedAmount: () => buffered };
  const mod = createTogetherSourceTransfer({
    getHostSource: () => ({ uid: 'u1', url: 'http://source.test/song.mp3', quality: '极高', qualityTier: 'exhigh', qualityDetail: 'MP3 320k', name: 'song.mp3', duration: 180 }),
    getHostRoom: () => 'room-fast', getHostRoomKey: () => 'secret', fetch: fetchSource,
  });
  mod.hostOnRequest({ conn }, { t: 'src-req', uid: 'u1' });
  await until(() => msgs.some((m) => m.t === 'src-meta'));
  await wait(50);
  assert.equal(msgs.find((m) => m.t === 'src-meta').uid, 'u1');
  assert.equal(bins.length, 0, '发送缓冲高于浅水位时不应继续堆分片');
  assert.ok(conn.bufferedAmount() > 4 * 1024);
  buffered = 0;
  await until(() => msgs.some((m) => m.t === 'src-end'), 4000);
  assert.equal(bins.length, Math.ceil(data.length / 16384));
  assert.ok(bins.every((b) => b.byteLength <= 16384));
  mod.reset();
});

test('一起听边收边播：MSE 播放欠载时自动回落实时流，不再把声音卡在等待上', async () => {
  const size = 4 * 16384;
  const chunk = new Uint8Array(16384);
  for (let i = 0; i < chunk.length; i++) chunk[i] = (i * 5) & 0xff;
  let sbInstance = null;
  class MockSB {
    constructor() {
      this.updating = false; this.appended = 0; this.listeners = {};
      this.buffered = { length: 1, start: () => 0, end: () => this.appended / 8000 };
    }
    addEventListener(ev, fn) { (this.listeners[ev] || (this.listeners[ev] = [])).push(fn); }
    appendBuffer(u8) {
      this.appended += u8.byteLength; this.updating = true;
      setTimeout(() => { this.updating = false; (this.listeners.updateend || []).forEach((fn) => fn()); }, 0);
    }
  }
  class MockMS {
    static isTypeSupported(t) { return t === 'audio/mpeg'; }
    constructor() {
      this.listeners = {}; this.readyState = 'closed';
      setTimeout(() => { this.readyState = 'open'; (this.listeners.sourceopen || []).forEach((fn) => fn()); }, 0);
    }
    addEventListener(ev, fn) { (this.listeners[ev] || (this.listeners[ev] = [])).push(fn); }
    addSourceBuffer(type) { this.sb = new MockSB(type); sbInstance = this.sb; return this.sb; }
    endOfStream() { this.ended = true; }
  }
  const audio = makeAudio();
  const savedRemote = { id: 'remote-stream', getAudioTracks: () => [{ readyState: 'live' }] };
  audio.srcObject = savedRemote;
  const cachedCalls = [];
  const reqs = [];
  const mod = createTogetherSourceTransfer({
    getGuestSongUid: () => 'u1', isGuestActive: () => true, isGuestPlaying: () => true,
    getGuestConn: () => ({ open: true, sendBinary() {}, send(o) { reqs.push(o); } }),
    getGuestAudio: () => audio, getGuestPositionSec: () => 0,
    applyGuestVolume: () => {}, refreshTogetherUi: () => {}, toast: () => {},
    MediaSource: MockMS,
    mseUnderrunMs: 40,
    createObjectUrl: () => 'blob:mse-underrun',
    revokeObjectUrl: () => {},
    onGuestCached: (e) => cachedCalls.push(e),
  });
  mod.guestOnState({ uid: 'u1' }, true);
  mod.guestOnControl({ t: 'src-meta', sid: 's1', uid: 'u1', size, mime: 'audio/mpeg', duration: 5, quality: '极高', qualityTier: 'exhigh', qualityDetail: 'MP3 320k' });
  mod.guestOnBinary(chunk.slice().buffer);
  mod.guestOnBinary(chunk.slice().buffer);
  await until(() => audio.src === 'blob:mse-underrun' && audio.playCalls >= 1);
  assert.equal(mod.guestUsingCached(), true);
  assert.ok(sbInstance);
  audio.readyState = 2; // 模拟 MSE 缓冲耗尽进入等待
  audio.fire('waiting');
  await wait(85);
  await until(() => audio.srcObject === savedRemote && mod.guestUsingCached() === false);
  assert.equal(audio.src, '', '回落时不应继续把 <audio> 指向已经失败的 MSE URL');
  mod.reset();
});
