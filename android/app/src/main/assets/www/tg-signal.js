/* v5.91：一起听信令通道（多 Broker 并发 + 在线状态冗余）
   主信令 PeerJS 公共服务器在部分运营商 / 校园网 / 公司网络下可能无法建立 WebSocket，
   公共 MQTT Broker 也可能单点抖动。这里把房间信令同时接到全部可用 Broker 上：
   任意一条通就能交换 WebRTC 的 SDP / ICE，之后转为直连或 TURN 中继；
   媒体与播控数据都不经过 Broker，音频仍由 DTLS-SRTP 端到端加密。 */
(function () {
  if (window.TgSignal) return;
  const BROKERS = [
    { url: 'wss://broker.emqx.io:8084/mqtt', timeout: 6500 },
    { url: 'wss://broker.hivemq.com:8884/mqtt', timeout: 3500 },
    { url: 'wss://mqtt.eclipseprojects.io/mqtt', timeout: 3500 },
  ];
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

  /* 单 Broker 连接：固定一个 Broker，断线按退避自动重连并重新订阅 */
  function openBroker(topic, broker, events) {
    let ws = null, closed = false, ready = false, everReady = false;
    let retryTimer = 0, attemptTimer = 0, pingTimer = 0, rxBuf = new Uint8Array(0);
    let openedAt = Date.now(), lastRxAt = 0, retryCount = 0, notifiedUnavailable = false;
    const queue = [];
    const clientId = 'fm' + randId(8) + Date.now().toString(36).slice(-4);

    function clearTimers() {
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
    function fail(delay) {
      if (closed) return;
      clearTimers();
      const wasReady = ready;
      ready = false;
      detach();
      if (wasReady) {
        retryCount = 0;
        try { events.onDown && events.onDown(); } catch { /* ignore */ }
      }
      if (retryTimer) clearTimeout(retryTimer);
      const wait = delay == null ? (wasReady ? 400 : Math.min(8000, 500 * Math.pow(1.7, retryCount))) : delay;
      if (!wasReady) retryCount = Math.min(6, retryCount + 1);
      retryTimer = setTimeout(connect, wait);
    }
    function flushQueue(sock) {
      while (queue.length && ws === sock && ready) {
        const raw = queue.shift();
        try { sock.send(raw); } catch { break; }
      }
    }
    function connect() {
      if (closed) return;
      retryTimer = 0;
      if (!everReady && Date.now() - openedAt > 9000 && !notifiedUnavailable) {
        notifiedUnavailable = true;
        try { events.onUnavailable && events.onUnavailable(); } catch { /* ignore */ }
      }
      rxBuf = new Uint8Array(0);
      let sock;
      try { sock = new WebSocket(broker.url, 'mqtt'); } catch (e) { fail(400); return; }
      ws = sock;
      sock.binaryType = 'arraybuffer';
      attemptTimer = setTimeout(() => { if (ws === sock && !ready) fail(); }, broker.timeout);
      sock.onopen = () => {
        if (ws !== sock || closed) return;
        try { sock.send(connectPacket(clientId)); } catch { fail(); }
      };
      sock.onerror = () => { if (ws === sock) fail(); };
      sock.onclose = () => { if (ws === sock) fail(ready ? 400 : null); };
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
            if (p.body.length < 2 || p.body[1] !== 0) { fail(800); return; }
            try { sock.send(subscribePacket(1, topic)); } catch { fail(); return; }
          } else if (p.type === 0x90) { // SUBACK
            if (ready) continue;
            clearTimers();
            ready = true;
            everReady = true;
            retryCount = 0;
            lastRxAt = Date.now();
            pingTimer = setInterval(() => {
              if (ws !== sock || !ready) return;
              // 45 秒没有任何下行报文（含 PINGRESP）视为连接已僵死，主动重连
              if (Date.now() - lastRxAt > 45000) { fail(200); return; }
              try { sock.send(Uint8Array.from([0xc0, 0])); } catch { /* ignore */ }
            }, 15000);
            flushQueue(sock);
            try { events.onReady && events.onReady(); } catch { /* ignore */ }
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
            if (msg && events.onMessage) { try { events.onMessage(msg); } catch { /* ignore */ } }
          }
        }
      };
    }
    connect();
    return {
      publishTo(destTopic, json) {
        if (closed) return false;
        let raw;
        try { raw = publishPacket(destTopic, json); } catch { return false; }
        if (ready && ws && ws.readyState === 1) {
          try { ws.send(raw); return true; } catch { /* ignore */ }
        }
        if (queue.length < 96) queue.push(raw);
        return false;
      },
      close() {
        if (closed) return;
        closed = true;
        ready = false;
        clearTimers();
        if (retryTimer) { clearTimeout(retryTimer); retryTimer = 0; }
        detach();
        queue.length = 0;
      },
      get ready() { return ready; },
    };
  }

  /* 多 Broker 并发信令总线：同一主题同时挂在全部 Broker 上，发布时每条通的路都发；
     收到跨 Broker 重复消息按 mid 去重。只有全部线路都断开才算 onDown。 */
  function openMesh(topic, handlers) {
    handlers = handlers || {};
    if (!topic) {
      return { publish() { return false; }, publishTo() { return false; }, close() {}, topic: '', get ready() { return false; } };
    }
    let closed = false, readyCount = 0, everReady = false, unavailableNotified = false;
    let unavailableTimer = 0;
    const seen = new Map(); // mid -> at
    const seenOrder = [];
    function rememberSeen(mid) {
      if (!mid) return false;
      const now = Date.now();
      if (seen.has(mid)) {
        const at = seen.get(mid);
        if (now - at < 30000) return true;
      }
      seen.set(mid, now);
      seenOrder.push(mid);
      while (seenOrder.length > 800) {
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
        handlers.decrypt(msg).then((plain) => {
          if (closed || !plain || typeof plain !== 'object' || (msg.mid && plain.mid && plain.mid !== msg.mid)) return;
          try { handlers.onMessage && handlers.onMessage(plain); } catch { /* ignore */ }
        }).catch(() => {});
        return;
      }
      if (useCrypto && !handlers.allowPlain) return;
      try { handlers.onMessage && handlers.onMessage(msg); } catch { /* ignore */ }
    }
    const buses = BROKERS.map((broker) => openBroker(topic, broker, {
      onReady: () => {
        if (closed) return;
        const wasZero = readyCount === 0;
        readyCount += 1;
        if (wasZero) {
          if (!everReady) {
            everReady = true;
            if (unavailableTimer) { clearTimeout(unavailableTimer); unavailableTimer = 0; }
          }
          try { handlers.onReady && handlers.onReady(); } catch { /* ignore */ }
        } else {
          try { handlers.onUp && handlers.onUp(); } catch { /* ignore */ }
        }
      },
      onDown: () => {
        if (closed) return;
        readyCount = Math.max(0, readyCount - 1);
        if (readyCount === 0) {
          try { handlers.onDown && handlers.onDown(); } catch { /* ignore */ }
        }
      },
      onUnavailable: () => {
        if (closed || everReady || unavailableNotified) return;
        unavailableNotified = true;
        try { handlers.onUnavailable && handlers.onUnavailable(); } catch { /* ignore */ }
      },
      onMessage: accept,
    }));
    unavailableTimer = setTimeout(() => {
      if (closed || everReady || unavailableNotified) return;
      unavailableNotified = true;
      try { handlers.onUnavailable && handlers.onUnavailable(); } catch { /* ignore */ }
    }, 10000);
    function rawSend(destTopic, obj) {
      let json;
      try { json = JSON.stringify(obj); } catch { return false; }
      if (obj.mid) rememberSeen(obj.mid);
      if (typeof handlers.onOutgoingWire === 'function') { try { handlers.onOutgoingWire(obj, destTopic); } catch { /* ignore */ } }
      let any = false;
      for (const b of buses) { try { if (b.publishTo(destTopic, json)) any = true; } catch { /* ignore */ } }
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
        for (const b of buses) { try { b.close(); } catch { /* ignore */ } }
      },
      get ready() { return readyCount > 0; },
      get count() { return readyCount; },
    };
  }

  // Trystero 式无服务器 P2P Topic Mesh（PeerJS DataChannel 传输层）：
  // 主题哈希派生确定性 Hub Peer ID，先到先得当选 Hub，其余成员星型连入并由 Hub 洪泛转发；
  // Hub 掉线自动重选收敛。与 openMesh 组合成 openHybridMesh，wire 复用同一加密信封并共享 mid 去重。
  const PEER_MESH_STUN = [
    { urls: 'stun:stun.cloudflare.com:3478' },
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun.miwifi.com:3478' }
  ];
  function peerMeshHash24(str) {
    let h1 = 2166136261 >>> 0, h2 = 2246822519 >>> 0, h3 = 3266489917 >>> 0;
    const s = String(str || '');
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 16777619) >>> 0;
      h2 = Math.imul(h2 ^ c, 2246822519) >>> 0;
      h3 = Math.imul(h3 ^ (c + i), 3266489917) >>> 0;
    }
    return (h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0') + h3.toString(16).padStart(8, '0')).slice(0, 24);
  }
  function isWireLike(m) {
    return m && typeof m === 'object' && (m.enc === 1 || typeof m.mid === 'string' || typeof m.kind === 'string');
  }
  function createPeerMesh(topic, opts) {
    const hubId = 'fmp-' + peerMeshHash24(topic);
    const onLocalWire = opts && opts.onLocalWire;
    const peerOpts = { debug: 0, config: { iceServers: PEER_MESH_STUN, iceCandidatePoolSize: 4 } };
    let closed = false, peer = null, role = 'none', hubConn = null;
    let downstream = new Map(), timers = new Set(), readyCbs = [], generation = 0;
    const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); if (!closed) fn(); }, ms); timers.add(t); return t; };
    const notifyReady = () => { readyCbs.splice(0).forEach((fn) => { try { fn(); } catch { /* ignore */ } }); };
    const dropPeer = (p) => {
      if (!p) return;
      p._fmMeshDropped = true;
      if (peer === p) peer = null;
      try { p.destroy(); } catch { /* ignore */ }
    };
    const closeConnSafe = (c) => { if (!c) return; c._fmMeshClosed = true; try { c.close(); } catch { /* ignore */ } };
    const clearLinks = () => {
      for (const c of downstream.values()) closeConnSafe(c);
      downstream.clear();
      if (hubConn) { closeConnSafe(hubConn); hubConn = null; }
    };
    const sendLocalOut = (wire) => {
      if (closed || !wire) return;
      if (role === 'hub') {
        for (const c of downstream.values()) {
          if (c && c.open) { try { c.send(wire); } catch { /* ignore */ } }
        }
      } else if (hubConn && hubConn.open) {
        try { hubConn.send(wire); } catch { /* ignore */ }
      }
    };
    const becomeHub = (p, gen) => {
      role = 'hub';
      p.on('connection', (conn) => {
        if (closed || gen !== generation || !conn) return;
        const key = conn.peer || '';
        conn.on('open', () => {
          if (closed || conn._fmMeshClosed || gen !== generation) return;
          const k = conn.peer || key;
          const prev = downstream.get(k);
          if (prev && prev !== conn) closeConnSafe(prev);
          downstream.set(k, conn);
        });
        conn.on('data', (wire) => {
          if (closed || gen !== generation || !isWireLike(wire)) return;
          try { if (onLocalWire) onLocalWire(wire); } catch { /* ignore */ }
          for (const c of downstream.values()) {
            if (c !== conn && c && c.open) { try { c.send(wire); } catch { /* ignore */ } }
          }
        });
        conn.on('close', () => {
          for (const [k, c] of downstream.entries()) if (c === conn) downstream.delete(k);
        });
        conn.on('error', () => {});
      });
      p.on('disconnected', () => { if (!closed && gen === generation && peer === p) { try { p.reconnect(); } catch { /* ignore */ } } });
      p.on('close', () => { if (!closed && !p._fmMeshDropped && gen === generation && peer === p) scheduleElect(600 + Math.floor(Math.random() * 1200)); });
      notifyReady();
    };
    const connectHub = (p, gen) => {
      if (closed || gen !== generation || role !== 'member' || !p.open || hubConn) return;
      const c = p.connect(hubId, { reliable: true, serialization: 'json' });
      hubConn = c;
      c.on('open', () => { if (closed || gen !== generation || hubConn !== c) return; notifyReady(); });
      c.on('data', (wire) => { if (closed || gen !== generation || !isWireLike(wire)) return; try { if (onLocalWire) onLocalWire(wire); } catch { /* ignore */ } });
      c.on('close', () => {
        if (closed || c._fmMeshClosed || gen !== generation || hubConn !== c) return;
        hubConn = null;
        later(() => {
          if (closed || gen !== generation) return;
          if (peer && peer.open && role === 'member') connectHub(peer, gen);
          else if (role === 'member') scheduleElect(400);
        }, 900);
      });
      c.on('error', () => {});
    };
    const startMember = (gen, initialDelay) => {
      later(() => {
        if (closed || gen !== generation) return;
        let p = null;
        try { p = new window.Peer(undefined, peerOpts); } catch { scheduleElect(1500); return; }
        peer = p;
        let opened = false;
        p.on('open', () => {
          if (closed || gen !== generation || peer !== p) return;
          opened = true;
          role = 'member';
          connectHub(p, gen);
        });
        p.on('disconnected', () => { if (!closed && gen === generation && peer === p) { try { p.reconnect(); } catch { /* ignore */ } } });
        p.on('close', () => { if (!closed && !p._fmMeshDropped && gen === generation && peer === p) scheduleElect(800 + Math.floor(Math.random() * 1200)); });
        p.on('error', (err) => {
          if (closed || gen !== generation || peer !== p) return;
          const type = err && err.type;
          if (type === 'peer-unavailable' && opened) {
            scheduleElect(300 + Math.floor(Math.random() * 1200));
          } else if (!opened && (type === 'network' || type === 'server-error' || type === 'socket-error' || type === 'socket-closed')) {
            scheduleElect(1500 + Math.floor(Math.random() * 1500));
          }
        });
      }, initialDelay || 0);
    };
    const scheduleElect = (delay) => {
      if (closed) return;
      generation++;
      const gen = generation;
      for (const t of timers) clearTimeout(t);
      timers.clear();
      clearLinks();
      dropPeer(peer);
      later(() => {
        if (closed || gen !== generation) return;
        let p = null;
        try { p = new window.Peer(hubId, peerOpts); } catch { startMember(gen, 200); return; }
        peer = p;
        role = 'candidate';
        let settled = false;
        p.on('open', () => {
          if (closed || gen !== generation || peer !== p || settled) return;
          settled = true;
          becomeHub(p, gen);
        });
        p.on('disconnected', () => { if (!closed && gen === generation && peer === p) { try { p.reconnect(); } catch { /* ignore */ } } });
        p.on('close', () => { if (!closed && !p._fmMeshDropped && gen === generation && peer === p) scheduleElect(800 + Math.floor(Math.random() * 1000)); });
        p.on('error', (err) => {
          if (closed || gen !== generation || peer !== p || settled) return;
          const type = err && err.type;
          if (type === 'unavailable-id') {
            settled = true;
            clearLinks();
            dropPeer(p);
            startMember(gen, 100);
          } else {
            settled = true;
            scheduleElect(1500 + Math.floor(Math.random() * 1200));
          }
        });
        later(() => {
          if (closed || gen !== generation || role !== 'candidate' || settled) return;
          settled = true;
          scheduleElect(500);
        }, 12000);
      }, delay);
    };
    scheduleElect(60 + Math.floor(Math.random() * 120));
    return {
      send(wire) { sendLocalOut(wire); },
      onReady(fn) { if (typeof fn === 'function') readyCbs.push(fn); },
      close() {
        closed = true;
        generation++;
        for (const t of timers) clearTimeout(t);
        timers.clear();
        clearLinks();
        dropPeer(peer);
      },
      get ready() { return role === 'hub' ? !!(peer && peer.open) : !!(hubConn && hubConn.open); },
      get role() { return role; }
    };
  }

  function openHybridMesh(topic, handlers) {
    handlers = handlers || {};
    let pMesh = null, closed = false;
    const fireReady = () => { try { if (handlers.onReady) handlers.onReady(); } catch { /* ignore */ } };
    const mqtt = openMesh(topic, Object.assign({}, handlers, {
      onOutgoingWire: (wire, destTopic) => {
        if (closed || !pMesh || !wire) return;
        if (!destTopic || destTopic === topic) pMesh.send(wire);
      }
    }));
    try {
      pMesh = createPeerMesh(topic, {
        onLocalWire: (wire) => { if (!closed && mqtt && mqtt.inject) mqtt.inject(wire); }
      });
      pMesh.onReady(() => { if (!closed) fireReady(); });
    } catch { /* P2P 不可用时退回纯 MQTT */ }
    return {
      topic,
      publish(obj) { return mqtt.publish(obj); },
      publishTo(destTopic, obj) {
        if (destTopic && destTopic !== topic && mqtt.publishTo) return mqtt.publishTo(destTopic, obj);
        return mqtt.publish(obj);
      },
      close() {
        closed = true;
        if (pMesh) { try { pMesh.close(); } catch { /* ignore */ } }
        try { mqtt.close(); } catch { /* ignore */ }
      },
      get ready() { return mqtt.ready || !!(pMesh && pMesh.ready); },
      get count() { return mqtt.count + (pMesh && pMesh.ready ? 1 : 0); }
    };
  }

  window.TgSignal = {
    openRoom(room, handlers, opts) { return openMesh((opts && opts.topic) || roomTopic(room), handlers); },
    openHybridRoom(room, handlers, opts) { return openHybridMesh((opts && opts.topic) || roomTopic(room), handlers); },
    openMesh,
    openHybridMesh,
    openPresence(id, handlers) { return openMesh(presenceTopic(id), handlers); },
    roomTopic,
    presenceTopic,
    brokers: BROKERS.map((b) => b.url),
  };
})();