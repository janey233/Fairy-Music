'use strict';
/**
 * Fairy Music 6.10.0 新增 IPC 域（共 7 个通道）：
 *  song:chorus（高潮副歌识别）、bili:skipSegments（B站非音乐片段）、playlist:discover（歌单广场无限流）、
 *  playlist:importLink（四平台链接/分享文案导入）、i18n:fetchPack / i18n:loadPack（非内置语言包按需下载与加载）
 */
const fs = require('node:fs');
const path = require('node:path');
const { app } = require('electron');
const { providers } = require('./providers');
const { weapi } = require('./providers/netease-crypto');
const { BiliSkipService } = require('./bili-skip');
const { parsePlaylistLink } = require('./playlist-import');

const I18N_LANGS = new Set(['zh-TW', 'en-US', 'ja-JP', 'ko-KR', 'es-ES', 'fr-FR']);
const GITHUB_RAW = 'https://raw.githubusercontent.com/janey233/Fairy-Music/main/locales';
const JSDELIVR_RAW = 'https://cdn.jsdelivr.net/gh/janey233/Fairy-Music@main/locales';

function httpPostForm(url, data, headers = {}, timeoutMs = 10000) {
  const https = require('node:https');
  const http = require('node:http');
  return new Promise((resolve, reject) => {
    const body = new URLSearchParams(data).toString();
    const u = new URL(url);
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request({
      method: 'POST',
      hostname: u.hostname,
      path: u.pathname + u.search,
      port: u.port || undefined,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130 Safari/537.36',
        'Content-Type': 'application/x-www-form-urlencoded',
        Referer: 'https://music.163.com/',
        ...headers,
        'Content-Length': Buffer.byteLength(body),
      },
      timeout: timeoutMs,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        try {
          const txt = Buffer.concat(chunks).toString('utf8');
          resolve(JSON.parse(txt));
        } catch (e) { reject(new Error('接口响应解析失败')); }
      });
    });
    req.on('timeout', () => { req.destroy(new Error('请求超时')); });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

