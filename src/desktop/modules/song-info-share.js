/**
 * 歌曲信息与分享弹窗子系统（从桌面主入口拆出的独立 ESM 模块）
 * 状态由调用方持有，外部依赖通过 deps 延迟 getter/setter 注入，避免闭包快照过期与初始化顺序耦合。
 */
export function createSongInfoShareModule(deps) {
  'use strict';

function siFmtSampleRate(v) {
    const n = Number(v) || 0;
    if (!n) return '';
    if (n >= 1000000) {
      const lab = n === 2822400 ? 'DSD64' : n === 5644800 ? 'DSD128' : n === 11289600 ? 'DSD256' : n === 22579200 ? 'DSD512' : '';
      const mhz = String(Math.round((n / 1000000) * 100) / 100);
      return `${lab ? `${lab} · ` : ''}${mhz} MHz`;
    }
    const khz = n / 1000;
    return `${Number.isInteger(khz) ? khz : khz.toFixed(1)} kHz`;
  }

function siFmtPublish(v) {
    if (v == null || v === '') return '';
    const s = String(v).trim();
    if (/^(19|20)\d{6}$/.test(s)) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
    if (/^\d{13}$/.test(s) || /^\d{10}$/.test(s)) {
      const n = Number(s);
      const d = new Date(s.length === 10 ? n * 1000 : n);
      if (!isNaN(d.getTime()) && d.getFullYear() > 1900 && d.getFullYear() < 2200) {
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      }
      return '';
    }
    if (/^(19|20)\d{2}[-/.]\d{1,2}([-/.]\d{1,2})?/.test(s)) return s.replace(/[/.]/g, '-').slice(0, 10);
    if (/^(19|20)\d{2}$/.test(s)) return s;
    return '';
  }

function siFmtCount(n) {
    const v = Number(n) || 0;
    if (!v) return '';
    if (v >= 100000000) return `${Math.round((v / 100000000) * 10) / 10} 亿`;
    if (v >= 10000) return `${Math.round((v / 10000) * 10) / 10} 万`;
    return v.toLocaleString('zh-CN');
  }

function siChannelsLabel(n) {
    return ({ 1: ' · 单声道', 2: ' · 立体声', 4: ' · 4.0 声道', 6: ' · 5.1 声道', 8: ' · 7.1 声道' })[Number(n)] || '';
  }

function siChannelsSpec(n) {
    return ({ 1: '单声道', 2: '立体声', 4: '4.0 声道', 6: '5.1 声道', 8: '7.1 声道' })[Number(n)] || `${Number(n)} 声道`;
  }

function siSourceLabel(src, meta) {
    const k = String(src || '').toLowerCase();
    if (k === 'embedded') return '内嵌元数据';
    if (k === 'sidecar') return '同目录外挂文件';
    if (k === 'match') {
      const pf = meta && meta.platform ? (deps.U.platformName(meta.platform) || meta.platform) : '';
      return pf ? `平台自动匹配（${pf}）` : '平台自动匹配';
    }
    if (k === 'cache') return '本地缓存';
    return String(src || '');
  }

function songInfoData(song) {
    const s = song || {};
    const p = s.platform || '';
    const info = deps.U.PLATFORMS[p] || null;
    const isLocal = !!s.local || p === 'local';
    const isCur = !!(deps.state.current && deps.state.current.uid === s.uid);
    const album = s.album && s.album !== '哔哩哔哩视频' ? String(s.album).trim() : '';
    const rows = [];
    const push = (group, k, v, opts = {}) => {
      if (v === undefined || v === null) return;
      const text = String(v);
      if (!text.trim()) return;
      rows.push({ group, k, v: text, accent: !!opts.accent, mono: !!opts.mono, searchAlbum: opts.searchAlbum || '' });
    };
    const platformName = isLocal ? '本地音乐' : (info ? info.name : (p || '未知'));
    const dur = isCur && deps.state.duration > 0 ? deps.state.duration : Number(s.duration) || 0;
    const extText = String(s.ext || '').toUpperCase();
    const bitrateText = Number(s.bitrate) > 0 ? `${Math.round(Number(s.bitrate))} kbps` : '';
    const srText = siFmtSampleRate(s.sampleRate);
    const bitDepthText = Number(s.bitDepth) > 0 ? `${Number(s.bitDepth)} bit` : '';
    const chanText = Number(s.channels) > 0 ? `${Number(s.channels)} 声道${siChannelsLabel(s.channels)}` : '';
    const lossTags = [];
    if (s.dsd) lossTags.push('DSD');
    if (s.lossless || s.dsd) lossTags.push('无损');
    const localFormat = [extText, lossTags.join(' / '), bitrateText].filter(Boolean).join(' · ');
    let qv = '';
    if (isCur && deps.state.currentStream) {
      const st = deps.state.currentStream;
      qv = st.qualityDetail || st.quality || '';
      if (st.trial) qv += qv ? ' · 试听片段' : '试听片段';
    }
    if (!qv && isLocal) qv = '本地文件';
    if (isLocal && (!qv || qv === '已下载到本地' || qv === '本地文件')) qv = localFormat || '本地文件';
    if (!qv) qv = '播放时自动匹配最高可用音质';
    const playCount = Number(s.playCount || (s.extra && s.extra.playCount) || 0);

    // —— 基本信息
    push('基本信息', '专辑', album || '暂无专辑信息', { accent: !!album, searchAlbum: album || '' });
    push('基本信息', '歌手', s.artist || '未知歌手');
    if (s.albumArtist && s.albumArtist !== s.artist) push('基本信息', '专辑艺人', s.albumArtist);
    push('基本信息', '来源平台', platformName);
    if (dur > 0) push('基本信息', '时长', deps.U.fmtTime(dur));
    const pub = siFmtPublish(s.publishTime != null && s.publishTime !== '' ? s.publishTime : (s.extra && (s.extra.publishTime != null && s.extra.publishTime !== '' ? s.extra.publishTime : s.extra.pubTime)));
    if (pub) push('基本信息', '发行时间', pub);
    if (s.genre) push('基本信息', '曲风', s.genre);
    const trackBits = [];
    if (Number(s.trackNo) > 0) trackBits.push(`第 ${Number(s.trackNo)}${Number(s.trackOf) > 0 ? ` / ${Number(s.trackOf)}` : ''} 首`);
    if (Number(s.discNo) > 0) trackBits.push(`Disc ${Number(s.discNo)}${Number(s.discOf) > 0 ? ` / ${Number(s.discOf)}` : ''}`);
    if (trackBits.length) push('基本信息', '曲目', trackBits.join(' · '));
    if (!isLocal && s.extra && s.extra.reason) push('基本信息', '推荐理由', String(s.extra.reason));

    // —— 音频规格
    push('音频规格', '音质', qv, { accent: true });
    if (isLocal) {
      if (bitrateText) push('音频规格', '码率', bitrateText);
      if (srText) push('音频规格', '采样率', srText);
      if (bitDepthText) push('音频规格', '位深', bitDepthText);
      if (chanText) push('音频规格', '声道', chanText);
      const fmtBits = [];
      const lowExt = String(s.ext || '').toLowerCase();
      if (extText) fmtBits.push(extText);
      if (s.container && String(s.container).toUpperCase() !== extText && String(s.container).toLowerCase() !== lowExt) fmtBits.push(String(s.container));
      if (s.codec && String(s.codec).toUpperCase() !== extText && String(s.codec).toLowerCase() !== lowExt) fmtBits.push(String(s.codec));
      if (fmtBits.length) push('音频规格', '音频格式', fmtBits.join(' · '));
      const typeBits = [];
      if (s.lossless || s.dsd) typeBits.push('无损音频');
      if (s.dsd) typeBits.push('DSD 母带');
      else if (s.master) typeBits.push('母带规格');
      if (typeBits.length) push('音频规格', '音源类型', typeBits.join(' · '));
      if (Number(s.size) > 0) push('音频规格', '文件大小', deps.U.fmtBytes(s.size));
    } else if (bitrateText) {
      push('音频规格', '码率', bitrateText);
    }

    // —— 创作与发行
    if (s.lyricist) push('创作与发行', '作词', s.lyricist);
    if (s.composer) push('创作与发行', '作曲', s.composer);
    if (s.publisher) push('创作与发行', '唱片公司', s.publisher);

    if (isLocal) {
      // —— 文件与记录（本地曲库）
      if (s.filePath) push('文件与记录', '文件位置', String(s.filePath), { mono: true });
      if (s.fileName) push('文件与记录', '文件名', String(s.fileName));
      if (s.coverSource) push('文件与记录', '封面来源', siSourceLabel(s.coverSource, s.matchMeta));
      if (s.hasLyric || s.lyricSource) push('文件与记录', '歌词来源', s.hasLyric ? siSourceLabel(s.lyricSource || 'cache', s.matchMeta) : '暂无歌词');
      const mm = s.matchMeta;
      if (mm && (mm.title || mm.id)) {
        const pf = mm.platform ? (deps.U.platformName(mm.platform) || mm.platform) : '';
        const matched = [mm.title, mm.artist].filter(Boolean).join(' — ');
        const sc = Number(mm.score) > 0 ? ` · 匹配度 ${Math.round(Number(mm.score) * 100)}%` : '';
        push('文件与记录', '匹配歌曲', `${[pf, matched].filter(Boolean).join(' · ')}${sc}`);
        if (mm.album) push('文件与记录', '匹配专辑', mm.album);
        if (mm.at) push('文件与记录', '匹配时间', deps.statsFmtDateTime(mm.at));
      }
      if (s.addedAt) push('文件与记录', '收录时间', deps.statsFmtDateTime(s.addedAt));
      if (s.updatedAt) push('文件与记录', '信息更新', deps.statsFmtDateTime(s.updatedAt));
      if (s.id) push('文件与记录', '曲库标识', String(s.id), { mono: true });
    } else {
      // —— 平台信息
      if (s.id) push('平台信息', '歌曲编号', String(s.id), { mono: true });
      if (playCount > 0) push('平台信息', '播放热度', siFmtCount(playCount));
      if (s.vip) push('平台信息', '会员标记', 'VIP 专属');
    }

    const specs = [];
    if (isLocal) {
      if (extText) specs.push({ t: extText, hot: true });
      if (s.dsd) specs.push({ t: 'DSD 无损' });
      else if (s.lossless) specs.push({ t: '无损' });
      if (bitrateText) specs.push({ t: bitrateText });
      if (srText) specs.push({ t: srText });
      if (bitDepthText) specs.push({ t: bitDepthText });
      if (chanText) specs.push({ t: siChannelsSpec(s.channels) });
      if (Number(s.size) > 0) specs.push({ t: deps.U.fmtBytes(s.size) });
    } else {
      if (qv && qv !== '播放时自动匹配最高可用音质') specs.push({ t: qv, hot: true });
      if (dur > 0) specs.push({ t: deps.U.fmtTime(dur) });
      if (playCount > 0) specs.push({ t: `${siFmtCount(playCount)} 热度` });
    }

    const tags = [];
    if (isCur) tags.push({ t: deps.state.isPlaying ? '正在播放' : '已暂停', hot: true });
    if (isLocal) tags.push({ t: '本地曲库' });
    else if (deps.state.libraryMap && deps.state.libraryMap[s.uid]) tags.push({ t: '已下载' });
    if (deps.isFav(s.uid)) tags.push({ t: '已收藏' });
    if (s.dsd) tags.push({ t: 'DSD' });
    else if (s.lossless) tags.push({ t: '无损' });
    if (s.master && !s.dsd) tags.push({ t: '母带' });
    if (s.vip && !isLocal) tags.push({ t: 'VIP' });
    if (s.extra && s.extra.radio) tags.push({ t: '心动电波推荐' });
    if (s.extra && s.extra.fresh) tags.push({ t: '新歌推荐' });
    return { s, p, info, album, rows, tags, specs, isLocal, isCur };
  }

function fillSongInfo(song) {
    deps.songInfoSong = song || null;
    const d = songInfoData(song);
    const s = d.s || {};
    const cover = deps.$('#siCover');
    if (cover) {
      const src = deps.U.coverSrc(s);
      if (src) { cover.src = src; cover.style.visibility = ''; } else { cover.removeAttribute('src'); cover.style.visibility = 'hidden'; }
    }
    const badge = deps.$('#siBadge');
    if (badge) {
      if (d.p && d.info && !d.isLocal) {
        badge.hidden = false;
        badge.style.setProperty('--pc', d.info.color || '#fa2d48');
        badge.innerHTML = `${deps.icon(d.p)}<span>${deps.U.esc(d.info.name)}</span>`;
      } else {
        badge.hidden = true;
        badge.innerHTML = '';
      }
    }
    const k = deps.$('#siKicker');
    if (k) k.innerHTML = `${deps.icon('info')}<span>${d.isLocal ? '本地歌曲信息' : '歌曲信息'}</span>`;
    const t = deps.$('#siTitle');
    if (t) t.textContent = s.title || '未知歌曲';
    const a = deps.$('#siArtist');
    if (a) a.textContent = s.artist || '未知歌手';
    const tags = deps.$('#siTags');
    if (tags) tags.innerHTML = d.tags.map((x) => `<span class="si-tag${x.hot ? ' is-hot' : ''}">${deps.U.esc(x.t)}</span>`).join('');
    const specBox = deps.$('#siSpecs');
    if (specBox) {
      if (d.specs && d.specs.length) {
        specBox.hidden = false;
        specBox.innerHTML = d.specs.map((x) => `<span class="si-spec${x.hot ? ' is-hot' : ''}">${deps.U.esc(x.t)}</span>`).join('');
      } else {
        specBox.hidden = true;
        specBox.innerHTML = '';
      }
    }
    const box = deps.$('#siRows');
    if (box) {
      let lastGroup = '';
      box.innerHTML = d.rows.map((r) => {
        let head = '';
        const group = r.group || '歌曲信息';
        if (group !== lastGroup) {
          head = `<div class="si-group-title">${deps.U.esc(group)}</div>`;
          lastGroup = group;
        }
        const valHtml = r.searchAlbum
          ? `<button class="si-search-link" type="button" data-si-album="${deps.U.esc(r.searchAlbum)}" title="搜索这张专辑"><span>${deps.U.esc(r.v)}</span>${deps.icon('search')}</button>`
          : deps.U.esc(r.v);
        return `${head}<div class="si-row${r.accent ? ' is-accent' : ''}${r.mono ? ' is-mono' : ''}"><span class="si-k">${deps.U.esc(r.k)}</span><span class="si-v" title="${deps.U.esc(r.v)}">${valHtml}</span></div>`;
      }).join('');
    }
  }

function openSongInfo(song) {
    if (!song) return;
    deps.closeNpMoreMenu();
    const layer = deps.$('#songInfoLayer');
    if (!layer) return;
    fillSongInfo(song);
    layer.classList.add('open');
    layer.setAttribute('aria-hidden', 'false');
    const npBtn = deps.$('#npInfo');
    if (npBtn) npBtn.setAttribute('aria-pressed', 'true');
    const closeBtn = deps.$('#siClose');
    if (closeBtn) setTimeout(() => { try { closeBtn.focus({ preventScroll: true }); } catch { /* ignore */ } }, 60);
  }

function closeSongInfo() {
    const layer = deps.$('#songInfoLayer');
    if (!layer || !layer.classList.contains('open')) return;
    layer.classList.remove('open');
    layer.setAttribute('aria-hidden', 'true');
    deps.songInfoSong = null;
    const npBtn = deps.$('#npInfo');
    if (npBtn) npBtn.setAttribute('aria-pressed', 'false');
  }

function copySongInfo() {
    const s = deps.songInfoSong || deps.state.current;
    if (!s) return;
    const d = songInfoData(s);
    const lines = [`${s.title || '未知歌曲'} - ${s.artist || '未知歌手'}`];
    const skipCopy = new Set(['歌曲编号', '文件位置', '曲库标识', '收录时间', '信息更新']);
    for (const r of d.rows) if (!skipCopy.has(r.k)) lines.push(`${r.k}：${r.v}`);
    const text = lines.join('\n');
    const done = () => deps.toast('歌曲信息已复制', 'ok', null, 1800);
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done).catch(() => {
          const ta = document.createElement('textarea');
          ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
          document.body.appendChild(ta); ta.select();
          try { document.execCommand('copy'); done(); } catch { /* ignore */ }
          ta.remove();
        });
      }
    } catch { /* ignore */ }
  }

