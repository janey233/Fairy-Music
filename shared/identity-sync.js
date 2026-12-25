/**
 * Fairy Music 跨设备身份同步与接力运行时（桌面 / 安卓共用，Node 单测可注入模拟总线）
 * 传输：基于 TgSignal.openMesh（公共 MQTT 多 Broker），但所有内层业务消息均经
 *      分组 identityKey（或一次性配对码派生密钥）AES-256-GCM 加密 + Topic 哈希化，
 *      Broker 无法读取任何账号 Cookie、收藏或房间密钥。
 */
'use strict';

import {
  randomHex,
  sha256HexSync,
  encryptJsonEnvelope,
  decryptJsonEnvelope,
  chunkStringSafe,
  ChunkAssembler,
} from './together-core.js';
import {
  createIdentityState,
  normalizeIdentityState,
  selfMemberFromState,
  mergeDeviceRegistry,
  applyIdentityGroupGrant,
  mergeAccountsMaps,
  sanitizePlaybackSnapshot,
} from './identity-core.js';

export const SYNC_BUS_PREFIX = 'fairymusic/isync/v2/';
export const PAIR_BUS_PREFIX = 'fairymusic/ipair/v2/';

export function groupBusTopic(identityKey) {
  return SYNC_BUS_PREFIX + sha256HexSync('isync-bus:' + String(identityKey)).slice(0, 28);
}

export function pairBusTopic(code) {
  return PAIR_BUS_PREFIX + sha256HexSync('ipair-bus:' + String(code)).slice(0, 28);
}

export function pairSecretForCode(code) {
  return 'fairy-pair-secret-v1:' + String(code).trim();
}

export function parsePairCode(raw) {
  const s = String(raw || '').trim();
  if (/^\d{6}$/.test(s)) return s;
  const m = s.match(/[?&]code=(\d{6})/) || s.match(/\b(\d{6})\b/);
  return m ? m[1] : '';
}

