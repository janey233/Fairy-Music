/**
 * Fairy Music 跨设备身份凭证与双向合并纯逻辑（桌面 / 安卓 / Node 单测共用）
 * 模型：
 *  - deviceId / deviceSecret：每台物理设备各自独立、永不因绑定而改变（用于区分哪台电脑/手机）
 *  - identityId / identityKey：用户统一身份凭证；未绑定时每台设备各自独立，绑定后归入同一身份组共享
 */
'use strict';

import { randomHex } from './together-core.js';

export const IDENTITY_VERSION = 1;
export const ACCOUNT_PLATFORM_IDS = ['netease', 'qq', 'kugou', 'bilibili', 'qishui', 'youtube', 'spotify', 'apple'];

export function cleanDeviceName(raw, kind = 'desktop') {
  const s = String(raw == null ? '' : raw).replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 24);
  if (s) return s;
  return kind === 'android' ? '安卓手机' : 'Windows 电脑';
}

function cleanDeviceId(raw) {
  const s = String(raw || '').trim();
  return /^[A-Za-z0-9_-]{6,64}$/.test(s) ? s : '';
}

export function normalizeMemberRecord(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const deviceId = cleanDeviceId(raw.deviceId);
  if (!deviceId || deviceId === '__proto__' || deviceId === 'constructor') return null;
  const kind = raw.kind === 'android' ? 'android' : 'desktop';
  return {
    deviceId,
    name: cleanDeviceName(raw.name, kind),
    kind,
    model: String(raw.model || '').slice(0, 48),
    addedAt: Number(raw.addedAt) || Date.now(),
    lastSeenAt: Number(raw.lastSeenAt) || Number(raw.addedAt) || 0,
  };
}

export function selfMemberFromState(state, now = Date.now()) {
  return {
    deviceId: state.deviceId,
    name: cleanDeviceName(state.deviceName, state.deviceKind),
    kind: state.deviceKind === 'android' ? 'android' : 'desktop',
    model: String(state.deviceModel || '').slice(0, 48),
    addedAt: Number(state.createdAt) || now,
    lastSeenAt: now,
  };
}

export function createIdentityState(kind = 'desktop', deviceName = '') {
  const now = Date.now();
  const base = {
    version: IDENTITY_VERSION,
    deviceKind: kind === 'android' ? 'android' : 'desktop',
    deviceId: randomHex(10),
    deviceSecret: randomHex(32),
    identityId: 'u_' + randomHex(12),
    identityKey: randomHex(32),
    deviceName: cleanDeviceName(deviceName, kind),
    deviceModel: '',
    bound: false,
    createdAt: now,
    updatedAt: now,
    members: {},
  };
  const me = selfMemberFromState(base, now);
  base.members = { [base.deviceId]: me };
  return base;
}

export function normalizeIdentityState(raw, kind = 'desktop', fallbackName = '') {
  const src = raw && typeof raw === 'object' ? raw : {};
  const fresh = createIdentityState(kind, fallbackName);
  const out = { ...fresh };
  out.deviceKind = src.deviceKind === 'android' ? 'android' : (src.deviceKind === 'desktop' ? 'desktop' : (kind === 'android' ? 'android' : 'desktop'));
  const did = cleanDeviceId(src.deviceId);
  out.deviceId = did || fresh.deviceId;
  out.deviceSecret = /^[0-9a-f]{32,128}$/i.test(String(src.deviceSecret || '')) ? String(src.deviceSecret) : fresh.deviceSecret;
  out.identityId = /^[A-Za-z0-9_-]{6,64}$/.test(String(src.identityId || '')) ? String(src.identityId) : fresh.identityId;
  out.identityKey = /^[0-9a-f]{32,128}$/i.test(String(src.identityKey || '')) ? String(src.identityKey).toLowerCase() : fresh.identityKey;
  out.deviceName = cleanDeviceName(src.deviceName || fallbackName, out.deviceKind);
  out.deviceModel = String(src.deviceModel || '').slice(0, 48);
  out.bound = !!src.bound;
  out.createdAt = Number(src.createdAt) || fresh.createdAt;
  out.updatedAt = Number(src.updatedAt) || out.createdAt;
  const members = {};
  const rawM = src.members && typeof src.members === 'object' ? src.members : {};
  for (const k of Object.keys(rawM)) {
    const m = normalizeMemberRecord(rawM[k]);
    if (m) members[m.deviceId] = m;
  }
  members[out.deviceId] = { ...selfMemberFromState(out, Date.now()), addedAt: (members[out.deviceId] && members[out.deviceId].addedAt) || out.createdAt };
  out.members = members;
  return out;
}

export function applyIdentityGroupGrant(localState, grant) {
  const next = normalizeIdentityState(localState, localState.deviceKind);
  if (!grant || typeof grant !== 'object') return next;
  const idId = String(grant.identityId || '');
  const idKey = String(grant.identityKey || '');
  if (/^[A-Za-z0-9_-]{6,64}$/.test(idId)) next.identityId = idId;
  if (/^[0-9a-f]{32,128}$/i.test(idKey)) next.identityKey = idKey.toLowerCase();
  next.bound = true;
  next.updatedAt = Date.now();
  next.members = mergeDeviceRegistry(next.members, grant.members || {}, selfMemberFromState(next));
  return next;
}