function shareLinkFor(song) {
    const s = song || {};
    const usable = (u) => /^https?:\/\//i.test(String(u || '').trim()) ? String(u).trim() : '';
    const direct = usable(s.url);
    if (direct) return direct;
    const extra = s.extra || {};
    const mm = s.matchMeta || {};
    const p = String(s.platform || '').toLowerCase();
    const id = s.id != null ? String(s.id).trim() : '';
    if (p === 'netease' && id) return `https://music.163.com/#/song?id=${encodeURIComponent(id)}`;
    if (p === 'qq' && (extra.songmid || s.songmid || id)) return `https://y.qq.com/n/ryqq/songDetail/${encodeURIComponent(extra.songmid || s.songmid || id)}`;
    if (p === 'kugou' && (s.hash || extra.hash || id)) return `https://www.kugou.com/song/#hash=${encodeURIComponent(s.hash || extra.hash || id)}`;
    const localMatch = mm.platform ? String(mm.platform).toLowerCase() : '';
    if (mm && mm.id && localMatch === 'netease') return `https://music.163.com/#/song?id=${encodeURIComponent(String(mm.id))}`;
    if (mm && mm.id && localMatch === 'qq') return `https://y.qq.com/n/ryqq/songDetail/${encodeURIComponent(String(mm.songmid || mm.id))}`;
    if (mm && mm.id && localMatch === 'kugou') return `https://www.kugou.com/song/#hash=${encodeURIComponent(String(mm.hash || mm.id))}`;
    return '';
  }

