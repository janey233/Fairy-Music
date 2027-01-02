/* ==========================================================================
   Fairy Music — 歌曲「所属歌单」查看器
   - 类似网易云音乐手机版的「包含这首歌的歌单」
   - 本地：我的歌 / 下载歌曲 / 自建歌单，即时匹配
   - 平台：读取当前已登录平台的「我的歌单」，逐个匹配 uid（并发受限 + 会话缓存）
   - 点击结果直接跳转到对应歌单
   ========================================================================== */

export function createPlaylistMembership(deps = {}) {
  const d = deps || {};
  const getState = () => (typeof d.getState === 'function' ? d.getState() : {});
  const esc = (x) => {
    try { return d.U && typeof d.U.esc === 'function' ? d.U.esc(String(x == null ? '' : x)) : String(x == null ? '' : x); } catch { return String(x == null ? '' : x); }
  };
  const icon = (name, cls) => { try { return d.icon ? d.icon(name, cls) : ''; } catch { return ''; } };
  const toast = (msg, type) => { try { if (typeof d.toast === 'function') d.toast(msg, type || 'info', null, 2200); } catch { /* ignore */ } };
  const coverOf = (song, size) => {
    try {
      if (song && d.U && typeof d.U.coverSrc === 'function') return d.U.coverSrc(song, size || 120) || '';
    } catch { /* ignore */ }
    return (song && (song.cover || song.pic || '')) || '';
  };
  const norm = (s) => String(s || '').toLowerCase().replace(/[\s\u3000·•\-_/(),.，。!?！？'"“”‘’]/g, '');
  const cache = new Map(); // platform:id -> { at, songs }
  const CACHE_MS = 5 * 60 * 1000;
  let seq = 0;
  let last = null;
  let layer = null;

  function ensureLayer() {
    if (layer && document.body.contains(layer)) return layer;
    layer = document.getElementById('plmLayer');
    if (!layer) {
      layer = document.createElement('div');
      layer.id = 'plmLayer';
      layer.className = 'plm-layer';
      layer.setAttribute('aria-hidden', 'true');
      document.body.appendChild(layer);
    }
    if (!layer._plmBound) {
      layer._plmBound = true;
      layer.addEventListener('click', (e) => {
        const t = e.target;
        if (!t || !t.closest) return;
        if (t === layer || t.closest('.plm-backdrop') || t.closest('[data-plm-close]')) { e.preventDefault(); close(); return; }
        const row = t.closest('[data-plm-act]');
        if (!row) return;
        e.preventDefault();
        const act = row.dataset.plmAct;
        const current = last;
        if (!current) return;
        if (act === 'local') {
          const id = row.dataset.id || '';
          close();
          try { if (typeof d.openLocalPlaylist === 'function') d.openLocalPlaylist(id); } catch { /* ignore */ }
        } else if (act === 'platform') {
          const platform = row.dataset.platform || '';
          const id = row.dataset.id || '';
          const meta = (current.platformPls || []).find((p) => p.platform === platform && String(p.id) === String(id)) || null;
          close();
          try { if (typeof d.openPlatformPlaylist === 'function') d.openPlatformPlaylist(platform, id, meta); } catch { /* ignore */ }
        }
      });
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && layer && layer.classList.contains('open')) { e.preventDefault(); close(); }
      });
    }
    return layer;
  }

  function songMatches(song, target, targetKey) {
    if (!song) return false;
    if (target.uid && song.uid && String(song.uid) === String(target.uid)) return true;
    if (!targetKey.title) return false;
    const k = norm(song.title) + '|' + norm(String(song.artist || '').split('/')[0]);
    return k === targetKey.key || (norm(song.title) === targetKey.title && norm(song.artist).includes(targetKey.artist));
  }

  function collectLocal(song) {
    const state = getState();
    const out = [];
    const title = norm(song.title);
    const artist = norm(String(song.artist || '').split('/')[0]);
    const targetKey = { title, artist, key: title + '|' + artist };
    const favs = Array.isArray(state.favorites) ? state.favorites : [];
    if (favs.some((s) => songMatches(s, song, targetKey))) {
      out.push({ kind: 'local', id: '__favorites__', name: '我的歌', sub: `我收藏喜欢的歌曲 · ${favs.length} 首`, coverSong: favs[0], badge: '收藏' });
    }
    const dl = (Array.isArray(state.library) ? state.library : []).map((e) => e && e.song).filter(Boolean);
    if (dl.some((s) => songMatches(s, song, targetKey))) {
      out.push({ kind: 'local', id: '__downloads__', name: '下载歌曲', sub: `已下载到本机的歌曲 · ${dl.length} 首`, coverSong: dl[0], badge: '下载' });
    }
    for (const pl of Array.isArray(state.localPlaylists) ? state.localPlaylists : []) {
      if (!pl || !Array.isArray(pl.songs)) continue;
      if (pl.songs.some((s) => songMatches(s, song, targetKey))) {
        out.push({ kind: 'local', id: pl.id, name: pl.name || '未命名歌单', sub: `自建歌单 · ${pl.songs.length} 首`, coverSong: pl.songs[0], badge: '自建' });
      }
    }
    return { out, targetKey };
  }

  function rowHTML(item, kind) {
    const cover = item.cover || coverOf(item.coverSong, 120);
    const platformTag = kind === 'platform' ? `<em class="plm-plat">${esc(d.platformShort ? d.platformShort(item.platform) : item.platform)}</em>` : '';
    const actAttr = kind === 'platform'
      ? `data-plm-act="platform" data-platform="${esc(item.platform)}" data-id="${esc(item.id)}"`
      : `data-plm-act="local" data-id="${esc(item.id)}"`;
    return `<button class="plm-row" type="button" ${actAttr}>
      <span class="plm-cover">${cover ? `<img src="${esc(cover)}" alt="" loading="lazy" decoding="async">` : icon('list')}</span>
      <span class="plm-main"><b>${esc(item.name || '未命名歌单')}</b><small>${esc(item.sub || '')}</small></span>
      ${item.badge ? `<em class="plm-badge">${esc(item.badge)}</em>` : ''}${platformTag}
      <span class="plm-go">${icon('chevronRight') || '›'}</span>
    </button>`;
  }

  function renderLocal(container, list) {
    if (!container) return;
    if (!list.length) {
      container.innerHTML = `<div class="plm-empty">${icon('info')}<span>本地暂无包含这首歌的歌单</span></div>`;
      return;
    }
    container.innerHTML = list.map((x) => rowHTML(x, 'local')).join('');
  }

  function renderPlatformPending(container, text) {
    if (!container) return;
    container.innerHTML = `<div class="plm-empty is-loading">${icon('loader', 'spin')}<span>${esc(text || '正在查找平台歌单…')}</span></div>`;
  }

  async function scanPlatforms(current, token) {
    const state = getState();
    const pbox = layer && layer.querySelector('#plmPlatformList');
    const pcount = layer && layer.querySelector('#plmPlatformCount');
    const apiAccounts = d.api && d.api.accounts;
    let platforms = [];
    try { platforms = typeof d.loggedPlatforms === 'function' ? d.loggedPlatforms() : []; } catch { platforms = []; }
    if (!platforms.length) {
      renderPlatformPending(pbox, '关联平台账号后，可在这里查找平台歌单');
      if (pcount) pcount.textContent = '未登录';
      return;
    }
    if (pcount) pcount.textContent = `${platforms.length} 个平台`;
    if (!apiAccounts || typeof apiAccounts.playlists !== 'function') {
      renderPlatformPending(pbox, '当前环境暂不支持读取平台歌单');
      return;
    }
    renderPlatformPending(pbox, '正在读取平台歌单列表…');
    const found = [];
    const jobs = [];
    for (const platform of platforms) {
      let pls = Array.isArray(state.myPlaylists) ? state.myPlaylists.filter((p) => p && p.platform === platform) : null;
      if (!pls || !pls.length) {
        try {
          const r = await apiAccounts.playlists(platform);
          if (token !== seq) return;
          if (r && r.ok && Array.isArray(r.playlists)) pls = r.playlists.map((p) => ({ ...p, platform }));
          else pls = [];
        } catch { pls = []; }
      }
      for (const pl of pls) {
        if (!pl || !pl.id) continue;
        jobs.push({ platform, pl });
      }
    }
    if (token !== seq) return;
    if (!jobs.length) {
      renderPlatformPending(pbox, '平台账号里没有可读取的歌单');
      return;
    }
    let done = 0;
    let total = jobs.length;
    let hasResult = false;
    const renderFound = () => {
      if (token !== seq || !layer) return;
      if (!found.length) {
        if (pcount) pcount.textContent = done < total ? `检查中 ${done}/${total}` : '0 个';
        if (done < total) renderPlatformPending(pbox, `已检查 ${done}/${total} 个平台歌单…`);
        else renderPlatformPending(pbox, '平台歌单里暂无包含这首歌的歌单');
        return;
      }
      hasResult = true;
      if (pcount) pcount.textContent = done < total ? `${found.length} 个 · 检查中 ${done}/${total}` : `${found.length} 个`;
      pbox.innerHTML = found.map((x) => rowHTML(x, 'platform')).join('') + (done < total ? `<div class="plm-empty is-loading">${icon('loader', 'spin')}<span>仍在检查其余歌单（${done}/${total}）…</span></div>` : '');
    };
    const worker = async () => {
      while (jobs.length) {
        if (token !== seq) return;
        const job = jobs.shift();
        const platform = job.platform;
        const pl = job.pl;
        const key = `${platform}:${pl.id}`;
        let entry = cache.get(key);
        if (!entry || Date.now() - entry.at > CACHE_MS) {
          try {
            if (typeof apiAccounts.playlistSongs === 'function') {
              const r = await apiAccounts.playlistSongs(platform, pl.id);
              const songs = (r && r.ok && Array.isArray(r.songs)) ? r.songs : (r && Array.isArray(r.songs) ? r.songs : []);
              entry = { at: Date.now(), songs };
              cache.set(key, entry);
            }
          } catch { entry = { at: Date.now(), songs: [] }; }
        }
        if (token !== seq) return;
        const songs = (entry && entry.songs) || [];
        if (songs.some((s) => songMatches(s, current.song, current.targetKey))) {
          found.push({
            platform, id: pl.id, name: pl.name || '未命名歌单',
            sub: `${d.platformName ? d.platformName(platform) : platform} · ${Number(pl.count || pl.songCount || songs.length) || songs.length} 首`,
            cover: pl.cover || '', badge: '包含',
          });
          current.platformPls.push({ ...pl, platform });
        }
        done++;
        renderFound();
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    if (token !== seq || !layer) return;
    if (!hasResult) renderPlatformPending(pbox, '平台歌单里暂无包含这首歌的歌单');
    if (pcount) pcount.textContent = `${found.length} 个`;
  }

  function render(song, token) {
    if (!layer) return;
    let body = layer.querySelector('.plm-body');
    if (!body) return;
    const cover = coverOf(song, 160);
    body.innerHTML = `
      <div class="plm-song">
        <span class="plm-song-cover">${cover ? `<img src="${esc(cover)}" alt="" decoding="async">` : icon('music')}</span>
        <div class="plm-song-main">
          <b>${esc(song.title || '未命名歌曲')}</b>
          <small>${esc(song.artist || '未知歌手')}${song.album ? ' · ' + esc(song.album) : ''}</small>
        </div>
      </div>
      <div class="plm-sec-head"><span>${icon('list')}<b>本地歌单</b></span><em id="plmLocalCount">${last.localList.length} 个</em></div>
      <div class="plm-list" id="plmLocalList"></div>
      <div class="plm-sec-head"><span>${icon('user')}<b>平台歌单</b></span><em id="plmPlatformCount">查找中</em></div>
      <div class="plm-list" id="plmPlatformList"></div>`;
    renderLocal(layer.querySelector('#plmLocalList'), last.localList);
    void token;
    void scanPlatforms(last, token);
  }

  function open(song) {
    if (!song) return;
    ensureLayer();
    const state = getState();
    const full = (song.platform === 'local' && state.local && state.local.byUid && state.local.byUid.get(song.uid)) || song;
    const token = ++seq;
    const local = collectLocal(full);
    last = { song: full, targetKey: local.targetKey, localList: local.out, platformPls: [] };
    layer.classList.add('open');
    layer.setAttribute('aria-hidden', 'false');
    if (!layer.querySelector('.plm-panel')) {
      layer.innerHTML = `<div class="plm-backdrop"></div>
        <div class="plm-panel" role="dialog" aria-modal="true" aria-label="所属歌单">
          <div class="plm-head">
            <div class="plm-head-t">${icon('list')}<span>所属歌单</span><small>包含这首歌的歌单</small></div>
            <button class="plm-x" type="button" data-plm-close aria-label="关闭">${icon('close')}</button>
          </div>
          <div class="plm-body"></div>
        </div>`;
    }
    render(full, token);
  }

  function close() {
    seq++;
    if (!layer) return;
    layer.classList.remove('open');
    layer.setAttribute('aria-hidden', 'true');
    const b = layer.querySelector('.plm-body');
    if (b) b.innerHTML = '';
    last = null;
  }

  return { open, close };
}
