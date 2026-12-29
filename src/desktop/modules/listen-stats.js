/**
 * 听歌统计视图子系统（从桌面主入口拆出的独立 ESM 模块）
 * 状态由调用方持有，外部依赖通过 deps 延迟 getter/setter 注入，避免闭包快照过期与初始化顺序耦合。
 */
export function createListenStatsModule(deps) {
  'use strict';

function statsPad2(n) { return String(n).padStart(2, '0'); }

function statsDayKeyOf(d) { return `${d.getFullYear()}-${statsPad2(d.getMonth() + 1)}-${statsPad2(d.getDate())}`; }

function statsDateFromKey(k) {
    const p = String(k || '').split('-').map(Number);
    return new Date(p[0] || 1970, (p[1] || 1) - 1, p[2] || 1, 12, 0, 0, 0);
  }

function statsFmtDate(ts) {
    const n = Number(ts) || 0;
    if (!n) return '';
    const d = new Date(n);
    return `${d.getFullYear()}-${statsPad2(d.getMonth() + 1)}-${statsPad2(d.getDate())}`;
  }

function statsFmtDateTime(ts) {
    const n = Number(ts) || 0;
    if (!n) return '';
    const d = new Date(n);
    return `${d.getMonth() + 1}月${d.getDate()}日 ${statsPad2(d.getHours())}:${statsPad2(d.getMinutes())}`;
  }

function fmtListenDuration(ms) {
    const sec = Math.max(0, Math.round((Number(ms) || 0) / 1000));
    if (sec < 60) return sec ? `${sec} 秒` : '0 分钟';
    const min = Math.floor(sec / 60);
    if (min < 60) return `${min} 分钟`;
    const h = Math.floor(min / 60);
    const m = min % 60;
    if (h < 100) return m ? `${h} 小时 ${m} 分钟` : `${h} 小时`;
    return `${h.toLocaleString('zh-CN')} 小时`;
  }

function fmtListenShort(ms) {
    const min = Math.round((Number(ms) || 0) / 60000);
    if (min < 1) return '<1 分钟';
    if (min < 60) return `${min} 分钟`;
    const h = min / 60;
    return h >= 10 ? `${Math.round(h)} 小时` : `${Math.round(h * 10) / 10} 小时`;
  }

function statsPlatformLabel(p) {
    const k = String(p || '').toLowerCase();
    if (k === 'local') return '本地音乐';
    if (deps.U.PLATFORMS && deps.U.PLATFORMS[k] && deps.U.PLATFORMS[k].name) return deps.U.PLATFORMS[k].name;
    return k ? k.charAt(0).toUpperCase() + k.slice(1) : '未知来源';
  }

function statsPlatformColor(p) {
    const k = String(p || '').toLowerCase();
    if (k === 'local') return 'var(--accent)';
    try {
      const c = deps.U.platformColor ? deps.U.platformColor(k) : '';
      return c || 'var(--accent)';
    } catch { return 'var(--accent)'; }
  }

function statsLiveSong(uid) {
    const id = String(uid || '');
    if (!id) return null;
    try {
      if (deps.state.local && deps.state.local.byUid && deps.state.local.byUid.has(id)) return deps.state.local.byUid.get(id);
    } catch { /* ignore */ }
    if (deps.state.songIndex && deps.state.songIndex.has(id)) return deps.state.songIndex.get(id);
    const fav = (deps.state.favorites || []).find((s) => s && s.uid === id);
    if (fav) return fav;
    const he = (deps.state.history || []).find((e) => e && e.uid === id && e.song);
    return he ? he.song : null;
  }

function statsPlayableSong(it) {
    const live = statsLiveSong(it && it.uid);
    if (live) {
      return {
        ...live,
        title: (it && it.title) || live.title || '未知歌曲',
        artist: (it && it.artist) || live.artist || '',
        album: (it && it.album) || live.album || '',
        cover: live.cover || (it && it.cover) || '',
        duration: Number(live.duration) || Number(it && it.duration) || 0,
      };
    }
    const uid = String((it && it.uid) || '');
    const i = uid.indexOf(':');
    const platform = (it && it.platform) || (i > 0 ? uid.slice(0, i) : '');
    return {
      uid,
      id: i > 0 ? uid.slice(i + 1) : '',
      platform,
      title: (it && it.title) || '未知歌曲',
      artist: (it && it.artist) || '',
      album: (it && it.album) || '',
      cover: (it && it.cover) || '',
      duration: Number(it && it.duration) || 0,
    };
  }

function statsStreak(daily) {
    if (!daily) return 0;
    const has = (d) => {
      const v = daily[statsDayKeyOf(d)];
      return !!(v && ((Number(v.ms) || 0) > 0 || (Number(v.plays) || 0) > 0));
    };
    const cur = new Date();
    cur.setHours(12, 0, 0, 0);
    if (!has(cur)) cur.setDate(cur.getDate() - 1);
    let n = 0;
    while (n < 3660 && has(cur)) { n++; cur.setDate(cur.getDate() - 1); }
    return n;
  }

function statsTrendSeries(daily, range) {
    const map = daily && typeof daily === 'object' ? daily : {};
    const today = new Date();
    today.setHours(12, 0, 0, 0);
    if (range === 'all') {
      const keys = Object.keys(map).filter((k) => /^\d{4}-\d{2}-\d{2}$/.test(k) && map[k]).sort();
      if (!keys.length) return { series: [], mode: 'day', empty: true };
      const first = statsDateFromKey(keys[0]);
      const last = statsDateFromKey(keys[keys.length - 1]);
      const spanDays = Math.max(1, Math.round((last - first) / 86400000) + 1);
      if (spanDays <= 45) {
        const series = [];
        for (let i = 0; i < spanDays; i++) {
          const d = new Date(first);
          d.setDate(first.getDate() + i);
          const key = statsDayKeyOf(d);
          const v = map[key] || {};
          const wd = '日一二三四五六'[d.getDay()];
          series.push({
            label: `${d.getMonth() + 1}/${d.getDate()}`,
            full: `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 周${wd}`,
            ms: Number(v.ms) || 0,
            plays: Number(v.plays) || 0,
          });
        }
        return { series, mode: 'day', empty: false };
      }
      // 跨度较长时按月份聚合
      const mm = new Map();
      for (const k of keys) {
        const mk = k.slice(0, 7);
        const v = map[k] || {};
        const cur = mm.get(mk) || { ms: 0, plays: 0 };
        cur.ms += Number(v.ms) || 0;
        cur.plays += Number(v.plays) || 0;
        mm.set(mk, cur);
      }
      const mkeys = Array.from(mm.keys()).sort().slice(-24);
      return {
        series: mkeys.map((mk) => {
          const [y, m] = mk.split('-');
          const v = mm.get(mk) || {};
          return { label: `${Number(m)}月`, full: `${y}年${Number(m)}月`, ms: v.ms, plays: v.plays };
        }),
        mode: 'month',
        empty: false,
      };
    }
    const n = range === '7d' ? 7 : 30;
    const series = [];
    for (let i = n - 1; i >= 0; i--) {
      const d = new Date(today);
      d.setDate(today.getDate() - i);
      const key = statsDayKeyOf(d);
      const v = map[key] || {};
      const wd = '日一二三四五六'[d.getDay()];
      series.push({
        label: n === 7 ? `周${wd}` : `${d.getMonth() + 1}/${d.getDate()}`,
        full: `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 周${wd}`,
        ms: Number(v.ms) || 0,
        plays: Number(v.plays) || 0,
      });
    }
    return { series, mode: 'day', empty: false };
  }

function statsBarsHTML(series) {
    const max = Math.max(1, ...series.map((d) => Number(d.ms) || 0));
    let peak = -1;
    for (let i = 0; i < series.length; i++) if ((Number(series[i].ms) || 0) === max) { peak = i; break; }
    const n = series.length;
    const labelEvery = n <= 8 ? 1 : n <= 16 ? 2 : Math.max(1, Math.ceil(n / 8));
    const showVals = n <= 8;
    return `<div class="st-bars${n > 14 ? ' is-dense' : ''}" style="--cols:${n}">${series.map((d, i) => {
      const ms = Number(d.ms) || 0;
      const plays = Number(d.plays) || 0;
      const pct = ms > 0 ? Math.max(4, Math.round((ms / max) * 100)) : 0;
      const showLab = n <= 12 || i === 0 || i === n - 1 || i % labelEvery === 0;
      const tip = `${d.full} · ${ms ? fmtListenDuration(ms) : '0 分钟'}${plays ? ` · ${plays} 次播放` : ''}`;
      return `<div class="st-bar-col${ms > 0 ? ' has-val' : ''}${i === peak && ms > 0 ? ' is-peak' : ''}" title="${deps.U.esc(tip)}">
        <div class="st-bar-track"><div class="st-bar-fill" style="height:${pct}%">${showVals && ms > 0 ? `<span class="st-bar-val">${deps.U.esc(fmtListenShort(ms))}</span>` : ''}</div></div>
        <div class="st-bar-lab">${showLab ? deps.U.esc(d.label) : ''}</div>
      </div>`;
    }).join('')}</div>`;
  }

function renderStatsRangeButtons() {
    const seg = deps.$('#statsRange');
    if (!seg) return;
    const cur = ['7d', '30d', 'all'].includes(deps.state.statsRange) ? deps.state.statsRange : '30d';
    seg.querySelectorAll('button[data-range]').forEach((b) => {
      const on = b.dataset.range === cur;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }

function renderStats() {
    const box = deps.$('#statsBody');
    if (!box) return;
    renderStatsRangeButtons();
    const st = deps.state.stats && typeof deps.state.stats === 'object' ? deps.state.stats : {};
    const daily = st.daily && typeof st.daily === 'object' ? st.daily : {};
    const songsMap = st.songs && typeof st.songs === 'object' ? st.songs : {};
    const songList = Object.values(songsMap).filter((x) => x && x.uid);
    const totalMs = Math.max(0, Number(st.totalMs) || 0);
    const totalPlays = Math.max(0, Number(st.totalPlays) || 0);
    const completedPlays = Math.max(0, Number(st.completedPlays) || 0);
    const dayKeys = Object.keys(daily).filter((k) => /^\d{4}-\d{2}-\d{2}$/.test(k) && daily[k] && ((Number(daily[k].ms) || 0) > 0 || (Number(daily[k].plays) || 0) > 0));
    const activeDays = dayKeys.length;
    const sub = deps.$('#statsSub');
    const resetBtn = deps.$('#statsReset');
    if (resetBtn) resetBtn.disabled = !totalMs && !totalPlays && !songList.length;
    if (!totalMs && !totalPlays && !songList.length) {
      if (sub) sub.textContent = '每一次播放都算数，这里记录你的音乐足迹。';
      box.innerHTML = deps.emptyState('还没有听歌统计', '开始播放歌曲后，软件会自动累计你的聆听时长、常听歌曲、收听时段与平台偏好。', 'chart', '去搜索歌曲');
      return;
    }
    if (sub) {
      const lastTxt = st.lastAt ? ` · 最近记录 ${statsFmtDateTime(st.lastAt)}` : '';
      sub.textContent = `累计 ${totalPlays} 次播放 · ${activeDays || 1} 个听歌日${lastTxt}`;
    }
    // 1. 概览卡片
    const streak = statsStreak(daily);
    const dailyVals = Object.values(daily).map((d) => (d && Number(d.ms)) || 0);
    const bestDayMs = dailyVals.length ? Math.max(...dailyVals) : 0;
    const avgMs = activeDays > 0 ? Math.round(totalMs / activeDays) : totalMs;
    const doneRate = totalPlays > 0 ? Math.round((completedPlays / totalPlays) * 100) : 0;
    const hero = `<div class="st-hero">
      <div class="st-stat is-primary">
        <span class="st-stat-ic">${deps.icon('clock')}</span>
        <div class="st-stat-k">累计聆听时长</div>
        <div class="st-stat-v">${deps.U.esc(fmtListenDuration(totalMs))}</div>
        <div class="st-stat-s">${st.firstAt ? `自 ${statsFmtDate(st.firstAt)} 开始记录` : '播放歌曲后自动累计'}</div>
      </div>
      <div class="st-stat">
        <span class="st-stat-ic">${deps.icon('play')}</span>
        <div class="st-stat-k">累计播放次数</div>
        <div class="st-stat-v">${totalPlays}<small> 次</small></div>
        <div class="st-stat-s">完整听完 ${completedPlays} 次${totalPlays ? ` · 完播率 ${doneRate}%` : ''}</div>
      </div>
      <div class="st-stat">
        <span class="st-stat-ic">${deps.icon('star')}</span>
        <div class="st-stat-k">听歌天数</div>
        <div class="st-stat-v">${activeDays}<small> 天</small></div>
        <div class="st-stat-s">${streak >= 2 ? `已连续听歌 ${streak} 天` : (activeDays ? '保持每天来听一首吧' : '今天开始记录')}</div>
      </div>
      <div class="st-stat">
        <span class="st-stat-ic">${deps.icon('chart')}</span>
        <div class="st-stat-k">日均聆听时长</div>
        <div class="st-stat-v">${deps.U.esc(fmtListenDuration(avgMs))}</div>
        <div class="st-stat-s">${bestDayMs ? `单日最高 ${deps.U.esc(fmtListenShort(bestDayMs))}` : '按有记录的天数计算'} · ${songList.length} 首歌</div>
      </div>
    </div>`;
    // 2. 聆听趋势（分段控制图表窗口）
    const range = ['7d', '30d', 'all'].includes(deps.state.statsRange) ? deps.state.statsRange : '30d';
    const trend = statsTrendSeries(daily, range);
    const rangeLabel = range === '7d' ? '近 7 天' : range === '30d' ? '近 30 天' : '全部记录';
    const chartMs = trend.series.reduce((a, d) => a + (Number(d.ms) || 0), 0);
    const chartPlays = trend.series.reduce((a, d) => a + (Number(d.plays) || 0), 0);
    const trendDesc = range === 'all'
      ? (trend.mode === 'month' ? '按月份汇总的聆听时长（全部记录）' : '全部有记录日期的每日聆听时长')
      : `${rangeLabel}每天的聆听时长`;
    let trendInner;
    if (!trend.series.length) {
      trendInner = `<div class="st-chart-empty">${deps.icon('wave')}<span>这个时间段还没有听歌记录，换个范围或开始播放吧</span></div>`;
    } else {
      const peakItem = trend.series.reduce((a, b) => ((Number(b.ms) || 0) > (Number(a.ms) || 0) ? b : a), trend.series[0]);
      trendInner = `${statsBarsHTML(trend.series)}<div class="st-chart-foot"><span>${rangeLabel}合计 <b>${deps.U.esc(fmtListenDuration(chartMs))}</b> · ${chartPlays} 次播放</span>${peakItem && Number(peakItem.ms) > 0 ? `<span>峰值：${deps.U.esc(peakItem.full)}（${deps.U.esc(fmtListenShort(peakItem.ms))}）</span>` : ''}</div>`;
    }
    const trendCard = `<section class="st-card st-trend">
      <div class="st-card-head">
        <div><h2>聆听趋势</h2><p>${deps.U.esc(trendDesc)}</p></div>
        <div class="st-chart-total"><span>${deps.U.esc(rangeLabel)}</span><b>${deps.U.esc(fmtListenDuration(range === 'all' ? chartMs : chartMs))}</b></div>
      </div>
      ${trendInner}
    </section>`;

    // 3. 平台占比
    const platRaw = st.platforms && typeof st.platforms === 'object' ? st.platforms : {};
    const platItems = Object.entries(platRaw).map(([key, v]) => ({
      key,
      name: statsPlatformLabel(key),
      color: statsPlatformColor(key),
      ms: Math.max(0, Number(v && v.ms) || 0),
      plays: Math.max(0, Number(v && v.plays) || 0),
    })).filter((x) => x.ms > 0 || x.plays > 0);
    platItems.forEach((x) => { x.weight = totalMs > 0 ? x.ms : x.plays; });
    platItems.sort((a, b) => b.weight - a.weight);
    const platSum = platItems.reduce((a, b) => a + b.weight, 0) || 1;
    const platStack = platItems.length
      ? `<div class="st-plat-stack" role="img" aria-label="各平台聆听占比">${platItems.map((x) => `<span style="width:${Math.max(1.5, (x.weight / platSum) * 100).toFixed(2)}%;background:${x.color}" title="${deps.U.esc(x.name)} · ${Math.round((x.weight / platSum) * 100)}%"></span>`).join('')}</div>`
      : '';
    const platRows = platItems.length
      ? platItems.map((x) => {
          const pct = Math.round((x.weight / platSum) * 100);
          return `<div class="st-plat-row" title="${deps.U.esc(x.name)}">
            <span class="st-dot" style="background:${x.color}"></span>
            <span class="st-plat-name">${deps.U.esc(x.name)}</span>
            <span class="st-plat-bar"><i style="width:${Math.max(2, pct)}%;background:${x.color}"></i></span>
            <span class="st-plat-meta">${pct}% · ${x.ms ? deps.U.esc(fmtListenShort(x.ms)) : x.plays + ' 次'}</span>
          </div>`;
        }).join('')
      : `<div class="st-chart-empty">${deps.icon('disc')}<span>还没有平台来源记录</span></div>`;
    const platCard = `<section class="st-card st-plat">
      <div class="st-card-head"><div><h2>平台偏好</h2><p>累计在各平台的聆听占比</p></div></div>
      ${platStack}${platRows}
    </section>`;

    // 4. 听歌时段
    const hoursMs = Array.from({ length: 24 }, (_, i) => Math.max(0, Number((st.hoursMs || [])[i]) || 0));
    const hoursPl = Array.from({ length: 24 }, (_, i) => Math.max(0, Number((st.hoursPlays || [])[i]) || 0));
    const useMs = hoursMs.some((v) => v > 0);
    const hourVals = useMs ? hoursMs : hoursPl;
    let peakHour = -1;
    let peakVal = 0;
    hourVals.forEach((v, i) => { if (v > peakVal) { peakVal = v; peakHour = i; } });
    const hmax = Math.max(1, ...hourVals);
    const hoursHTML = hourVals.map((v, i) => {
      const pct = v > 0 ? Math.max(5, Math.round((v / hmax) * 100)) : 0;
      const tip = `${statsPad2(i)}:00 – ${statsPad2((i + 1) % 24)}:00 · ${v ? (useMs ? fmtListenDuration(v) : v + ' 次播放') : '暂无记录'}`;
      return `<div class="st-hour-col${v > 0 ? ' has-val' : ''}${i === peakHour ? ' is-peak' : ''}" title="${deps.U.esc(tip)}">
        <div class="st-hour-track"><div class="st-hour-fill" style="height:${pct}%"></div></div>
        <div class="st-hour-lab">${i % 3 === 0 ? i : ''}</div>
      </div>`;
    }).join('');
    const hoursCard = `<section class="st-card st-hours-card">
      <div class="st-card-head"><div><h2>听歌时段</h2><p>一天 24 小时里的收听分布</p></div></div>
      ${peakHour >= 0 ? `<div class="st-hours-peak">${deps.icon('clock')}<span>最常在 <b>${statsPad2(peakHour)}:00 – ${statsPad2((peakHour + 1) % 24)}:00</b> 听歌</span></div>` : ''}
      <div class="st-hours">${hoursHTML}</div>
    </section>`;

    // 5. 常听歌曲
    const topSongs = songList.slice().sort((a, b) => ((Number(b.ms) || 0) - (Number(a.ms) || 0)) || ((Number(b.plays) || 0) - (Number(a.plays) || 0))).slice(0, 10);
    deps.statsTopSongsCache = topSongs;
    const topMs = topSongs.length ? Math.max(1, Number(topSongs[0].ms) || Number(topSongs[0].plays) || 1) : 1;
    const topSongsHTML = topSongs.map((it, i) => {
      const live = statsLiveSong(it.uid);
      const src = deps.U.coverSrc(live || it) || '';
      const cover = src
        ? `<img src="${deps.U.esc(src)}" alt="" data-fallback="1" loading="lazy" decoding="async" draggable="false">`
        : deps.icon('note');
      const ms = Number(it.ms) || 0;
      const plays = Number(it.plays) || 0;
      const weight = ms > 0 ? ms : plays;
      const barPct = Math.max(3, Math.round((weight / topMs) * 100));
      return `<button class="st-song" type="button" data-st-song="${i}" title="播放 ${deps.U.esc(it.title || '未知歌曲')}">
        <span class="st-rank${i < 3 ? ' is-top' : ''}">${i + 1}</span>
        <span class="st-cover">${cover}</span>
        <span class="st-song-main">
          <span class="st-song-title">${deps.U.esc(it.title || '未知歌曲')}</span>
          <span class="st-song-sub">${deps.U.esc(it.artist || '未知歌手')}${it.album ? ` · ${deps.U.esc(it.album)}` : ''}</span>
          <span class="st-song-bar"><i style="width:${barPct}%"></i></span>
        </span>
        <span class="st-song-nums"><b>${ms ? deps.U.esc(fmtListenShort(ms)) : plays + ' 次'}</b><small>${plays} 次播放</small></span>
      </button>`;
    }).join('');
    const songsCard = `<section class="st-card st-top-songs">
      <div class="st-card-head">
        <div><h2>常听歌曲</h2><p>按累计聆听时长排序 · 点击任意一首立即播放</p></div>
        ${topSongs.length ? `<button class="btn btn-sm" id="statsPlayTop" type="button" data-icon="play">播放常听</button>` : ''}
      </div>
      <div class="st-song-list">${topSongsHTML || `<div class="st-chart-empty">${deps.icon('note')}<span>还没有单曲记录</span></div>`}</div>
    </section>`;

    // 6. 常听歌手
    const artistMap = new Map();
    for (const it of songList) {
      const name = String(it.artist || '').trim() || '未知歌手';
      const cur = artistMap.get(name) || { name, ms: 0, plays: 0, songs: 0 };
      cur.ms += Number(it.ms) || 0;
      cur.plays += Number(it.plays) || 0;
      cur.songs++;
      artistMap.set(name, cur);
    }
    const topArtists = Array.from(artistMap.values()).sort((a, b) => (b.ms - a.ms) || (b.plays - a.plays)).slice(0, 6);
    const artistMax = topArtists.length ? Math.max(1, topArtists[0].ms || topArtists[0].plays) : 1;
    const artistsHTML = topArtists.map((a, i) => {
      const pct = Math.max(4, Math.round(((a.ms || a.plays) / artistMax) * 100));
      const initial = String(a.name || '?').trim().slice(0, 1).toUpperCase() || '?';
      return `<div class="st-artist" title="${deps.U.esc(a.name)}">
        <span class="st-rank${i < 3 ? ' is-top' : ''}">${i + 1}</span>
        <span class="st-ava">${deps.U.esc(initial)}</span>
        <span class="st-artist-main">
          <span class="st-artist-top"><b>${deps.U.esc(a.name)}</b><small>${a.ms ? deps.U.esc(fmtListenShort(a.ms)) : a.plays + ' 次'}</small></span>
          <span class="st-artist-bar"><i style="width:${pct}%"></i></span>
          <span class="st-artist-sub">${a.plays} 次播放 · ${a.songs} 首歌</span>
        </span>
      </div>`;
    }).join('');
    const artistsCard = `<section class="st-card st-artists">
      <div class="st-card-head"><div><h2>常听歌手</h2><p>陪伴你最久的音乐人</p></div></div>
      <div class="st-artist-list">${artistsHTML || `<div class="st-chart-empty">${deps.icon('user')}<span>还没有歌手记录</span></div>`}</div>
    </section>`;

    box.innerHTML = `${hero}${trendCard}<div class="st-grid">${platCard}${hoursCard}</div><div class="st-grid st-grid-2">${songsCard}${artistsCard}</div>`;
  }

function openStatsView() {
    renderStats();
    if (!deps.api || !deps.api.db || typeof deps.api.db.statsGet !== 'function') return;
    deps.api.db.statsGet().then((r) => {
      if (r && r.ok && r.stats) {
        deps.state.stats = r.stats;
        if (deps.state.route === 'stats' && !deps.bgState.active) renderStats();
      }
    }).catch(() => {});
  }

function statsPlayFromCache(index) {
    const it = deps.statsTopSongsCache[index];
    if (!it) return;
    const live = statsLiveSong(it.uid);
    if (it.platform === 'local' && !live) {
      deps.toast('本地歌曲信息尚未载入，请先打开「本地音乐」', 'warn');
      return;
    }
    const list = deps.statsTopSongsCache.filter((x) => x.platform !== 'local' || statsLiveSong(x.uid)).map(statsPlayableSong);
    const uid = String(it.uid);
    const idx = list.findIndex((s) => s.uid === uid);
    if (idx < 0) return;
    deps.rememberSongs(list);
    deps.playSongAt(list, idx, { src: { type: 'stats', id: 'top', name: '听歌统计 · 常听歌曲', platform: '' } });
  }

function statsResetAll() {
    const st = deps.state.stats || {};
    if (!((Number(st.totalMs) || 0) || (Number(st.totalPlays) || 0) || Object.keys(st.songs || {}).length)) return;
    deps.openConfirmDialog({
      title: '清空听歌统计',
      icon: 'trash',
      desc: '确定清空全部听歌统计吗？累计聆听时长、播放次数、常听歌曲和时段分布都会归零，历史听歌和收藏不会受影响。',
      confirmText: '清空统计',
      onConfirm: async () => {
        try {
          const r = await deps.api.db.statsReset();
          if (r && r.ok) {
            deps.state.stats = r.stats || { version: 1, totalMs: 0, totalPlays: 0, completedPlays: 0, firstAt: 0, lastAt: 0, songs: {}, daily: {}, platforms: {}, hoursMs: [], hoursPlays: [], updatedAt: 0 };
            // 正在播放的歌曲从当前时刻重新累计
            if (deps.statsTracker.uid) {
              deps.statsTracker.pendingMs = 0;
              deps.statsTracker.playCounted = false;
              deps.statsTracker.playSent = false;
              deps.statsTracker.completed = false;
              deps.statsTracker.completedSent = false;
              deps.statsTracker.lastPos = Number(deps.state.currentTime) || 0;
            }
            if (deps.state.route === 'stats') renderStats();
            deps.toast('听歌统计已清空', 'ok', null, 1800);
          }
        } catch { deps.toast('清空失败，请重试', 'err'); }
      },
    });
  }

async function removeLibrary(uid, deleteFile) {
    try {
      const r = await deps.api.library.remove(uid, !!deleteFile);
      if (!r.ok) {
        deps.toast((r.error && r.error.message) || '操作失败', 'err');
        return;
      }
      const wasCurrent = !!(deps.state.current && deps.state.current.uid === uid && deps.state.current.local);
      deps.state.library = r.library || [];
      deps.rebuildLibraryMap();
      deps.rememberSongs(deps.state.library.map((e) => e.song));
      if (wasCurrent && deleteFile && !deps.state.libraryMap[uid]) deps.stopPlayback();
      if (deps.state.route === 'library') deps.renderLibrary();
      if (deps.state.route === 'favorites') deps.renderFavorites();
      deps.refreshAllRowStates();
      deps.updateNpDownloadButton();
      deps.syncPlaylistWithLibrary();
      deps.toast(deleteFile ? '已删除歌曲文件' : '已从「已下载」移除', 'ok', null, 2000);
    } catch (err) {
      deps.toast('操作失败，请重试', 'err');
    }
  }

  return {
    openStatsView,
    removeLibrary,
    renderStats,
    statsFmtDateTime,
    statsPlayFromCache,
    statsResetAll,
  };
}
