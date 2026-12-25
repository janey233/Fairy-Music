import test from 'node:test';
import assert from 'node:assert/strict';
import { randomHex } from '../../shared/together-core.js';
import {
  createIdentityState,
  normalizeIdentityState,
  applyIdentityGroupGrant,
  mergeDeviceRegistry,
  mergeAccountsMaps,
  pickAccountsToWrite,
  sanitizePlaybackSnapshot,
} from '../../shared/identity-core.js';
import { IdentitySyncManager } from '../../shared/identity-sync.js';

test('独立设备凭证与统一身份凭证分离：绑定后 deviceId/deviceSecret 不变，identityId/identityKey 统一', () => {
  const a = createIdentityState('desktop', '客厅电脑');
  const b = createIdentityState('android', '我的手机');
  assert.notEqual(a.deviceId, b.deviceId);
  assert.notEqual(a.deviceSecret, b.deviceSecret);
  assert.notEqual(a.identityId, b.identityId);
  const bBound = applyIdentityGroupGrant(b, { identityId: a.identityId, identityKey: a.identityKey, members: { [a.deviceId]: { deviceId: a.deviceId, name: '客厅电脑', kind: 'desktop' } } });
  assert.equal(bBound.deviceId, b.deviceId, '手机自身设备 ID 在统一凭证后必须保持不变');
  assert.equal(bBound.deviceSecret, b.deviceSecret, '手机自身设备密钥不变');
  assert.equal(bBound.identityId, a.identityId, '统一身份凭证 ID 对齐');
  assert.equal(bBound.identityKey, a.identityKey, '统一身份组密钥对齐');
});

test('设备名册与账号 Cookie 合并满足交换律、幂等与确定性', () => {
  const a = createIdentityState('desktop', '电脑');
  const b = createIdentityState('android', '手机');
  const m1 = mergeDeviceRegistry(a.members, b.members, null);
  const m2 = mergeDeviceRegistry(b.members, a.members, null);
  assert.equal(JSON.stringify(m1), JSON.stringify(m2));

  const accA = { netease: { cookie: 'MUSIC_U=aaa', updatedAt: 100 }, qq: { cookie: 'qqA', updatedAt: 200 } };
  const accB = { netease: { cookie: 'MUSIC_U=bbb', updatedAt: 300 }, kugou: { cookie: 'kgB', updatedAt: 50 } };
  const r1 = mergeAccountsMaps(accA, accB);
  const r2 = mergeAccountsMaps(accB, accA);
  assert.deepEqual(r1, r2, '账号合并必须双端收敛');
  assert.equal(r1.netease.cookie, 'MUSIC_U=bbb', '较新的 Cookie 获胜');
  assert.equal(r1.qq.cookie, 'qqA');
  assert.equal(r1.kugou.cookie, 'kgB');

  const toWrite = pickAccountsToWrite({ netease: 'MUSIC_U=bbb', qq: 'oldQQ', kugou: 'kgB' }, r1);
  assert.deepEqual(toWrite.map((x) => x.platform), ['qq']);
});

test('播放快照清洗限制队列长度并提取一起听信息', () => {
  const q = Array.from({ length: 120 }, (_, i) => ({ platform: 'netease', id: i + 1, title: '歌' + i }));
  const s = sanitizePlaybackSnapshot({ positionSec: 45.2, queue: q, index: 3, isPlaying: true, together: { role: 'guest', room: 'a2b3c4', roomKey: 'secretkey123456' } });
  assert.equal(s.queue.length, 80);
  assert.equal(s.index, 3);
  assert.equal(s.song.title, '歌3');
  assert.equal(s.together.room, 'A2B3C4');
  assert.equal(s.together.roomKey, 'secretkey123456');
});

/** 构造内存中的模拟 TgSignal.openMesh（支持 encrypt/decrypt 合同与异步分发） */
function createMockHub() {
  const rooms = new Map(); // topic -> Set<endpoint>
  return {
    openMesh(topic, handlers) {
      const ep = { topic, handlers, closed: false, inbox: Promise.resolve() };
      if (!rooms.has(topic)) rooms.set(topic, new Set());
      rooms.get(topic).add(ep);
      setTimeout(() => { if (!ep.closed && handlers.onReady) handlers.onReady(); }, 5);
      return {
        publish(obj) {
          if (ep.closed) return false;
          const wireInner = { ...obj, mid: randomHex(10), ts: Date.now() };
          for (const other of rooms.get(topic) || []) {
            if (other === ep || other.closed) continue;
            other.inbox = other.inbox.then(async () => {
              if (other.closed) return;
              if (typeof handlers.encrypt === 'function' && typeof other.handlers.decrypt === 'function') {
                try {
                  const env = await handlers.encrypt(wireInner);
                  const wire = { v: 1, enc: 1, mid: wireInner.mid, iv: env.iv, ct: env.ct };
                  const plain = await other.handlers.decrypt(wire);
                  if (plain && plain.mid === wire.mid) other.handlers.onMessage(plain);
                } catch { /* ignore */ }
              } else {
                other.handlers.onMessage(wireInner);
              }
            });
          }
          return true;
        },
        close() {
          ep.closed = true;
          if (rooms.get(topic)) rooms.get(topic).delete(ep);
        },
      };
    },
  };
}