/** 合并设备名册：交换律成立（merge(a,b) 与 merge(b,a) 结果一致），保证双端收敛 */
export function mergeDeviceRegistry(a, b, selfMember = null) {
  const out = {};
  const absorb = (src) => {
    if (!src || typeof src !== 'object') return;
    for (const k of Object.keys(src)) {
      const m = normalizeMemberRecord(src[k]);
      if (!m) continue;
      const prev = out[m.deviceId];
      if (!prev) { out[m.deviceId] = m; continue; }
      // 最后在线时间取较新者；昵称若相同时间则取字典序大者保证确定性
      const newer = (m.lastSeenAt !== prev.lastSeenAt) ? (m.lastSeenAt > prev.lastSeenAt ? m : prev) : (m.name >= prev.name ? m : prev);
      out[m.deviceId] = { ...newer, addedAt: Math.min(prev.addedAt || m.addedAt, m.addedAt || prev.addedAt) || m.addedAt };
    }
  };
  absorb(a);
  absorb(b);
  if (selfMember && selfMember.deviceId) {
    const sm = normalizeMemberRecord(selfMember);
    if (sm) out[sm.deviceId] = { ...(out[sm.deviceId] || sm), ...sm, addedAt: (out[sm.deviceId] && out[sm.deviceId].addedAt) || sm.addedAt };
  }
  const sorted = {};
  for (const k of Object.keys(out).sort()) sorted[k] = out[k];
  return sorted;
}

/* ---------------- 平台登录凭证双向合并 ---------------- */
export function normalizeAccountBundle(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const pf of ACCOUNT_PLATFORM_IDS) {
    const item = raw[pf];
    if (!item || typeof item !== 'object') continue;
    const cookie = typeof item.cookie === 'string' ? item.cookie.slice(0, 32768) : '';
    if (!cookie) continue;
    out[pf] = {
      cookie,
      updatedAt: Math.max(0, Number(item.updatedAt || item.at) || 0),
      meta: item.meta && typeof item.meta === 'object'
        ? {
            nickname: String(item.meta.nickname || '').slice(0, 64),
            avatar: String(item.meta.avatar || '').slice(0, 512),
            uid: String(item.meta.uid || '').slice(0, 64),
            vip: !!item.meta.vip,
          }
        : undefined,
    };
  }
  return out;
}

/** 对称确定性合并：平台 Cookie 冲突时优先 updatedAt 较新者，时间相同按 cookie 字典序决胜，保证两端收敛到同一结果 */
export function mergeAccountsMaps(a, b) {
  const na = normalizeAccountBundle(a);
  const nb = normalizeAccountBundle(b);
  const out = {};
  for (const pf of ACCOUNT_PLATFORM_IDS) {
    const x = na[pf], y = nb[pf];
    if (!x && !y) continue;
    if (x && !y) { out[pf] = x; continue; }
    if (y && !x) { out[pf] = y; continue; }
    let pick = x;
    if (y.updatedAt !== x.updatedAt) pick = y.updatedAt > x.updatedAt ? y : x;
    else pick = y.cookie >= x.cookie ? y : x;
    out[pf] = pick;
  }
  return out;
}

export function pickAccountsToWrite(localCookieMap, mergedBundle) {
  const local = localCookieMap || {};
  const merged = normalizeAccountBundle(mergedBundle);
  const out = [];
  for (const pf of ACCOUNT_PLATFORM_IDS) {
    const m = merged[pf];
    if (!m || !m.cookie) continue;
    if (local[pf] !== m.cookie) out.push({ platform: pf, cookie: m.cookie, meta: m.meta || null, updatedAt: m.updatedAt || 0 });
  }
  return out;
}

/* ---------------- 跨设备播放会话快照 ---------------- */
export function sanitizeSongLite(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const uid = String(raw.uid || (raw.platform && raw.id != null ? raw.platform + ':' + raw.id : '') || '').slice(0, 120);
  if (!uid) return null;
  const out = {
    uid,
    id: raw.id != null ? String(raw.id).slice(0, 80) : '',
    platform: String(raw.platform || (uid.includes(':') ? uid.split(':')[0] : '')).slice(0, 24),
    title: String(raw.title || raw.name || '').slice(0, 200),
    artist: String(raw.artist || raw.singer || '').slice(0, 160),
    album: String(raw.album || '').slice(0, 200),
    duration: Math.max(0, Number(raw.duration) || 0),
    cover: String(raw.cover || raw.picUrl || raw.img || '').slice(0, 600),
  };
  if (raw.mid != null) out.mid = String(raw.mid).slice(0, 80);
  if (raw.hash != null) out.hash = String(raw.hash).slice(0, 80);
  return out;
}

export function sanitizePlaybackSnapshot(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const rawQ = Array.isArray(src.queue) ? src.queue : (src.song ? [src.song] : []);
  const queue = [];
  for (const q of rawQ.slice(0, 80)) {
    const s = sanitizeSongLite(q);
    if (s) queue.push(s);
  }
  let index = Number.isFinite(Number(src.index)) ? Math.round(Number(src.index)) : 0;
  if (index < 0) index = 0;
  if (queue.length) index = Math.min(index, queue.length - 1);
  else index = -1;
  const togetherSrc = src.together && typeof src.together === 'object' ? src.together : {};
  const room = /^[A-Z0-9]{6}$/.test(String(togetherSrc.room || '').toUpperCase()) ? String(togetherSrc.room).toUpperCase() : '';
  const role = togetherSrc.role === 'host' ? 'host' : (togetherSrc.role === 'guest' ? 'guest' : '');
  const together = (role && room)
    ? {
        role,
        room,
        roomKey: String(togetherSrc.roomKey || '').slice(0, 128),
        positionSec: Math.max(0, Number(togetherSrc.positionSec) || 0),
      }
    : null;
  return {
    seq: Math.max(0, Number(src.seq) || 0),
    updatedAt: Number(src.updatedAt) || 0,
    isPlaying: !!src.isPlaying,
    positionSec: Math.max(0, Number(src.positionSec) || 0),
    queue,
    index,
    song: index >= 0 && queue[index] ? queue[index] : sanitizeSongLite(src.song),
    playMode: String(src.playMode || '').slice(0, 24),
    together,
  };
}
