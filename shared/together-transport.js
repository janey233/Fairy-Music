/**
 * 跨平台一起听传输纯内核（桌面 src/desktop/app.js 与安卓 src/android/app.js 共用）。
 * 统一此前双端各自维护且已出现细微漂移的 ICE 配置展开、Opus 低延迟 SDP、
 * 远端候选去重/早到队列以及重连退避计算。纯函数/纯类，零外部依赖，可在 Node 单测中直接验证。
 */

// 实测在毫秒级返回公网 srflx 映射的三个 STUN（剔除会把 ICE 收集拖慢到 8s+ 的慢节点）
export const ICE_STUN_SERVERS = Object.freeze([
  Object.freeze({ urls: 'stun:stun.chat.bilibili.com:3478' }),
  Object.freeze({ urls: 'stun:stun.cloudflare.com:3478' }),
  Object.freeze({ urls: 'stun:stun.l.google.com:19302' }),
]);

export const DEFAULT_RECONNECT_POLICY = Object.freeze({
  maxFastAttempts: 40,
  firstDelayMs: 1500,
  baseMs: 1200,
  maxBaseMs: 15000,
  minDelayMs: 800,
  maxExponent: 4,
  jitterSpread: 0.4, // ±20% 抖动
  slowKeepAliveDelayMs: 25000,
});

/**
 * 展开 TURN 列表：每个 URL 独立成条目（避免同条目混入坏 URL 拖累整体 ICE 服务器解析）。
 * 仅保留带完整 username/credential 的 turn:/turns: 条目。
 */
export function expandTurnServers(list) {
  const out = [];
  for (const item of list || []) {
    if (!item || !item.urls) continue;
    const urls = Array.isArray(item.urls) ? item.urls : [item.urls];
    for (const u of urls) {
      if (!/^turns?:/i.test(String(u))) continue;
      if (item.username && item.credential) {
        out.push({ urls: String(u), username: item.username, credential: item.credential });
      }
    }
  }
  return out;
}

/** 展开自建 STUN/TURN 列表：STUN 无需凭据，TURN 必须有完整凭据；按 URL 去重并保留顺序。 */
export function expandIceServers(list) {
  const out = [];
  const seen = new Set();
  for (const item of list || []) {
    if (!item || !item.urls) continue;
    const urls = Array.isArray(item.urls) ? item.urls : [item.urls];
    const username = item.username ? String(item.username) : '';
    const credential = item.credential ? String(item.credential) : '';
    for (const raw of urls) {
      const url = String(raw == null ? '' : raw).trim();
      if (!/^(?:stuns?|turns?):/i.test(url) || seen.has(url)) continue;
      const isTurn = /^turns?:/i.test(url);
      if (isTurn && (!username || !credential)) continue;
      seen.add(url);
      out.push(isTurn ? { urls: url, username, credential } : { urls: url });
    }
  }
  return out;
}

export function hasTurnServers(list) {
  return expandIceServers(list).some((s) => /^turns?:/i.test(String(s.urls || '')));
}

/**
 * 房客侧线路方式：auto 自动（优先直连，失败回落中继）/ direct 仅 P2P 直连 / relay 强制 TURN 中继。
 */
export function normalizeLineMode(raw) {
  const v = String(raw == null ? '' : raw).trim().toLowerCase();
  return v === 'direct' || v === 'relay' ? v : 'auto';
}

/**
 * 生成 WebRTC 连接配置（与 PeerJS options 及 RTCPeerConnection config 包装格式一致）。
 * policy 例如 'relay'（强制 TURN 中继）或 'all'；'direct' 仅保留 STUN、完全排除 TURN 候选；
 * 'auto' / 未传则不设置 iceTransportPolicy。
 */
export function buildIceOptions(turnServers, policy) {
  const mode = String(policy == null ? '' : policy).trim().toLowerCase();
  const directOnly = mode === 'direct';
  const expanded = expandIceServers(turnServers);
  const customStun = expanded.filter((e) => /^stuns?:/i.test(e.urls));
  const turnEntries = expanded.filter((e) => /^turns?:/i.test(e.urls));
  const iceServers = customStun.concat(ICE_STUN_SERVERS.slice());
  if (!directOnly) {
    const rawFallback = expanded.length ? [] : (turnServers || []);
    for (const entry of turnEntries.concat(rawFallback)) {
      if (entry && entry.urls) iceServers.push(entry);
    }
  }
  const config = { iceServers, iceCandidatePoolSize: 4 };
  if (mode === 'relay') config.iceTransportPolicy = 'relay';
  else if (mode && mode !== 'all' && mode !== 'auto' && !directOnly) config.iceTransportPolicy = policy;
  else if (mode === 'all') config.iceTransportPolicy = 'all';
  return { debug: 0, config };
}

const OPUS_LOW_LATENCY_PARAMS = 'minptime=10;ptime=10;useinbandfec=1;usedtx=0;maxaveragebitrate=160000;stereo=1;sprop-stereo=1';

