/* v6.9.9.5：一起听信令通道（MQTT 池化多路复用 + 443 HTTPS PubSub 双通道并发）
   跨运营商 / 校园网 / 公司网络下：
   - 公共 PeerJS WSS 与部分非标端口 MQTT 可能不可达，旧版 PeerJS Hub Mesh 还会后台死循环重连。
   - 同一页签多个房间主题共享同一 Broker WSS 物理连接（引用计数），避免重复握手与 Broker 连接数限流；
     断线后所有订阅主题统一自动重订阅并按 topic 精确分发，热连接保留 15 秒供重连秒复用。
   - 并行接入 443 标准 HTTPS 端口的公共 ntfy PubSub（SSE 订阅 + 纯文本 POST 发送 + 大 SDP 分片重组），
     与 MQTT 双路并发投递，靠 msg.mid 去重；任一路通即可交换 WebRTC SDP / ICE。
   媒体与播控数据仍直接走 WebRTC（DTLS-SRTP 加密），不经过 Broker 或 HTTPS 中继。 */
(function () {
  if (window.TgSignal) return;
  const BROKERS = [
    { url: 'wss://broker.emqx.io:8084/mqtt', timeout: 5000 },
    { url: 'wss://test.mosquitto.org:8081/mqtt', timeout: 4500 },
    { url: 'wss://broker.hivemq.com:8884/mqtt', timeout: 4000 },
    { url: 'wss://mqtt.eclipseprojects.io/mqtt', timeout: 4000 },
  ];
  const NTYS_HOST = 'https://ntfy.sh';
  // 全局 ntfy 熔断：当网络连不上 ntfy.sh（如部分校园网/运营商丢包）时，连续失败 3 次即熔断 5 分钟，
  // 避免每个房间总线与在线状态主题反复新建 EventSource / 挂起 POST 占用连接与 CPU。
  let ntfyCircuitUntil = 0;
  let ntfyFailStreak = 0;
  function fetchWithTimeout(url, body, ms) {
    const opts = { method: 'POST', body };
    try { if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') opts.signal = AbortSignal.timeout(ms || 10000); } catch { /* ignore */ }
    return fetch(url, opts);
  }
  const NTY_CHUNK_CHARS = 1600;
  const NTY_MAX_PARTS = 48;
  const TOPIC_PREFIX = 'fairymusic/listen/v2/';
  const PRESENCE_PREFIX = 'fairymusic/presence/v1/';
  const enc = new TextEncoder();
  const dec = new TextDecoder();

  function concatBytes(parts) {
    let len = 0;
    for (const p of parts) len += p.length;
    const out = new Uint8Array(len);
    let off = 0;
    for (const p of parts) { out.set(p, off); off += p.length; }
    return out;
  }
  function encLen(n) {
    const a = [];
    do { let b = n % 128; n = Math.floor(n / 128); if (n > 0) b |= 128; a.push(b); } while (n > 0);
    return Uint8Array.from(a);
  }
  function encStr(s) {
    const b = enc.encode(String(s));
    return concatBytes([Uint8Array.from([(b.length >> 8) & 255, b.length & 255]), b]);
  }
  function pkt(type, body) { return concatBytes([Uint8Array.from([type]), encLen(body.length), body]); }
  function connectPacket(clientId) {
    // MQTT 3.1.1 / clean session / keepalive 30s
    const vh = Uint8Array.from([0, 4, 0x4d, 0x51, 0x54, 0x54, 4, 0x02, 0, 30]);
    return pkt(0x10, concatBytes([vh, encStr(clientId)]));
  }
  function subscribePacket(pid, topic) {
    return pkt(0x82, concatBytes([Uint8Array.from([(pid >> 8) & 255, pid & 255]), encStr(topic), Uint8Array.from([0])]));
  }
  function publishPacket(topic, payload) {
    return pkt(0x30, concatBytes([encStr(topic), enc.encode(payload)]));
  }
  function parsePackets(buf) {
    const packets = [];
    let off = 0;
    while (off < buf.length) {
      const type = buf[off] & 0xf0;
      const flags = buf[off] & 0x0f;
      let mul = 1, val = 0, i = off + 1, complete = false;
      for (; i < buf.length && i < off + 5; i++) {
        const b = buf[i];
        val += (b & 127) * mul;
        mul *= 128;
        if ((b & 128) === 0) { complete = true; i++; break; }
      }
      if (!complete || i + val > buf.length) break;
      packets.push({ type, flags, body: buf.slice(i, i + val) });
      off = i + val;
    }
    return { packets, rest: buf.slice(off) };
  }
  function randId(n) {
    try {
      const bytes = new Uint8Array(n);
      crypto.getRandomValues(bytes);
      let out = '';
      for (let i = 0; i < n; i++) out += (bytes[i] % 36).toString(36);
      return out;
    } catch {
      return Math.random().toString(36).slice(2, 2 + n);
    }
  }

  function roomTopic(room) {
    return TOPIC_PREFIX + String(room || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  }
  function presenceTopic(id) {
    return PRESENCE_PREFIX + String(id || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 48);
  }
  // 同步非加密哈希：把内部主题映射为公开 ntfy 主题名，避免直接暴露原始 MQTT topic 字符串
  function hashHex32(str, seed) {
    let h = (seed >>> 0) || 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, '0');
  }
  function ntfyTopicName(topic) {
    return 'fmsig-' + hashHex32(topic, 0x811c9dc5) + hashHex32('fm:' + topic, 0x7f4a7c15);
  }

  /* ---------------- MQTT Broker 物理连接池（跨主题多路复用） ---------------- */
  const brokerSessions = new Map();

  function getBrokerSession(broker) {
    let s = brokerSessions.get(broker.url);
    if (s && !s.destroyed) return s;
    s = {
      broker,
      ws: null,
      ready: false,
      closed: false,
      destroyed: false,
      refCount: 0,
      topics: new Map(), // topic -> { cbs: Set<fn>, subState: 'idle'|'subscribing'|'ready' }
      subs: new Map(),    // topic -> { cbs: Set<fn>, subState, onReadyQueue } —— 统一走 topics
      pendingPids: new Map(), // pid -> topic
      nextPid: 1,
      rxBuf: new Uint8Array(0),
      outQueue: [],       // { topic, json }
      failStreak: 0,
      cooldownUntil: 0,
      retryTimer: 0,
      idleTimer: 0,
      attemptTimer: 0,
      pingTimer: 0,
      lastRxAt: 0,
      connectStartAt: 0,
      connectMsEwma: 0,
      score: 80,
      everReady: false,
      listeners: new Set(), // session-level lifecycle hooks { onReadyStateChange }
    };
    s.topicsMeta = new Map(); // topic -> { cbs: Set<fn>, subState }
    s.notifyState = () => {
      for (const fn of Array.from(s.listeners)) {
        setTimeout(() => { try { fn(); } catch { /* ignore */ } }, 0);
      }
    };
    s.closeSocket = () => {
      if (s.attemptTimer) { clearTimeout(s.attemptTimer); s.attemptTimer = 0; }
      if (s.pingTimer) { clearInterval(s.pingTimer); s.pingTimer = 0; }
      const old = s.ws;
      s.ws = null;
      s.ready = false;
      for (const meta of s.topicsMeta.values()) meta.subState = 'idle';
      if (old) {
        try { old.onopen = null; old.onmessage = null; old.onerror = null; old.onclose = null; } catch { /* ignore */ }
        try { old.close(); } catch { /* ignore */ }
      }
    };
    s.scheduleConnect = (delayMs) => {
      if (s.closed || s.destroyed || s.refCount <= 0) return;
      if (s.retryTimer) clearTimeout(s.retryTimer);
      const now = Date.now();
      const cd = Math.max(0, (s.cooldownUntil || 0) - now);
      const wait = Math.max(delayMs || 0, cd);
      s.retryTimer = setTimeout(() => { s.retryTimer = 0; s.connect(); }, wait);
    };
    s.connect = () => {
      if (s.closed || s.destroyed || s.refCount <= 0 || s.ready || s.ws) return;
      s.rxBuf = new Uint8Array(0);
      let sock;
      try { sock = new WebSocket(broker.url, 'mqtt'); } catch { s.scheduleConnect(2000); return; }
      s.ws = sock;
      s.connectStartAt = Date.now();
      sock.binaryType = 'arraybuffer';
      s.attemptTimer = setTimeout(() => {
        if (s.ws === sock && !s.ready) { s.closeSocket(); s.failStreak++; s.score = Math.max(5, (s.score || 80) - 8); s.scheduleRetryAfterFail(); s.notifyState(); }
      }, broker.timeout);
      sock.onopen = () => {
        if (s.ws !== sock || s.closed) return;
        try { sock.send(connectPacket('fm' + randId(8) + Date.now().toString(36).slice(-4))); } catch { s.closeSocket(); s.failStreak++; s.scheduleRetryAfterFail(); }
      };
      sock.onerror = () => { if (s.ws === sock) { s.closeSocket(); s.failStreak++; s.score = Math.max(5, (s.score || 80) - 12); s.scheduleRetryAfterFail(); s.notifyState(); } };
      sock.onclose = () => {
        if (s.ws !== sock) return;
        s.closeSocket();
        s.failStreak++;
        s.score = Math.max(5, (s.score || 80) - 12);
        s.scheduleRetryAfterFail();
        s.notifyState();
      };
      sock.onmessage = (ev) => {
        if (s.ws !== sock || s.closed) return;
        s.lastRxAt = Date.now();
        let chunk;
        try { chunk = ev.data instanceof ArrayBuffer ? new Uint8Array(ev.data) : new Uint8Array(ev.data); } catch { return; }
        s.rxBuf = s.rxBuf.length ? concatBytes([s.rxBuf, chunk]) : chunk;
        const parsed = parsePackets(s.rxBuf);
        s.rxBuf = parsed.rest;
        for (const p of parsed.packets) {
          if (p.type === 0x20) { // CONNACK
            if (p.body.length < 2 || p.body[1] !== 0) {
              s.closeSocket();
              s.failStreak++;
              s.cooldownUntil = Date.now() + 60000;
              s.scheduleRetryAfterFail();
              return;
            }
            s.ready = true;
            s.failStreak = 0;
            s.cooldownUntil = 0;
            s.everReady = true;
            const hsMs = s.connectStartAt ? Math.max(1, Date.now() - s.connectStartAt) : 1000;
            s.connectMsEwma = s.connectMsEwma ? Math.round(s.connectMsEwma * 0.7 + hsMs * 0.3) : hsMs;
            s.score = Math.min(100, Math.max(5, Math.round(s.score * 0.85 + Math.max(30, 100 - Math.min(70, hsMs / 60)) * 0.15)));
            // 发送该物理连接上所有活跃主题的订阅
            let sentSubs = 0;
            for (const [tp, meta] of s.topicsMeta) {
              if (!meta.cbs.size) continue;
              s.nextPid = (s.nextPid % 65000) + 1;
              const pid = s.nextPid;
              s.pendingPids.set(pid, tp);
              meta.subState = 'subscribing';
              try { sock.send(subscribePacket(pid, tp)); sentSubs++; } catch { /* ignore */ }
            }
            s.pingTimer = setInterval(() => {
              if (s.ws !== sock || !s.ready) return;
              if (Date.now() - s.lastRxAt > 40000) {
                s.closeSocket();
                s.failStreak++;
                s.scheduleRetryAfterFail();
                s.notifyState();
                return;
              }
              try { sock.send(Uint8Array.from([0xc0, 0])); } catch { /* ignore */ }
            }, 15000);
            // 刷新待发队列
            while (s.outQueue.length && s.ws === sock && s.ready) {
              const item = s.outQueue.shift();
              // v6.9.96：丢弃断线期间积压超过 15 秒的过期信令（旧 offer/bye/state 回放会导致错误状态或假掉线）
              if (!item || Date.now() - (item.at || 0) > 15000) continue;
              try { sock.send(publishPacket(item.topic, item.json)); } catch { s.outQueue.unshift(item); break; }
            }
            s.notifyState();
            if (!sentSubs) { /* 纯发布或暂未订阅 */ }
          } else if (p.type === 0x90) { // SUBACK
            if (p.body.length < 3) continue;
            const pid = (p.body[0] << 8) | p.body[1];
            const tp = s.pendingPids.get(pid);
            s.pendingPids.delete(pid);
            if (!tp) continue;
            const meta = s.topicsMeta.get(tp);
            if (!meta || !meta.cbs.size) continue;
            meta.subState = 'ready';
            for (const entry of Array.from(meta.cbs)) {
              setTimeout(() => { try { if (!entry.cancelled && entry.handlers.onReady) entry.handlers.onReady(); } catch { /* ignore */ } }, 0);
            }
          } else if (p.type === 0x30) { // PUBLISH
            const b = p.body;
            if (b.length < 3) continue;
            const tl = (b[0] << 8) | b[1];
            if (2 + tl > b.length) continue;
            let pos = 2 + tl;
            const qos = (p.flags >> 1) & 3;
            if (qos > 0) pos += 2;
            if (pos > b.length) continue;
            const destTopic = dec.decode(b.slice(2, 2 + tl));
            const meta = s.topicsMeta.get(destTopic);
            if (!meta || !meta.cbs.size) continue;
            let msg = null;
            try { msg = JSON.parse(dec.decode(b.slice(pos))); } catch { continue; }
            if (!msg || typeof msg !== 'object') continue;
            for (const entry of Array.from(meta.cbs)) {
              if (entry.cancelled) continue;
              setTimeout(() => { try { if (!entry.cancelled) entry.deliver(msg); } catch { /* ignore */ } }, 0);
            }
          }
        }
      };
    };
    s.scheduleRetryAfterFail = () => {
      if (s.closed || s.destroyed || s.refCount <= 0) return;
      // v6.9.96：完整全抖动退避（full jitter，消除多客户端同时重连惊群），封顶 30s；连续失败 5 次冷却 20s 后自动半开重试
      if (s.failStreak >= 5 && !s.cooldownUntil) s.cooldownUntil = Date.now() + 20000;
      const exp = Math.min(30000, 800 * Math.pow(2, Math.min(8, Math.max(0, s.failStreak - 1))));
      const delay = Math.max(350, Math.round(Math.random() * exp));
      s.scheduleConnect(delay);
    };
    s.publishRaw = (destTopic, json) => {
      if (s.closed || s.destroyed) return false;
      if (s.ready && s.ws && s.ws.readyState === 1) {
        try { s.ws.send(publishPacket(destTopic, json)); return true; } catch { /* fall through */ }
      }
      // 断线积压清理 + 同主题旧状态帧合并：只保留最新状态，不让重连瞬间刷出一串过期状态
      const nowQ = Date.now();
      for (let qi = s.outQueue.length - 1; qi >= 0; qi--) {
        if (nowQ - (s.outQueue[qi].at || 0) > 15000) s.outQueue.splice(qi, 1);
      }
      const isStateFrame = typeof json === 'string' && (json.indexOf('"kind":"state"') >= 0 || json.indexOf('"kind":"progress"') >= 0);
      if (isStateFrame) {
        for (let qi = s.outQueue.length - 1; qi >= 0; qi--) {
          if (s.outQueue[qi].topic === destTopic && s.outQueue[qi].isStateFrame) s.outQueue.splice(qi, 1);
        }
      }
      const item = { topic: destTopic, json, at: nowQ, isStateFrame };
      if (s.outQueue.length < 160) s.outQueue.push(item);
      else s.outQueue.splice(0, 1), s.outQueue.push(item);
      return false;
    };
    brokerSessions.set(broker.url, s);
    return s;
  }

  // v6.9.96：网络切换（Wi-Fi/蜂窝切换触发 online）或窗口从后台回前台时，立即唤醒假死/断线物理连接，不必等 40s 心跳超时
  function wakeBrokerSessions(reason) {
    const now = Date.now();
    for (const s of brokerSessions.values()) {
      if (!s || s.closed || s.destroyed || s.refCount <= 0) continue;
      if (s.idleTimer) { clearTimeout(s.idleTimer); s.idleTimer = 0; }
      const silentTooLong = s.ready && s.lastRxAt && (now - s.lastRxAt > 22000);
      if (reason === 'online' || !s.ready || silentTooLong) {
        s.failStreak = 0;
        s.cooldownUntil = 0;
        if (s.retryTimer) { clearTimeout(s.retryTimer); s.retryTimer = 0; }
        s.closeSocket();
        s.connect();
        s.notifyState();
      }
    }
  }
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('online', () => wakeBrokerSessions('online'));
  }
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', () => {
      if (typeof document.hidden === 'boolean' && !document.hidden) wakeBrokerSessions('visible');
    });
  }
  const poolWatchdogTimer = setInterval(() => { wakeBrokerSessions('watchdog'); }, 20000);
  if (poolWatchdogTimer && typeof poolWatchdogTimer.unref === 'function') poolWatchdogTimer.unref();

  function poolSubscribe(broker, topic, entry) {
    const s = getBrokerSession(broker);
    if (s.idleTimer) { clearTimeout(s.idleTimer); s.idleTimer = 0; }
    if (s.refCount === 0) {
      // 首次激活引用：立即连接（无引用 15 秒后关闭物理连接）
      s.refCount = 1;
      s.closed = false;
      if (!s.ready && !s.ws) s.connect();
    } else {
      s.refCount += 1;
    }
    let meta = s.topicsMeta.get(topic);
    if (!meta) { meta = { cbs: new Set(), subState: 'idle' }; s.topicsMeta.set(topic, meta); }
    meta.cbs.add(entry);
    // 物理连接已就绪但此主题尚未订阅：补发 SUBSCRIBE
    if (s.ready && s.ws && meta.subState === 'idle') {
      s.nextPid = (s.nextPid % 65000) + 1;
      const pid = s.nextPid;
      s.pendingPids.set(pid, topic);
      meta.subState = 'subscribing';
      try { s.ws.send(subscribePacket(pid, topic)); } catch { meta.subState = 'idle'; }
    } else if (s.ready && meta.subState === 'ready') {
      setTimeout(() => { try { if (!entry.cancelled && entry.handlers.onReady) entry.handlers.onReady(); } catch { /* ignore */ } }, 0);
    }
    return () => {
      if (entry.cancelled) return;
      entry.cancelled = true;
      meta.cbs.delete(entry);
      s.refCount = Math.max(0, s.refCount - 1);
      if (s.refCount === 0) {
        // 热连接保留 15 秒：重连/切房时直接复用，免掉 1.8s 握手与 30 个 broker 重订阅
        if (s.idleTimer) clearTimeout(s.idleTimer);
        s.idleTimer = setTimeout(() => {
          s.idleTimer = 0;
          if (s.refCount !== 0) return;
          s.closed = true;
          if (s.retryTimer) { clearTimeout(s.retryTimer); s.retryTimer = 0; }
          s.closeSocket();
          s.outQueue.length = 0;
          s.topicsMeta.clear();
          s.pendingPids.clear();
          s.listeners.clear();
          if (brokerSessions.get(s.broker.url) === s) brokerSessions.delete(s.broker.url);
        }, 15000);
      }
    };
  }

  /* ---------------- 443 HTTPS ntfy PubSub 桥（SSE 订阅 + 分片 POST） ---------------- */
  function openNtfyBridge(topic, onPayload) {
    const nTopic = ntfyTopicName(topic);
    let es = null, closed = false, openState = false, watchdogTimer = 0, everOpened = false;
    const parts = new Map(); // partId -> { total, map, at }
    const queue = []; // JSON strings to POST
    let activePosts = 0, pumping = false;

    function setOpenState(v) {
      if (openState === v) return;
      openState = v;
    }
    function handleWireString(raw) {
      if (closed || typeof raw !== 'string' || !raw) return;
      let obj = null;
      try { obj = JSON.parse(raw); } catch { return; }
      if (!obj || typeof obj !== 'object') return;
      if (Array.isArray(obj.__np) && typeof obj.p === 'string') {
        const [cid, idx, total] = obj.__np;
        if (typeof cid !== 'string' || !/^[A-Za-z0-9]{5,24}$/.test(cid)) return;
        if (!Number.isInteger(idx) || !Number.isInteger(total) || idx < 0 || idx >= total || total < 1 || total > NTY_MAX_PARTS) return;
        const now = Date.now();
        for (const [k, v] of parts) if (now - v.at > 20000) parts.delete(k);
        if (!parts.has(cid) && parts.size >= 120) return;
        let rec = parts.get(cid);
        if (!rec) { rec = { total, map: new Map(), at: now }; parts.set(cid, rec); }
        rec.at = now;
        rec.map.set(idx, obj.p);
        if (rec.map.size === rec.total) {
          parts.delete(cid);
          let joined = '';
          for (let i = 0; i < total; i++) joined += (rec.map.get(i) || '');
          try { const whole = JSON.parse(joined); if (whole && typeof whole === 'object') onPayload(whole); } catch { /* ignore */ }
        }
        return;
      }
      onPayload(obj);
    }

    function openStream() {
      if (closed) return;
      try { if (es) { es.onopen = null; es.onerror = null; es.onmessage = null; es.close(); } } catch { /* ignore */ }
      es = null;
      if (typeof EventSource !== 'function' || Date.now() < ntfyCircuitUntil) { setOpenState(false); return; }
      try {
        // 不使用 ?since 历史回放：watchdog 重建 EventSource 时丢失 Last-Event-ID，若回放 2 分钟旧报文会把过期 offer/bye 再次灌入房间
        const url = `${NTYS_HOST}/${nTopic}/sse`;
        const src = new EventSource(url);
        es = src;
        src.onopen = () => { if (es !== src || closed) return; everOpened = true; ntfyFailStreak = 0; setOpenState(true); };
        src.onerror = () => {
          if (es !== src || closed) return;
          setOpenState(false);
          if (!everOpened) {
            ntfyFailStreak++;
            if (ntfyFailStreak >= 3) { ntfyCircuitUntil = Date.now() + 5 * 60 * 1000; ntfyFailStreak = 0; }
          }
        };
        src.addEventListener('message', (ev) => {
          if (es !== src || closed || !ev || typeof ev.data !== 'string') return;
          let d = null;
          try { d = JSON.parse(ev.data); } catch { return; }
          if (!d || d.event !== 'message' || typeof d.message !== 'string') return;
          handleWireString(d.message);
        });
      } catch { setOpenState(false); }
    }
    let srcWatchdogDeadAt = 0;
    openStream();
    // 长连接健康巡检：若 EventSource 超过 35 秒未处于 OPEN，强制重建一次
    watchdogTimer = setInterval(() => {
      if (closed) return;
      if (Date.now() < ntfyCircuitUntil) return;
      if (!es || es.readyState !== 1) {
        if (!srcWatchdogDeadAt) srcWatchdogDeadAt = Date.now();
        else if (Date.now() - srcWatchdogDeadAt > 35000) { srcWatchdogDeadAt = 0; openStream(); }
      } else srcWatchdogDeadAt = 0;
    }, 5000);

    async function doPost(url, body, attempt) {
      try {
        const res = await fetchWithTimeout(url, body, 10000);
        if (res && res.status === 429 && attempt < 2) {
          await new Promise((r) => setTimeout(r, 2500 + attempt * 3000));
          return doPost(url, body, attempt + 1);
        }
        return !!(res && res.ok);
      } catch {
        if (attempt < 1) {
          await new Promise((r) => setTimeout(r, 1000));
          return doPost(url, body, attempt + 1);
        }
        return false;
      }
    }
    function pump() {
      if (closed || pumping) return;
      pumping = true;
      (async () => {
        while (queue.length && !closed && activePosts < 3) {
          const body = queue.shift();
          activePosts++;
          doPost(`${NTYS_HOST}/${nTopic}`, body, 0)
            .catch(() => {})
            .then(() => { activePosts--; pump(); });
          await new Promise((r) => setTimeout(r, 60));
        }
        pumping = false;
      })();
    }
    function sendObj(obj) {
      if (closed || !obj || typeof obj !== 'object') return false;
      let json;
      try { json = JSON.stringify(obj); } catch { return false; }
      if (json.length <= 3200) {
        queue.push(json);
      } else {
        const total = Math.ceil(json.length / NTY_CHUNK_CHARS);
        if (total > NTY_MAX_PARTS) return false;
        const cid = randId(10);
        for (let i = 0; i < total; i++) {
          queue.push(JSON.stringify({ __np: [cid, i, total], p: json.slice(i * NTY_CHUNK_CHARS, (i + 1) * NTY_CHUNK_CHARS) }));
        }
      }
      if (queue.length > 80) queue.splice(0, queue.length - 80);
      pump();
      return true;
    }
    return {
      sendObj,
      get ready() { return openState; },
      close() {
        if (closed) return;
        closed = true;
        if (watchdogTimer) { clearInterval(watchdogTimer); watchdogTimer = 0; }
        try { if (es) { es.onopen = null; es.onerror = null; es.close(); } } catch { /* ignore */ }
        es = null;
        parts.clear();
        queue.length = 0;
      },
    };
  }

  /* ---------------- 多路并发信令总线：MQTT Broker 池 + 443 HTTPS ntfy ---------------- */
  function openMesh(topic, handlers) {
    handlers = handlers || {};
    if (!topic) {
      return { publish() { return false; }, publishTo() { return false; }, close() {}, topic: '', get ready() { return false; }, get count() { return 0; } };
    }
    let closed = false, everReady = false, unavailableNotified = false;
    let unavailableTimer = 0;
    const seen = new Map();
    const seenOrder = [];
    function rememberSeen(mid) {
      if (!mid) return false;
      const now = Date.now();
      if (seen.has(mid)) {
        const at = seen.get(mid);
        if (now - at < 180000) return true;
      }
      seen.set(mid, now);
      seenOrder.push(mid);
      while (seenOrder.length > 1200) {
        const k = seenOrder.shift();
        seen.delete(k);
      }
      return false;
    }
    const useCrypto = typeof handlers.encrypt === 'function' && typeof handlers.decrypt === 'function';
    function accept(msg) {
      if (closed || !msg || typeof msg !== 'object') return;
      if (msg.mid && rememberSeen(msg.mid)) return;
      if (msg.enc === 1) {
        if (!useCrypto) return;
        Promise.resolve(handlers.decrypt(msg)).then((plain) => {
          if (closed || !plain || typeof plain !== 'object' || (msg.mid && plain.mid && plain.mid !== msg.mid)) return;
          try { handlers.onMessage && handlers.onMessage(plain); } catch { /* ignore */ }
        }).catch(() => {});
        return;
      }
      if (useCrypto && !handlers.allowPlain) return;
      try { handlers.onMessage && handlers.onMessage(msg); } catch { /* ignore */ }
    }

    const subscriptions = []; // release fns
    let lastReadyCount = 0;
    const ntfy = (Date.now() < ntfyCircuitUntil || handlers.ntfy === false || (typeof EventSource === 'undefined' && typeof fetch === 'undefined'))
      ? null
      : openNtfyBridge(topic, (obj) => accept(obj));
    function currentReadyCount() {
      let count = 0;
      for (const broker of BROKERS) {
        const s = brokerSessions.get(broker.url);
        const meta = s && s.topicsMeta ? s.topicsMeta.get(topic) : null;
        if (s && !s.destroyed && s.ready && meta && meta.subState === 'ready') count++;
      }
      if (ntfy && ntfy.ready) count++;
      return count;
    }
    function syncReadyState() {
      if (closed) return;
      const cnt = currentReadyCount();
      if (cnt > 0 && lastReadyCount === 0) {
        if (unavailableTimer) { clearTimeout(unavailableTimer); unavailableTimer = 0; }
        everReady = true;
        setTimeout(() => { try { if (!closed) handlers.onReady && handlers.onReady(); } catch { /* ignore */ } }, 0);
      } else if (cnt > lastReadyCount && lastReadyCount > 0) {
        setTimeout(() => { try { if (!closed) handlers.onUp && handlers.onUp(); } catch { /* ignore */ } }, 0);
      } else if (cnt === 0 && lastReadyCount > 0) {
        setTimeout(() => { try { if (!closed && currentReadyCount() === 0) handlers.onDown && handlers.onDown(); } catch { /* ignore */ } }, 0);
      }
      lastReadyCount = cnt;
    }
    for (const broker of BROKERS) {
      const entry = {
        cancelled: false,
        handlers: {
          onReady: () => { setTimeout(syncReadyState, 0); },
        },
        deliver: (msg) => accept(msg),
      };
      subscriptions.push(poolSubscribe(broker, topic, entry));
    }
    const syncTimer = setInterval(syncReadyState, 500);
    unavailableTimer = setTimeout(() => {
      if (closed || everReady || unavailableNotified) return;
      unavailableNotified = true;
      try { handlers.onUnavailable && handlers.onUnavailable(); } catch { /* ignore */ }
    }, 8000);

    function rawSend(destTopic, obj) {
      let json;
      try { json = JSON.stringify(obj); } catch { return false; }
      if (obj.mid) rememberSeen(obj.mid);
      if (typeof handlers.onOutgoingWire === 'function') { try { handlers.onOutgoingWire(obj, destTopic); } catch { /* ignore */ } }
      let any = false;
      for (const broker of BROKERS) {
        const s = brokerSessions.get(broker.url);
        if (s && !s.destroyed) { try { s.publishRaw(destTopic, json); any = true; } catch { /* ignore */ } }
      }
      // ntfy 按目标 topic 独立分片发布（支持 publishTo 跨 topic 投递）
      try {
        if (destTopic === topic) { if (ntfy && ntfy.sendObj(obj)) any = true; }
        else {
          // 跨主题投递（在线状态 replyTopic 等）：临时为 destTopic 发一条 ntfy
          const nTopic = ntfyTopicName(destTopic);
          try {
            const text = JSON.stringify(obj);
            if (text.length <= 3200 && Date.now() >= ntfyCircuitUntil) fetchWithTimeout(`${NTYS_HOST}/${nTopic}`, text, 8000).catch(() => {});
          } catch { /* ignore */ }
          any = true;
        }
      } catch { /* ignore */ }
      return any;
    }
    let sendChain = Promise.resolve();
    function sendObj(destTopic, obj) {
      if (closed || !destTopic) return false;
      if (!obj || typeof obj !== 'object') return false;
      const plain = Object.assign({}, obj);
      try { if (!plain.mid) plain.mid = 'm' + randId(10) + Date.now().toString(36).slice(-4); } catch { /* ignore */ }
      if (!useCrypto) return rawSend(destTopic, plain);
      rememberSeen(plain.mid);
      sendChain = sendChain.then(async () => {
        if (closed) return;
        try {
          const env = await handlers.encrypt(plain);
          if (env && typeof env === 'object' && env.ct && env.iv) {
            rawSend(destTopic, { v: 1, enc: 1, mid: plain.mid, iv: env.iv, ct: env.ct });
          }
        } catch { /* ignore */ }
      });
      return true;
    }
    return {
      topic,
      publish(obj) { return sendObj(topic, obj); },
      publishTo(destTopic, obj) { return sendObj(destTopic, obj); },
      inject(msg) { try { accept(msg); } catch { /* ignore */ } },
      close() {
        if (closed) return;
        closed = true;
        if (unavailableTimer) { clearTimeout(unavailableTimer); unavailableTimer = 0; }
        if (syncTimer) { clearInterval(syncTimer); syncTimer = 0; }
        for (const rel of subscriptions.splice(0)) { try { rel(); } catch { /* ignore */ } }
        try { if (ntfy) ntfy.close(); } catch { /* ignore */ }
      },
      get ready() { return !closed && (lastReadyCount > 0 || currentReadyCount() > 0); },
      get count() { return currentReadyCount(); },
    };
  }

  // v6.9.9.5：openHybridMesh 收敛为纯「MQTT 连接池 + 443 HTTPS」双通道总线，
  // 不再启动 PeerJS Hub 选举/洪泛（PeerJS 公共信令 WSS 在不少国内网络下握手失败，
  // 旧逻辑会在后台无限重建 Peer 实例并周期性注入，放大重连抖动与信令包风暴）。
  function openHybridMesh(topic, handlers) {
    return openMesh(topic, handlers);
  }

  window.TgSignal = {
    openRoom(room, handlers, opts) { return openMesh((opts && opts.topic) || roomTopic(room), handlers); },
    openHybridRoom(room, handlers, opts) { return openMesh((opts && opts.topic) || roomTopic(room), handlers, opts); },
    openMesh,
    openHybridMesh,
    openPresence(id, handlers) { return openMesh(presenceTopic(id), handlers); },
    roomTopic,
    presenceTopic,
    brokers: BROKERS.map((b) => b.url),
    wakePool() { wakeBrokerSessions('manual'); },
    getPoolHealth() {
      return BROKERS.map((b) => {
        const s = brokerSessions.get(b.url);
        return { url: b.url, ready: !!(s && s.ready), score: s ? s.score : 80, rtt: s ? s.connectMsEwma : 0, failStreak: s ? s.failStreak : 0, refs: s ? s.refCount : 0 };
      });
    },
  };
  window.TgSignal.__test = { parsePackets, connectPacket, subscribePacket, publishPacket, brokerSessions, wakeBrokerSessions };
  if (typeof module !== 'undefined' && module.exports) module.exports = window.TgSignal;
})();
