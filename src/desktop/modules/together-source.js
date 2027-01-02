/* ==========================================================================
   Fairy Music — 一起听「完整音源直传 / 边收边播 + 本机缓存 + 时钟对齐」子系统
   - 房主：把当前歌曲的完整音频源通过 WebRTC DataChannel 分片发给听众
   - 听众：支持的容器（MP3 / M4A / AAC / WebM）在收到首段后通过 MSE 边收边播，
     同时保留原始分片用于断点续传与完整缓存；不支持的格式回落到完整 Blob 缓存
   - 未收齐 / 不支持 / 失败时自动回落到房主实时音频流，不打断播放
   - 可选：房主把 AES-GCM 加密分片同步到用户配置的 HTTP 分片中转站，听众可优先从
     中转站拉取，失败自动回落直传或实时流
   - 仅依赖注入的 deps（不直接访问 window.sona），便于单测与隔离验证
   ========================================================================== */

export function createTogetherSourceTransfer(deps) {
  const d = deps || {};
  const CHUNK = 16 * 1024;
  // 分片直传只保留很浅的发送队列（几 KB）：高延迟链路上堆几百 KB 分片会把 ping / 队列同步 / 切歌指令
  // 一起堵在可靠 DataChannel 后面（实测造成数百毫秒“假 RTT”和卡顿），同时挤占实时音频。
  const HIGH_WATER = 4 * 1024;
  const MAX_BYTES = 220 * 1024 * 1024;
  const STALL_MS = 14000;
  const REQ_INTERVAL_MS = 4000;
  const PROBE_MS = 8000;
  const MAX_BUSY = 5;
  const MSE_INITIAL_SEC = 2.4;
  const MSE_AHEAD_SEC = 1.6;
  const MSE_ACTIVATE_SEC = 1.0;
  const MSE_UNDERRUN_MS = Math.max(300, Number(d.mseUnderrunMs) || 1500);
  const MSE_APPEND_BATCH = 64 * 1024;
  const RELAY_PUT_CONCURRENCY = 3;
  const RELAY_FAIL_LIMIT = 8;
  const RELAY_MISS_LIMIT = 24;
  const RELAY_QUEUE_LOW = 24;
  const now = () => (typeof d.now === 'function' ? Number(d.now()) || Date.now() : Date.now());
  const fetchImpl = (...args) => (typeof d.fetch === 'function' ? d.fetch(...args) : fetch(...args));
  const makeUrl = (blob) => (typeof d.createObjectUrl === 'function' ? d.createObjectUrl(blob) : URL.createObjectURL(blob));
  const revokeUrl = (url) => {
    if (!url) return;
    try {
      if (typeof d.revokeObjectUrl === 'function') d.revokeObjectUrl(url);
      else if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(url);
    } catch { /* ignore */ }
  };
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(1, Number(ms) || 1)));
  const hostTasks = new Map(); // guest -> task
  const gs = {
    uid: '', cached: null, blobActive: false, savedRemote: null, recv: null,
    reqUid: '', disabledUid: '', nextReqAt: 0, busyCount: 0, loop: 0,
    lastUiAt: 0, switching: false, cachedAt: 0, relayFailedUid: '', finishingUid: '',
    localTried: '', localPending: false, localStartedAt: 0, localFailed: new Set(),
    linksTried: '', linksPending: false, linksProbing: '', linksAt: 0, linksSeq: 0,
  };
  let sidSeq = 0;

  function normalizeAudioMime(raw, url, name) {
    const s = String(raw || '').split(';')[0].trim().toLowerCase();
    if (s && s !== 'application/octet-stream' && s !== 'binary/octet-stream' && s !== 'application/binary') return s;
    const hay = `${String(name || '')} ${String(url || '')}`.toLowerCase();
    if (/\.flac(\?|#|&|$)/.test(hay)) return 'audio/flac';
    if (/\.(m4a|mp4)(\?|#|&|$)/.test(hay)) return 'audio/mp4';
    if (/\.aac(\?|#|&|$)/.test(hay)) return 'audio/aac';
    if (/\.wav(\?|#|&|$)/.test(hay)) return 'audio/wav';
    if (/\.webm(\?|#|&|$)/.test(hay)) return 'audio/webm';
    if (/\.ogg(\?|#|&|$)/.test(hay)) return 'audio/ogg';
    if (/\.mp3(\?|#|&|$)/.test(hay)) return 'audio/mpeg';
    return s || 'audio/mpeg';
  }

  function getMediaSourceCtor() {
    try {
      if (typeof d.MediaSource === 'function') return d.MediaSource;
      if (typeof MediaSource === 'function') return MediaSource;
    } catch { /* ignore */ }
    return null;
  }

  function mseMimeFor(mime, name) {
    const MS = getMediaSourceCtor();
    if (!MS || typeof MS.isTypeSupported !== 'function') return '';
    const base = String(mime || '').toLowerCase();
    const nameStr = String(name || '').toLowerCase();
    let candidates = [];
    if (/mpeg|mp3/.test(base) || /\.mp3(\?|#|$)/.test(nameStr)) candidates = ['audio/mpeg'];
    else if (/mp4|m4a|aac/.test(base) || /\.(m4a|mp4|aac)(\?|#|$)/.test(nameStr)) candidates = ['audio/mp4; codecs="mp4a.40.2"', 'audio/mp4', 'audio/aac'];
    else if (/webm/.test(base) || /\.webm(\?|#|$)/.test(nameStr)) candidates = ['audio/webm; codecs="opus"', 'audio/webm'];
    else if (/ogg/.test(base) || /\.ogg(\?|#|$)/.test(nameStr)) candidates = ['audio/ogg; codecs="vorbis"', 'audio/ogg; codecs="opus"'];
    else if (base && !/octet-stream/.test(base)) candidates = [base];
    for (const type of candidates) {
      try { if (MS.isTypeSupported(type)) return type; } catch { /* ignore */ }
    }
    return '';
  }

  /* ---------------------------------------------------------------- 房主侧 */

  function cancelHostTask(g) {
    const task = g && hostTasks.get(g);
    if (!task) return;
    task.cancelled = true;
    try { if (task.ac && typeof task.ac.abort === 'function') task.ac.abort(); } catch { /* ignore */ }
    hostTasks.delete(g);
  }

  function hostDropGuest(g) {
    cancelHostTask(g);
  }

  async function waitDrain(conn, task) {
    let guard = 0;
    while (!task.cancelled) {
      let buffered = 0;
      try { buffered = typeof conn.bufferedAmount === 'function' ? Number(conn.bufferedAmount()) || 0 : 0; } catch { buffered = 0; }
      if (buffered <= HIGH_WATER) return true;
      if (++guard > 6000) return true;
      await sleep(3);
    }
    return false;
  }

  function hostSendSafe(conn, task, obj) {
    if (!task || task.cancelled) return false;
    try {
      if (!conn || !conn.open) return false;
      conn.send(obj);
      return true;
    } catch { return false; }
  }

  function hostOnRelayAck(g, msg) {
    const task = g && hostTasks.get(g);
    if (!task || task.cancelled || !msg) return;
    if (msg.sid && task.sid && String(msg.sid) !== task.sid) return;
    if (String(msg.uid || '') !== task.uid) return;
    task.relayOnly = true;
  }

  function hostOnLinkRequest(g, msg) {
    if (!g || !g.conn) return;
    const uid = String((msg && msg.uid) || '').slice(0, 300);
    if (!uid) return;
    let src = null;
    try { src = typeof d.getHostSource === 'function' ? d.getHostSource() : null; } catch { src = null; }
    const send = (payload) => { try { if (g.conn && g.conn.open) g.conn.send(payload); } catch { /* ignore */ } };
    if (!src || src.unsupported || String(src.uid || '') !== uid || !src.share || !Array.isArray(src.share.candidates)) {
      send({ t: 'src-links', uid, links: [] });
      return;
    }
    const links = [];
    const seen = new Set();
    for (const c of src.share.candidates) {
      const url = String((c && c.url) || '').trim();
      if (!/^https?:\/\//i.test(url) || seen.has(url)) continue;
      seen.add(url);
      const headers = {};
      const raw = c && c.headers;
      if (raw && typeof raw === 'object') {
        for (const k of ['Referer', 'Origin', 'User-Agent', 'Accept', 'Accept-Language']) {
          const v = raw[k];
          if (typeof v === 'string' && v && !/[\r\n]/.test(v)) headers[k] = v.slice(0, 512);
        }
      }
      links.push({ url, headers });
      if (links.length >= 4) break;
    }
    send({ t: 'src-links', uid, links, quality: src.quality || '', qualityTier: src.qualityTier || '', qualityDetail: src.qualityDetail || '' });
  }

  function hostOnRequest(g, msg) {
    if (!g || !g.conn) return;
    const uid = String((msg && msg.uid) || '').slice(0, 300);
    if (!uid) return;
    const conn = g.conn;
    const send = (obj) => {
      try { if (conn.open) { conn.send(obj); return true; } } catch { /* ignore */ }
      return false;
    };
    if (typeof conn.sendBinary !== 'function') {
      send({ t: 'src-fail', uid, reason: 'unsupported', fatal: true });
      return;
    }
    const wantDirect = !!(msg && msg.direct === true);
    const reqOffset = Math.max(0, Math.min(MAX_BYTES - 1, Math.floor(Number(msg && msg.offset) || 0)));
    const task = hostTasks.get(g);
    if (task && task.uid === uid && !task.cancelled) {
      if (wantDirect || reqOffset > 0) cancelHostTask(g);
      else return;
    }
    cancelHostTask(g);
    if (typeof d.isHostGuestDj === 'function' && d.isHostGuestDj()) {
      send({ t: 'src-fail', uid, reason: 'dj', fatal: true });
      return;
    }
    const cur = typeof d.getHostSource === 'function' ? d.getHostSource() : null;
    if (cur && cur.unsupported) {
      send({ t: 'src-fail', uid, reason: 'unsupported', fatal: true });
      return;
    }
    if (!cur || !cur.url) {
      send({ t: 'src-busy', uid, retry: 1500 });
      return;
    }
    if (String(cur.uid || '') !== uid) {
      send({ t: 'src-busy', uid, retry: 1200 });
      return;
    }
    const sid = 's' + (++sidSeq).toString(36) + '-' + Math.random().toString(36).slice(2, 6);
    const ntask = { uid, sid, cancelled: false, ac: typeof AbortController === 'function' ? new AbortController() : null, bytes: 0, relayOnly: false };
    hostTasks.set(g, ntask);
    (async () => {
      let reader = null;
      let relayCleanup = null;
      try {
        const signal = ntask.ac ? ntask.ac.signal : undefined;
        const opts = { cache: 'no-store', signal };
        if (reqOffset > 0) opts.headers = { Range: 'bytes=' + reqOffset + '-' };
        let res = await fetchImpl(cur.url, opts);
        if (res && !res.ok && reqOffset > 0) res = await fetchImpl(cur.url, { cache: 'no-store', signal });
        if (!res || !res.ok) throw new Error('http ' + (res ? res.status : 0));
        if (ntask.cancelled) return;
        const h = res.headers;
        const getH = (k) => (h && typeof h.get === 'function' ? h.get(k) : '') || '';
        const isPartial = Number(res.status) === 206;
        let skipLeft = reqOffset > 0 && !isPartial ? reqOffset : 0;
        let size = 0;
        if (isPartial) {
          const cr = String(getH('content-range') || '');
          const m = /bytes\s+\d+-\d+\/(\d+)/i.exec(cr);
          if (m) size = Number(m[1]) || 0;
        }
        if (!size) {
          const cl = Number(getH('content-length')) || 0;
          if (cl) size = cl + (isPartial ? reqOffset : 0);
        }
        const mime = normalizeAudioMime(getH('content-type'), cur.url, cur.name);
        const duration = Number(cur.duration) || 0;
        const metaBase = {
          sid, uid, offset: reqOffset, size, mime, duration,
          quality: String(cur.quality || ''), qualityTier: String(cur.qualityTier || ''), qualityDetail: String(cur.qualityDetail || ''), name: String(cur.name || ''),
        };
        let relayInfo = null;
        let relayUploader = null;
        let relayCtx = null;
        const relayClient = d.relay;
        let relayBase = '';
        try { relayBase = relayClient && typeof relayClient.baseUrl === 'function' ? String(relayClient.baseUrl() || '') : ''; } catch { relayBase = ''; }
        const relayRoom = typeof d.getHostRoom === 'function' ? String(d.getHostRoom() || '') : '';
        const relayKey = typeof d.getHostRoomKey === 'function' ? String(d.getHostRoomKey() || '') : '';
        if (!wantDirect && relayClient && relayBase && relayRoom && relayKey && typeof relayClient.beginHost === 'function') {
          const totalChunks = size > 0 ? Math.ceil(size / CHUNK) : 0;
          const ready = Promise.resolve()
            .then(() => relayClient.beginHost({ room: relayRoom, sid, base: relayBase, meta: Object.assign({}, metaBase, { chunkSize: CHUNK, chunks: totalChunks }) }))
            .then(() => true).catch(() => false);
          relayCtx = { room: relayRoom, sid, base: relayBase, key: relayKey, totalChunks };
          const queue = [];
          let active = 0;
          let failed = false;
          let completed = false;
          let completing = false;
          let ended = false;
          let lastCount = totalChunks;
          const finish = async () => {
            if (completed || completing || failed || !ended || queue.length || active > 0) return;
            completing = true;
            if (!(await ready) || failed) { completing = false; return; }
            completed = true;
            try { await relayClient.completeHost({ room: relayRoom, sid, base: relayBase, chunks: lastCount }); } catch { /* ignore */ }
          };
          const pump = async () => {
            if (!(await ready)) failed = true;
            while (!failed && active < RELAY_PUT_CONCURRENCY && queue.length && !ntask.cancelled) {
              const item = queue.shift();
              active++;
              Promise.resolve().then(() => relayClient.putChunk({
                room: relayRoom, sid, index: item.index, bytes: item.bytes, secret: relayKey, base: relayBase,
              })).catch(() => { failed = true; }).finally(() => { active--; pump(); void finish(); });
            }
            void finish();
          };
          relayUploader = {
            enqueue(index, bytes) {
              if (failed || ntask.cancelled) return;
              if (queue.length > 96) { failed = true; queue.length = 0; return; }
              lastCount = Math.max(lastCount, index + 1);
              const copy = new Uint8Array(bytes.byteLength);
              copy.set(bytes);
              queue.push({ index, bytes: copy });
              void pump();
            },
            // 仅走中转时按上传队列反向限速，避免源站下载过快把 96 待传队列撑爆导致中转半途而废
            async waitRoom(limit) {
              let guard = 0;
              while (!ntask.cancelled && !failed && (queue.length + active) > limit && guard < 4000) {
                await sleep(15);
                guard++;
              }
              return !failed && !ntask.cancelled;
            },
            finish() { ended = true; void finish(); },
          };
          relayCleanup = () => {
            try { if (typeof relayClient.remove === 'function') relayClient.remove({ room: relayRoom, sid, base: relayBase }).catch(() => {}); } catch { /* ignore */ }
          };
          // 房间码加入时听众没有邀请链接里的密钥，经 WebRTC 加密 DataChannel 随 src-meta 下发中转密钥
          relayInfo = { sid, base: relayBase, chunkSize: CHUNK, room: relayRoom, key: relayKey };
        }
        if (size > MAX_BYTES) {
          hostSendSafe(conn, ntask, { t: 'src-fail', uid, reason: 'too-large', fatal: true });
          return;
        }
        const metaMsg = Object.assign({ t: 'src-meta' }, metaBase);
        if (relayInfo) metaMsg.relay = relayInfo;
        if (!hostSendSafe(conn, ntask, metaMsg)) throw new Error('closed');
        if (!res.body || typeof res.body.getReader !== 'function') throw new Error('no-body');
        reader = res.body.getReader();
        let position = reqOffset;
        let pending = new Uint8Array(0);
        const emitChunk = async (part) => {
          if (ntask.cancelled) return false;
          const idx = Math.floor(position / CHUNK);
          if (relayUploader) {
            relayUploader.enqueue(idx, part);
            if (ntask.relayOnly) await relayUploader.waitRoom(RELAY_QUEUE_LOW);
          }
          if (!ntask.relayOnly) {
            await waitDrain(conn, ntask);
            if (ntask.cancelled) return false;
            if (!conn.open) throw new Error('closed');
            const buf = part.buffer.slice(part.byteOffset, part.byteOffset + part.byteLength);
            conn.sendBinary(buf);
          }
          position += part.byteLength;
          ntask.bytes = position;
          return true;
        };
        while (!ntask.cancelled) {
          const step = await reader.read();
          if (step.done) break;
          let value = step.value;
          if (!value || !value.length) continue;
          if (skipLeft > 0) {
            if (value.length <= skipLeft) { skipLeft -= value.length; continue; }
            value = value.subarray(skipLeft);
            skipLeft = 0;
          }
          const merged = new Uint8Array(pending.length + value.length);
          merged.set(pending);
          merged.set(value, pending.length);
          pending = merged;
          while (pending.length >= CHUNK && !ntask.cancelled) {
            const part = pending.subarray(0, CHUNK);
            const ok = await emitChunk(part);
            if (!ok) break;
            pending = pending.slice(CHUNK);
          }
        }
        if (ntask.cancelled) return;
        if (skipLeft > 0) throw new Error('short-source');
        if (pending.length) await emitChunk(pending);
        if (ntask.cancelled) return;
        if (position > MAX_BYTES) {
          const err = new Error('too-large');
          err.fatal = true;
          throw err;
        }
        if (relayUploader) relayUploader.finish();
        if (!ntask.relayOnly) hostSendSafe(conn, ntask, { t: 'src-end', sid, uid, bytes: position, size: size || position });
      } catch (err) {
        if (ntask.cancelled) return;
        const fatal = !!(err && err.fatal);
        hostSendSafe(conn, ntask, { t: 'src-fail', uid, reason: fatal ? 'too-large' : String((err && err.message) || 'fail').slice(0, 80), fatal });
      } finally {
        try { if (reader && typeof reader.cancel === 'function') reader.cancel().catch(() => {}); } catch { /* ignore */ }
        if (relayCleanup && ntask.cancelled) relayCleanup();
        if (hostTasks.get(g) === ntask) hostTasks.delete(g);
      }
    })();
  }

  /* ---------------------------------------------------------------- 听众侧 */

  const currentUid = () => (typeof d.getGuestSongUid === 'function' ? String(d.getGuestSongUid() || '') : '');
  const guestCanUse = () => !!(typeof d.isGuestActive === 'function' && d.isGuestActive());
  const guestPlaying = () => !!(typeof d.isGuestPlaying === 'function' && d.isGuestPlaying());
  const getConn = () => {
    try {
      const c = typeof d.getGuestConn === 'function' ? d.getGuestConn() : null;
      return c && c.open && typeof c.sendBinary === 'function' ? c : null;
    } catch { return null; }
  };
  const getAudio = () => { try { return (typeof d.getGuestAudio === 'function' && d.getGuestAudio()) || null; } catch { return null; } };
  const targetPos = () => {
    try {
      const v = Number(typeof d.getGuestPositionSec === 'function' ? d.getGuestPositionSec() : 0);
      return Number.isFinite(v) && v > 0 ? v : 0;
    } catch { return 0; }
  };
  const emitUi = (force) => {
    const t = now();
    if (!force && t - gs.lastUiAt < 250) return;
    gs.lastUiAt = t;
    try { if (typeof d.refreshTogetherUi === 'function') d.refreshTogetherUi(); } catch { /* ignore */ }
  };

  function destroyStreamEntry(entry) {
    if (!entry || entry._dead) return;
    entry._dead = true;
    if (entry.mseState) {
      entry.mseState.failed = true;
      try { entry.mseState.queue.length = 0; } catch { /* ignore */ }
      try { if (entry.mseState.failTimer) clearTimeout(entry.mseState.failTimer); } catch { /* ignore */ }
      try {
        const ma = entry.mseState.audio;
        if (ma && entry.mseState.onErr) ma.removeEventListener('error', entry.mseState.onErr);
        if (ma && entry.mseState.onWait) { ma.removeEventListener('waiting', entry.mseState.onWait); ma.removeEventListener('stalled', entry.mseState.onWait); }
      } catch { /* ignore */ }
    }
    revokeUrl(entry.url);
  }

  function abortRecv() {
    const R = gs.recv;
    if (!R) return;
    gs.recv = null;
    R.relayStopped = true;
    if (R.entry) {
      const entry = R.entry;
      R.entry = null;
      const wasCached = gs.cached === entry;
      if (wasCached) gs.cached = null;
      if (wasCached && gs.blobActive) restoreRealtime(getAudio(), guestPlaying());
      destroyStreamEntry(entry);
    }
    try { R.chunks.length = 0; } catch { /* ignore */ }
  }

  function estBitrate(R) {
    if (!R || !(R.size > 0) || !(R.duration > 0)) return 0;
    return R.size / R.duration;
  }

  function mseBytesNeeded(R) {
    const rate = estBitrate(R);
    const init = rate ? Math.max(24 * 1024, Math.min(512 * 1024, Math.ceil(rate * MSE_INITIAL_SEC))) : 96 * 1024;
    const ahead = rate ? Math.ceil(rate * MSE_AHEAD_SEC) : 48 * 1024;
    const dur = Number(R.duration) || 0;
    const pos = targetPos();
    if (!dur && pos > 3) return Math.max(init, 768 * 1024);
    const targetByte = dur > 0 && R.size > 0 ? Math.ceil(R.size * Math.min(1, Math.max(0, pos) / dur)) : 0;
    return Math.max(init, targetByte + ahead);
  }

  function failMseEntry(entry, why) {
    if (!entry || entry._dead) return;
    const R = gs.recv;
    entry._dead = true;
    if (entry.mseState) {
      entry.mseState.failed = true;
      try { entry.mseState.queue.length = 0; } catch { /* ignore */ }
      try { if (entry.mseState.failTimer) clearTimeout(entry.mseState.failTimer); } catch { /* ignore */ }
      try {
        const ma = entry.mseState.audio;
        if (ma && entry.mseState.onErr) ma.removeEventListener('error', entry.mseState.onErr);
        if (ma && entry.mseState.onWait) { ma.removeEventListener('waiting', entry.mseState.onWait); ma.removeEventListener('stalled', entry.mseState.onWait); }
      } catch { /* ignore */ }
    }
    if (R && R.entry === entry) {
      R.entry = null;
      R.mseStarted = true;
      R.mseSupported = false;
    }
    const wasCached = gs.cached === entry;
    if (wasCached) gs.cached = null;
    if (wasCached && gs.blobActive) restoreRealtime(getAudio(), guestPlaying());
    revokeUrl(entry.url);
    void why;
    emitUi(true);
  }

  function mseBufferedAhead(sb, target) {
    try {
      const b = sb && sb.buffered;
      if (!b) return -1;
      for (let i = 0; i < b.length; i++) {
        const start = Number(b.start(i)) || 0;
        const end = Number(b.end(i)) || 0;
        if (start <= target + 0.5 && end >= target - 0.05) return end - target;
      }
    } catch { /* ignore */ }
    return -1;
  }

  function tryActivateMse(entry) {
    const M = entry && entry.mseState;
    if (!entry || entry._dead || !M || M.activated || M.failed) return;
    const a = getAudio();
    if (!a) return;
    const target = targetPos();
    const ahead = mseBufferedAhead(M.sb, target);
    if (!(ahead >= MSE_ACTIVATE_SEC || (M.ended && ahead >= 0))) return;
    M.activated = true;
    if (M.failTimer) { try { clearTimeout(M.failTimer); } catch { /* ignore */ } M.failTimer = 0; }
    try { a.currentTime = Math.max(0, target); } catch { /* ignore */ }
    try { a.playbackRate = 1; } catch { /* ignore */ }
    a.muted = false;
    try { if (typeof d.applyGuestVolume === 'function') d.applyGuestVolume(a); } catch { /* ignore */ }
    if (guestPlaying()) {
      let pr = null;
      try { pr = a.play(); } catch { /* ignore */ }
      if (pr && typeof pr.catch === 'function') {
        pr.catch(() => {
          setTimeout(() => {
            if (entry._dead || gs.cached !== entry || !guestPlaying()) return;
            try { const p2 = a.play(); if (p2 && typeof p2.catch === 'function') p2.catch(() => { if (!entry._dead && gs.cached === entry) failMseEntry(entry, 'play-failed'); }); } catch { failMseEntry(entry, 'play-failed'); }
          }, 240);
        });
      }
    } else {
      try { a.pause(); } catch { /* ignore */ }
    }
    try { if (typeof d.onGuestCached === 'function') d.onGuestCached(entry); } catch { /* ignore */ }
    emitUi(true);
  }

  function pumpMse(entry) {
    const M = entry && entry.mseState;
    if (!entry || entry._dead || !M || M.failed || !M.open || !M.sb || M.appending) return;
    if (M.queue.length) {
      let total = 0;
      let count = 0;
      while (count < M.queue.length && total < MSE_APPEND_BATCH) {
        total += M.queue[count].byteLength || 0;
        count++;
      }
      if (!count) { M.queue.shift(); pumpMse(entry); return; }
      let out;
      if (count === 1) out = M.queue.shift();
      else {
        out = new Uint8Array(total);
        let off = 0;
        for (let i = 0; i < count; i++) {
          const c = M.queue.shift();
          out.set(c, off);
          off += c.byteLength;
        }
      }
      try {
        M.appending = true;
        M.sb.appendBuffer(out);
      } catch (err) {
        M.appending = false;
        if (err && (err.name === 'QuotaExceededError' || Number(err.code) === 22)) {
          let recovered = false;
          try {
            const a = getAudio();
            const cur = a && Number(a.currentTime) || 0;
            if (cur > 30 && M.sb && M.sb.buffered && M.sb.buffered.length) {
              const start = M.sb.buffered.start(0);
              if (cur - 20 > start + 1) { M.sb.remove(start, cur - 20); recovered = true; }
            }
          } catch { /* ignore */ }
          if (recovered) { try { M.queue.unshift(out); } catch { /* ignore */ } return; }
        }
        failMseEntry(entry, 'append-error');
      }
      return;
    }
    if (M.ended && M.mediaSource && M.mediaSource.readyState === 'open' && !M.sb.updating) {
      try { M.mediaSource.endOfStream(); } catch { /* ignore */ }
    }
    tryActivateMse(entry);
  }

  function startMseEntry(R) {
    if (!R || R.mseStarted || !R.mseType) return false;
    const MS = getMediaSourceCtor();
    if (!MS) return false;
    const a = getAudio();
    if (!a) return false;
    let ms;
    try { ms = new MS(); } catch { R.mseSupported = false; return false; }
    let url = '';
    try { url = makeUrl(ms); } catch { R.mseSupported = false; return false; }
    const entry = {
      uid: R.uid, url, streaming: true, source: 'host', size: R.size || 0, mime: R.mime || 'audio/mpeg',
      duration: R.duration || 0, quality: R.quality || '', qualityTier: R.qualityTier || '', qualityDetail: R.qualityDetail || '',
      bytes: R.bytes || 0, complete: false, createdAt: now(),
    };
    const M = {
      mediaSource: ms, url, type: R.mseType, sb: null, open: false, appending: false,
      queue: R.chunks.slice(), ended: false, failed: false, activated: false, failTimer: 0, audio: a, onErr: null, onWait: null, lowAt: 0,
    };
    entry.mseState = M;
    R.mseStarted = true;
    R.entry = entry;
    if (!gs.blobActive) {
      try { if (a.srcObject) gs.savedRemote = a.srcObject; } catch { /* ignore */ }
    }
    try {
      try { a.pause(); } catch { /* ignore */ }
      try { a.srcObject = null; } catch { /* ignore */ }
      gs.blobActive = true;
      gs.cachedAt = now();
      gs.cached = entry;
      a.src = url;
      if (typeof a.load === 'function') a.load();
      a.muted = false;
      if (typeof d.applyGuestVolume === 'function') d.applyGuestVolume(a);
      M.onErr = () => { if (entry._dead) return; if (gs.cached === entry || (gs.recv && gs.recv.entry === entry)) failMseEntry(entry, 'audio-error'); };
      // 边收边播一旦在播放中缓冲欠载，不把 <audio> 卡在等待上：短确认后立刻回落实时流/本机源
      M.onWait = () => {
        if (entry._dead || M.failed || !M.activated || M.ended || !guestPlaying()) return;
        setTimeout(() => {
          if (entry._dead || M.failed || M.ended || gs.cached !== entry || !guestPlaying()) return;
          const cur = getAudio();
          if (!cur) return;
          const ahead = mseBufferedAhead(M.sb, Number(cur.currentTime) || targetPos());
          if (Number(cur.readyState) < 3 || (ahead >= 0 && ahead < 0.12)) failMseEntry(entry, 'underrun');
        }, MSE_UNDERRUN_MS);
      };
      try {
        if (typeof a.addEventListener === 'function') {
          a.addEventListener('error', M.onErr);
          a.addEventListener('waiting', M.onWait);
          a.addEventListener('stalled', M.onWait);
        }
      } catch { /* ignore */ }
    } catch {
      gs.cached = entry;
      failMseEntry(entry, 'attach-error');
      return false;
    }
    try {
      ms.addEventListener('sourceopen', () => {
        if (entry._dead || gs.recv !== R) return;
        try {
          const sb = ms.addSourceBuffer(M.type);
          M.sb = sb;
          M.open = true;
          sb.addEventListener('updateend', () => {
            M.appending = false;
            if (entry._dead) return;
            tryActivateMse(entry);
            pumpMse(entry);
          });
          sb.addEventListener('error', () => failMseEntry(entry, 'sb-error'));
          pumpMse(entry);
        } catch {
          failMseEntry(entry, 'sb-open-failed');
        }
      }, { once: true });
    } catch { /* ignore */ }
    try {
      M.failTimer = setTimeout(() => {
        if (!entry._dead && !M.activated && !M.failed) failMseEntry(entry, 'mse-timeout');
      }, 8000);
    } catch { /* ignore */ }
    emitUi(true);
    return true;
  }

  function maybeStartMse(R) {
    if (!R || R.mseStarted || !R.mseSupported || R.entry) return;
    if (R.useRelay && !R.relay) return;
    if (targetPos() > 3.2) return;
    if (R.bytes < mseBytesNeeded(R)) return;
    const rate = estBitrate(R);
    if (!R.ended && rate > 0) {
      const elapsed = Math.max(0, (now() - (Number(R.startedAt) || now())) / 1000);
      if (elapsed >= 0.8 && (R.bytes / elapsed) < rate * 1.08) return;
    }
    startMseEntry(R);
  }

  function restoreRealtime(a, playing) {
    if (!gs.blobActive) return;
    gs.blobActive = false;
    gs.cachedAt = 0;
    if (!a) return;
    try {
      try { a.pause(); } catch { /* ignore */ }
      try { a.removeAttribute('src'); } catch { /* ignore */ }
      try { a.load(); } catch { /* ignore */ }
      const saved = gs.savedRemote;
      if (saved && (!saved.getAudioTracks || saved.getAudioTracks().some((tr) => tr.readyState === 'live'))) {
        try {
          a.srcObject = saved;
          if (typeof d.routeGuestAudio === 'function') d.routeGuestAudio(a);
          a.muted = false;
          if (typeof d.applyGuestVolume === 'function') d.applyGuestVolume(a);
          if (playing) {
            const pr = a.play();
            if (pr && typeof pr.catch === 'function') pr.catch(() => {});
          }
        } catch { /* ignore */ }
      }
    } catch { /* ignore */ }
  }

  function switchUid(uid) {
    if (gs.uid === uid) return;
    abortRecv();
    gs.switching = true;
    const a = getAudio();
    if (gs.cached && gs.cached.uid !== uid) {
      const wasBlob = gs.blobActive || !!(a && a.src === gs.cached.url);
      const entry = gs.cached;
      gs.cached = null;
      if (wasBlob) restoreRealtime(a, guestPlaying());
      if (entry.streaming) destroyStreamEntry(entry); else revokeUrl(entry.url);
    } else if (gs.blobActive && !gs.cached) {
      restoreRealtime(a, guestPlaying());
    }
    gs.uid = uid;
    gs.relayFailedUid = '';
    gs.finishingUid = '';
    gs.disabledUid = '';
    gs.reqUid = '';
    gs.nextReqAt = 0;
    gs.busyCount = 0;
    gs.linksTried = '';
    gs.linksPending = false;
    gs.linksProbing = '';
    gs.linksAt = 0;
    gs.linksSeq = (Number(gs.linksSeq) || 0) + 1;
    gs.switching = false;
  }

  function applyCachedElement(a, playing, force) {
    const entry = gs.cached;
    if (!a || !entry) return false;
    if (entry.streaming) {
      const M = entry.mseState;
      if (!M || M.failed) return false;
      if (!M.activated) return true;
    }
    const playingNow = !!playing;
    const apply = () => {
      if (gs.cached !== entry) return;
      const durRaw = Number(a.duration);
      const dur = Number.isFinite(durRaw) ? durRaw : 0;
      const t = Math.max(0, dur > 0 ? Math.min(targetPos(), Math.max(0, dur - 0.05)) : targetPos());
      try { a.currentTime = t; } catch { /* ignore */ }
      try { a.playbackRate = 1; } catch { /* ignore */ }
      if (playingNow) {
        let pr = null;
        try { pr = a.play(); } catch { /* ignore */ }
        if (pr && typeof pr.catch === 'function') {
          pr.catch(() => {
            if (gs.cached === entry && gs.blobActive && guestPlaying()) {
              // 一次延迟重试后仍失败则回落实时音频流
              setTimeout(() => {
                if (gs.cached !== entry || !gs.blobActive || !guestPlaying()) return;
                try { const p2 = a.play(); if (p2 && typeof p2.catch === 'function') p2.catch(() => { if (gs.cached === entry) failCachedEntry(entry, 'play-failed'); }); } catch { failCachedEntry(entry, 'play-failed'); }
              }, 320);
            }
          });
        }
      } else {
        try { a.pause(); } catch { /* ignore */ }
      }
    };
    try {
      if (a.srcObject) gs.savedRemote = a.srcObject;
      const needReload = entry.streaming
        ? (!!a.srcObject || a.src !== entry.url || !gs.blobActive)
        : (!!force || !!a.srcObject || a.src !== entry.url || !gs.blobActive);
      if (needReload) {
        try { a.pause(); } catch { /* ignore */ }
        try { a.srcObject = null; } catch { /* ignore */ }
        gs.blobActive = true;
        gs.cachedAt = now();
        a.src = entry.url;
        if (typeof a.load === 'function') a.load();
        a.muted = false;
        if (typeof d.applyGuestVolume === 'function') d.applyGuestVolume(a);
        if (Number(a.readyState) >= 1) apply();
        else {
          let done = false;
          const once = () => { if (done) return; done = true; try { a.removeEventListener && a.removeEventListener('loadedmetadata', once); } catch { /* ignore */ } apply(); };
          try { if (a.addEventListener) a.addEventListener('loadedmetadata', once, { once: true }); } catch { /* ignore */ }
          setTimeout(once, 350);
        }
      } else {
        // 已在使用本地缓存：仅校正播放/暂停与音量，进度漂移交给 500ms 时钟 tick 平滑修正，
        // 避免房主每 400ms 状态广播都把 currentTime 硬重置导致抖动
        a.muted = false;
        if (typeof d.applyGuestVolume === 'function') d.applyGuestVolume(a);
        if (playingNow) {
          if (a.paused) {
            try { a.currentTime = targetPos(); } catch { /* ignore */ }
            try { a.playbackRate = 1; } catch { /* ignore */ }
            let pr = null;
            try { pr = a.play(); } catch { /* ignore */ }
            if (pr && typeof pr.catch === 'function') pr.catch(() => {});
          }
        } else {
          if (!a.paused) { try { a.pause(); } catch { /* ignore */ } }
          try { a.playbackRate = 1; } catch { /* ignore */ }
        }
      }
      return true;
    } catch {
      revertToRealtime('src-error');
      return false;
    }
  }

  function failCachedEntry(entry, why) {
    if (entry && entry.shared) {
      gs.disabledUid = '';
      gs.linksTried = entry.uid;
      gs.nextReqAt = 0;
    } else if (entry && entry.local) {
      gs.localFailed.add(entry.uid);
      gs.localPending = false;
    } else if (entry) {
      gs.disabledUid = entry.uid;
    }
    revertToRealtime(why);
  }

  function revertToRealtime(why) {
    const entry = gs.cached;
    if (entry && entry.shared) {
      gs.disabledUid = '';
      gs.linksTried = entry.uid;
      gs.nextReqAt = 0;
    } else if (entry && entry.local) {
      gs.localFailed.add(entry.uid);
      gs.localPending = false;
    } else if (entry) {
      gs.disabledUid = entry.uid;
    }
    abortRecv();
    const a = getAudio();
    restoreRealtime(a, guestPlaying());
    gs.cached = null;
    if (entry) revokeUrl(entry.url);
    void why;
    emitUi(true);
  }

  function guestSetPlaying(a, playing) {
    if (!gs.cached || !guestCanUse() || gs.cached.uid !== currentUid()) {
      if (gs.blobActive && (!gs.cached || gs.cached.uid !== currentUid())) restoreRealtime(a, playing);
      return false;
    }
    if (!a) return false;
    return applyCachedElement(a, playing, false);
  }

  function probeAudio(url) {
    return new Promise((resolve) => {
      let settled = false;
      let probe = null;
      let timer = 0;
      const finish = (ok) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          if (probe) {
            probe.onloadedmetadata = null;
            probe.oncanplay = null;
            probe.onerror = null;
            probe.src = '';
          }
        } catch { /* ignore */ }
        resolve(ok);
      };
      try {
        probe = typeof d.createProbeAudio === 'function' ? d.createProbeAudio(url) : (typeof Audio === 'function' ? new Audio() : null);
      } catch { probe = null; }
      if (!probe) { finish(false); return; }
      try {
        probe.preload = 'metadata';
        probe.muted = true;
        probe.onloadedmetadata = () => finish(true);
        probe.oncanplay = () => finish(true);
        probe.onerror = () => finish(false);
        if (typeof d.startProbe === 'function') d.startProbe(probe, url);
        else {
          probe.src = url;
          if (typeof probe.load === 'function') probe.load();
        }
      } catch { finish(false); return; }
      timer = setTimeout(() => finish(false), PROBE_MS);
    });
  }

  function appendRecvBytes(R, u8) {
    if (!R || !u8 || !u8.byteLength) return false;
    const uid = currentUid();
    if (R.uid !== uid) return false;
    if (R.size && R.bytes + u8.byteLength > R.size + 64) {
      return false;
    }
    if (R.bytes + u8.byteLength > MAX_BYTES) return false;
    const copy = new Uint8Array(u8.byteLength);
    copy.set(u8);
    R.chunks.push(copy);
    R.bytes += copy.byteLength;
    if (R.entry) {
      R.entry.bytes = R.bytes;
      const M = R.entry.mseState;
      if (M && !M.failed) M.queue.push(copy);
    }
    R.lastAt = now();
    R.waiting = false;
    if (R.entry) pumpMse(R.entry);
    else maybeStartMse(R);
    return true;
  }

  function guestOnBinary(buf) {
    const R = gs.recv;
    if (!R || !buf) return;
    if (R.useRelay) return;
    let u8 = null;
    try {
      if (buf instanceof Uint8Array) u8 = buf;
      else if (buf instanceof ArrayBuffer) u8 = new Uint8Array(buf);
      else if (buf && buf.buffer instanceof ArrayBuffer) u8 = new Uint8Array(buf.buffer, buf.byteOffset || 0, buf.byteLength);
      else if (buf && typeof buf.byteLength === 'number') u8 = new Uint8Array(buf);
    } catch { u8 = null; }
    if (!u8 || !u8.byteLength) return;
    const uid = currentUid();
    if (R.uid !== uid) { abortRecv(); return; }
    if (!appendRecvBytes(R, u8)) {
      const overSize = !!(R.size && R.bytes + u8.byteLength > R.size + 64);
      if (overSize) { abortRecv(); gs.nextReqAt = now() + 1500; }
      else { abortRecv(); gs.disabledUid = uid; }
      emitUi(true);
      return;
    }
    emitUi(false);
  }

  async function finishRecv(chunks, meta) {
    const uid = meta.uid;
    if (currentUid() !== uid || !guestCanUse()) {
      for (const c of chunks) { void c; }
      return;
    }
    if (gs.cached && gs.cached.uid === uid && gs.cached.local) {
      for (const c of chunks) { void c; }
      return;
    }
    if (gs.finishingUid === uid) {
      for (const c of chunks) { void c; }
      return;
    }
    gs.finishingUid = uid;
    try {
      let blob = null;
      let url = '';
      try {
        blob = new Blob(chunks, { type: meta.mime || 'audio/mpeg' });
        url = makeUrl(blob);
      } catch {
        gs.nextReqAt = now() + 2000;
        return;
      }
      try { chunks.length = 0; } catch { /* ignore */ }
      const entry = { uid, url, blob, source: 'host', size: meta.size || blob.size, mime: meta.mime || 'audio/mpeg',
        quality: meta.quality || '', qualityTier: meta.qualityTier || '', qualityDetail: meta.qualityDetail || '',
      };
      const playable = await probeAudio(url);
      if (currentUid() !== uid || !guestCanUse()) { revokeUrl(url); return; }
      if (!playable) {
        revokeUrl(url);
        gs.disabledUid = uid;
        gs.nextReqAt = Infinity;
        return;
      }
      const old = gs.cached;
      if (old && old.uid !== uid) { if (old.streaming) destroyStreamEntry(old); else revokeUrl(old.url); }
      gs.cached = { uid, url, size: meta.size || blob.size, mime: entry.mime, quality: entry.quality, qualityTier: entry.qualityTier, qualityDetail: entry.qualityDetail };
      gs.busyCount = 0;
      gs.disabledUid = '';
      gs.reqUid = '';
      const a = getAudio();
      const playing = guestPlaying();
      let ok = false;
      if (a && guestCanUse()) ok = applyCachedElement(a, playing, true);
      if (!ok) {
        gs.cached = null;
        gs.disabledUid = uid;
        revokeUrl(url);
        return;
      }
      try { if (typeof d.onGuestCached === 'function') d.onGuestCached(gs.cached); } catch { /* ignore */ }
    } finally {
      if (gs.finishingUid === uid) gs.finishingUid = '';
      emitUi(true);
    }
  }

  function setupRelayForRecv(R, msg, uid) {
    const rel = msg && msg.relay;
    if (!R || !rel || !rel.sid || !rel.base || !d.relay || typeof d.relay.getChunk !== 'function') return;
    if (gs.relayFailedUid === uid || R.relay) return;
    const key = String(rel.key || (typeof d.getGuestRoomKey === 'function' ? d.getGuestRoomKey() : '') || '');
    const room = String(rel.room || (typeof d.getGuestRoom === 'function' ? d.getGuestRoom() : '') || '');
    if (!key || !room) return;
    const chunkSize = Math.max(1024, Number(rel.chunkSize) || CHUNK);
    R.relay = { base: String(rel.base), sid: String(rel.sid), room, chunkSize, nextIndex: Math.floor(R.bytes / chunkSize) };
    R.relayKey = key;
    R.useRelay = true;
    R.waiting = false;
    R.lastAt = now();
    try { const c = getConn(); if (c) c.send({ t: 'src-relay-ack', uid, sid: R.sid }); } catch { /* ignore */ }
    startRelayPump(R);
  }

  function fallbackRelayToDirect(R) {
    if (!R || gs.recv !== R || !R.useRelay) return;
    R.useRelay = false;
    R.relayStopped = true;
    R.directFallback = true;
    R.waiting = false;
    gs.relayFailedUid = R.uid;
    gs.nextReqAt = now() + 60;
    gs.reqUid = '';
    emitUi(true);
  }

  function finishRelayRecv(R) {
    if (!R || gs.recv !== R) return;
    if (R.size > 0 && R.bytes < R.size) return;
    R.relayStopped = true;
    if (R.entry) {
      const entry = R.entry;
      gs.recv = null;
      gs.reqUid = '';
      gs.busyCount = 0;
      entry.complete = true;
      entry.size = R.size || entry.size;
      if (entry.mseState) entry.mseState.ended = true;
      pumpMse(entry);
      emitUi(true);
      return;
    }
    const chunks = R.chunks;
    const meta = { uid: R.uid, size: R.size, mime: R.mime, quality: R.quality, qualityTier: R.qualityTier, qualityDetail: R.qualityDetail };
    gs.recv = null;
    void finishRecv(chunks, meta);
  }

  function startRelayPump(R) {
    if (!R || R.relayPumping) return;
    R.relayPumping = true;
    (async () => {
      let fails = 0;
      let misses = 0;
      let headChecks = 0;
      while (gs.recv === R && R.useRelay && !R.relayStopped) {
        const rl = R.relay;
        if (!rl) break;
        let bytes = null;
        let hardFail = false;
        try {
          bytes = await d.relay.getChunk({
            room: rl.room, sid: rl.sid, index: rl.nextIndex, secret: R.relayKey, base: rl.base,
          });
        } catch { bytes = null; hardFail = true; }
        if (gs.recv !== R || !R.useRelay || R.relayStopped) break;
        if (!bytes || !bytes.byteLength) {
          // 404/暂时未上传属于软等待：给房主取源与加密上传留时间；网络错误/5xx 才计入硬失败
          if (hardFail) fails++; else misses++;
          if (R.size > 0 && R.bytes >= R.size) { finishRelayRecv(R); break; }
          if (!R.size && (++headChecks % 4 === 0) && typeof d.relay.head === 'function') {
            let hd = null;
            try { hd = await d.relay.head({ room: rl.room, sid: rl.sid, base: rl.base }); } catch { hd = null; }
            if (gs.recv !== R || !R.useRelay || R.relayStopped) break;
            if (hd && hd.complete && Number(hd.chunks) > 0 && rl.nextIndex >= Number(hd.chunks)) { finishRelayRecv(R); break; }
          }
          if (fails >= RELAY_FAIL_LIMIT || misses >= RELAY_MISS_LIMIT) { fallbackRelayToDirect(R); break; }
          await sleep(hardFail ? 200 : 250);
          continue;
        }
        fails = 0;
        misses = 0;
        headChecks = 0;
        if (!appendRecvBytes(R, bytes)) { fallbackRelayToDirect(R); break; }
        rl.nextIndex++;
        emitUi(false);
        if (R.size > 0 && R.bytes >= R.size) { finishRelayRecv(R); break; }
      }
      R.relayPumping = false;
    })().catch(() => { R.relayPumping = false; fallbackRelayToDirect(R); });
  }

  function guestOnControl(msg) {
    if (!msg || typeof msg !== 'object') return;
    const uid = currentUid();
    if (!uid || !msg.uid || String(msg.uid) !== uid) return;
    if (msg.t === 'src-links') { void handleSharedLinks(msg); return; }
    if (msg.t === 'src-busy') {
      if (gs.recv) return;
      gs.busyCount = (gs.busyCount || 0) + 1;
      if (gs.busyCount >= MAX_BUSY) {
        gs.disabledUid = uid;
        gs.nextReqAt = Infinity;
        emitUi(true);
        return;
      }
      const retry = Math.max(300, Math.min(5000, Number(msg.retry) || 1500));
      gs.nextReqAt = Math.min(gs.nextReqAt || Infinity, now() + retry);
      return;
    }
    if (msg.t === 'src-fail') {
      if (gs.recv && msg.sid && String(msg.sid) !== gs.recv.sid) return;
      gs.reqUid = '';
      if (msg.fatal) {
        abortRecv();
        gs.disabledUid = uid;
        gs.nextReqAt = Infinity;
        if (typeof d.toast === 'function') {
          try { d.toast('房主当前歌曲暂不支持音源直传，继续使用实时音频'); } catch { /* ignore */ }
        }
      } else {
        if (gs.recv && gs.recv.uid === uid) {
          gs.recv.waiting = true;
          gs.recv.lastAt = now();
        }
        gs.busyCount = (gs.busyCount || 0) + 1;
        gs.nextReqAt = now() + Math.min(8000, 1000 + gs.busyCount * 1200);
      }
      emitUi(true);
      return;
    }
    if (msg.t === 'src-meta') {
      const offset = Math.max(0, Math.floor(Number(msg.offset) || 0));
      const size = Math.max(0, Number(msg.size) || 0);
      if (size > MAX_BYTES) { abortRecv(); gs.disabledUid = uid; gs.nextReqAt = Infinity; emitUi(true); return; }
      const existing = gs.recv;
      if (offset > 0 && existing && existing.uid === uid && existing.bytes === offset) {
        existing.sid = String(msg.sid || existing.sid || '');
        existing.waiting = false;
        existing.lastAt = now();
        if (size) existing.size = size;
        if (msg.relay) setupRelayForRecv(existing, msg, uid);
        emitUi(true);
        return;
      }
      if (offset > 0) {
        abortRecv();
        gs.nextReqAt = now() + 260;
        gs.reqUid = '';
        emitUi(true);
        return;
      }
      abortRecv();
      gs.busyCount = 0;
      const mime = normalizeAudioMime(msg.mime, '', msg.name);
      const mseType = mseMimeFor(mime, msg.name);
      const R = {
        sid: String(msg.sid || ''), uid, size, mime, duration: Number(msg.duration) || 0, name: String(msg.name || ''),
        quality: String(msg.quality || ''), qualityTier: String(msg.qualityTier || ''), qualityDetail: String(msg.qualityDetail || ''),
        chunks: [], bytes: 0, lastAt: now(), waiting: false, startedAt: now(),
        mseSupported: !!mseType, mseType, mseStarted: false, entry: null,
        useRelay: false, relay: null, relayKey: '', relayPumping: false, relayStopped: false, directFallback: false,
      };
      gs.recv = R;
      gs.reqUid = '';
      if (msg.relay) setupRelayForRecv(R, msg, uid);
      emitUi(true);
      return;
    }
    if (msg.t === 'src-end') {
      const R = gs.recv;
      if (!R) return;
      if (R.useRelay) return;
      if (msg.sid && R.sid && String(msg.sid) !== R.sid) return;
      if (R.size && R.bytes !== R.size) {
        abortRecv();
        gs.nextReqAt = now() + 1200;
        gs.reqUid = '';
        emitUi(true);
        return;
      }
      if (!R.bytes) {
        abortRecv();
        gs.nextReqAt = now() + 2000;
        gs.reqUid = '';
        emitUi(true);
        return;
      }
      if (R.entry) {
        const entry = R.entry;
        gs.recv = null;
        gs.reqUid = '';
        gs.busyCount = 0;
        entry.complete = true;
        entry.size = R.size || entry.size;
        if (entry.mseState) entry.mseState.ended = true;
        pumpMse(entry);
        emitUi(true);
        return;
      }
      const chunks = R.chunks;
      const meta = { uid: R.uid, size: R.size, mime: R.mime, quality: R.quality, qualityTier: R.qualityTier, qualityDetail: R.qualityDetail };
      gs.recv = null;
      void finishRecv(chunks, meta);
    }
  }

  function requestNow(uid) {
    const t = now();
    gs.nextReqAt = t + REQ_INTERVAL_MS;
    const conn = getConn();
    if (!conn) return;
    const R = gs.recv && gs.recv.uid === uid ? gs.recv : null;
    const msg = { t: 'src-req', uid };
    if (R && R.bytes > 0) msg.offset = R.bytes;
    if (R && R.directFallback) msg.direct = true;
    gs.reqUid = uid;
    try {
      conn.send(msg);
      if (R) {
        R.directRequested = true;
        R.waiting = true;
        R.lastAt = t;
      }
    } catch {
      gs.reqUid = '';
      gs.nextReqAt = t + 1200;
    }
  }

  function syncCachedAudio() {
    const uid = currentUid();
    if (!gs.cached || gs.cached.uid !== uid || !guestCanUse()) return;
    const a = getAudio();
    if (!a) return;
    const playing = guestPlaying();
    if (a.srcObject || a.src !== gs.cached.url) {
      applyCachedElement(a, playing, true);
      return;
    }
    if (!gs.blobActive) return;
    if (gs.cached && gs.cached.streaming && gs.cached.mseState && !gs.cached.mseState.activated) return;
    if (Number(a.readyState) < 2) {
      if (gs.cachedAt && now() - gs.cachedAt > 9000) failCachedEntry(gs.cached, 'not-ready');
      return;
    }
    if (gs.cached.streaming && gs.cached.mseState && gs.cached.mseState.activated && playing) {
      const M = gs.cached.mseState;
      const ahead = mseBufferedAhead(M.sb, Math.max(0, Number(a.currentTime) || targetPos()));
      if (!M.ended && ahead >= 0 && ahead < 0.1) {
        if (!M.lowAt) M.lowAt = now();
        else if (now() - M.lowAt > MSE_UNDERRUN_MS) { failMseEntry(gs.cached, 'underrun'); return; }
      } else M.lowAt = 0;
    }
    if (!playing) {
      if (!a.paused) { try { a.pause(); } catch { /* ignore */ } }
      try { a.playbackRate = 1; } catch { /* ignore */ }
      return;
    }
    if (a.paused) {
      try { a.currentTime = targetPos(); } catch { /* ignore */ }
      try { a.playbackRate = 1; } catch { /* ignore */ }
      try { const pr = a.play(); if (pr && typeof pr.catch === 'function') pr.catch(() => {}); } catch { /* ignore */ }
      return;
    }
    const dur = Number(a.duration) || 0;
    const want = Math.max(0, dur > 0 ? Math.min(targetPos(), Math.max(0, dur - 0.05)) : targetPos());
    const at = Number(a.currentTime) || 0;
    const drift = at - want;
    if (Math.abs(drift) > 0.65) {
      try { a.currentTime = want; } catch { /* ignore */ }
      try { a.playbackRate = 1; } catch { /* ignore */ }
    } else if (Math.abs(drift) > 0.1) {
      try { a.playbackRate = Math.max(0.96, Math.min(1.04, 1 - drift * 0.12)); } catch { /* ignore */ }
    } else {
      try { a.playbackRate = 1; } catch { /* ignore */ }
    }
  }

  function tryGuestLocal(uid, song) {
    if (!uid || !song || typeof d.resolveGuestSource !== 'function') return;
    if (gs.localTried === uid) return;
    gs.localTried = uid;
    gs.localPending = true;
    gs.localStartedAt = now();
    Promise.resolve()
      .then(() => d.resolveGuestSource(song))
      .then((stream) => {
        if (currentUid() !== uid || !guestCanUse()) return;
        gs.localPending = false;
        if (!stream || !stream.url) { gs.localFailed.add(uid); return; }
        if (gs.cached && gs.cached.uid === uid && !gs.cached.local) return;
        const entry = {
          uid, url: stream.url, source: 'local', local: true, size: 0, mime: '',
          quality: stream.quality || '', qualityTier: stream.qualityTier || '', qualityDetail: stream.qualityDetail || '',
        };
        const old = gs.cached;
        if (old && old !== entry) { if (old.streaming) destroyStreamEntry(old); else revokeUrl(old.url); }
        abortRecv();
        gs.cached = entry;
        gs.disabledUid = '';
        gs.reqUid = '';
        gs.busyCount = 0;
        const a = getAudio();
        const playing = guestPlaying();
        const ok = a ? applyCachedElement(a, playing, true) : false;
        if (!ok) {
          gs.cached = null;
          gs.localFailed.add(uid);
          emitUi(true);
          return;
        }
        try { if (typeof d.onGuestCached === 'function') d.onGuestCached(entry); } catch { /* ignore */ }
        emitUi(true);
      })
      .catch(() => {
        if (currentUid() === uid) {
          gs.localPending = false;
          gs.localFailed.add(uid);
          gs.nextReqAt = 0;
        }
      });
  }

  function requestSharedLinks(uid) {
    if (!uid || gs.linksTried === uid || gs.linksPending || gs.linksProbing === uid) return false;
    const conn = getConn();
    if (!conn) return false;
    gs.linksPending = true;
    gs.linksAt = now();
    try {
      conn.send({ t: 'src-links-req', uid });
      return true;
    } catch {
      gs.linksPending = false;
      gs.linksTried = uid;
      return false;
    }
  }

  async function handleSharedLinks(msg) {
    const uid = String((msg && msg.uid) || '');
    if (!uid || uid !== currentUid() || !guestCanUse()) return;
    const seq = (Number(gs.linksSeq) || 0) + 1;
    gs.linksSeq = seq;
    gs.linksPending = false;
    gs.linksTried = uid;
    const links = Array.isArray(msg && msg.links) ? msg.links.slice(0, 4) : [];
    if (!links.length) { emitUi(true); return; }
    gs.linksProbing = uid;
    try {
      for (const link of links) {
        if (gs.linksSeq !== seq || currentUid() !== uid || !guestCanUse()) return;
        if (gs.cached && gs.cached.uid === uid) return;
        if (!link || !link.url || typeof d.registerSharedStream !== 'function') continue;
        let proxyUrl = '';
        try { proxyUrl = await d.registerSharedStream(link); } catch { proxyUrl = ''; }
        if (!proxyUrl || gs.linksSeq !== seq || currentUid() !== uid || !guestCanUse()) continue;
        const playable = await probeAudio(proxyUrl);
        if (!playable || gs.linksSeq !== seq || currentUid() !== uid || !guestCanUse()) continue;
        if (gs.cached && gs.cached.uid === uid) return;
        const entry = {
          uid, url: proxyUrl, source: 'shared', shared: true, local: false, size: 0, mime: '',
          quality: msg.quality || '房主直链', qualityTier: msg.qualityTier || '', qualityDetail: msg.qualityDetail || msg.quality || '房主共享直链',
        };
        const old = gs.cached;
        if (old && old !== entry) { if (old.streaming) destroyStreamEntry(old); else revokeUrl(old.url); }
        abortRecv();
        gs.cached = entry;
        gs.disabledUid = '';
        gs.reqUid = '';
        gs.busyCount = 0;
        const a = getAudio();
        const playing = guestPlaying();
        const ok = a ? applyCachedElement(a, playing, true) : false;
        if (!ok) { gs.cached = null; continue; }
        try { if (typeof d.onGuestCached === 'function') d.onGuestCached(entry); } catch { /* ignore */ }
        emitUi(true);
        return;
      }
    } finally {
      if (gs.linksSeq === seq && gs.linksProbing === uid) gs.linksProbing = '';
      emitUi(true);
    }
  }

  function guestTick() {
    const uid = currentUid();
    if (!uid) {
      if (gs.recv) abortRecv();
      return;
    }
    if (!guestCanUse()) {
      if (gs.recv) abortRecv();
      const a = getAudio();
      if (gs.blobActive && a && !a.paused) { try { a.pause(); } catch { /* ignore */ } }
      return;
    }
    if (uid !== gs.uid) switchUid(uid);
    if (gs.finishingUid === uid && !gs.cached && !gs.recv) { emitUi(false); return; }
    syncCachedAudio();
    const t = now();
    if (!gs.cached && gs.localPending) {
      if (t - (gs.localStartedAt || t) < 12000) { emitUi(false); return; }
      gs.localPending = false;
      gs.localFailed.add(uid);
    }
    if (!gs.cached && !gs.recv && gs.linksProbing === uid) { emitUi(false); return; }
    if (!gs.cached && !gs.recv && gs.localFailed.has(uid) && gs.linksTried !== uid) {
      if (!gs.linksPending && !requestSharedLinks(uid)) gs.linksTried = uid;
      else if (gs.linksPending && t - (gs.linksAt || t) > 3500) { gs.linksPending = false; gs.linksTried = uid; }
      else { emitUi(false); return; }
    }
    let needReq = false;
    if (gs.recv) {
      const R = gs.recv;
      if (R.useRelay) { emitUi(false); return; }
      const since = t - (R.lastAt || t);
      needReq = !!(R.directFallback && !R.directRequested);
      if (R.waiting) {
        if (since > 5000) {
          R.waiting = false;
          R.lastAt = t;
          gs.nextReqAt = 0;
          gs.reqUid = '';
          needReq = true;
        } else {
          emitUi(false);
          return;
        }
      }
      if (!needReq && R.entry) {
        const ahead = mseBufferedAhead(R.entry.mseState && R.entry.mseState.sb, targetPos());
        if (ahead < 0.45 && since > 1500) {
          R.waiting = true;
          R.lastAt = t;
          gs.nextReqAt = 0;
          gs.reqUid = '';
          needReq = true;
        }
        if (!needReq) { emitUi(false); return; }
      } else if (!needReq && since > STALL_MS) {
        if (R.bytes > 0) {
          R.waiting = true;
          R.lastAt = t;
          gs.nextReqAt = 0;
          gs.reqUid = '';
          needReq = true;
          emitUi(true);
        } else {
          abortRecv();
          gs.nextReqAt = t + 400;
          emitUi(true);
        }
      } else if (!needReq) {
        emitUi(false);
        return;
      }
    }
    if (!needReq && gs.cached && gs.cached.uid === uid) {
      if (gs.disabledUid === uid) gs.disabledUid = '';
      emitUi(false);
      return;
    }
    if (!needReq && gs.disabledUid === uid) return;
    if (!needReq && t < (gs.nextReqAt || 0)) return;
    if (!needReq) gs.reqUid = '';
    requestNow(uid);
  }

  function ensureLoop() {
    if (gs.loop) return;
    gs.loop = setInterval(() => { try { guestTick(); } catch { /* ignore */ } }, 500);
  }

  function guestOnState(song, changed) {
    const uid = song ? String(song.uid || '') : '';
    if (!uid) {
      switchUid('');
      abortRecv();
      emitUi(true);
      return;
    }
    if (!guestCanUse()) {
      // 自己当 DJ 或断线期间不请求、不切本地缓存，保持状态等待恢复
      const a = getAudio();
      if (gs.blobActive && a && !a.paused) { try { a.pause(); } catch { /* ignore */ } }
      return;
    }
    if (uid !== gs.uid) switchUid(uid);
    ensureLoop();
    if (changed) gs.relayFailedUid = '';
    if (changed || gs.localTried !== uid) tryGuestLocal(uid, song);
    if (changed && gs.cached && gs.cached.uid === uid) {
      // 同一首歌重新进入房间：把已缓存源重新接管回 T.audio
      const a = getAudio();
      if (a) applyCachedElement(a, guestPlaying(), true);
    }
    try { guestTick(); } catch { /* ignore */ }
    emitUi(true);
  }

  function guestUsingCached() {
    const c = gs.cached;
    if (!c || c.uid !== currentUid() || !gs.blobActive || !guestCanUse()) return false;
    if (c.streaming) return !!(c.mseState && c.mseState.activated && !c.mseState.failed);
    return true;
  }

  function guestStatusText() {
    const uid = currentUid();
    if (!uid || !guestCanUse()) return '';
    if (gs.cached && gs.cached.uid === uid) {
      const c = gs.cached;
      if (c.streaming && c.mseState && !c.mseState.activated) {
        const pct = gs.recv && gs.recv.size > 0 ? Math.min(99, Math.round((gs.recv.bytes / gs.recv.size) * 100)) : 0;
        return `首段缓冲中 ${pct}%`;
      }
      if (c.shared) return `房主共享直链 · ${c.quality || '直连'} · 时钟对齐`;
      if (c.local) return `本机音源 · ${c.quality || '极高'} · 时钟对齐`;
      if (c.streaming) return c.complete ? '完整音源边传边播 · 时钟对齐' : `边传边播 ${gs.recv && gs.recv.size > 0 ? Math.min(99, Math.round((gs.recv.bytes / gs.recv.size) * 100)) : 0}% · 时钟对齐`;
      return '完整音源已缓存 · 时钟对齐';
    }
    if (gs.localPending) return '正在解析本机可用音源…';
    if (gs.linksProbing === uid) return '正在尝试房主共享直链…';
    if (gs.linksPending) return '正在获取房主共享直链…';
    if (gs.recv && gs.recv.uid === uid) {
      const R = gs.recv;
      const pct = R.size > 0 ? Math.min(99, Math.round((R.bytes / R.size) * 100)) : 0;
      if (R.size > 0) return `完整音源缓存 ${pct}%`;
      return `完整音源缓存 ${Math.max(0, Math.round(R.bytes / 1024))} KB`;
    }
    if (gs.disabledUid === uid) return '';
    if (gs.reqUid === uid) return '正在连接房主完整音源…';
    return '';
  }

  function guestFooterHint() {
    const uid = currentUid();
    if (uid && gs.cached && gs.cached.uid === uid) {
      if (gs.cached.local) return '本机音源优先直连，已按双方时钟对齐。';
      if (gs.cached.shared) return '房主共享直链直连音频源，已按双方时钟对齐。';
      if (gs.cached.streaming) return '房主音源加密边传边播，按双方时钟对齐。';
      return '已缓存房主完整音源，按双方时钟对齐播放。';
    }
    return '本机可解析音源优先直连；失败时尝试房主共享直链，VIP 歌曲再由房主兜底边传边播，弱网回落实时流。';
  }

  function reset() {
    for (const g of [...hostTasks.keys()]) cancelHostTask(g);
    hostTasks.clear();
    if (gs.loop) { clearInterval(gs.loop); gs.loop = 0; }
    abortRecv();
    const entry = gs.cached;
    gs.cached = null;
    if (entry) { if (entry.streaming) destroyStreamEntry(entry); else revokeUrl(entry.url); }
    const a = getAudio();
    if (gs.blobActive && a) {
      try { a.pause(); a.removeAttribute && a.removeAttribute('src'); a.load && a.load(); } catch { /* ignore */ }
    }
    gs.blobActive = false;
    gs.savedRemote = null;
    gs.uid = '';
    gs.relayFailedUid = '';
    gs.finishingUid = '';
    gs.reqUid = '';
    gs.disabledUid = '';
    gs.nextReqAt = 0;
    gs.busyCount = 0;
    gs.cachedAt = 0;
    gs.localTried = '';
    gs.localPending = false;
    gs.localStartedAt = 0;
    gs.localFailed.clear();
    gs.linksTried = '';
    gs.linksPending = false;
    gs.linksProbing = '';
    gs.linksAt = 0;
    gs.linksSeq = (Number(gs.linksSeq) || 0) + 1;
    emitUi(true);
  }

  return {
    hostOnRequest, hostOnLinkRequest, hostOnRelayAck, hostDropGuest, guestOnState, guestOnControl, guestOnBinary,
    guestSetPlaying, guestTick, guestUsingCached, guestStatusText, guestFooterHint, reset,
  };
}