/**
 * SDP 低延迟 Opus 改写：10ms 帧、关闭 DTX、开启带内 FEC、立体声 160kbps。
 * 保留原有非 Opus 参数与非音频行不变。
 */
export function tuneOpusLowLatencySdp(sdp) {
  let out = String(sdp || '');
  if (!out) return out;
  const pts = [];
  out.replace(/a=rtpmap:(\d+)\s+opus\/48000(?:\/\d+)?/gi, (m, pt) => { pts.push(pt); return m; });
  for (const pt of pts) {
    const fmtpRe = new RegExp(`a=fmtp:${pt}\\s+([^\\r\\n]*)`, 'i');
    const fm = out.match(fmtpRe);
    if (fm) {
      const map = new Map();
      for (const part of String(fm[1] || '').split(';')) {
        const x = part.trim();
        if (!x) continue;
        const i = x.indexOf('=');
        if (i > 0) map.set(x.slice(0, i), x.slice(i + 1));
        else map.set(x, '');
      }
      map.set('minptime', '10');
      map.set('ptime', '10');
      map.set('useinbandfec', '1');
      map.set('usedtx', '0');
      map.set('maxaveragebitrate', '160000');
      map.set('stereo', '1');
      map.set('sprop-stereo', '1');
      const rebuilt = Array.from(map.entries()).map(([k, v]) => (v === '' ? k : `${k}=${v}`)).join(';');
      out = out.replace(fm[0], `a=fmtp:${pt} ${rebuilt}`);
    } else {
      const lineRe = new RegExp(`(a=rtpmap:${pt}\\s+[^\\r\\n]*)`, 'i');
      if (lineRe.test(out)) out = out.replace(lineRe, `$1\r\na=fmtp:${pt} ${OPUS_LOW_LATENCY_PARAMS}`);
    }
  }
  if (/^a=ptime:\d+/mi.test(out)) out = out.replace(/^a=ptime:\d+/gmi, 'a=ptime:10');
  return out;
}

/**
 * 远端 ICE 候选收件箱：字符串级去重 + 有界去重表与有界早到队列，
 * 解决远端描述未就绪前到达的候选乱序问题，并防止长会话候选集合无限增长。
 */
export class IceCandidateInbox {
  constructor(options = {}) {
    this.maxSeen = Number.isFinite(options.maxSeen) ? options.maxSeen : 500;
    this.maxPending = Number.isFinite(options.maxPending) ? options.maxPending : 160;
    this.seen = new Set();
    this.pending = [];
  }

  get isRemoteReady() { return this.pending.length === 0; }

  isReady(pc) {
    return !!(pc && pc.remoteDescription && pc.remoteDescription.type && pc.signalingState === 'stable');
  }

  /**
   * 加入一批远端候选（支持 { candidates: [...] } 或单候选对象数组）。
   * 返回实际新接收（未重复）的候选数，便于测试与诊断。
   */
  add(pc, list) {
    if (!Array.isArray(list) || !pc) return 0;
    let accepted = 0;
    const ready = this.isReady(pc);
    for (const c of list) {
      if (!c || !c.candidate) continue;
      const key = String(c.candidate);
      if (this.seen.has(key)) continue;
      if (this.seen.size >= this.maxSeen) continue;
      this.seen.add(key);
      accepted++;
      if (!ready) {
        if (this.pending.length < this.maxPending) this.pending.push(c);
      } else {
        try { Promise.resolve(pc.addIceCandidate(c)).catch(() => {}); } catch (e) { /* ignore */ }
      }
    }
    return accepted;
  }

  /** 远端描述就绪后将早到候选按到达顺序注入（并发发出、各自容错，保持调用顺序）。 */
  flush(pc) {
    const list = this.pending.splice(0);
    if (!pc || !list.length) return Promise.resolve(0);
    const tasks = list.map(async (c) => {
      try { await pc.addIceCandidate(c); return true; } catch (e) { return false; }
    });
    return Promise.all(tasks).then((res) => res.filter(Boolean).length);
  }

  reset() {
    this.seen.clear();
    this.pending.length = 0;
  }
}

/**
 * 计算下一次重连计划（纯函数，不触碰定时器）：
 * 第 0 次 1500ms 起步，随后 1200 * 2^(attempt-1) 封顶 15s，叠加 ±20% 随机抖动；
 * 超过 maxFastAttempts 次后不再把用户踢回大厅，转为每 25 秒低频保活重试。
 */
