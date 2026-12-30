'use strict';
// 一起听局域网模式：本地 WebSocket 广播信令总线（纯 RFC6455，无第三方依赖）+ UDP 查询应答房间发现。
const http = require('http');
const crypto = require('crypto');
const dgram = require('dgram');
const os = require('os');
const { ipcMain } = require('electron');

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const DEFAULT_DISCOVERY_PORT = 47892;

function lanIpv4List() {
  const out = [];
  const nets = os.networkInterfaces() || {};
  for (const name of Object.keys(nets)) {
    for (const it of nets[name] || []) {
      if ((it.family === 'IPv4' || it.family === 4) && !it.internal && !/^169\.254\./.test(it.address)) out.push(it.address);
    }
  }
  return out;
}

function wsEncodeFrame(data, opcode) {
  const payload = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
  const op = opcode == null ? 1 : opcode;
  const len = payload.length;
  let header;
  if (len < 126) { header = Buffer.from([0x80 | op, len]); }
  else if (len < 65536) { header = Buffer.alloc(4); header[0] = 0x80 | op; header[1] = 126; header.writeUInt16BE(len, 2); }
  else { header = Buffer.alloc(10); header[0] = 0x80 | op; header[1] = 127; header.writeBigUInt64BE(BigInt(len), 2); }
  return Buffer.concat([header, payload]);
}

function createLanSignalServer(opts) {
  const o = opts || {};
  const roomCode = String(o.roomCode || '').trim().toUpperCase();
  const udpPort = o.udpPort == null ? DEFAULT_DISCOVERY_PORT : Number(o.udpPort);
  const reuseAddr = o.reuseAddr !== false;
  const clients = new Set();
  let closed = false;
  let wsPort = 0;
  let udp = null;

  const server = http.createServer((req, res) => {
    try {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      if (u.pathname === '/__tg_lan_info') {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*' });
        res.end(JSON.stringify({ app: 'fairy-tg-lan', room: roomCode, wsPort }));
        return;
      }
    } catch { /* ignore */ }
    res.writeHead(404); res.end();
  });

  server.on('upgrade', (req, socket) => {
    const key = req.headers['sec-websocket-key'];
    if (!key) { socket.destroy(); return; }
    const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
    socket.setNoDelay(true);
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
    const st = { buf: Buffer.alloc(0), frags: [], fragOp: 0 };
    clients.add(socket);
    socket.on('data', (chunk) => {
      try {
        st.buf = st.buf.length ? Buffer.concat([st.buf, chunk]) : Buffer.from(chunk);
        for (;;) {
          if (st.buf.length < 2) return;
          const b0 = st.buf[0], b1 = st.buf[1];
          const fin = (b0 & 0x80) !== 0;
          const opcode = b0 & 0x0f;
          const masked = (b1 & 0x80) !== 0;
          let len = b1 & 0x7f;
          let off = 2;
          if (len === 126) { if (st.buf.length < 4) return; len = st.buf.readUInt16BE(2); off = 4; }
          else if (len === 127) { if (st.buf.length < 10) return; const big = st.buf.readBigUInt64BE(2); if (big > 8388608n) { socket.destroy(); return; } len = Number(big); off = 10; }
          if (len > 8388608) { socket.destroy(); return; }
          if (masked && st.buf.length < off + 4) return;
          const maskOff = off;
          const dataOff = off + (masked ? 4 : 0);
          if (st.buf.length < dataOff + len) return;
          const payload = Buffer.from(st.buf.subarray(dataOff, dataOff + len));
          if (masked) { const mask = st.buf.subarray(maskOff, maskOff + 4); for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3]; }
          st.buf = st.buf.subarray(dataOff + len);
          if (opcode === 8) { try { socket.write(wsEncodeFrame(payload, 8)); } catch { /* ignore */ } socket.end(); return; }
          if (opcode === 9) { try { socket.write(wsEncodeFrame(payload, 10)); } catch { /* ignore */ } continue; }
          if (opcode === 10) continue;
          if (opcode === 1 || opcode === 2 || opcode === 0) {
            if (opcode !== 0) { st.frags = [payload]; st.fragOp = opcode; } else st.frags.push(payload);
            if (fin) {
              const full = Buffer.concat(st.frags);
              st.frags = [];
              const text = full.toString('utf8');
              const frame = wsEncodeFrame(text, 1);
              for (const c of clients) { if (c !== socket && c.writable && !c.destroyed) { try { c.write(frame); } catch { /* ignore */ } } }
            }
          }
        }
      } catch { try { socket.destroy(); } catch { /* ignore */ } }
    });
    const drop = () => { clients.delete(socket); try { socket.destroy(); } catch { /* ignore */ } };
    socket.on('close', drop);
    socket.on('error', drop);
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(o.port == null ? 0 : Number(o.port), '0.0.0.0', () => {
      wsPort = server.address().port;
      try {
        udp = dgram.createSocket({ type: 'udp4', reuseAddr });
        udp.on('message', (buf, rinfo) => {
          if (closed) return;
          try {
            const m = JSON.parse(buf.toString('utf8'));
            if (m && m.app === 'fairy-tg-lan-q' && String(m.room || '').toUpperCase() === roomCode) {
              const reply = Buffer.from(JSON.stringify({ app: 'fairy-tg-lan-a', room: roomCode, wsPort }));
              udp.send(reply, rinfo.port, rinfo.address, () => {});
            }
          } catch { /* ignore */ }
        });
        udp.on('error', () => {});
        udp.bind(udpPort, '0.0.0.0', () => { try { udp.setBroadcast(true); } catch { /* ignore */ } });
      } catch { /* ignore */ }
      resolve({
        get wsPort() { return wsPort; },
        get roomCode() { return roomCode; },
        ips: lanIpv4List(),
        close() {
          if (closed) return Promise.resolve();
          closed = true;
          for (const c of clients) { try { c.destroy(); } catch { /* ignore */ } }
          clients.clear();
          if (udp) { try { udp.close(); } catch { /* ignore */ } udp = null; }
          return new Promise((res) => { try { server.close(() => res()); } catch { res(); } setTimeout(res, 500); });
        },
      });
    });
  });
}