export function buildPairQrUrl(code) {
  return 'fairymusic://pair?code=' + encodeURIComponent(String(code || ''));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class IdentitySyncManager {
  /**
   * @param {object} deps
   *  openMesh(topic, handlers) -> bus
   *  loadIdentity() -> raw saved state
   *  saveIdentity(state) -> void|Promise（调用方负责持久化）
   *  deviceMeta() -> { kind, name, model }
   *  getAccountsBundle() -> Promise<{[pf]:{cookie,updatedAt,meta}}>
   *  applyAccountsBundle(mergedMap) -> Promise<number>（应用差异并返回写入的平台数）
   *  getLibraryBundle() -> Promise<{favorites,localPlaylists,recent,history}>
   *  applyLibraryBundle(incoming) -> Promise<{bundle, summary}>
   *  getSessionSnapshot() -> object（当前播放/一起听快照）
   *  applyHandoff(payload) -> Promise<{ok:boolean, message?:string}>
   *  stopLocalPlayback() -> void（接力成功后本机停止播放）
   *  onStateChange(stateView) -> void（UI 刷新回调，内部已防抖）
   *  toast(text) -> void
   */
  constructor(deps) {
    this.deps = deps || {};
    this.seq = 0;
    this.bootId = randomHex(6);
    this.running = false;
    this.identity = normalizeIdentityState((deps.loadIdentity && deps.loadIdentity()) || null, (deps.deviceMeta && deps.deviceMeta().kind) || 'desktop');
    this.bus = null;
    this.seenAt = Object.create(null);
    this.lastSeqByDevice = Object.create(null);
    this.lastBootByDevice = Object.create(null);
    this.remoteSessions = Object.create(null);
    this.assembler = new ChunkAssembler();
    this._persistTimer = 0;
    this._uiTimer = 0;
    this._syncChain = Promise.resolve();
    this._pendingHandoffs = new Map();
    this._seenHandoffs = new Set();
    this._lastSessionSig = '';
    this._lastSessionSentAt = 0;
    this._tickTimer = 0;
    this._pair = null; // { role, code, bus, timer, grantTimer, resolveDone }
  }

  async start() {
    if (this.running) return;
    this.running = true;
    // 首次启动或设置中尚无完整凭证时，写回独立身份凭证
    const had = !!(this.deps.loadIdentity && this.deps.loadIdentity() && this.deps.loadIdentity().deviceId);
    if (!had || !this.identity.members[this.identity.deviceId]) {
      await this.persistNow();
    }
    this.openGroupBus();
    this._tickTimer = setInterval(() => { this.tick(); }, 3500);
  }

  async persistNow() {
    if (!this.deps.saveIdentity) return;
    try {
      const clean = normalizeIdentityState(this.identity, this.identity.deviceKind);
      clean.updatedAt = Date.now();
      this.identity = clean;
      await this.deps.saveIdentity(this.identity);
    } catch { /* ignore */ }
  }

  schedulePersist() {
    if (this._persistTimer) return;
    this._persistTimer = setTimeout(() => {
      this._persistTimer = 0;
      this.persistNow();
    }, 6000);
    if (this._persistTimer && typeof this._persistTimer.unref === 'function') this._persistTimer.unref();
  }

  emitState(immediate = false) {
    if (!this.deps.onStateChange) return;
    if (immediate) {
      if (this._uiTimer) { clearTimeout(this._uiTimer); this._uiTimer = 0; }
      try { this.deps.onStateChange(this.getViewState()); } catch { /* ignore */ }
      return;
    }
    if (this._uiTimer) return;
    this._uiTimer = setTimeout(() => {
      this._uiTimer = 0;
      try { this.deps.onStateChange(this.getViewState()); } catch { /* ignore */ }
    }, 350);
  }

  openGroupBus() {
    if (this.bus) { try { this.bus.close(); } catch { /* ignore */ } this.bus = null; }
    const key = this.identity.identityKey;
    const topic = groupBusTopic(key);
    const openMesh = this.deps.openMesh;
    if (typeof openMesh !== 'function') return;
    this.bus = openMesh(topic, {
      encrypt: (plain) => encryptJsonEnvelope(key, plain, topic),
      decrypt: (wire) => decryptJsonEnvelope(key, wire, topic),
      onReady: () => {
        this.sendMessage('hello', { device: selfMemberFromState(this.identity), reply: true }, { throttleKey: 'hello-ready' });
      },
      onMessage: (msg) => this.handleEncryptedPlain(msg),
    });
    setTimeout(() => {
      if (this.running) this.sendMessage('hello', { device: selfMemberFromState(this.identity), reply: true });
    }, 500);
  }

  /**
   * 大逻辑消息统一走 JSON 序列化 + 48K 分片；单条也会作为 'm' 包封装，
   * 外层再由 openMesh 做 AES-GCM 加密（保证分片头也不会暴露成员 uid）
   */
  async sendEnvelope(envObj) {
    if (!this.bus) return false;
    const str = JSON.stringify(envObj);
    const parts = chunkStringSafe(str, 40000);
    if (parts.length === 1) {
      this.bus.publish({ kind: 'm', payload: parts[0] });
      return true;
    }
    const gid = randomHex(8);
    for (let i = 0; i < parts.length; i++) {
      this.bus.publish({ kind: 'chunk', gid, i, n: parts.length, part: parts[i] });
      if (i + 1 < parts.length) await sleep(10);
    }
    return true;
  }

  handleEncryptedPlain(plain) {
    if (!plain || typeof plain !== 'object') return;
    if (plain.kind === 'chunk') {
      const full = this.assembler.add(plain.gid, plain.i, plain.n, plain.part);
      if (full != null) this.dispatchJsonString(full);
      return;
    }
    if (plain.kind === 'm' && typeof plain.payload === 'string') {
      this.dispatchJsonString(plain.payload);
    }
  }

  dispatchJsonString(str) {
    let msg = null;
    try { msg = JSON.parse(str); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    if (msg.identityId && msg.identityId !== this.identity.identityId) return;
    const from = String(msg.fromDevice || '');
    if (!from || from === this.identity.deviceId) return;
    // 防重放：同 bootId 下 senderSeq 必须递增；跨进程重启 bootId 变化则自动重置
    const seq = Number(msg.senderSeq) || 0;
    const lastBoot = this.lastBootByDevice[from];
    const lastSeq = this.lastSeqByDevice[from] || 0;
    if (lastBoot === msg.bootId && seq <= lastSeq) return;
    this.lastBootByDevice[from] = msg.bootId;
    this.lastSeqByDevice[from] = seq;
    this.seenAt[from] = Date.now();
    if (msg.target && msg.target !== this.identity.deviceId) return;

    const mySelf = selfMemberFromState(this.identity);
    if (msg.device && msg.device.deviceId === from) {
      const dm = { ...msg.device, deviceId: from, lastSeenAt: Date.now() };
      const merged = mergeDeviceRegistry(this.identity.members, { [from]: dm }, mySelf);
      if (JSON.stringify(merged) !== JSON.stringify(this.identity.members)) {
        this.identity.members = merged;
        this.schedulePersist();
      }
    }

    switch (msg.t) {
      case 'hello': {
        if (msg.reply) this.sendMessage('hello', { device: mySelf, registry: this.identity.members, reply: false });
        this.emitState(false);
        break;
      }
      case 'sync-bundle': {
        this.enqueueSync(() => this.processSyncBundle(msg));
        break;
      }
      case 'session': {
        const snap = sanitizePlaybackSnapshot(msg.snapshot || {});
        snap.together = snap.together; // 已按纯函数过滤（roomKey 只存在于端到端加密内层）
        this.remoteSessions[from] = { ...snap, deviceName: (this.identity.members[from] && this.identity.members[from].name) || '' };
        this.emitState(false);
        break;
      }
      case 'handoff': {
        this.handleIncomingHandoff(msg).catch(() => {});
        break;
      }
      case 'handoff-ack': {
        const p = this._pendingHandoffs.get(String(msg.handoffId || ''));
        if (p) {
          this._pendingHandoffs.delete(String(msg.handoffId || ''));
          clearTimeout(p.timer);
          if (msg.ok && msg.pauseSender !== false && this.deps.stopLocalPlayback) {
            try { this.deps.stopLocalPlayback(); } catch { /* ignore */ }
          }
          p.resolve({ ok: !!msg.ok, message: String(msg.message || '') });
        } else if (msg.ok && msg.pauseSender !== false && this.deps.stopLocalPlayback) {
          try { this.deps.stopLocalPlayback(); } catch { /* ignore */ }
        }
        break;
      }
      default:
        break;
    }
  }

  sendMessage(t, fields, opts = {}) {
    if (!this.running) return Promise.resolve(false);
    if (opts.throttleKey) {
      const now = Date.now();
      if (this._lastThrottle && this._lastThrottle[opts.throttleKey] && now - this._lastThrottle[opts.throttleKey] < 1500) return Promise.resolve(false);
      this._lastThrottle = Object.assign({}, this._lastThrottle || {}, { [opts.throttleKey]: now });
    }
    const env = {
      v: 1,
      t,
      ...fields,
      fromDevice: this.identity.deviceId,
      identityId: this.identity.identityId,
      senderSeq: ++this.seq,
      bootId: this.bootId,
    };
    return this.sendEnvelope(env);
  }

  enqueueSync(fn) {
    const run = this._syncChain.then(() => fn()).catch(() => {});
    this._syncChain = run;
    return run;
  }

  async processSyncBundle(msg) {
    if (msg.target && msg.target !== this.identity.deviceId) return;
    const bundle = msg.bundle && typeof msg.bundle === 'object' ? msg.bundle : {};
    // 1) 平台凭证合并与本地写入
    let afterAccounts = {};
    let appliedAccounts = 0;
    try {
      const localA = this.deps.getAccountsBundle ? await this.deps.getAccountsBundle() : {};
      const mergedA = mergeAccountsMaps(localA, bundle.accounts || {});
      if (this.deps.applyAccountsBundle) appliedAccounts = (await this.deps.applyAccountsBundle(mergedA)) || 0;
      afterAccounts = this.deps.getAccountsBundle ? await this.deps.getAccountsBundle() : mergedA;
    } catch { /* ignore */ }
    // 2) 收藏 / 歌单 / 最近 / 历史合并
    let afterLib = { favorites: [], localPlaylists: [], recent: [], history: [] };
    try {
      if (this.deps.applyLibraryBundle) {
        const r = await this.deps.applyLibraryBundle(bundle.library || {});
        afterLib = (r && r.bundle) || afterLib;
      } else if (this.deps.getLibraryBundle) afterLib = await this.deps.getLibraryBundle();
    } catch { /* ignore */ }

    if (msg.replyRequested && msg.deviceId !== this.identity.deviceId) {
      await this.sendMessage('sync-bundle', {
        target: msg.fromDevice,
        device: selfMemberFromState(this.identity),
        replyRequested: false,
        bundle: { accounts: afterAccounts, library: afterLib },
      });
    }
    this.emitState(true);
    if (this.deps.onSyncCompleted) {
      try { this.deps.onSyncCompleted({ appliedAccounts }); } catch { /* ignore */ }
    }
  }

  /** 手动一键双向同步：向指定设备或全组广播本地资料并请求对方合并后回传 */
  async syncAllNow(targetDeviceId = '') {
    if (!this.running) return false;
    const accounts = this.deps.getAccountsBundle ? await this.deps.getAccountsBundle() : {};
    const library = this.deps.getLibraryBundle ? await this.deps.getLibraryBundle() : { favorites: [], localPlaylists: [], recent: [], history: [] };
    await this.sendMessage('sync-bundle', {
      target: targetDeviceId || '',
      device: selfMemberFromState(this.identity),
      replyRequested: true,
      bundle: { accounts, library },
    });
    return true;
  }

  tick() {
    if (!this.running) return;
    const now = Date.now();
    // 每 12 秒心跳一次保活设备列表在线状态；播放或队列变化时立即广播会话快照
    if (!this._lastTickAt || now - this._lastTickAt >= 12000) {
      this._lastTickAt = now;
      this.sendMessage('hello', { device: selfMemberFromState(this.identity), reply: false });
    }
    if (now - this._lastSessionSentAt >= 3500 && this.deps.getSessionSnapshot) {
      let raw = null;
      try { raw = this.deps.getSessionSnapshot(); } catch { return; }
      const snap = sanitizePlaybackSnapshot(raw || {});
      const sig = JSON.stringify({ p: snap.playing || snap.isPlaying, pos: Math.round(snap.positionSec), q: snap.queue.map((x) => x.uid).join(','), i: snap.index, t: snap.together ? snap.together.room + ':' + snap.together.positionSec.toFixed(0) : '' });
      if (sig !== this._lastSessionSig || now - this._lastSessionSentAt >= 9000) {
        this._lastSessionSig = sig;
        this._lastSessionSentAt = now;
        snap.seq = ++this.seq;
        snap.updatedAt = now;
        this.sendMessage('session', { snapshot: snap });
      }
    }
  }

  getViewState() {
    const now = Date.now();
    const members = mergeDeviceRegistry(this.identity.members, {}, selfMemberFromState(this.identity, now));
    const list = Object.keys(members).map((id) => {
      const m = members[id];
      return {
        ...m,
        isSelf: id === this.identity.deviceId,
        online: id === this.identity.deviceId ? true : (now - Math.max(m.lastSeenAt || 0, this.seenAt[id] || 0) < 22000),
        session: this.remoteSessions[id] || null,
      };
    }).sort((a, b) => (a.isSelf === b.isSelf ? (b.online - a.online || a.name.localeCompare(b.name)) : (a.isSelf ? -1 : 1)));
    return {
      deviceId: this.identity.deviceId,
      identityId: this.identity.identityId,
      bound: this.identity.bound || list.length > 1,
      deviceName: this.identity.deviceName,
      deviceKind: this.identity.deviceKind,
      members: list,
      pairCode: this._pair ? this._pair.code : '',
      pairHost: this._pair ? { code: this._pair.code, role: this._pair.role } : null,
    };
  }

  /* ---------------- 配对与凭证统一 ---------------- */
  startPairHost() {
    this.closePair();
    const arr = new Uint32Array(1);
    if (globalThis.crypto && globalThis.crypto.getRandomValues) globalThis.crypto.getRandomValues(arr);
    const code = String(100000 + ((arr[0] || Math.floor(Math.random() * 1000000)) % 900000));
    const pkey = pairSecretForCode(code);
    const topic = pairBusTopic(code);
    if (typeof this.deps.openMesh !== 'function') return { ok: false, error: '信令组件不可用' };
    const pair = { role: 'host', code, closed: false };
    const bus = this.deps.openMesh(topic, {
      encrypt: (obj) => encryptJsonEnvelope(pkey, obj, topic),
      decrypt: (wire) => decryptJsonEnvelope(pkey, wire, topic),
      onMessage: (msg) => {
        if (!msg || msg.kind !== 'pair-req') return;
        const did = String(msg.deviceId || '');
        if (!/^[A-Za-z0-9_-]{6,64}$/.test(did) || did === this.identity.deviceId) return;
        const now = Date.now();
        const dm = {
          deviceId: did,
          name: String(msg.deviceName || '新设备').slice(0, 24),
          kind: msg.kind2 === 'android' || msg.deviceKind === 'android' ? 'android' : 'desktop',
          model: String(msg.model || '').slice(0, 48),
          addedAt: Number(msg.joinedAt) || now,
          lastSeenAt: now,
        };
        this.identity.members = mergeDeviceRegistry(this.identity.members, { [did]: dm }, selfMemberFromState(this.identity));
        this.identity.bound = true;
        this.identity.updatedAt = now;
        this.persistNow().then(() => this.emitState(true));
        const grantMsg = {
          kind: 'pair-grant',
          toDeviceId: did,
          grant: {
            identityId: this.identity.identityId,
            identityKey: this.identity.identityKey,
            members: this.identity.members,
          },
        };
        bus.publish(grantMsg);
        setTimeout(() => { if (!pair.closed) bus.publish(grantMsg); }, 900);
        setTimeout(() => { if (!pair.closed) bus.publish(grantMsg); }, 2100);
      },
    });
    pair.bus = bus;
    pair.expireTimer = setTimeout(() => { if (this._pair === pair) this.closePair(); }, 180000);
    this._pair = pair;
    this.emitState(true);
    return { ok: true, code };
  }

  joinPair(rawCode) {
    const code = parsePairCode(rawCode);
    if (!/^\d{6}$/.test(code)) return { ok: false, error: '请输入 6 位数字配对码', message: '请输入 6 位数字配对码' };
    this.closePair();
    const pkey = pairSecretForCode(code);
    const topic = pairBusTopic(code);
    if (typeof this.deps.openMesh !== 'function') return { ok: false, error: '信令组件不可用' };
    const pair = { role: 'joiner', code, closed: false, done: false };
    const me = selfMemberFromState(this.identity);
    const bus = this.deps.openMesh(topic, {
      encrypt: (obj) => encryptJsonEnvelope(pkey, obj, topic),
      decrypt: (wire) => decryptJsonEnvelope(pkey, wire, topic),
      onReady: () => {
        if (!pair.done) bus.publish({ kind: 'pair-req', deviceId: me.deviceId, deviceName: me.name, deviceKind: me.kind, model: me.model, joinedAt: me.addedAt });
      },
      onMessage: (msg) => {
        if (!msg || msg.kind !== 'pair-grant' || pair.done) return;
        if (msg.toDeviceId && msg.toDeviceId !== this.identity.deviceId) return;
        pair.done = true;
        const beforeKey = this.identity.identityKey;
        this.identity = applyIdentityGroupGrant(this.identity, msg.grant || {});
        this.persistNow().then(async () => {
          if (beforeKey !== this.identity.identityKey || this.running) this.openGroupBus();
          this.emitState(true);
          this.sendMessage('hello', { device: selfMemberFromState(this.identity), reply: true });
          await sleep(400);
          this.syncAllNow().catch(() => {});
        });
        if (this.deps.toast) this.deps.toast('已与另一台设备统一身份凭证');
        this.closePairSoon();
      },
    });
    pair.bus = bus;
    const sendReq = () => { if (!pair.done && !pair.closed) bus.publish({ kind: 'pair-req', deviceId: me.deviceId, deviceName: me.name, deviceKind: me.kind, model: me.model, joinedAt: me.addedAt }); };
    sendReq();
    pair.reqTimer = setInterval(sendReq, 2800);
    pair.expireTimer = setTimeout(() => {
      if (this._pair === pair) {
        if (!pair.done && this.deps.toast) this.deps.toast('配对超时：请确认另一台设备也在「生成绑定码」页面并网络可访问');
        this.closePair();
      }
    }, 90000);
    this._pair = pair;
    this.emitState(true);
    return { ok: true, code };
  }

  closePairSoon() {
    const pair = this._pair;
    setTimeout(() => { if (this._pair === pair) this.closePair(); }, 1200);
  }

  closePair() {
    const p = this._pair;
    if (!p) return;
    p.closed = true;
    clearInterval(p.reqTimer);
    clearTimeout(p.expireTimer);
    try { p.bus && p.bus.close(); } catch { /* ignore */ }
    this._pair = null;
    this.emitState(true);
  }

  async setDeviceName(name) {
    const clean = String(name || '').trim().replace(/[<>]/g, '').slice(0, 24);
    if (!clean) return false;
    this.identity.deviceName = clean;
    await this.persistNow();
    this.sendMessage('hello', { device: selfMemberFromState(this.identity), reply: false });
    this.emitState(true);
    return true;
  }

  /** 解绑本机：恢复本机独立身份，不影响其他已配对设备继续使用原分组 */
  async unbindLocal() {
    const fresh = createIdentityState(this.identity.deviceKind, this.identity.deviceName);
    this.identity.identityId = fresh.identityId;
    this.identity.identityKey = fresh.identityKey;
    this.identity.bound = false;
    this.identity.members = { [this.identity.deviceId]: selfMemberFromState(this.identity) };
    this.remoteSessions = Object.create(null);
    this.seenAt = Object.create(null);
    await this.persistNow();
    this.openGroupBus();
    this.emitState(true);
  }

  /* ---------------- 跨设备接力 ---------------- */
  async requestHandoff(targetDeviceId, kind = 'play', opts = {}) {
    if (!targetDeviceId || !this.deps.getSessionSnapshot) return { ok: false, message: '无可用目标设备' };
    const snap = sanitizePlaybackSnapshot(this.deps.getSessionSnapshot());
    const handoffId = randomHex(8);
    const pauseSender = kind === 'release' ? false : (opts.pauseSender !== false);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this._pendingHandoffs.delete(handoffId);
        resolve({ ok: false, message: '目标设备响应超时，请确认它正在前台运行 Fairy Music' });
      }, 12000);
      this._pendingHandoffs.set(handoffId, { resolve, timer });
      this.sendMessage('handoff', {
        target: targetDeviceId,
        handoffId,
        kind,
        playback: snap,
        together: snap.together,
        pauseSender,
      });
    });
  }

  async handleIncomingHandoff(msg) {
    const hid = String(msg.handoffId || '');
    if (!hid || this._seenHandoffs.has(hid)) return;
    this._seenHandoffs.add(hid);
    if (this._seenHandoffs.size > 200) this._seenHandoffs.delete(this._seenHandoffs.values().next().value);
    const pauseSender = msg.kind !== 'release' && msg.pauseSender !== false;
    let res = { ok: false, message: '目标设备未实现接力' };
    try {
      if (msg.kind === 'release') {
        if (this.deps.releaseTogether) await this.deps.releaseTogether();
        else if (this.deps.stopLocalPlayback) this.deps.stopLocalPlayback();
        res = { ok: true, message: '源设备已释放一起听播放' };
      } else if (this.deps.applyHandoff) {
        res = await this.deps.applyHandoff({ kind: msg.kind || 'play', playback: sanitizePlaybackSnapshot(msg.playback || {}), together: msg.together || null });
      }
    } catch (e) {
      res = { ok: false, message: String((e && e.message) || '接力失败') };
    }
    this.sendMessage('handoff-ack', {
      target: msg.fromDevice,
      handoffId: hid,
      ok: !!(res && res.ok),
      message: (res && res.message) || '',
      pauseSender,
    });
  }

  dispose() {
    this.running = false;
    clearInterval(this._tickTimer);
    clearTimeout(this._persistTimer);
    clearTimeout(this._uiTimer);
    this.closePair();
    if (this.bus) { try { this.bus.close(); } catch { /* ignore */ } this.bus = null; }
    for (const p of this._pendingHandoffs.values()) { clearTimeout(p.timer); p.resolve({ ok: false, message: '已关闭' }); }
    this._pendingHandoffs.clear();
  }
}
