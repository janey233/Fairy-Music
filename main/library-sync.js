'use strict';

/**
 * v6.0 个人音乐库跨端同步
 * - 同步文件夹：把收藏 / 自建歌单 / 最近播放 / 历史听歌写入一个 JSON 文件，多台电脑指向同一同步盘即可双向合并。
 * - 备份导出 / 恢复：任意位置导入导出同一份 JSON，方便迁移或手机端交换。
 * 合并策略：歌曲按 uid 去重；歌单按 id 合并曲目并取更新时间较新的名称；历史按 uid 保留较新记录。
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const SYNC_SCHEMA = 'fairy-library-sync-v1';
const SYNC_FILE = 'fairy-music-library.json';

function cleanSong(s) {
  if (!s || typeof s !== 'object' || !s.uid) return null;
  const out = {};
  const keep = ['uid', 'platform', 'id', 'title', 'artist', 'album', 'duration', 'cover', 'local', 'path', 'url', 'source', 'quality', 'addedAt'];
  for (const k of keep) {
    const v = s[k];
    if (v === undefined || v === null) continue;
    if (typeof v === 'string') out[k] = v.slice(0, 1200);
    else if (typeof v === 'number' || typeof v === 'boolean') out[k] = v;
  }
  if (!out.title) out.title = String(s.name || s.songName || '未知歌曲').slice(0, 200);
  return out;
}

function mergeSongList(a, b, max) {
  const out = [];
  const seen = new Set();
  for (const src of [a, b]) {
    for (const raw of Array.isArray(src) ? src : []) {
      const s = cleanSong(raw);
      if (!s || seen.has(String(s.uid))) continue;
      seen.add(String(s.uid));
      out.push(s);
      if (out.length >= max) return out;
    }
  }
  return out;
}

function mergePlaylists(a, b) {
  const byId = new Map();
  const order = [];
  const take = (src, isIncoming) => {
    for (const raw of Array.isArray(src) ? src : []) {
      if (!raw || typeof raw !== 'object') continue;
      const id = String(raw.id || '');
      if (!/^lp_[a-zA-Z0-9_-]{4,32}$/.test(id)) continue;
      const cur = byId.get(id);
      if (!cur) {
        const p = {
          id,
          name: String(raw.name || '未命名歌单').slice(0, 40),
          desc: String(raw.desc || '').slice(0, 160),
          songs: mergeSongList(raw.songs, [], 5000),
          createdAt: Number(raw.createdAt) || Date.now(),
          updatedAt: Number(raw.updatedAt) || Number(raw.createdAt) || Date.now(),
        };
        byId.set(id, p);
        order.push(id);
        continue;
      }
      const ru = Number(raw.updatedAt) || 0;
      if (ru >= cur.updatedAt && isIncoming) {
        const n = String(raw.name || '').trim().slice(0, 40);
        if (n) cur.name = n;
        if (raw.desc !== undefined) cur.desc = String(raw.desc || '').slice(0, 160);
      }
      if (ru > cur.updatedAt) cur.updatedAt = ru;
      cur.songs = mergeSongList(cur.songs, raw.songs, 5000);
      const rc = Number(raw.createdAt) || 0;
      if (rc && rc < cur.createdAt) cur.createdAt = rc;
    }
  };
  take(a, false);
  take(b, true);
  return order.slice(0, 80).map((id) => byId.get(id));
}

function mergeHistory(a, b) {
  const byUid = new Map();
  for (const src of [a, b]) {
    for (const raw of Array.isArray(src) ? src : []) {
      if (!raw || typeof raw !== 'object' || !raw.uid) continue;
      const uid = String(raw.uid);
      const entry = {
        uid,
        song: cleanSong(raw.song) || { uid, title: '未知歌曲', platform: String(raw.song && raw.song.platform || '') },
        at: Number(raw.at) || 0,
        src: raw.src && typeof raw.src === 'object' ? raw.src : undefined,
      };
      const cur = byUid.get(uid);
      if (!cur || entry.at > cur.at) byUid.set(uid, entry);
    }
  }
  return Array.from(byUid.values()).sort((x, y) => y.at - x.at).slice(0, 3000);
}

function mergeLibrary(local, incoming) {
  const l = local || {};
  const r = incoming || {};
  return {
    favorites: mergeSongList(l.favorites, r.favorites, 5000),
    localPlaylists: mergePlaylists(l.localPlaylists, r.localPlaylists),
    recent: mergeSongList(l.recent, r.recent, 100),
    history: mergeHistory(l.history, r.history),
  };
}

function buildPayload(store) {
  return {
    schema: SYNC_SCHEMA,
    updatedAt: Date.now(),
    favorites: store.get('favorites') || [],
    localPlaylists: store.get('localPlaylists') || [],
    recent: store.get('recent') || [],
    history: store.get('history') || [],
  };
}

function summarize(payload) {
  const p = payload || {};
  return {
    favorites: Array.isArray(p.favorites) ? p.favorites.length : 0,
    playlists: Array.isArray(p.localPlaylists) ? p.localPlaylists.length : 0,
    recent: Array.isArray(p.recent) ? p.recent.length : 0,
    history: Array.isArray(p.history) ? p.history.length : 0,
  };
}

function sanitizeLoaded(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (raw.schema && raw.schema !== SYNC_SCHEMA) return null;
  if (!Array.isArray(raw.favorites) && !Array.isArray(raw.localPlaylists)) return null;
  return {
    schema: SYNC_SCHEMA,
    updatedAt: Number(raw.updatedAt) || 0,
    favorites: Array.isArray(raw.favorites) ? raw.favorites : [],
    localPlaylists: Array.isArray(raw.localPlaylists) ? raw.localPlaylists : [],
    recent: Array.isArray(raw.recent) ? raw.recent : [],
    history: Array.isArray(raw.history) ? raw.history : [],
  };
}

async function readJson(filePath) {
  try {
    const txt = await fsp.readFile(filePath, 'utf8');
    return sanitizeLoaded(JSON.parse(txt));
  } catch {
    return null;
  }
}

async function writeJsonAtomic(filePath, data) {
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  await fsp.writeFile(tmp, JSON.stringify(data, null, 2), 'utf8');
  await fsp.rename(tmp, filePath);
}

async function syncWithDir(dir, store, incoming) {
  const folder = String(dir || '').trim();
  if (!folder) return { ok: false, error: '尚未选择同步文件夹' };
  await fsp.mkdir(folder, { recursive: true });
  const filePath = path.join(folder, SYNC_FILE);
  const local = buildPayload(store);
  const fileData = await readJson(filePath);
  let merged = mergeLibrary(local, incoming);
  if (fileData) merged = mergeLibrary(merged, fileData);
  const out = { schema: SYNC_SCHEMA, updatedAt: Date.now(), ...merged };
  await writeJsonAtomic(filePath, out);
  return { ok: true, filePath, merged: out, counts: summarize(out), fileExisted: !!fileData };
}

function applyMerged(store, merged, normalizeLocalPlaylists) {
  if (!store || !merged) return;
  store.set('favorites', merged.favorites || []);
  store.set('localPlaylists', typeof normalizeLocalPlaylists === 'function' ? normalizeLocalPlaylists(merged.localPlaylists || []) : (merged.localPlaylists || []));
  store.set('recent', merged.recent || []);
  store.set('history', merged.history || []);
}

module.exports = {
  SYNC_SCHEMA,
  SYNC_FILE,
  mergeLibrary,
  buildPayload,
  summarize,
  sanitizeLoaded,
  readJson,
  writeJsonAtomic,
  syncWithDir,
  applyMerged,
};