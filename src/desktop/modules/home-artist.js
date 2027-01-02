/* Fairy Music 首页「心动歌手」卡片 + 歌手详情页作品筛选
 * 首页卡片：根据用户收藏 / 下载 / 本地 / 最近收听里的歌手频次加权，每天固定推荐一位；
 * 当日推荐持久化到 settings.homeArtistDaily（跨天自动换新，手动「不喜欢」可即时换一位并写回当日推荐）；
 * 封面满溢、左下角花体歌手名、右下角喜欢 / 划掉爱心按钮，偏好持久化到 settings.homeArtistPrefs。
 * 歌手详情：在既有歌手页上增加简介面板，以及「热门曲目 / 近期新歌 / 专辑分类」筛选；
 * 热门 / 新歌走平台 artist:songs，专辑分类走平台专辑搜索（与平台搜索同步）。
 */
import { localDayKey, selectDailyCandidate } from '../../../shared/daily-once.js';
export function createHomeArtistUi(ctx) {
  const { state, api, U, icon } = ctx;
  const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
  const cache = new Map();
  let pending = null;

  function prefs() {
    const raw = (state.settings && state.settings.homeArtistPrefs) || {};
    return {
      liked: Array.isArray(raw.liked) ? raw.liked.filter(Boolean) : [],
      disliked: Array.isArray(raw.disliked) ? raw.disliked.filter(Boolean) : [],
    };
  }
  function setPrefs(next) {
    state.settings.homeArtistPrefs = next;
    try { const p = ctx.persistSettings({ homeArtistPrefs: next }); if (p && typeof p.catch === 'function') p.catch(() => {}); } catch { /* ignore */ }
  }
  function todayKey() { return localDayKey(ctx.now ? ctx.now() : new Date()); }
  function dailyInfo() {
    const raw = (state.settings && state.settings.homeArtistDaily) || null;
    if (!raw || typeof raw !== 'object') return null;
    const date = typeof raw.date === 'string' ? raw.date : '';
    const name = String(raw.name || '').trim();
    const key = norm(raw.key || name);
    const platform = String(raw.platform || 'netease').trim() || 'netease';
    if (!date || !key || !name) return null;
    return { date, key, name, platform };
  }
  function setDaily(cand, today) {
    const next = cand ? { date: today, key: cand.key || norm(cand.name), name: cand.name, platform: cand.platform || 'netease' } : null;
    state.settings.homeArtistDaily = next;
    try { const p = ctx.persistSettings({ homeArtistDaily: next }); if (p && typeof p.catch === 'function') p.catch(() => {}); } catch { /* ignore */ }
  }
  function splitArtists(name) {
    return String(name || '')
      .split(/\s*(?:\/|、|&|＆|,|，|;|；|\bfeat\.?\b|\bft\.?\b)\s*/i)
      .map((s) => s.trim())
      .filter((s) => s && s !== '未知歌手');
  }
  function collectUserSongs() {
    const out = [];
    const push = (list, weight) => {
      if (!Array.isArray(list)) return;
      for (const s of list) if (s && s.artist) out.push({ song: s, weight });
    };
    push(state.favorites, 5);
    push((state.library || []).map((e) => e && e.song), 5);
    push((state.local && state.local.songs) || [], 3);
    push(state.recent, 2);
    push((state.history || []).map((e) => e && e.song), 1);
    const feed = state.homeFeed || {};
    push(feed.forYou, 1);
    (feed.daily || []).forEach((d) => push(d && d.songs, 1));
    push(feed.radar && feed.radar.songs, 1);
    if (state.customSongs && typeof state.customSongs.values === 'function') {
      for (const list of state.customSongs.values()) push(list, 1);
    }
    return out;
  }
  function buildCandidates() {
    const map = new Map();
    for (const { song, weight } of collectUserSongs()) {
      for (const name of splitArtists(song.artist)) {
        const key = norm(name);
        if (!key) continue;
        let c = map.get(key);
        if (!c) {
          c = { key, name, score: 0, songs: 0, platforms: {}, sampleCover: '', sampleSong: null };
          map.set(key, c);
        }
        c.score += weight;
        c.songs += 1;
        const pf = song.platform || 'local';
        c.platforms[pf] = (c.platforms[pf] || 0) + weight;
        if (!c.sampleSong) c.sampleSong = song;
        if (!c.sampleCover && song.cover) {
          try { c.sampleCover = U.coverSrc(song, 480) || ''; } catch { /* ignore */ }
        }
      }
    }
    const list = [...map.values()];
    for (const c of list) {
      const ranked = Object.entries(c.platforms).filter(([p]) => p && p !== 'local').sort((a, b) => b[1] - a[1]);
      c.platform = ranked.length ? ranked[0][0] : 'netease';
      const logged = ranked.some(([p]) => ctx.isPlatformLogged ? ctx.isPlatformLogged(p) : false);
      if (ranked.length && !logged) {
        const lg = ranked.find(([p]) => ctx.isPlatformLogged && ctx.isPlatformLogged(p));
        if (lg) c.platform = lg[0];
      }
    }
    return list.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, 'zh-CN'));
  }
  function rankedCandidates() {
    const p = prefs();
    const liked = new Set(p.liked.map(norm));
    const disliked = new Set(p.disliked.map(norm));
    const list = buildCandidates().filter((c) => !disliked.has(c.key));
    for (const c of list) c.liked = liked.has(c.key);
    list.sort((a, b) => (b.score + (b.liked ? 999 : 0)) - (a.score + (a.liked ? 999 : 0)) || b.score - a.score || a.name.localeCompare(b.name, 'zh-CN'));
    return list;
  }
  function pickDailyCandidate(today, salt = '', avoidKey = '') {
    const list = rankedCandidates();
    if (!list.length) return null;
    return selectDailyCandidate(list, today, { salt, avoidKey });
  }
  function resolveDailyCandidate(saved) {
    const p = prefs();
    if (p.disliked.map(norm).includes(saved.key)) return null;
    const liked = new Set(p.liked.map(norm));
    const found = buildCandidates().find((c) => c.key === saved.key);
    if (found) {
      found.platform = saved.platform || found.platform;
      found.liked = liked.has(found.key);
      return found;
    }
    // 曲库尚未加载或收藏被移除时保留当天已选歌手，避免同日重新抽成别人
    return { key: saved.key, name: saved.name, platform: saved.platform, score: 0, songs: 0, platforms: {}, sampleCover: '', sampleSong: null, liked: liked.has(saved.key) };
  }
  function coverOf(a) {
    if (!a) return '';
    if (a.cover) {
      const raw = String(a.cover);
      if (/^https?:/i.test(raw)) {
        try { return U.imgProxy(raw, a.platform || 'netease', 480) || raw; } catch { return raw; }
      }
      return raw;
    }
    return a.sampleCover || '';
  }
  function cardInnerHTML() {
    const a = state.homeArtist;
    const p = prefs();
    if (!a || !a.name) {
      const allDisliked = p.disliked.length > 0;
      return `<button class="ha-open" type="button" data-act="home-artist-open" aria-label="心动歌手"><span class="ha-ph">${icon('user')}</span></button><span class="ha-top"><span class="ha-badge">${icon('sparkle')} 心动歌手</span></span><span class="ha-bottom"><span class="ha-name-wrap"><span class="ha-name">${allDisliked ? '再发现一位' : '等待你的歌单'}</span><span class="ha-meta">${allDisliked ? '把喜欢的歌手点回来，或先播放几首歌' : '收藏或播放歌曲后，这里会出现懂你的歌手'}</span></span></span>`;
    }
    const liked = p.liked.map(norm).includes(norm(a.name));
    const cover = coverOf(a);
    const platformName = U.platformName(a.platform || 'netease');
    const metaBits = [];
    if (a.loading) metaBits.push('正在同步平台歌手档案…');
    else {
      metaBits.push(a.reason || '今日推荐 · 根据你的收藏与常听歌曲');
      if (a.songCount) metaBits.push(`${Number(a.songCount).toLocaleString('zh-CN')} 首歌曲`);
      if (a.albumCount) metaBits.push(`${Number(a.albumCount).toLocaleString('zh-CN')} 张专辑`);
      if (!a.id) metaBits.push(`${platformName}暂未匹配到档案`);
    }
    return `<button class="ha-open" type="button" data-act="home-artist-open" title="查看 ${U.esc(a.name)} 的歌手主页" aria-label="查看 ${U.esc(a.name)} 的歌手主页">${cover ? `<img src="${U.esc(cover)}" alt="" loading="lazy" decoding="async" draggable="false" data-fallback="1">` : `<span class="ha-ph">${icon('user')}</span>`}</button><span class="ha-shade" aria-hidden="true"></span><span class="ha-top"><span class="ha-badge">${icon('sparkle')} 心动歌手</span>${a.loading ? '<span class="ha-loading">同步中</span>' : ''}</span><span class="ha-bottom"><button class="ha-name-wrap" type="button" data-act="home-artist-open" title="查看 ${U.esc(a.name)} 的歌手主页"><span class="ha-name">${U.esc(a.name)}</span><span class="ha-meta">${U.esc(metaBits.join(' · '))}</span></button><span class="ha-acts"><button class="ha-act ha-like${liked ? ' is-active' : ''}" type="button" data-act="home-artist-like" title="${liked ? '取消喜欢这位歌手' : '喜欢这位歌手'}" aria-label="${liked ? '取消喜欢' : '喜欢'} ${U.esc(a.name)}" aria-pressed="${liked}">${icon(liked ? 'heart-fill' : 'heart')}</button><button class="ha-act ha-dislike" type="button" data-act="home-artist-dislike" title="不喜欢这位歌手，换一位心动歌手" aria-label="不喜欢 ${U.esc(a.name)}，换一位推荐">${icon('heart-off')}</button></span></span>`;
  }
  function patchCard() {
    const slot = document.getElementById('homeArtistSlot');
    if (!slot) return;
    slot.className = `home-artist-card${state.homeArtist && state.homeArtist.name ? '' : ' is-empty'}${state.homeArtist && state.homeArtist.loading ? ' is-loading' : ''}`;
    slot.innerHTML = cardInnerHTML();
    if (ctx.hydrateIcons) ctx.hydrateIcons(slot);
  }
  function cardHTML() {
    return `<div class="home-artist-card${state.homeArtist && state.homeArtist.name ? '' : ' is-empty'}${state.homeArtist && state.homeArtist.loading ? ' is-loading' : ''}" id="homeArtistSlot">${cardInnerHTML()}</div>`;
  }
  function ensureArtist(force) {
    const today = todayKey();
    const savedAll = dailyInfo();
    const savedToday = savedAll && savedAll.date === today ? savedAll : null;
    let cand = null;
    let dirty = false;
    if (!force && savedToday) {
      cand = resolveDailyCandidate(savedToday);
      if (!cand) {
        cand = pickDailyCandidate(today, `dislike:${prefs().disliked.length}`, savedToday.key);
        dirty = true;
      }
    } else if (!force) {
      cand = pickDailyCandidate(today, '', savedAll ? savedAll.key : '');
      dirty = true;
    } else {
      cand = pickDailyCandidate(today, `dislike:${prefs().disliked.length}`, savedToday ? savedToday.key : (savedAll ? savedAll.key : ''));
      dirty = true;
    }
    if (!cand) {
      if (dirty) setDaily(null, today);
      state.homeArtist = null;
      patchCard();
      return Promise.resolve(null);
    }
    if (dirty) setDaily(cand, today);
    else if (!savedToday) setDaily(cand, today);
    const key = `${cand.platform}:${cand.key}`;
    const cached = cache.get(key);
    if (cached && !force) {
      state.homeArtist = { ...cand, ...cached, key: cand.key, loading: false };
      patchCard();
      return Promise.resolve(state.homeArtist);
    }
    if (!force && pending && state.homeArtist && state.homeArtist.key === cand.key) return pending;
    state.homeArtist = { ...cand, key: cand.key, id: '', cover: '', desc: '', alias: '', songCount: 0, albumCount: 0, loading: true };
    patchCard();
    const req = (async () => {
      let match = null;
      try {
        const r = await api.searchExt(cand.platform, 'artist', cand.name, 1, 6);
        const list = r && r.ok && Array.isArray(r.list) ? r.list.filter((x) => x && x.id) : [];
        const target = norm(cand.name);
        match = list.find((x) => norm(x.name) === target) || list.find((x) => norm(x.name).includes(target) || target.includes(norm(x.name))) || null;
      } catch { /* 平台搜索失败时降级为电台/用户歌曲封面 */ }
      const info = match
        ? { id: String(match.id), cover: match.cover || '', desc: match.desc || '', alias: match.alias || '', songCount: Number(match.songCount) || 0, albumCount: Number(match.albumCount) || 0 }
        : { id: '', cover: '', desc: '', alias: '', songCount: 0, albumCount: 0 };
      cache.set(key, info);
      if (state.homeArtist && state.homeArtist.key === cand.key) {
        state.homeArtist = { ...state.homeArtist, ...info, loading: false };
        patchCard();
      }
      return state.homeArtist;
    })();
    pending = req;
    req.finally(() => { if (pending === req) pending = null; });
    return req;
  }
  function afterHomeRender() {
    const slot = document.getElementById('homeArtistSlot');
    if (!slot) return;
    ensureArtist(false);
  }
  function matchingSongs(name) {
    const target = norm(name);
    const out = [];
    const seen = new Set();
    for (const { song } of collectUserSongs()) {
      if (!song || !splitArtists(song.artist).some((n) => norm(n) === target)) continue;
      const uid = song.uid || `${song.platform}:${song.id}:${song.title}`;
      if (seen.has(uid)) continue;
      seen.add(uid);
      out.push(song);
    }
    return out;
  }
  async function openHomeArtist() {
    if (!state.homeArtist || !state.homeArtist.name) {
      await ensureArtist(false).catch(() => null);
    } else if (state.homeArtist.loading && pending) {
      await pending.catch(() => null);
    }
    const a = state.homeArtist;
    if (!a || !a.name) return;
    if (a.id) {
      ctx.openArtist(a.platform, a.id, {
        name: a.name, cover: a.cover || a.sampleCover || '', desc: a.desc || '', alias: a.alias || '',
        songCount: a.songCount || 0, albumCount: a.albumCount || 0,
      }, { origin: 'home' });
      return;
    }
    const songs = matchingSongs(a.name);
    if (songs.length) {
      if (ctx.resetPlaylistView) ctx.resetPlaylistView();
      state.playlist = {
        platform: a.platform || 'netease', id: `artist:${a.key || norm(a.name)}`, kind: 'artist', origin: 'home', artistSource: 'local',
        artistSort: 'hot', backTab: 'artists', meta: {}, name: a.name, cover: coverOf(a), desc: a.desc || '', creator: '',
        artistAlias: a.alias || '', artistAlbums: 0, count: songs.length, songs: songs.slice(), total: songs.length,
        loading: false, fetching: false, error: '', more: false, page: 1,
      };
      ctx.routeTo('playlist');
      return;
    }
    if (ctx.toast) ctx.toast('暂时没找到这位歌手的平台档案', 'info', null, 1800);
  }
  function handleHomeAction(act) {
    if (act === 'home-artist-open') { openHomeArtist(); return; }
    const a = state.homeArtist;
    if (!a || !a.name) return;
    const p = prefs();
    const liked = new Set(p.liked);
    const disliked = new Set(p.disliked);
    const key = a.name;
    if (act === 'home-artist-like') {
      if (liked.has(key)) liked.delete(key);
      else { liked.add(key); disliked.delete(key); if (ctx.toast) ctx.toast(`已喜欢歌手 ${a.name}`, 'success', null, 1600); }
      setPrefs({ liked: [...liked], disliked: [...disliked] });
      patchCard();
      const btn = document.querySelector('#homeArtistSlot .ha-like');
      if (btn && btn.animate && !(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches)) {
        btn.animate([{ transform: 'scale(.82)' }, { transform: 'scale(1.18)' }, { transform: 'scale(1)' }], { duration: 220, easing: 'ease-out' });
      }
      return;
    }
    if (act === 'home-artist-dislike') {
      disliked.add(key);
      liked.delete(key);
      setPrefs({ liked: [...liked], disliked: [...disliked] });
      if (ctx.toast) ctx.toast(`已减少推荐 ${a.name}`, 'info', null, 1600);
      state.homeArtist = null;
      ensureArtist(true);
    }
  }

  /* ---------- 歌手详情页：简介 + 作品筛选（热门曲目 / 近期新歌 / 专辑分类） ---------- */
  function isPlatformArtist(pl) { return !!(pl && pl.kind === 'artist' && pl.artistSource === 'platform'); }
  function isAlbumsMode(pl) { return isPlatformArtist(pl) && pl.artistSort === 'albums'; }
  function markArtistSort(asEl, pl) {
    const cur = pl.artistSort === 'new' ? 'new' : pl.artistSort === 'albums' ? 'albums' : 'hot';
    asEl.querySelectorAll('button[data-sort]').forEach((b) => {
      const on = b.dataset.sort === cur;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    });
  }
  async function fetchAlbums(pl) {
    if (!pl || pl.fetching) return;
    pl.fetching = true;
    pl.albumsLoading = true;
    pl.error = '';
    if (state.route === 'playlist' && state.playlist === pl) ctx.renderPlaylistView();
    try {
      const r = await api.searchExt(pl.platform, 'album', pl.name, 1, 36);
      if (state.playlist !== pl) return;
      if (!r || !r.ok) {
        const msg = (r && r.error && (r.error.message || r.error)) || '读取专辑分类失败';
        throw new Error(String(msg));
      }
      const raw = (Array.isArray(r.list) ? r.list : []).filter((x) => x && x.id);
      const target = norm(pl.name);
      const exact = raw.filter((x) => {
        const ar = norm(x.artist);
        return ar && (ar.includes(target) || target.includes(ar));
      });
      pl.artistAlbumsList = (exact.length ? exact : raw).slice(0, 24);
    } catch (err) {
      if (state.playlist === pl) pl.error = (err && err.message) || '读取专辑分类失败';
    } finally {
      if (state.playlist === pl) {
        pl.fetching = false;
        pl.albumsLoading = false;
        if (state.route === 'playlist') ctx.renderPlaylistView();
      }
    }
  }
  function renderAlbums(box, pl) {
    if (!box) return;
    if (pl.albumsLoading) {
      const cards = Array.from({ length: 8 }, () => '<div class="pl-card ext-card is-album is-skel"><div class="pl-card-cover skel"></div><div class="pl-card-name skel-line"></div><div class="pl-card-meta skel-line short"></div></div>').join('');
      box.innerHTML = `<div class="pl-loading"><span class="pl-spinner">${icon('loader', 'spin')}</span><span>正在同步平台的专辑分类…</span></div><div class="pl-artist-album-grid">${cards}</div>`;
      if (ctx.hydrateIcons) ctx.hydrateIcons(box);
      return;
    }
    if (pl.error) {
      box.innerHTML = `<div class="my-empty"><div class="my-empty-ic">${icon('info')}</div><div class="my-empty-title">专辑分类读取失败</div><div class="my-empty-desc">${U.esc(pl.error)}</div><button class="btn" data-act="pl-retry" data-icon="retry">重试</button></div>`;
      if (ctx.hydrateIcons) ctx.hydrateIcons(box);
      return;
    }
    const list = Array.isArray(pl.artistAlbumsList) ? pl.artistAlbumsList : [];
    if (!list.length) {
      box.innerHTML = `<div class="my-empty"><div class="my-empty-ic">${icon('album')}</div><div class="my-empty-title">没有找到这位歌手的专辑</div><div class="my-empty-desc">${U.esc(U.platformName(pl.platform))}的专辑搜索暂时没有返回结果，可以稍后再试。</div><button class="btn" data-act="pl-retry" data-icon="retry">重新同步</button></div>`;
      if (ctx.hydrateIcons) ctx.hydrateIcons(box);
      return;
    }
    box.innerHTML = `<div class="pl-artist-albums-head"><span>${icon('album')} 专辑分类</span><em>已同步 ${U.esc(U.platformName(pl.platform))} 搜索 · 共 ${list.length} 张</em></div><div class="pl-artist-album-grid">${list.map((it) => ctx.extCardHTML('album', { ...it, platform: pl.platform })).join('')}</div>`;
    if (ctx.hydrateIcons) ctx.hydrateIcons(box);
  }
  function onArtistSortClick(btn) {
    const pl = state.playlist;
    if (!isPlatformArtist(pl) || !btn) return;
    const raw = btn.dataset.sort;
    const next = raw === 'new' ? 'new' : raw === 'albums' ? 'albums' : 'hot';
    if ((pl.artistSort || 'hot') === next) return;
    if (pl.fetching) {
      if (ctx.toast) ctx.toast('作品还在加载，请稍候再切换分类', 'info', null, 1800);
      return;
    }
    pl.error = '';
    if (next === 'albums') {
      pl.artistSort = 'albums';
      if (pl.artistAlbumsList && pl.artistAlbumsList.length) ctx.renderPlaylistView();
      else fetchAlbums(pl);
      return;
    }
    pl.artistSort = next;
    pl.songs = [];
    pl.loading = true;
    ctx.renderPlaylistView();
    ctx.fetchArtistSongs(false);
  }
  function artistIntroModalHTML(pl) {
    const platformName = U.platformName(pl.platform);
    const desc = String(pl.desc || '').trim();
    const fallback = `这里是 ${pl.name} 的歌手主页，作品会通过${platformName}同步：可以按热门曲目、近期新歌或专辑分类来浏览。`;
    const aliases = [];
    if (pl.artistAlias) aliases.push(...String(pl.artistAlias).split(/\s*\/\s*/).filter(Boolean));
    const tags = [];
    if (pl.artistAlias) tags.push(`别名 ${pl.artistAlias}`);
    if (pl.artistSource === 'local') tags.push('来自你的歌曲库');
    else tags.push(`来自${platformName} · 平台同步`);
    if (pl.songs && pl.songs.length) tags.push(`${pl.songs.length} 首热门曲目`);
    if (pl.artistAlbums) tags.push(`${pl.artistAlbums} 张专辑`);
    let cover = pl.cover || '';
    if (cover && /^https?:/i.test(cover)) { try { cover = U.imgProxy(cover, pl.platform, 240) || cover; } catch { /* ignore */ } }
    return `<button class="ai-x" type="button" data-ai-close aria-label="关闭歌手简介" title="关闭">${icon('close')}</button><div class="ai-head">${cover ? `<img class="ai-avatar" src="${U.esc(cover)}" alt="" decoding="async" draggable="false">` : `<span class="ai-avatar ai-avatar-ph">${icon('user')}</span>`}<div class="ai-head-main"><div class="ai-name-row"><h3 class="ai-name">${U.esc(pl.name || '歌手')}</h3><span class="ai-badge">${icon('user')} 歌手简介</span></div><div class="ai-sub">${aliases.length ? `${U.esc(aliases.join(' / '))} · ` : ''}${U.esc(platformName)}${pl.artistSource === 'local' ? ' · 你的歌曲库' : ' · 平台档案已同步'}</div></div></div><div class="ai-body"><p class="ai-desc">${U.esc(desc || fallback)}</p><div class="ai-tags">${tags.map((t) => `<span>${U.esc(t)}</span>`).join('')}</div></div>`;
  }
  function ensureIntroModal() {
    let layer = document.getElementById('artistIntroLayer');
    if (layer) return layer;
    layer = document.createElement('div');
    layer.id = 'artistIntroLayer';
    layer.className = 'ai-layer';
    layer.setAttribute('aria-hidden', 'true');
    layer.innerHTML = '<div class="ai-backdrop" data-ai-close></div><div class="ai-dialog" role="dialog" aria-modal="true" aria-label="歌手简介" tabindex="-1"></div>';
    document.body.appendChild(layer);
    layer.addEventListener('click', (e) => {
      if (e.target === layer || e.target.closest('[data-ai-close]')) closeIntroModal();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && layer.classList.contains('open')) closeIntroModal();
    });
    return layer;
  }
  function closeIntroModal() {
    const layer = document.getElementById('artistIntroLayer');
    if (!layer) return;
    layer.classList.remove('open');
    layer.setAttribute('aria-hidden', 'true');
    if (lastFocus && typeof lastFocus.focus === 'function') { try { lastFocus.focus(); } catch { /* ignore */ } }
    lastFocus = null;
  }
  let lastFocus = null;
  function openIntroModal() {
    const pl = state.playlist;
    if (!pl || pl.kind !== 'artist') return;
    const layer = ensureIntroModal();
    const dialog = layer.querySelector('.ai-dialog');
    if (!dialog) return;
    lastFocus = document.activeElement;
    dialog.innerHTML = artistIntroModalHTML(pl);
    if (ctx.hydrateIcons) ctx.hydrateIcons(dialog);
    layer.classList.add('open');
    layer.setAttribute('aria-hidden', 'false');
    dialog.scrollTop = 0;
    const x = dialog.querySelector('.ai-x');
    if (x && typeof x.focus === 'function') { try { x.focus({ preventScroll: true }); } catch { /* ignore */ } }
  }
  function syncPlaylistHeader(pl, info) {
    const isArtist = !!(pl && pl.kind === 'artist');
    const albumsMode = isAlbumsMode(pl);
    ['plSortBtn', 'plOnlyDl', 'plSelectBtn'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.hidden = albumsMode;
    });
    const introBtn = document.getElementById('plArtistIntroBtn');
    if (introBtn) {
      introBtn.hidden = !isArtist;
      if (isArtist) introBtn.title = `查看 ${pl.name || '歌手'} 的歌手简介`;
      else introBtn.title = '';
      if (!introBtn.__aiBound) { introBtn.__aiBound = true; introBtn.addEventListener('click', openIntroModal); }
    }
    // 旧版内联简介面板若仍存在则隐藏，简介统一改为上方按钮 + 弹窗
    const legacy = document.getElementById('plArtistIntro');
    if (legacy) { legacy.hidden = true; legacy.innerHTML = ''; }
    if (document.getElementById('artistIntroLayer')?.classList.contains('open')) closeIntroModal();
    const introLabel = info && info.name;
    if (introBtn) introBtn.setAttribute('aria-label', isArtist ? `${pl.name || '歌手'}的歌手简介${introLabel ? `（${introLabel}）` : ''}` : '歌手简介');
  }

  return {
    cardHTML, afterHomeRender, handleHomeAction, openHomeArtist,
    isPlatformArtist, isAlbumsMode, markArtistSort, onArtistSortClick, fetchAlbums, renderAlbums, syncPlaylistHeader,
    openIntroModal, closeIntroModal,
  };
}
