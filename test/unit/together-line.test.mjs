import test from 'node:test';
import assert from 'node:assert/strict';
import { createTogetherLineSwitch } from '../../src/desktop/modules/together-line.js';

function makeHarness(opts = {}) {
  const calls = [];
  const persisted = [];
  const toasts = [];
  const state = {
    settings: { tgGuestLine: opts.line || 'auto' },
    together: {
      role: 'guest', netMode: opts.netMode || 'cloud', gen: 7, connected: true, reconnecting: false,
      hostOffline: false, guestFailCount: 2, reconnectAttempt: 4, prefTransport: 'peerjs', transport: 'mqtt',
      linkKind: 'turn', pathRtt: 700, rtt: 720, linkStatsAt: 123, lineMode: opts.line || 'auto',
      joinTimer: 0, reconnectTimer: 0, attemptTimeout: 0, pingTimer: 0, status: '', statusType: '',
    },
  };
  let turnReady = opts.turnReady !== false;
  let resolveIce = null;
  const controller = createTogetherLineSwitch({
    getState: () => state,
    toast: (m) => { toasts.push(m); calls.push('toast'); },
    persist: (p) => { persisted.push(p); return Promise.resolve(); },
    ensureIce: () => {
      calls.push('ensureIce');
      if (!opts.iceDeferred) return Promise.resolve();
      return new Promise((resolve) => { resolveIce = resolve; });
    },
    hasTurn: () => turnReady,
    closeLink: () => { calls.push('closeLink'); },
    pauseAudio: () => { calls.push('pauseAudio'); },
    clearPendingCmd: () => { calls.push('clearPendingCmd'); },
    startAttempt: (seq) => { calls.push('startAttempt:' + seq); },
    render: () => { calls.push('render'); },
  });
  return { state, calls, persisted, toasts, controller, resolveIceNow: () => { turnReady = true; if (resolveIce) resolveIce(); }, setTurnReady: (v) => { turnReady = v; } };
}

test('房客线路切换：中继模式取到凭据后清理旧连接并按原会话序号重新连接', async () => {
  const h = makeHarness({ turnReady: true });
  const ok = await h.controller('relay');
  assert.equal(ok, true);
  assert.equal(h.state.settings.tgGuestLine, 'relay');
  assert.equal(h.state.together.lineMode, 'relay');
  assert.deepEqual(h.persisted.at(-1), { tgGuestLine: 'relay' });
  assert.equal(h.state.together.connected, false, '切换必须断开旧线路并触发重连');
  assert.equal(h.state.together.guestFailCount, 0, '切换后应重置失败计数，避免沿用旧的中继交替策略');
  assert.equal(h.state.together.reconnectAttempt, 0);
  assert.equal(h.state.together.prefTransport, '');
  assert.equal(h.state.together.linkKind, '', '旧线路类型不得残留到新线路');
  assert.equal(h.state.together.pathRtt, 0);
  assert.ok(h.calls.indexOf('ensureIce') < h.calls.indexOf('closeLink'), '应先拿到中继凭据再断开当前可播放连接');
  assert.ok(h.calls.includes('closeLink') && h.calls.includes('pauseAudio') && h.calls.includes('clearPendingCmd'));
  assert.ok(h.calls.includes('startAttempt:7'));
});

test('房客线路切换：中继凭据不可用时回退原方案且不打断当前连接', async () => {
  const h = makeHarness({ line: 'direct', turnReady: false });
  const ok = await h.controller('relay');
  assert.equal(ok, false);
  assert.equal(h.state.settings.tgGuestLine, 'direct');
  assert.equal(h.state.together.lineMode, 'direct');
  assert.equal(h.state.together.connected, true);
  assert.ok(!h.calls.includes('closeLink'), '凭据失败时不能断开仍在播放的原线路');
  assert.ok(!h.calls.some((c) => c.startsWith('startAttempt')));
  assert.ok(h.toasts.some((t) => t.includes('中继服务暂时不可用')));
  assert.deepEqual(h.persisted.at(-1), { tgGuestLine: 'direct' }, '回退后持久化设置也应恢复');
});

test('房客线路切换：等待中继凭据期间改选直连，旧切换结果不得覆盖新选择', async () => {
  const h = makeHarness({ iceDeferred: true });
  const pRelay = h.controller('relay');
  assert.equal(h.state.together.lineMode, 'relay');
  const pDirect = await h.controller('direct');
  assert.equal(pDirect, true);
  assert.equal(h.state.together.lineMode, 'direct');
  assert.equal(h.state.settings.tgGuestLine, 'direct');
  h.resolveIceNow();
  assert.equal(await pRelay, false, '过期的中继切换应识别到已被新选择取代');
  assert.equal(h.state.together.lineMode, 'direct');
  assert.equal(h.state.settings.tgGuestLine, 'direct');
  assert.equal(h.calls.filter((c) => c.startsWith('startAttempt')).length, 1, '只允许最新一次选择触发重连');
  assert.ok(!h.calls.includes('closeLink') || h.calls.filter((c) => c === 'closeLink').length === 1);
});

test('房客线路切换：重复选择当前线路不重连，局域网模式固定直连拒绝切换', async () => {
  const h = makeHarness({ line: 'auto' });
  assert.equal(await h.controller('auto'), false);
  assert.equal(h.calls.length, 0);
  const lan = makeHarness({ line: 'auto', netMode: 'lan' });
  assert.equal(await lan.controller('relay'), false);
  assert.equal(lan.state.settings.tgGuestLine, 'auto');
  assert.equal(lan.state.together.connected, true);
  assert.ok(!lan.calls.includes('closeLink'));
});
