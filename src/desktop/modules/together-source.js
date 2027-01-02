/* ==========================================================================
   Fairy Music — 一起听「完整音源直传 + 本机缓存 + 时钟对齐」子系统
   - 房主：把当前歌曲的完整音频源通过 WebRTC DataChannel 分片发给听众
   - 听众：收齐后组装为 Blob 缓存并校验可播放，再切到本地缓存按双方时钟同步播放
   - 未收齐 / 不支持 / 失败时自动回落到房主实时音频流，不打断播放
   - 仅依赖注入的 deps（不直接访问 window.sona），便于单测与隔离验证
   ========================================================================== */

export function createTogetherSourceTransfer(deps) {
  const d = deps || {};
  const CHUNK = 16 * 1024;
  const HIGH_WATER = 256 * 1024;
  const MAX_BYTES = 220 * 1024 * 1024;
  const STALL_MS = 14000;
  const REQ_INTERVAL_MS = 4000;
  const PROBE_MS = 8000;
  const MAX_BUSY = 5;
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
    lastUiAt: 0, switching: false, cachedAt: 0,
  };
  let sidSeq = 0;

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
    const task = hostTasks.get(g);
    if (task && task.uid === uid && !task.cancelled) return;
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
    const ntask = { uid, sid, cancelled: false, ac: typeof AbortController === 'function' ? new AbortController() : null, bytes: 0 };
    hostTasks.set(g, ntask);
    (async () => {
      let reader = null;
      try {
        const res = await fetchImpl(cur.url, { cache: 'no-store', signal: ntask.ac ? ntask.ac.signal : undefined });
        if (!res || !res.ok) throw new Error('http ' + (res ? res.status : 0));
        if (ntask.cancelled) return;
        const h = res.headers;
        const size = Number(h && typeof h.get === 'function' ? h.get('content-length') : 0) || 0;
        const mime = String((h && typeof h.get === 'function' && h.get('content-type')) || '') || 'audio/mpeg';
        if (size > MAX_BYTES) {
          hostSendSafe(conn, ntask, { t: 'src-fail', uid, reason: 'too-large', fatal: true });
          return;
        }
        if (!res.body || typeof res.body.getReader !== 'function') throw new Error('no-body');
        if (!hostSendSafe(conn, ntask, {
          t: 'src-meta', sid, uid, size, mime,
          quality: String(cur.quality || ''), qualityTier: String(cur.qualityTier || ''), qualityDetail: String(cur.qualityDetail || ''), name: String(cur.name || ''),
        })) throw new Error('closed');
        reader = res.body.getReader();
        let sent = 0;
        while (!ntask.cancelled) {
          const step = await reader.read();
          if (step.done) break;
          const value = step.value;
          if (!value || !value.length) continue;
          for (let off = 0; off < value.length; off += CHUNK) {
            if (ntask.cancelled) break;
            const part = value.subarray ? value.subarray(off, Math.min(value.length, off + CHUNK)) : new Uint8Array(value.slice(off, off + CHUNK));
            if (sent + part.byteLength > MAX_BYTES) {
              const err = new Error('too-large');
              err.fatal = true;
              throw err;
            }
            await waitDrain(conn, ntask);
            if (ntask.cancelled) break;
            if (!conn.open) throw new Error('closed');
            const buf = part.buffer.slice(part.byteOffset, part.byteOffset + part.byteLength);
            conn.sendBinary(buf);
            sent += buf.byteLength;
            ntask.bytes = sent;
          }
        }
        if (ntask.cancelled) return;
        hostSendSafe(conn, ntask, { t: 'src-end', sid, uid, bytes: sent, size: size || sent });
      } catch (err) {
        if (ntask.cancelled) return;
        const fatal = !!(err && err.fatal);
        hostSendSafe(conn, ntask, { t: 'src-fail', uid, reason: fatal ? 'too-large' : String((err && err.message) || 'fail').slice(0, 80), fatal });
      } finally {
        try { if (reader && typeof reader.cancel === 'function') reader.cancel().catch(() => {}); } catch { /* ignore */ }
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

  function abortRecv() {
    const R = gs.recv;
    if (!R) return;
    gs.recv = null;
    try { R.chunks.length = 0; } catch { /* ignore */ }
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
      revokeUrl(entry.url);
    } else if (gs.blobActive && !gs.cached) {
      restoreRealtime(a, guestPlaying());
    }
    gs.uid = uid;
    gs.disabledUid = '';
    gs.reqUid = '';
    gs.nextReqAt = 0;
    gs.busyCount = 0;
    gs.switching = false;
  }

  function applyCachedElement(a, playing, force) {
    const entry = gs.cached;
    if (!a || !entry) return false;
    const playingNow = !!playing;
    const apply = () => {
      if (gs.cached !== entry) return;
      const dur = Number(a.duration) || 0;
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
                try { const p2 = a.play(); if (p2 && typeof p2.catch === 'function') p2.catch(() => { if (gs.cached === entry) { gs.disabledUid = entry.uid; revertToRealtime('play-failed'); } }); } catch { gs.disabledUid = entry.uid; revertToRealtime('play-failed'); }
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
      const needReload = !!force || !!a.srcObject || a.src !== entry.url || !gs.blobActive;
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

  function revertToRealtime(why) {
    const entry = gs.cached;
    if (entry) gs.disabledUid = entry.uid;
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

  function guestOnBinary(buf) {
    const R = gs.recv;
    if (!R || !buf) return;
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
    if (R.size && R.bytes + u8.byteLength > R.size + 64) {
      abortRecv();
      gs.nextReqAt = now() + 1500;
      emitUi(true);
      return;
    }
    if (R.bytes + u8.byteLength > MAX_BYTES) {
      abortRecv();
      gs.disabledUid = uid;
      emitUi(true);
      return;
    }
    const copy = new Uint8Array(u8.byteLength);
    copy.set(u8);
    R.chunks.push(copy);
    R.bytes += copy.byteLength;
    R.lastAt = now();
    emitUi(false);
  }

  async function finishRecv(chunks, meta) {
    const uid = meta.uid;
    if (currentUid() !== uid || !guestCanUse()) {
      for (const c of chunks) { void c; }
      return;
    }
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
    const entry = {
      uid, url, blob, size: meta.size || blob.size, mime: meta.mime || 'audio/mpeg',
      quality: meta.quality || '', qualityTier: meta.qualityTier || '', qualityDetail: meta.qualityDetail || '',
    };
    const playable = await probeAudio(url);
    if (currentUid() !== uid || !guestCanUse()) { revokeUrl(url); return; }
    if (!playable) {
      revokeUrl(url);
      gs.disabledUid = uid;
      gs.nextReqAt = Infinity;
      emitUi(true);
      return;
    }
    const old = gs.cached;
    if (old && old.uid !== uid) revokeUrl(old.url);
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
      emitUi(true);
      return;
    }
    try { if (typeof d.onGuestCached === 'function') d.onGuestCached(gs.cached); } catch { /* ignore */ }
    emitUi(true);
  }

  function guestOnControl(msg) {
    if (!msg || typeof msg !== 'object') return;
    const uid = currentUid();
    if (!uid || !msg.uid || String(msg.uid) !== uid) return;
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
      abortRecv();
      gs.reqUid = '';
      if (msg.fatal) {
        gs.disabledUid = uid;
        gs.nextReqAt = Infinity;
        if (typeof d.toast === 'function') {
          try { d.toast('房主当前歌曲暂不支持音源直传，继续使用实时音频'); } catch { /* ignore */ }
        }
      } else {
        gs.busyCount = (gs.busyCount || 0) + 1;
        gs.nextReqAt = now() + Math.min(8000, 1000 + gs.busyCount * 1200);
      }
      emitUi(true);
      return;
    }
    if (msg.t === 'src-meta') {
      abortRecv();
      const size = Math.max(0, Number(msg.size) || 0);
      if (size > MAX_BYTES) { gs.disabledUid = uid; gs.nextReqAt = Infinity; emitUi(true); return; }
      gs.busyCount = 0;
      gs.recv = {
        sid: String(msg.sid || ''), uid, size, mime: String(msg.mime || 'audio/mpeg'),
        quality: String(msg.quality || ''), qualityTier: String(msg.qualityTier || ''), qualityDetail: String(msg.qualityDetail || ''),
        chunks: [], bytes: 0, lastAt: now(),
      };
      gs.reqUid = '';
      emitUi(true);
      return;
    }
    if (msg.t === 'src-end') {
      const R = gs.recv;
      if (!R) return;
      if (msg.sid && R.sid && String(msg.sid) !== R.sid) return;
      if (R.size && R.bytes !== R.size) {
        abortRecv();
        gs.nextReqAt = now() + 1200;
        emitUi(true);
        return;
      }
      if (!R.bytes) {
        abortRecv();
        gs.nextReqAt = now() + 2000;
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
    gs.reqUid = uid;
    try {
      conn.send({ t: 'src-req', uid });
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
    if (Number(a.readyState) < 2) {
      if (gs.cachedAt && now() - gs.cachedAt > 9000) revertToRealtime('not-ready');
      return;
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
    syncCachedAudio();
    const t = now();
    if (gs.recv) {
      if (t - (gs.recv.lastAt || t) > STALL_MS) {
        abortRecv();
        gs.nextReqAt = t + 400;
        emitUi(true);
      } else {
        emitUi(false);
        return;
      }
    }
    if (gs.cached && gs.cached.uid === uid) {
      if (gs.disabledUid === uid) gs.disabledUid = '';
      emitUi(false);
      return;
    }
    if (gs.disabledUid === uid) return;
    if (t < (gs.nextReqAt || 0)) return;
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
    if (changed && gs.cached && gs.cached.uid === uid) {
      // 同一首歌重新进入房间：把已缓存源重新接管回 T.audio
      const a = getAudio();
      if (a) applyCachedElement(a, guestPlaying(), true);
    }
    try { guestTick(); } catch { /* ignore */ }
    emitUi(true);
  }

  function guestUsingCached() {
    return !!(gs.cached && gs.cached.uid === currentUid() && gs.blobActive && guestCanUse());
  }

  function guestStatusText() {
    const uid = currentUid();
    if (!uid || !guestCanUse()) return '';
    if (gs.cached && gs.cached.uid === uid) return '完整音源已缓存 · 本机时钟对齐';
    if (gs.recv && gs.recv.uid === uid) {
      const R = gs.recv;
      if (R.size > 0) return `完整音源缓存 ${Math.min(99, Math.round((R.bytes / R.size) * 100))}%`;
      return `完整音源缓存 ${Math.max(0, Math.round(R.bytes / 1024))} KB`;
    }
    if (gs.disabledUid === uid) return '';
    if (gs.reqUid === uid) return '正在连接房主完整音源…';
    return '';
  }

  function guestFooterHint() {
    const uid = currentUid();
    if (uid && gs.cached && gs.cached.uid === uid) {
      return '当前歌曲已缓存房主传来的完整音源，正在按双方时钟对齐播放；线路波动时会自动回落实时音频，不中断播放。';
    }
    return '声音来自房主实时传过来的音频流，同时会在后台接收房主的完整音源并在本机缓存后无缝切换；断线时会自动暂停并重连。';
  }

  function reset() {
    for (const g of [...hostTasks.keys()]) cancelHostTask(g);
    hostTasks.clear();
    if (gs.loop) { clearInterval(gs.loop); gs.loop = 0; }
    abortRecv();
    const entry = gs.cached;
    gs.cached = null;
    if (entry) revokeUrl(entry.url);
    const a = getAudio();
    if (gs.blobActive && a) {
      try { a.pause(); a.removeAttribute && a.removeAttribute('src'); a.load && a.load(); } catch { /* ignore */ }
    }
    gs.blobActive = false;
    gs.savedRemote = null;
    gs.uid = '';
    gs.reqUid = '';
    gs.disabledUid = '';
    gs.nextReqAt = 0;
    gs.busyCount = 0;
    gs.cachedAt = 0;
    emitUi(true);
  }

  return {
    hostOnRequest, hostDropGuest, guestOnState, guestOnControl, guestOnBinary,
    guestSetPlaying, guestTick, guestUsingCached, guestStatusText, guestFooterHint, reset,
  };
}