function registerV610Ipc(ctx) {
  const h = ctx.ipc.h;
  const ok = (obj) => (ctx.ok ? ctx.ok(obj) : { ok: true, ...obj });
  const userDataDir = () => {
    try { return app.getPath('userData'); } catch { return path.join(__dirname, '..', '.tmp'); }
  };
  const i18nDir = () => path.join(userDataDir(), 'i18n-packs');

  const biliSkipSvc = new BiliSkipService(userDataDir());

  // 内存级轻量缓存（不写大文件）
  const chorusMem = new Map();
  const CHORUS_MEM_MAX = 240;

  h('song:chorus', async (_e, { song } = {}) => {
    if (!song || !song.title) return ok({ chorus: [] });
    const key = `${song.platform || ''}:${song.id || song.uid || ''}|${song.title}|${song.artist || ''}`;
    const cached = chorusMem.get(key);
    if (cached) return ok({ chorus: cached, cached: true });

    let nid = null;
    if (song.platform === 'netease' && song.id) nid = String(song.id);
    if (!nid) {
      try {
        const list = await providers.netease.search(`${song.title} ${song.artist || ''}`.trim(), { limit: 4, page: 1 });
        const clean = (s) => String(s || '').toLowerCase().replace(/[\s\-_（）()【】《》·,，.。'’"]/g, '');
        const want = clean(song.title);
        const hit = (list || []).find((x) => clean(x.title) === want) || (list || [])[0];
        if (hit && hit.id) nid = String(hit.id);
      } catch { /* 跨源匹配失败则返回空 */ }
    }
    if (!nid) {
      if (chorusMem.size >= CHORUS_MEM_MAX) chorusMem.delete(chorusMem.keys().next().value);
      chorusMem.set(key, []);
      return ok({ chorus: [] });
    }

    let chorus = [];
    try {
      const r = await weapi('/song/chorus', { ids: JSON.stringify([Number(nid) || nid]) }, '', { timeout: 8000 });
      const arr = (r && (Array.isArray(r.chorus) ? r.chorus : Array.isArray(r.data) ? r.data : null)) || [];
      chorus = arr
        .map((x) => ({ start: Number(x.startTime) / 1000, end: Number(x.endTime) / 1000 }))
        .filter((x) => Number.isFinite(x.start) && Number.isFinite(x.end) && x.end > x.start + 1)
        .map((x) => ({ start: Math.round(x.start * 100) / 100, end: Math.round(x.end * 100) / 100 }));
    } catch { chorus = []; }

    if (chorusMem.size >= CHORUS_MEM_MAX) chorusMem.delete(chorusMem.keys().next().value);
    chorusMem.set(key, chorus);
    return ok({ chorus });
  });

  h('bili:skipSegments', async (_e, { bvid, includeSponsor, includeFiller } = {}) => {
    const r = await biliSkipSvc.getSegments(bvid, { includeSponsor: !!includeSponsor, includeFiller: !!includeFiller });
    return ok(r);
  });

  h('playlist:discover', async (_e, { offset = 0, cat = '', order = 'hot' } = {}) => {
    const cats = ['华语', '欧美', '日语', '轻音乐', '流行', '摇滚', '民谣', '电子', '说唱', '古典'];
    const safeCat = cat && typeof cat === 'string' ? cat : cats[Math.abs(Number(offset) || 0) % cats.length] || '全部';
    try {
      const r = await httpPostForm('https://music.163.com/api/playlist/list', {
        order: order === 'new' ? 'new' : 'hot',
        cat: safeCat === '全部' ? '' : safeCat,
        limit: '24',
        offset: String(Math.max(0, Number(offset) || 0)),
        total: 'true',
      });
      const list = (r && Array.isArray(r.playlists) ? r.playlists : []).map((p) => ({
        id: String(p.id),
        platform: 'netease',
        name: String(p.name || ''),
        cover: (() => { const rawC = String(p.coverImgUrl || '').trim(); if (!rawC) return ''; const base = rawC.split('?')[0].replace(/^http:/i, 'https:').replace('://p2.music.', '://p1.music.'); return base + (base.includes('126.net') ? '?param=320y320' : ''); })(),
        playCount: Number(p.playCount || 0),
        trackCount: Number(p.trackCount || 0),
        creator: String((p.creator && (p.creator.nickname || p.creator.userName)) || ''),
        tags: Array.isArray(p.tags) ? p.tags.slice(0, 3) : [],
      }));
      return ok({ playlists: list, cat: safeCat, hasMore: !!(r && (r.more !== false) && list.length >= 20) });
    } catch (e) {
      return ok({ playlists: [], cat: safeCat, hasMore: true, softError: String(e && e.message || '') });
    }
  });

  h('playlist:importLink', async (_e, { text } = {}) => {
    let parsed = parsePlaylistLink(String(text || ''), '');
    // 短链展开（跟随 302 重定向，最多 4 跳，超时 8 秒）
    let expandTarget = text;
    if (parsed && parsed.needsExpand && parsed.expandUrl) {
      try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 8000);
        const resp = await fetch(parsed.expandUrl, { redirect: 'follow', signal: ctrl.signal, headers: { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15' } });
        clearTimeout(t);
        const finalUrl = (resp && resp.url) || '';
        expandTarget = `${finalUrl} ${await (async () => { try { return await resp.text(); } catch { return ''; } })()}`;
        const p2 = mod.parsePlaylistLink(expandTarget, '');
        if (p2 && p2.ok && !p2.needsExpand) parsed = p2;
      } catch { /* 展开失败走下方错误提示 */ }
      if (parsed.needsExpand) return ok({ ok: false, error: '短链展开超时，请复制完整歌单链接后再试' });
    }
    if (!parsed || !parsed.ok) return ok({ ok: false, error: (parsed && parsed.error) || '未识别到歌单链接' });

    try {
      let info = {};
      let songs = [];
      if (parsed.platform === 'bilibili') {
        // B站公开收藏夹/歌单：ml 号即 medialist_id
        const fid = String(parsed.id).replace(/^ml/i, '');
        const cookie = (await providers.bilibili.getCookie()) || '';
        const headers = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130 Safari/537.36', Referer: 'https://www.bilibili.com/medialist/play/' + parsed.id, ...(cookie ? { Cookie: cookie } : {}) };
        const medias = [];
        let title = 'B站歌单';
        for (let pn = 1; pn <= 10; pn++) {
          const url = `https://api.bilibili.com/x/v3/fav/resource/list?media_id=${encodeURIComponent(fid)}&pn=${pn}&ps=40&platform=web`;
          const j = await fetch(url, { headers, signal: AbortSignal.timeout(8000) }).then((r) => r.json());
          if (!j || j.code !== 0) throw new Error(j && j.message ? `B站歌单读取失败：${j.message}` : 'B站歌单不存在或未公开');
          if (j.data && j.data.info && j.data.info.title) title = j.data.info.title;
          const batch = (j.data && Array.isArray(j.data.medias)) ? j.data.medias : [];
          medias.push(...batch);
          if (!j.data || !j.data.has_more || !batch.length) break;
        }
        if (!medias.length) throw new Error('这个歌单里没有可导入的视频，或歌单未公开');
        songs = medias.map((m) => providers.bilibili.mapVideo({
          bvid: m.bvid, aid: m.id, cid: m.cid || 0, title: m.title, author: (m.upper && m.upper.name) || 'UP主',
          pic: m.cover || '', duration: m.duration || 0,
        })).filter(Boolean);
        info = { name: title, cover: medias[0].cover || '', creator: '' };
      } else {
        const p = providers[parsed.platform];
        if (!p || typeof p.playlistDetail !== 'function') return ok({ ok: false, error: '该平台暂不支持歌单导入' });
        const r = await p.playlistDetail(parsed.id, {});
        info = r.info || {};
        songs = r.songs || [];
        // QQ/酷狗分页大歌单超过默认数量时不再强拉，provider 默认返回前几页核心曲目
        if (!songs.length) return ok({ ok: false, error: '未能从该歌单读取到歌曲（可能为私密或链接已失效）' });
      }
      return ok({ ok: true, platform: parsed.platform, playlistId: parsed.id, info: { name: info.name || '导入的歌单', cover: info.cover || '' }, songs, url: parsed.canonicalUrl });
    } catch (e) {
      return ok({ ok: false, error: String((e && e.message) || '歌单读取失败，请稍后再试') });
    }
  });

  h('i18n:fetchPack', async (_e, { lang } = {}) => {
    const code = String(lang || '');
    if (!I18N_LANGS.has(code)) return ok({ ok: false, error: '不支持该语言包' });
    const dir = i18nDir();
    try { fs.mkdirSync(dir, { recursive: true }); } catch { /* ignore */ }
    // v6.10.13：优先使用安装包内置语言包（locales/*.json），校园网等无法访问 GitHub/CDN 时也能正常切换
    try {
      const data = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'locales', `${code}.json`), 'utf8'));
      if (data && data.dict && typeof data.dict === 'object' && Object.keys(data.dict).length) {
        const tmp0 = path.join(dir, `${code}.json.tmp`);
        fs.writeFileSync(tmp0, JSON.stringify(data, null, 2), 'utf8');
        fs.renameSync(tmp0, path.join(dir, `${code}.json`));
        return ok({ ok: true, lang: code, dict: data.dict, meta: data.meta || { lang: code }, source: 'builtin' });
      }
    } catch { /* 内置缺失时继续走网络 */ }
    const errors = [];
    for (const base of [JSDELIVR_RAW, GITHUB_RAW]) {
      try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 14000);
        const res = await fetch(`${base}/${code}.json`, { signal: ctrl.signal, headers: { Accept: 'application/json' } });
        clearTimeout(t);
        if (!res.ok) { errors.push(`${base.includes('jsdelivr') ? 'CDN' : 'GitHub'} HTTP ${res.status}`); continue; }
        const data = await res.json();
        if (!data || typeof data.dict !== 'object' || !data.dict || !data.meta || data.meta.lang !== code) {
          errors.push('语言包格式校验未通过');
          continue;
        }
        const tmp = path.join(dir, `${code}.json.tmp`);
        fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
        fs.renameSync(tmp, path.join(dir, `${code}.json`));
        return ok({ ok: true, lang: code, dict: data.dict, meta: data.meta, source: base.includes('jsdelivr') ? 'CDN' : 'GitHub' });
      } catch (e) {
        errors.push(String(e && e.message || '网络连接失败'));
      }
    }
    return ok({ ok: false, error: `语言包下载失败（${errors.join('；')}）。可能是网络暂时无法访问 GitHub/CDN，请稍后或切换网络重试。` });
  });

  h('i18n:loadPack', async (_e, { lang } = {}) => {
    const code = String(lang || '');
    if (code === 'zh-CN') {
      try {
        const p = path.join(__dirname, '..', 'locales', 'zh-CN.json');
        const data = JSON.parse(fs.readFileSync(p, 'utf8'));
        return ok({ ok: true, lang: code, dict: data.dict || {}, builtin: true });
      } catch { return ok({ ok: true, lang: 'zh-CN', dict: {}, builtin: true }); }
    }
    if (!I18N_LANGS.has(code)) return ok({ ok: false, error: '未知语言包' });
    try {
      const data = JSON.parse(fs.readFileSync(path.join(i18nDir(), `${code}.json`), 'utf8'));
      return ok({ ok: true, lang: code, dict: data.dict || {}, meta: data.meta || {} });
    } catch {
      try {
        const data = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'locales', `${code}.json`), 'utf8'));
        return ok({ ok: true, lang: code, dict: data.dict || {}, meta: data.meta || {}, builtin: true });
      } catch { return ok({ ok: false, error: '尚未下载该语言包' }); }
    }
  });
}

module.exports = { registerV610Ipc, I18N_LANGS };