export function computeReconnectPlan(attempt, maxFastAttempts = DEFAULT_RECONNECT_POLICY.maxFastAttempts, rand = Math.random) {
  const p = DEFAULT_RECONNECT_POLICY;
  const n = Math.max(0, Number(attempt) || 0);
  const slowKeepAlive = n >= maxFastAttempts;
  const baseDelay = n === 0 ? p.firstDelayMs : Math.min(p.maxBaseMs, p.baseMs * Math.pow(2, Math.min(n - 1, p.maxExponent)));
  const rawRand = typeof rand === 'function' ? Number(rand()) : Number(rand);
  const r = Number.isFinite(rawRand) ? Math.min(1, Math.max(0, rawRand)) : 0.5;
  const jitter = 1 - p.jitterSpread / 2 + r * p.jitterSpread;
  const delay = slowKeepAlive ? p.slowKeepAliveDelayMs : Math.max(p.minDelayMs, Math.round(baseDelay * jitter));
  return { nextAttempt: n + 1, delay, slowKeepAlive, baseDelay };
}

export function reconnectStatusText(nextAttempt, slowKeepAlive, customReason) {
  if (slowKeepAlive) return '网络暂未恢复，正在后台每 25 秒自动尝试回到房间…';
  return customReason || `正在重新连接房主（第 ${nextAttempt} 次）…`;
}

/* ---------------- v6.9.96：跨端共用的弱网/重连/代际辅助纯函数 ---------------- */
export function fullJitterDelay(attempt, opts) {
  const o = opts || {};
  const baseMs = Number.isFinite(Number(o.baseMs)) ? Number(o.baseMs) : 1000;
  const capMs = Number.isFinite(Number(o.capMs)) ? Number(o.capMs) : 30000;
  const rand = typeof o.rand === 'function' ? o.rand : Math.random;
  const a = Math.max(0, Math.min(12, Math.floor(Number(attempt) || 0)));
  const exp = Math.min(capMs, baseMs * Math.pow(2, a));
  return Math.round(Math.min(capMs, Math.max(0, rand() * exp)));
}

export function scoreBrokerHealth(prevScore, info) {
  const o = info || {};
  const prev = Number.isFinite(Number(prevScore)) ? Number(prevScore) : 80;
  if (o.ok === false) return Math.max(5, Math.round(prev - (Number(o.penalty) || 12)));
  const rtt = Math.max(0, Number(o.rttMs) || 0);
  const target = Math.max(30, 100 - Math.min(70, rtt / 60));
  return Math.max(5, Math.min(100, Math.round(prev * 0.85 + target * 0.15)));
}

// 代际感知的 ICE 候选队列：只有当前 offer 代际（generation）的候选允许入队/注入，旧会话迟到候选直接丢弃
export class GenerationIceInbox {
  constructor(opts) {
    this.opts = opts || {};
    this.generation = 0;
    this.inner = new IceCandidateInbox(this.opts);
  }
  beginGeneration(gen) {
    this.generation = Number.isFinite(Number(gen)) ? Number(gen) : (this.generation + 1);
    this.inner = new IceCandidateInbox(this.opts);
    return this.generation;
  }
  add(pc, list, gen) {
    if (gen != null && Number(gen) !== this.generation) return 0;
    return this.inner.add(pc, list);
  }
  async flush(pc, gen) {
    if (gen != null && Number(gen) !== this.generation) return 0;
    return this.inner.flush(pc);
  }
  get pendingCount() { return this.inner.pendingCount; }
}

// 房主纪元门控：只拒绝比已见纪元更旧的数字纪元（无 epoch 的旧端消息照常放行）
export class StaleEpochGate {
  constructor() { this.lastEpoch = 0; }
  accept(epoch) {
    if (epoch == null || !Number.isFinite(Number(epoch))) return true;
    const e = Number(epoch);
    if (e < this.lastEpoch) return false;
    if (e > this.lastEpoch) this.lastEpoch = e;
    return true;
  }
}

// 分档 Opus SDP：good 与原 tuneOpusLowLatencySdp 完全一致；mid/weak 保留 FEC 并降码率与打包时长抗丢包
export function tuneAdaptiveOpusSdp(sdp, tier) {
  const base = tuneOpusLowLatencySdp(sdp);
  if (!base) return base;
  const t = tier === 'weak' ? 'weak' : tier === 'mid' ? 'mid' : 'good';
  if (t === 'good') return base;
  const kbps = t === 'weak' ? 48000 : 96000;
  const ptime = 20;
  const out = base.replace(/a=fmtp:(\d+)\s+([^\r\n]+)/gi, (m, pt, params) => {
    const parts = params.split(';').map((p) => p.trim()).filter(Boolean).map((kv) => {
      const eq = kv.indexOf('=');
      const k = (eq > 0 ? kv.slice(0, eq) : kv).trim().toLowerCase();
      if (k === 'maxaveragebitrate') return 'maxaveragebitrate=' + kbps;
      if (k === 'minptime' || k === 'ptime') return k + '=' + ptime;
      if (k === 'useinbandfec') return 'useinbandfec=1';
      if (k === 'usedtx') return 'usedtx=0';
      return kv;
    });
    return 'a=fmtp:' + pt + ' ' + parts.join(';');
  });
  return /^a=ptime:\d+/mi.test(out) ? out.replace(/^a=ptime:\d+/gmi, 'a=ptime:' + ptime) : out;
}