function discoverLanRoom(roomCode, opts) {
  const o = opts || {};
  const code = String(roomCode || '').trim().toUpperCase();
  const udpPort = o.udpPort == null ? DEFAULT_DISCOVERY_PORT : Number(o.udpPort);
  const timeoutMs = Math.max(1500, Number(o.timeoutMs) || 9000);
  return new Promise((resolve) => {
    let done = false;
    let udp = null;
    const finish = (res) => {
      if (done) return;
      done = true;
      clearInterval(iv); clearTimeout(tm);
      if (udp) { try { udp.close(); } catch { /* ignore */ } }
      resolve(res);
    };
    const iv = setInterval(sendQuery, 350);
    const tm = setTimeout(() => finish({ ok: false, room: code }), timeoutMs);
    function sendQuery() {
      if (done || !udp) return;
      const q = Buffer.from(JSON.stringify({ app: 'fairy-tg-lan-q', room: code }));
      try { udp.send(q, 0, q.length, udpPort, '255.255.255.255', () => {}); } catch { /* ignore */ }
      try { udp.send(q, 0, q.length, udpPort, '127.0.0.1', () => {}); } catch { /* ignore */ }
    }
    try {
      udp = dgram.createSocket('udp4');
      udp.on('message', (buf, rinfo) => {
        if (done) return;
        try {
          const m = JSON.parse(buf.toString('utf8'));
          if (m && m.app === 'fairy-tg-lan-a' && String(m.room || '').toUpperCase() === code && m.wsPort) {
            const localIps = lanIpv4List();
            const isSelf = rinfo.address === '127.0.0.1' || rinfo.address === '::1' || localIps.includes(rinfo.address);
            const hostIp = isSelf ? '127.0.0.1' : rinfo.address;
            finish({ ok: true, room: code, ip: hostIp, wsPort: Number(m.wsPort), wsUrl: 'ws://' + hostIp + ':' + Number(m.wsPort) });
          }
        } catch { /* ignore */ }
      });
      udp.on('error', () => {});
      udp.bind(0, '0.0.0.0', () => { try { udp.setBroadcast(true); } catch { /* ignore */ } sendQuery(); });
    } catch { finish({ ok: false, room: code }); }
  });
}

let activeServer = null;
function installTogetherLan(ctx) {
  const stopHost = async () => { const s = activeServer; activeServer = null; if (s) await s.close(); return { ok: true }; };
  ipcMain.handle('tg-lan:start-host', async (_e, roomCode) => {
    try {
      await stopHost();
      const s = await createLanSignalServer({ roomCode: String(roomCode || '') });
      activeServer = s;
      ctx.togetherLanServer = s;
      return { ok: true, wsPort: s.wsPort, ips: s.ips, room: s.roomCode };
    } catch (err) {
      return { ok: false, error: (err && err.message) || '局域网服务启动失败' };
    }
  });
  ipcMain.handle('tg-lan:stop-host', async () => stopHost());
  ipcMain.handle('tg-lan:discover', async (_e, roomCode, timeoutMs) => discoverLanRoom(roomCode, { timeoutMs: Number(timeoutMs) || 9000 }));
  if (ctx.app && typeof ctx.app.on === 'function') ctx.app.on('before-quit', () => { try { const s = activeServer; activeServer = null; if (s) s.close(); } catch { /* ignore */ } });
  else { const { app } = require('electron'); app.on('before-quit', () => { try { const s = activeServer; activeServer = null; if (s) s.close(); } catch { /* ignore */ } }); }
}

module.exports = { createLanSignalServer, discoverLanRoom, installTogetherLan, lanIpv4List, DEFAULT_DISCOVERY_PORT };
