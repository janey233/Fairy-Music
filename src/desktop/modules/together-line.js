/**
 * 房客侧「线路方式」切换控制器：自动 / P2P 直连 / 中继。
 * 通过依赖注入与 app.js 协作，负责持久化偏好、异步取中继凭据、旧连接清理与重连衔接，
 * 保证切换期间旧线路的异步回调不会覆盖新选择。
 */
import { normalizeLineMode } from '../../../shared/together-transport.js';

export const GUEST_LINE_MODES = Object.freeze(['auto', 'direct', 'relay']);
export const GUEST_LINE_LABELS = Object.freeze({ auto: '自动', direct: 'P2P 直连', relay: '中继' });

export function createTogetherLineSwitch(deps = {}) {
  const normalize = typeof deps.normalize === 'function' ? deps.normalize : normalizeLineMode;
  const invoke = (name, ...args) => {
    try {
      if (typeof deps[name] === 'function') return deps[name](...args);
    } catch { /* ignore */ }
    return undefined;
  };
  return async function setGuestLineMode(raw) {
    const mode = normalize(raw);
    const state = deps.getState && deps.getState();
    if (!state) return false;
    const T = state.together;
    if (T && T.role === 'guest' && T.netMode === 'lan') {
      invoke('toast', '局域网模式固定 P2P 直连，无需切换线路');
      return false;
    }
    const prev = normalize(state.settings && state.settings.tgGuestLine);
    if (prev === mode) return false;
    state.settings = { ...(state.settings || {}), tgGuestLine: mode };
    try {
      const p = deps.persist({ tgGuestLine: mode });
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch { /* ignore */ }
    if (!T || T.role !== 'guest') {
      invoke('render');
      return true;
    }
    T.lineMode = mode;
    const switchSeq = (Number(T.lineSwitchSeq) || 0) + 1;
    T.lineSwitchSeq = switchSeq;
    const prevStatus = T.status || '';
    const prevStatusType = T.statusType || '';
    if (mode === 'relay') {
      T.status = '正在获取 TURN 中继凭据…';
      T.statusType = '';
      invoke('render');
      try { await deps.ensureIce(true); } catch { /* ignore */ }
      if (deps.getState().together !== T || T.role !== 'guest' || T.lineSwitchSeq !== switchSeq) return false;
      if (typeof deps.hasTurn === 'function' && !deps.hasTurn()) {
        // 取不到中继凭据时回退到原方案，当前仍在播放的连接不打断
        state.settings = { ...(state.settings || {}), tgGuestLine: prev };
        T.lineMode = prev;
        T.status = prevStatus;
        T.statusType = prevStatusType;
        try {
          const p = deps.persist({ tgGuestLine: prev });
          if (p && typeof p.catch === 'function') p.catch(() => {});
        } catch { /* ignore */ }
        invoke('toast', '中继服务暂时不可用，已保持原线路');
        invoke('render');
        return false;
      }
    }
    clearTimeout(T.joinTimer); T.joinTimer = 0;
    clearTimeout(T.reconnectTimer); T.reconnectTimer = 0;
    clearTimeout(T.attemptTimeout); T.attemptTimeout = 0;
    clearInterval(T.pingTimer); T.pingTimer = 0;
    invoke('clearPendingCmd');
    invoke('closeLink');
    T.connected = false;
    T.reconnecting = false;
    T.hostOffline = false;
    T.guestFailCount = 0;
    T.reconnectAttempt = 0;
    T.prefTransport = '';
    T.transport = '';
    T.linkKind = '';
    T.pathRtt = 0;
    T.rtt = 0;
    T.linkStatsAt = 0;
    invoke('pauseAudio');
    const label = GUEST_LINE_LABELS[mode] || GUEST_LINE_LABELS.auto;
    invoke('toast', `线路已切换为「${label}」，正在重新连接房主…`);
    invoke('render');
    invoke('startAttempt', T.gen);
    return true;
  };
}
