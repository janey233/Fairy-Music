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

/**
 * 生成 WebRTC 连接配置（与 PeerJS options 及 RTCPeerConnection config 包装格式一致）。
 * policy 例如 'relay'（强制 TURN 中继）或 'all'；未传则不设置 iceTransportPolicy。
 */
export function buildIceOptions(turnServers, policy) {
  const turnEntries = expandTurnServers(turnServers);
  const iceServers = ICE_STUN_SERVERS.slice();
  for (const entry of (turnEntries.length ? turnEntries : (turnServers || []))) {
    if (entry && entry.urls) iceServers.push(entry);
  }
  const config = { iceServers, iceCandidatePoolSize: 4 };
  if (policy) config.iceTransportPolicy = policy;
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