function makePeerRuntime({ kind, name, initialCookies, initialLikes }) {
  const hub = createMockHubShared;
  let identityStore = null;
  const local = {
    cookies: { ...initialCookies },
    likes: new Set(initialLikes),
    appliedHandoffs: [],
    stoppedCount: 0,
  };
  const mgr = new IdentitySyncManager({
    openMesh: hub.openMesh,
    loadIdentity: () => identityStore,
    saveIdentity: (st) => { identityStore = JSON.parse(JSON.stringify(st)); },
    getAccountsBundle: async () => {
      const out = {};
      for (const [pf, cookie] of Object.entries(local.cookies)) out[pf] = { cookie, updatedAt: cookie.startsWith('NEW') ? 500 : 100 };
      return out;
    },
    applyAccountsBundle: async (merged) => {
      for (const [pf, v] of Object.entries(merged)) if (local.cookies[pf] !== v.cookie) local.cookies[pf] = v.cookie;
      return Object.keys(merged).length;
    },
    getLibraryBundle: async () => ({ favorites: Array.from(local.likes).map((uid) => ({ uid })), localPlaylists: [] }),
    applyLibraryBundle: async (inc) => {
      for (const s of inc.favorites || []) if (s && s.uid) local.likes.add(String(s.uid));
      return { bundle: { favorites: Array.from(local.likes).map((uid) => ({ uid })), localPlaylists: [] } };
    },
    getSessionSnapshot: () => ({ isPlaying: true, positionSec: 61, queue: [{ platform: 'netease', id: 1, title: '稻香' }], index: 0, together: { role: 'guest', room: 'AB12CD', roomKey: 'rk123456789' } }),
    applyHandoff: async (p) => { local.appliedHandoffs.push(p); return { ok: true, message: '已开始播放' }; },
    stopLocalPlayback: () => { local.stoppedCount += 1; },
    deviceMeta: () => ({ kind, name }),
  });
  return { mgr, local, getSaved: () => identityStore };
}

const createMockHubShared = createMockHub();

const waitUntil = async (fn, timeoutMs = 4000) => {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return fn();
};

test('端到端：双设备配对统一凭证 → 双向同步账号与收藏 → 跨设备接力并暂停源设备', async () => {
  const A = makePeerRuntime({ kind: 'desktop', name: '电脑', initialCookies: { netease: 'MUSIC_U=PC' }, initialLikes: ['netease:11', 'netease:12'] });
  const B = makePeerRuntime({ kind: 'android', name: '手机', initialCookies: { qq: 'NEW_QQ_MOBILE' }, initialLikes: ['netease:22'] });
  const saved = [];
  try {
    A.mgr.start(); B.mgr.start();
    const host = A.mgr.startPairHost();
    assert.equal(host.ok, true);
    const join = B.mgr.joinPair(host.code);
    assert.equal(join.ok, true);

    const ok = await waitUntil(() => A.mgr.identity.bound && B.mgr.identity.bound && B.mgr.identity.identityKey === A.mgr.identity.identityKey && Object.keys(A.mgr.identity.members).length === 2 && Object.keys(B.mgr.identity.members).length === 2);
    assert.equal(ok, true, '两台设备应完成凭证统一并互相登记名册');
    assert.notEqual(A.mgr.identity.deviceId, B.mgr.identity.deviceId);
    assert.equal(A.mgr.identity.identityId, B.mgr.identity.identityId);

    await new Promise((r) => setTimeout(r, 350));
    await A.mgr.syncAllNow();
    const converged = await waitUntil(() => B.local.cookies.netease === 'MUSIC_U=PC' && A.local.cookies.qq === 'NEW_QQ_MOBILE' && A.local.likes.has('netease:22') && B.local.likes.has('netease:11'));
    assert.equal(converged, true, '平台 Cookie 与收藏歌单必须双向合并到双端');

    const bId = B.mgr.identity.deviceId;
    const handResPromise = A.mgr.requestHandoff(bId, 'together');
    const handRes = await handResPromise;
    assert.equal(handRes.ok, true, '接力请求应收到目标成功回执');
    assert.equal(B.local.appliedHandoffs.length, 1);
    assert.equal(B.local.appliedHandoffs[0].together.room, 'AB12CD');
    assert.equal(B.local.appliedHandoffs[0].together.roomKey, 'rk123456789');
    assert.equal(A.local.stoppedCount >= 1, true, '目标确认接手后源设备自动停止本机播放');
  } finally {
    A.mgr.dispose();
    B.mgr.dispose();
    saved.length = 0;
  }
});
