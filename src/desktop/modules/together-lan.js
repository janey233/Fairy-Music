// 一起听云端 / 局域网模式切换组件与局域网 WS 总线适配器。
export function openLanBus(options, handlers) {
  const o = options || {};
  const h = handlers || {};
  const Core = o.TogetherCore;
  const topic = o.topic || '';
  const key = o.cryptoKey || '';
  const allowPlain = o.allowPlain !== false;
  let ws = null;
  let closed = false;
  let retryTimer = 0;
  let wasReady = false;
  const trace = (ev, extra) => {
    try {
      const w = typeof window !== 'undefined' ? window : globalThis;
      if (!Array.isArray(w.__tgLanTrace)) w.__tgLanTrace = [];
      w.__tgLanTrace.push({ t: Date.now() % 1000000, ev, topic, ...(extra || {}) });
      if (w.__tgLanTrace.length > 120) w.__tgLanTrace.shift();
    } catch { /* ignore */ }
  };
  const deliver = (decoded) => {
    if (!closed && decoded && typeof decoded === 'object' && h.onMessage) h.onMessage(decoded);
  };
  const connect = () => {
    if (closed) return;
    trace('open', { url: o.url });
    try { ws = new WebSocket(o.url); } catch {
      retryTimer = setTimeout(connect, 2000);
      return;
    }
    const sock = ws;
    sock.onopen = () => {
      if (closed || sock !== ws) { try { sock.close(); } catch { /* ignore */ } return; }
      trace('onopen');
      bus.ready = true;
      if (!wasReady || h.onReady) {
        wasReady = true;
        if (h.onReady) h.onReady();
      }
    };
    sock.onmessage = (ev) => {
      if (closed || sock !== ws) return;
      let m = null;
      try { m = JSON.parse(typeof ev.data === 'string' ? ev.data : ''); } catch { return; }
      if (!m || m.__tgLan !== 1 || m.topic !== topic) return;
      trace('recv', { kind: m.payload && (m.payload.kind || m.payload.t || m.payload.type), to: m.payload && m.payload.to });
      if (key && Core) {
        Promise.resolve(Core.decryptJsonEnvelope(key, m.payload, topic)).then(deliver).catch(() => {});
      } else if (!(allowPlain === false && m.payload && m.payload.__enc)) {
        deliver(m.payload);
      }
    };
    sock.onerror = () => { trace('onerror'); };
    sock.onclose = () => {
      trace('onclose');
      if (sock !== ws) return;
      bus.ready = false;
      if (closed) return;
      try { if (h.onDown) h.onDown(); } catch { /* ignore */ }
      clearTimeout(retryTimer);
      retryTimer = setTimeout(connect, 1800);
    };
  };
  const bus = {
    ready: false,
    publish(obj) {
      if (closed || !ws || ws.readyState !== WebSocket.OPEN) return;
      const sock = ws;
      if (key && Core) {
        Promise.resolve(Core.encryptJsonEnvelope(key, obj, topic)).then((payload) => {
          if (!closed && sock.readyState === WebSocket.OPEN) sock.send(JSON.stringify({ __tgLan: 1, topic, payload }));
        }).catch(() => {});
      } else {
        sock.send(JSON.stringify({ __tgLan: 1, topic, payload: obj }));
      }
    },
    close() {
      if (closed) return;
      closed = true;
      bus.ready = false;
      clearTimeout(retryTimer);
      try { if (ws) ws.close(); } catch { /* ignore */ }
    },
  };
  connect();
  return bus;
}

function escText(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function switchHtml(mode, locked, supported, hostInfo) {
  const lan = mode === 'lan';
  const desc = lan
    ? '局域网直连，同一 Wi-Fi 好友输码即可加入，延迟更低。'
    : '跨公网自动直连，复杂网络自动重试切换。';
  const ipText = lan && locked && hostInfo && Array.isArray(hostInfo.ips) && hostInfo.ips.length
    ? '<div class="tg-mode-ips">本机 IP：' + escText(hostInfo.ips.join(' / ')) + '</div>'
    : '';
  const fwTip = lan && locked
    ? '<div class="tg-hint" style="margin-top:6px">若好友无法加入，请允许 Windows 防火墙通信，并确认在同一网络。</div>'
    : '';
  return '<div class="tg-mode-block">'
    + '<div class="tg-mode-head"><span class="tg-mode-title">连接模式</span><span class="tg-mode-badge">' + (lan ? '局域网模式' : '云端模式') + '</span></div>'
    + '<div class="tg-mode-switch' + (lan ? ' is-lan' : '') + (locked ? ' is-locked' : '') + '" role="radiogroup" aria-label="一起听连接模式">'
    + '<span class="tg-mode-thumb" aria-hidden="true"></span>'
    + '<button type="button" role="radio" aria-checked="' + (!lan ? 'true' : 'false') + '" data-tg-net-mode="cloud" class="' + (!lan ? 'is-on' : '') + '" ' + (locked ? 'disabled' : '') + '>云端模式</button>'
    + '<button type="button" role="radio" aria-checked="' + (lan ? 'true' : 'false') + '" data-tg-net-mode="lan" class="' + (lan ? 'is-on' : '') + '" ' + (locked || !supported ? 'disabled' : '') + ( !supported && !lan ? ' title="当前环境不可用局域网开房"' : '' ) + '>局域网模式</button>'
    + '</div>'
    + '<div class="tg-hint tg-mode-desc">' + desc + (!supported ? '（当前环境暂不支持局域网）' : '') + (locked ? '（退出房间后可切换）' : '') + '</div>'
    + ipText
    + fwTip
    + '</div>';
}