function shareTextFor(song) {
    const s = song || {};
    const title = String(s.title || '未知歌曲').trim() || '未知歌曲';
    const artist = String(s.artist || '未知歌手').trim() || '未知歌手';
    const link = shareLinkFor(s);
    return `我在听《${title}》—— ${artist}${link ? '\n' + link : ''}\n来自 Fairy Music`;
  }

function copyShareText(text, okText) {
    const done = () => deps.toast(okText || '已复制', 'ok', null, 1800);
    const fallback = () => {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        if (ok) done(); else deps.toast('复制失败，请手动选择文案复制', 'warn', null, 2400);
      } catch { deps.toast('复制失败，请手动选择文案复制', 'warn', null, 2400); }
    };
    try {
      if (deps.api && typeof deps.api.copyText === 'function') {
        deps.api.copyText(text).then(done).catch(fallback);
        return;
      }
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done).catch(fallback);
      else fallback();
    } catch { fallback(); }
  }

function fillShare(song) {
    deps.shareSong = song || null;
    const s = deps.shareSong || {};
    const cover = deps.$('#shCover');
    if (cover) {
      const src = deps.U.coverSrc(s);
      if (src) { cover.src = src; cover.style.visibility = ''; } else { cover.removeAttribute('src'); cover.style.visibility = 'hidden'; }
    }
    const t = deps.$('#shTitle');
    if (t) t.textContent = s.title || '未知歌曲';
    const a = deps.$('#shArtist');
    if (a) a.textContent = s.artist || '未知歌手';
    const k = deps.$('#shKicker');
    if (k) k.innerHTML = `${deps.icon('share')}<span>分享歌曲</span>`;
    const preview = deps.$('#shPreview');
    if (preview) preview.textContent = shareTextFor(s);
    const link = shareLinkFor(s);
    const cl = deps.$('#shCopyLink');
    if (cl) cl.hidden = !link;
    const op = deps.$('#shOpen');
    if (op) op.hidden = !link;
  }

function openShare(song) {
    deps.closeNpMoreMenu();
    const s = song || deps.state.current;
    if (!s) { deps.toast('当前没有正在播放的歌曲', 'info', null, 2200); return; }
    const layer = deps.$('#shareLayer');
    if (!layer) return;
    fillShare(s);
    layer.classList.add('open');
    layer.setAttribute('aria-hidden', 'false');
    const dialog = deps.$('#shDialog');
    if (dialog) setTimeout(() => { try { dialog.focus({ preventScroll: true }); } catch { /* ignore */ } }, 60);
  }

function closeShare() {
    const layer = deps.$('#shareLayer');
    if (!layer || !layer.classList.contains('open')) return;
    layer.classList.remove('open');
    layer.setAttribute('aria-hidden', 'true');
    deps.shareSong = null;
    if (deps.state.npOpen) deps.wakeNpChrome();
  }

  return {
    closeShare,
    closeSongInfo,
    copyShareText,
    copySongInfo,
    fillShare,
    fillSongInfo,
    openShare,
    openSongInfo,
    shareLinkFor,
    shareTextFor,
  };
}
