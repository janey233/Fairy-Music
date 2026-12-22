/* v5.75：一起听备用信令通道
   主信令 PeerJS 公共服务器在部分运营商 / 校园网 / 公司网络下可能无法建立 WebSocket。
   这里用公共 MQTT Broker（WSS，匿名只读订阅 + QoS0 发布）提供一条极轻量的备用信令：
   房主与听众把 6 位房间码映射到同一主题，交换 WebRTC 的 SDP / ICE 后即转为直连或 TURN 中继，
   媒体与播控数据都不经过 Broker；音频仍由 DTLS-SRTP 端到端加密。 */
(function () {
  if (window.TgSignal) return;
  /* 主 Broker 为 EMQX 公共服务器（国内网络实测可达，握手约 1.5–3 秒）；
     其余两个作为海外网络备用。尝试顺序让 EMQX 占多数，避免在不可达的备用 Broker 上浪费时间。 */
  const BROKERS = [
    { url: 'wss://broker.emqx.io:8084/mqtt', timeout: 6500 },
    { url: 'wss://broker.hivemq.com:8884/mqtt', timeout: 3500 },
    { url: 'wss://mqtt.eclipseprojects.io/mqtt', timeout: 3500 },
  ];
  const SEQUENCE = [0, 0, 1, 0, 0, 2];
  const TOPIC_PREFIX = 'fairymusic/listen/v2/';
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
    const vh = Uint8Array.from([0, 4, 0x4d, 0x51, 0x54, 0x54, 4, 0x02, 0, 30]); // MQTT 3.1.1 / clean session / keepalive 30s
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

  function roomTopic(room) {
    return TOPIC_PREFIX + String(room || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  }

  /* 打开一个房间的备用信令总线；断线自动换 Broker / 重连并重新订阅 */
  function openRoom(room, handlers) {
    handlers = handlers || {};
    const topic = roomTopic(room);
    const clientId = 'fm' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
    let ws = null, closed = false, ready = false, everReady = false;
    let seqPos = 0, retryTimer = 0, attemptTimer = 0, pingTimer = 0, rxBuf = new Uint8Array(0);
    let openedAt = Date.now(), lastRxAt = 0, notifiedUnavailable = false;
    const queue = [];

    function clearAttemptTimers() {
      if (attemptTimer) { clearTimeout(attemptTimer); attemptTimer = 0; }
      if (pingTimer) { clearInterval(pingTimer); pingTimer = 0; }
    }
    function detach() {
      const old = ws;
      ws = null;
      if (!old) return;
      try { old.onopen = null; old.onmessage = null; old.onerror = null; old.onclose = null; } catch { /* ignore */ }
      try { old.close(); } catch { /* ignore */ }
    }
    function failCurrent(delay) {
      if (closed) return;
      clearAttemptTimers();
      const wasReady = ready;
      ready = false;
      detach();
      if (wasReady) {
        seqPos = 0; // 掉线重连优先回到主 Broker
        try { if (handlers.onDown) handlers.onDown(); } catch { /* ignore */ }
      }
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = setTimeout(connectNext, delay == null ? (wasReady ? 1200 : 120) : delay);
    }
    function connectNext() {
      if (closed) return;
      retryTimer = 0;
      if (!everReady && Date.now() - openedAt > 13000 && !notifiedUnavailable) {
        notifiedUnavailable = true;
        try { if (handlers.onUnavailable) handlers.onUnavailable(); } catch { /* ignore */ }
      }
      const broker = BROKERS[SEQUENCE[seqPos % SEQUENCE.length]];
      seqPos += 1;
      rxBuf = new Uint8Array(0);
      let sock;
      try { sock = new WebSocket(broker.url, 'mqtt'); } catch (e) { failCurrent(150); return; }
      ws = sock;
      sock.binaryType = 'arraybuffer';
      attemptTimer = setTimeout(() => { if (ws === sock && !ready) failCurrent(120); }, broker.timeout);
      sock.onopen = () => {
        if (ws !== sock || closed) return;
        try { sock.send(connectPacket(clientId)); } catch { failCurrent(120); }
      };
      sock.onerror = () => { if (ws === sock) failCurrent(120); };
      sock.onclose = () => { if (ws === sock) failCurrent(ready ? 1200 : 120); };
      sock.onmessage = (ev) => {
        if (ws !== sock || closed) return;
        lastRxAt = Date.now();
        let chunk;
        try { chunk = ev.data instanceof ArrayBuffer ? new Uint8Array(ev.data) : new Uint8Array(ev.data); } catch { return; }
        rxBuf = rxBuf.length ? concatBytes([rxBuf, chunk]) : chunk;
        const parsed = parsePackets(rxBuf);
        rxBuf = parsed.rest;
        for (const p of parsed.packets) {
          if (p.type === 0x20) { // CONNACK
            if (p.body.length < 2 || p.body[1] !== 0) { failCurrent(120); return; }
            try { sock.send(subscribePacket(1, topic)); } catch { failCurrent(120); return; }
          } else if (p.type === 0x90) { // SUBACK
            if (ready) continue;
            clearAttemptTimers();
            ready = true;
            everReady = true;
            lastRxAt = Date.now();
            pingTimer = setInterval(() => {
              if (ws !== sock || !ready) return;
              // 45 秒没有任何下行报文（含 PINGRESP）视为连接已僵死，主动重连
              if (Date.now() - lastRxAt > 45000) { failCurrent(200); return; }
              try { sock.send(Uint8Array.from([0xc0, 0])); } catch { /* ignore */ }
            }, 15000);
            while (queue.length && ws === sock && ready) {
              const raw = queue.shift();
              try { sock.send(raw); } catch { break; }
            }
            try { if (handlers.onReady) handlers.onReady(); } catch { /* ignore */ }
          } else if (p.type === 0x30) { // PUBLISH
            const b = p.body;
            if (b.length < 3) continue;
            const tl = (b[0] << 8) | b[1];
            if (2 + tl > b.length) continue;
            let pos = 2 + tl;
            const qos = (p.flags >> 1) & 3;
            if (qos > 0) pos += 2;
            if (pos > b.length) continue;
            if (dec.decode(b.slice(2, 2 + tl)) !== topic) continue;
            let msg = null;
            try { msg = JSON.parse(dec.decode(b.slice(pos))); } catch { continue; }
            if (msg && handlers.onMessage) { try { handlers.onMessage(msg); } catch { /* ignore */ } }
          }
        }
      };
    }
    function publish(obj) {
      if (closed) return false;
      let raw;
      try { raw = publishPacket(topic, JSON.stringify(obj)); } catch { return false; }
      if (ready && ws && ws.readyState === 1) {
        try { ws.send(raw); return true; } catch { /* ignore */ }
      }
      if (queue.length < 64) queue.push(raw);
      return false;
    }
    function close() {
      if (closed) return;
      closed = true;
      ready = false;
      clearAttemptTimers();
      if (retryTimer) { clearTimeout(retryTimer); retryTimer = 0; }
      detach();
      queue.length = 0;
    }
    connectNext();
    return {
      publish,
      close,
      topic,
      get ready() { return ready; },
    };
  }

  window.TgSignal = { openRoom, roomTopic, brokers: BROKERS.map((b) => b.url) };
})();