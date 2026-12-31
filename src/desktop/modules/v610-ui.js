/* Fairy Music 6.10.0 UI 扩展模块
 * 包含：日出日落主题、不喜欢（仅每日推荐/心动电波/私人雷达）、歌单推荐九宫格无限流、
 * 节日祝贺胶囊、歌单链接导入弹窗、大型软件自动减负、账号与连接页面、语言选择面板。
 * 约束：不使用 emoji、不写 backdrop-filter；图标一律走 window.icon。
 */
import { sunTimesForDate, themeLightDecision, CITY_PRESETS } from '../../../shared/solar-time.js';
import { getFestivalInfo } from '../../../shared/festival.js';
import { I18N_LANGS } from './i18n.js';

export function createV610Ui(deps) {
  const {
    api, state, iconFn, toast, persistSettings, applyTheme, escapeHtml,
    openAccountModal, openTogetherModal, openProfileDialog, getIdentityMgr,
    getAccounts, createLocalPlaylist, openFavDetail, openPlaylist, routeTo,
    openRadioView, getHomeBody, getRenderHomeBody, getRenderAccountHooks,
  } = deps;

  const esc = (s) => (escapeHtml ? escapeHtml(String(s ?? '')) : String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])));
  const ic = (name) => { try { return iconFn(name); } catch { return ''; } };

  function songKey(s) {
    if (!s) return '';
    return `${s.platform || ''}:${s.id || s.mid || s.bvid || s.extra?.bvid || s.uid || ''}`;
  }

  function isDisliked(s, st = state.settings) {
    if (!s || !st) return false;
    if (st.dislikeFilterSong !== false) {
      const k = songKey(s);
      const arr = Array.isArray(st.dislikedSongs) ? st.dislikedSongs : [];
      if (k && arr.includes(k)) return true;
      if (s.uid && arr.includes(s.uid)) return true;
    }
    if (st.dislikeFilterArtist !== false && s.artist) {
      const a = String(s.artist).trim().toLowerCase();
      const artists = Array.isArray(st.dislikedArtists) ? st.dislikedArtists : [];
      if (a && artists.includes(a)) return true;
      const parts = a.split(/[/、,，;；]/).map((x) => x.trim()).filter(Boolean);
      if (parts.some((p) => artists.includes(p))) return true;
    }
    return false;
  }

  function filterDisliked(list) {
    if (!Array.isArray(list)) return [];
    if (!(state.settings.dislikeFilterSong !== false || state.settings.dislikeFilterArtist !== false)) return list;
    return list.filter((s) => !isDisliked(s));
  }

  async function addDislike(target, song, artistName) {
    if (!target) return;
    let msg = '';
    if (target === 'song' && song) {
      const k = songKey(song);
      const list = Array.isArray(state.settings.dislikedSongs) ? state.settings.dislikedSongs : [];
      if (k && !list.includes(k)) {
        state.settings.dislikedSongs = [...list, k].slice(-1000);
        msg = `已不喜欢「${song.title || '本歌曲'}」`;
      }
    } else if (target === 'artist' && artistName) {
      const a = String(artistName).trim().toLowerCase();
      const list = Array.isArray(state.settings.dislikedArtists) ? state.settings.dislikedArtists : [];
      if (a && !list.includes(a)) {
        state.settings.dislikedArtists = [...list, a].slice(-500);
        msg = `已不喜欢歌手「${artistName}」`;
      }
    }
    if (msg) {
      await persistSettings({
        dislikedSongs: state.settings.dislikedSongs || [],
        dislikedArtists: state.settings.dislikedArtists || [],
      });
      toast(msg + '（可在设置中清除）', 'info', null, 2600);
      closePop();
      if (typeof getRenderHomeBody === 'function') {
        try { getRenderHomeBody(); } catch { /* ignore */ }
      }
    }
  }

  let popEl = null;
  function closePop() {
    if (popEl) { try { popEl.remove(); } catch { /* ignore */ } popEl = null; }
    document.removeEventListener('pointerdown', onDocDown, true);
  }
  function onDocDown(e) {
    if (popEl && !popEl.contains(e.target) && !(e.target.closest && e.target.closest('[data-dislike-pop]'))) closePop();
  }
  function positionPop(anchor) {
    const r = anchor.getBoundingClientRect();
    popEl.style.position = 'fixed';
    const w = Math.min(280, window.innerWidth - 24);
    let left = Math.min(window.innerWidth - w - 12, Math.max(12, r.left - 40));
    let top = r.bottom + 6;
    popEl.style.left = left + 'px';
    popEl.style.width = w + 'px';
    popEl.style.top = top + 'px';
    popEl.style.zIndex = '9500';
    requestAnimationFrame(() => {
      if (!popEl) return;
      const h = popEl.offsetHeight || 200;
      if (top + h > window.innerHeight - 12) popEl.style.top = Math.max(12, r.top - h - 6) + 'px';
    });
  }

  function openDislikePopover(anchor, titleText, songs) {
    closePop();
    popEl = document.createElement('div');
    popEl.className = 'v610-pop v610-dislike-pop';
    const allowSong = state.settings.dislikeFilterSong !== false;
    const allowArtist = state.settings.dislikeFilterArtist !== false;
    const list = (songs || []).filter((s) => !isDisliked(s)).slice(0, 10);
    popEl.innerHTML = `
      <div class="v610-pop-title">${esc(titleText)}</div>
      ${list.length ? list.map((s, i) => `
        <div class="v610-dl-item">
          <div class="v610-dl-info"><b>${esc(s.title || '未知歌曲')}</b><span>${esc(s.artist || '')}</span></div>
          <div class="v610-dl-btns">
            ${allowSong ? `<button type="button" class="btn btn-sm" data-dl-song="${i}">本歌曲</button>` : ''}
            ${allowArtist && s.artist ? `<button type="button" class="btn btn-sm btn-quiet" data-dl-artist="${i}" title="不喜欢歌手：${esc(s.artist)}">歌手</button>` : ''}
          </div>
        </div>`).join('') : '<div class="v610-pop-empty">暂无可屏蔽的推荐条目</div>'}
      <div class="v610-pop-foot"><button type="button" class="btn btn-sm btn-quiet" data-dl-close="1">关闭</button></div>`;
    document.body.appendChild(popEl);
    positionPop(anchor);
    popEl.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.dlClose) { closePop(); return; }
      if (b.dataset.dlSong !== undefined) addDislike('song', list[Number(b.dataset.dlSong)]);
      else if (b.dataset.dlArtist !== undefined) {
        const s = list[Number(b.dataset.dlArtist)];
        addDislike('artist', s, s && s.artist);
      }
    });
    setTimeout(() => document.addEventListener('pointerdown', onDocDown, true), 30);
  }

  /* ---------------- 不喜欢按钮注入（仅限首页每日推荐 / 心动电波 / 私人雷达） ---------------- */
  function enhanceHomeSections(box) {
    if (!box) return;
    // 每日推荐：在标题行放「不喜欢」管理小按钮
    const hdHead = box.querySelector('.hd-sec .home-sec-head');
    if (hdHead && !hdHead.querySelector('.v610-dislike-trigger')) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'v610-dislike-trigger btn btn-quiet btn-sm';
      btn.dataset.dislikePop = '1';
      btn.title = '不喜欢每日推荐里的歌曲或歌手';
      btn.innerHTML = `${ic('heart')}<span>不喜欢</span>`;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const daily = (box._v610Feed && box._v610Feed.daily) || [];
        const songs = [];
        for (const d of daily) if (Array.isArray(d.songs)) songs.push(...d.songs.slice(0, 8));
        openDislikePopover(btn, '不喜欢 · 每日推荐', songs);
      });
      hdHead.appendChild(btn);
    }
    // 私人雷达：小按钮管理 + 预览列表直接不喜欢
    const hrActions = box.querySelector('.hr-sec .hr-actions');
    if (hrActions && !hrActions.querySelector('.v610-dislike-trigger')) {
      const r = (box._v610Feed && box._v610Feed.radar) || {};
      const songs = Array.isArray(r.songs) ? r.songs : [];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-sm btn-quiet v610-dislike-trigger';
      btn.dataset.dislikePop = '1';
      btn.innerHTML = `${ic('heart')}<span>不喜欢</span>`;
      btn.title = '屏蔽私人雷达中的歌曲或歌手';
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        openDislikePopover(btn, '不喜欢 · 私人雷达', songs);
      });
      hrActions.appendChild(btn);
      const lis = box.querySelectorAll('.hr-sec .hr-preview li');
      lis.forEach((li, idx) => {
        if (li.querySelector('.hr-dislike-mini') || !songs[idx]) return;
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'hr-dislike-mini';
        b.dataset.dislikePop = '1';
        b.title = `不喜欢「${songs[idx].title}」`;
        b.innerHTML = ic('x');
        b.addEventListener('click', (ev) => {
          ev.stopPropagation();
          openDislikePopover(b, '不喜欢这首歌或歌手', [songs[idx]]);
        });
        li.appendChild(b);
      });
    }
    // 心动电波：在入口行右侧加一个独立按钮（避免 button 内嵌 button），打开当前电台候选
    const hw = box.querySelector('.hw-line');
    if (hw && !hw.dataset.dislikeWrapped) {
      hw.dataset.dislikeWrapped = '1';
      const wrap = document.createElement('div');
      wrap.className = 'hw-line-wrap';
      hw.parentNode.insertBefore(wrap, hw);
      wrap.appendChild(hw);
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn btn-sm btn-quiet hw-dislike-btn';
      b.dataset.dislikePop = '1';
      b.title = '不喜欢心动电波中的歌曲或歌手';
      b.innerHTML = `${ic('heart')}<span>不喜欢</span>`;
      b.addEventListener('click', async (e) => {
        e.stopPropagation();
        const plat = hw.dataset.platform || 'netease';
        let candidates = [];
        if (state.current) candidates.push(state.current);
        // 从心动电波视图缓存里取候选（若已加载过）
        for (const [k, arr] of (state.customSongs ? state.customSongs.entries() : [])) {
          if (typeof k === 'string' && k.includes('radio') && Array.isArray(arr)) { candidates = candidates.concat(arr); break; }
        }
        const pfm = candidates.filter((s) => s && s.platform === plat);
        if (!pfm.length) {
          // 打开心动电波页面让用户在具体曲目上操作
          if (openRadioView) openRadioView(plat);
          else if (routeTo) routeTo('playlist');
          toast('已进入心动电波，可在列表内使用「不喜欢」筛选', 'info', null, 2400);
          return;
        }
        openDislikePopover(b, '不喜欢 · 心动电波', pfm);
      });
      wrap.appendChild(b);
    }
  }

  /* ---------------- 日出日落主题 ---------------- */
  function solarOpts() {
    const s = state.settings || {};
    return {
      mode: s.themeSunMode === 'clock' ? 'clock' : 'sun',
      lat: Number.isFinite(Number(s.themeSunLat)) ? Number(s.themeSunLat) : 23.05,
      lon: Number.isFinite(Number(s.themeSunLon)) ? Number(s.themeSunLon) : 112.47,
      lightAt: s.themeLightAt || '07:00',
      darkAt: s.themeDarkAt || '19:00',
    };
  }

  function isAutoLightNow() {
    return themeLightDecision(new Date(), solarOpts()).isLight;
  }

  function formatClock(dateObj) {
    if (!dateObj || !(dateObj instanceof Date) || Number.isNaN(dateObj.getTime())) return '--:--';
    return String(dateObj.getHours()).padStart(2, '0') + ':' + String(dateObj.getMinutes()).padStart(2, '0');
  }

  function renderSolarPanel() {
    const host = document.getElementById('solarThemePanel');
    if (!host) return;
    const o = solarOpts();
    const today = new Date();
    const dec = themeLightDecision(today, o);
    host.hidden = state.settings.theme !== 'auto';
    host.innerHTML = `
      <div class="solar-bar">
        <div class="segmented" id="solarModeSeg">
          <button type="button" data-sun-mode="sun" class="${o.mode === 'sun' ? 'active' : ''}">日出日落</button>
          <button type="button" data-sun-mode="clock" class="${o.mode === 'clock' ? 'active' : ''}">自定义时间</button>
        </div>
        <span class="solar-today" id="solarTodayLabel">${o.mode === 'sun'
          ? `${esc(dec.sourceLabel || '日出日落')} · 当前${isAutoLightNow() ? '浅色' : '深色'}`
          : `浅色 ${esc(o.lightAt)} 开启 · 深色 ${esc(o.darkAt)} 开启`}</span>
      </div>
      ${o.mode === 'sun' ? `
      <div class="solar-grid">
        <label class="solar-field">城市位置
          <select class="set-input" id="solarCitySelect">
            <option value="">选择常用城市…</option>
            ${CITY_PRESETS.map((c) => `<option value="${esc(c.name)}" data-lat="${c.lat}" data-lon="${c.lon}">${esc(c.name)}</option>`).join('')}
          </select>
        </label>
        <label class="solar-field">纬度 <input type="number" step="0.01" min="-90" max="90" class="set-input" id="solarLatInput" value="${o.lat}"></label>
        <label class="solar-field">经度 <input type="number" step="0.01" min="-180" max="180" class="set-input" id="solarLonInput" value="${o.lon}"></label>
      </div>` : `
      <div class="solar-grid solar-clock-grid">
        <label class="solar-field">浅色模式时间 <input type="time" class="set-input" id="solarLightTime" value="${esc(o.lightAt)}"></label>
        <label class="solar-field">深色模式时间 <input type="time" class="set-input" id="solarDarkTime" value="${esc(o.darkAt)}"></label>
      </div>`}`;
  }

  function initSolarTheme() {
    const segHost = document.getElementById('setTheme');
    if (segHost && !document.getElementById('solarThemePanel')) {
      const row = segHost.closest('.set-group') || segHost.parentElement;
      if (row && row.insertAdjacentHTML) {
        row.insertAdjacentHTML('afterend', '<div class="solar-panel" id="solarThemePanel" hidden></div>');
      }
      document.addEventListener('click', (e) => {
        const b = e.target.closest('#solarThemePanel [data-sun-mode]');
        if (!b) return;
        state.settings.themeSunMode = b.dataset.sunMode;
        persistSettings({ themeSunMode: state.settings.themeSunMode }).then(() => { renderSolarPanel(); applyTheme(); });
      });
      document.addEventListener('change', (e) => {
        const t = e.target;
        if (!t || !t.id || !String(t.id).startsWith('solar')) return;
        if (t.id === 'solarCitySelect') {
          const opt = t.selectedOptions && t.selectedOptions[0];
          if (opt && opt.dataset.lat) {
            const lat = Math.round(Number(opt.dataset.lat) * 100) / 100;
            const lon = Math.round(Number(opt.dataset.lon) * 100) / 100;
            state.settings.themeSunLat = lat; state.settings.themeSunLon = lon;
            persistSettings({ themeSunLat: lat, themeSunLon: lon }).then(() => { renderSolarPanel(); applyTheme(); });
          }
        } else if (t.id === 'solarLatInput' || t.id === 'solarLonInput') {
          const v = Number(t.value);
          if (!Number.isFinite(v)) return;
          if (t.id === 'solarLatInput') state.settings.themeSunLat = Math.max(-90, Math.min(90, v));
          else state.settings.themeSunLon = Math.max(-180, Math.min(180, v));
          persistSettings({ themeSunLat: state.settings.themeSunLat, themeSunLon: state.settings.themeSunLon }).then(() => { renderSolarPanel(); applyTheme(); });
        } else if (t.id === 'solarLightTime' || t.id === 'solarDarkTime') {
          if (/^\d{2}:\d{2}$/.test(t.value)) {
            if (t.id === 'solarLightTime') state.settings.themeLightAt = t.value;
            else state.settings.themeDarkAt = t.value;
            persistSettings({ themeLightAt: state.settings.themeLightAt, themeDarkAt: state.settings.themeDarkAt }).then(() => { renderSolarPanel(); applyTheme(); });
          }
        }
      });
    }
    renderSolarPanel();
    setInterval(() => {
      renderSolarPanel();
      if (state.settings && state.settings.theme === 'auto') applyTheme();
    }, 45 * 1000);
  }

  /* ---------------- 大型软件自动减负 ---------------- */
  let lastHeavyActive = false;
  function applyHeavyEco(active, procName) {
    const root = document.documentElement;
    root.classList.toggle('perf-eco', !!active);
    if (active) {
      root.dataset.ecoReason = procName || 'heavy';
      try { const svg = document.getElementById('pbArcSvg'); if (svg && svg.pauseAnimations) svg.pauseAnimations(); } catch { /* ignore */ }
    } else if (lastHeavyActive) {
      delete root.dataset.ecoReason;
      try { const svg = document.getElementById('pbArcSvg'); if (svg && svg.unpauseAnimations) svg.unpauseAnimations(); } catch { /* ignore */ }
    }
    lastHeavyActive = !!active;
    const stEl = document.getElementById('setHeavyGuardState');
    if (stEl) stEl.textContent = active ? `减负中${procName ? '（检测到 ' + procName + '）' : ''}` : '未触发';
    const sw = document.getElementById('setHeavyGuardSwitch');
    if (sw) sw.setAttribute('aria-checked', state.settings.heavyAutoGuard !== false ? 'true' : 'false');
  }

  function initHeavyGuard() {
    const anchor = document.getElementById('setHeavyGuardGroup');
    if (anchor && !anchor.querySelector('.heavy-guard-inner')) {
      anchor.innerHTML = `
        <div class="heavy-guard-inner">
          <div class="set-row">
            <div><div class="set-title">游戏 / 大型软件运行时自动减负</div>
              <div class="set-desc">每 25 秒低频检测整机负载（不做实时轮询），识别到外部大型程序持续高占用时降低装饰动画与流光负载，负载消退后自动恢复。</div></div>
            <button type="button" class="switch" id="setHeavyGuardSwitch" role="switch" aria-checked="${state.settings.heavyAutoGuard !== false}"></button>
          </div>
          <div class="set-subline"><span id="setHeavyGuardState">未触发</span><button type="button" class="btn btn-sm btn-quiet" id="setHeavyGuardClearDislikes">管理不喜欢记录</button></div>
        </div>`;
      const sw = document.getElementById('setHeavyGuardSwitch');
      if (sw) sw.addEventListener('click', async () => {
        const next = !(state.settings.heavyAutoGuard !== false);
        state.settings.heavyAutoGuard = next;
        sw.setAttribute('aria-checked', String(next));
        try { await api.v610.heavyGuardSet(next); } catch { /* ignore */ }
        persistSettings({ heavyAutoGuard: next });
      });
      const clearBtn = document.getElementById('setHeavyGuardClearDislikes');
      if (clearBtn) clearBtn.addEventListener('click', () => {
        openDislikeManageDialog();
      });
    }
    try {
      api.v610.onHeavyGuard((st) => { if (st) applyHeavyEco(st.active, st.topName || st.procName || ''); });
      api.v610.heavyGuardGet().then((r) => {
        if (r && r.ok && r.state) {
          state.settings.heavyAutoGuard = r.state.enabled !== false;
          applyHeavyEco(!!r.state.active && state.settings.heavyAutoGuard !== false, r.state.topName || '');
        }
      }).catch(() => {});
    } catch { /* ignore */ }
  }

  function openDislikeManageDialog() {
    closeModalMask('v610DislikeManageMask');
    const mask = makeModalMask('v610DislikeManageMask');
    const songs = Array.isArray(state.settings.dislikedSongs) ? state.settings.dislikedSongs : [];
    const artists = Array.isArray(state.settings.dislikedArtists) ? state.settings.dislikedArtists : [];
    mask.innerHTML = `
      <div class="v610-modal v610-glass" role="dialog" aria-modal="true">
        <div class="v610-modal-head"><h3>不喜欢列表与偏好</h3><button type="button" class="btn btn-sm btn-quiet" data-close="1">关闭</button></div>
        <div class="set-row">
          <div><div class="set-title">启用「不喜欢本歌曲」屏蔽</div><div class="set-desc">关闭后即使标记了本歌曲，也不再从推荐中屏蔽它</div></div>
          <button type="button" class="switch" id="dlPrefFilterSong" role="switch" aria-checked="${state.settings.dislikeFilterSong !== false}"></button>
        </div>
        <div class="set-row">
          <div><div class="set-title">启用「不喜欢本歌手」屏蔽</div><div class="set-desc">开启后可在推荐页点不喜欢屏蔽该歌手所有歌曲</div></div>
          <button type="button" class="switch" id="dlPrefFilterArtist" role="switch" aria-checked="${state.settings.dislikeFilterArtist !== false}"></button>
        </div>
        <div class="v610-dislike-lists">
          <div><b>已屏蔽歌曲（${songs.length}）</b><div class="v610-tag-wrap">${songs.length ? songs.map((k, i) => `<span class="v610-tag">${esc(k)} <button type="button" data-rm-song="${i}" aria-label="移除">×</button></span>`).join('') : '<span class="v610-muted">暂无</span>'}</div></div>
          <div><b>已屏蔽歌手（${artists.length}）</b><div class="v610-tag-wrap">${artists.length ? artists.map((a, i) => `<span class="v610-tag">${esc(a)} <button type="button" data-rm-artist="${i}" aria-label="移除">×</button></span>`).join('') : '<span class="v610-muted">暂无</span>'}</div></div>
        </div>
      </div>`;
    mask.addEventListener('click', async (e) => {
      const t = e.target;
      if (t === mask || (t.closest && t.closest('[data-close]'))) { closeModalMask('v610DislikeManageMask'); return; }
      const b = t.closest('button');
      if (!b) return;
      if (b.id === 'dlPrefFilterSong') {
        state.settings.dislikeFilterSong = !(state.settings.dislikeFilterSong !== false);
        b.setAttribute('aria-checked', String(state.settings.dislikeFilterSong));
        persistSettings({ dislikeFilterSong: state.settings.dislikeFilterSong });
      } else if (b.id === 'dlPrefFilterArtist') {
        state.settings.dislikeFilterArtist = !(state.settings.dislikeFilterArtist !== false);
        b.setAttribute('aria-checked', String(state.settings.dislikeFilterArtist));
        persistSettings({ dislikeFilterArtist: state.settings.dislikeFilterArtist });
      } else if (b.dataset.rmSong !== undefined) {
        songs.splice(Number(b.dataset.rmSong), 1);
        state.settings.dislikedSongs = songs;
        await persistSettings({ dislikedSongs: songs });
        openDislikeManageDialog();
      } else if (b.dataset.rmArtist !== undefined) {
        artists.splice(Number(b.dataset.rmArtist), 1);
        state.settings.dislikedArtists = artists;
        await persistSettings({ dislikedArtists: artists });
        openDislikeManageDialog();
      }
    });
  }

  /* ---------------- 歌单推荐（为你推荐下方 · 九宫格 · 无限流不重复） ---------------- */
  const DISCOVER_CATS = ['全部', '华语', '欧美', '日语', '轻音乐', '流行', '摇滚', '民谣', '电子', '说唱', '古典'];
  const discover = {
    catIdx: 0, offsets: Object.create(null), seen: new Set(),
    items: [], loading: false, page: 0, previewCache: new Map(), io: null, cardIo: null, host: null, sentinel: null,
  };

  function mountDiscoverSection() {
    const box = getHomeBody && getHomeBody();
    if (!box) return;
    if (document.getElementById('plDiscoverSec')) {
      discover.host = document.getElementById('plDiscoverGrid');
      return;
    }
    const sec = document.createElement('section');
    sec.className = 'home-sec pl-discover-sec';
    sec.id = 'plDiscoverSec';
    sec.innerHTML = `
      <div class="home-sec-head">
        <div class="home-sec-title"><span class="home-sec-ic">${ic('disc')}</span><h2>歌单推荐</h2></div>
        <span class="home-sec-sub">9 宫格封面 · 无限发现不重复</span>
      </div>
      <div class="pl-discover-grid" id="plDiscoverGrid"></div>
      <div class="pl-discover-more"><div id="plDiscoverSentinel" class="pl-discover-sentinel">正在准备歌单…</div></div>`;
    box.appendChild(sec);
    discover.host = sec.querySelector('#plDiscoverGrid');
    discover.sentinel = sec.querySelector('#plDiscoverSentinel');
    ensureDiscoverObservers();
    if (!discover.items.length) loadDiscoverBatch();
  }

  function ensureDiscoverObservers() {
    if (!discover.sentinel) return;
    if (discover.io) discover.io.disconnect();
    discover.io = new IntersectionObserver((entries) => {
      for (const en of entries) {
        if (en.isIntersecting) { loadDiscoverBatch(); break; }
      }
    }, { root: null, rootMargin: '420px 0px' });
    discover.io.observe(discover.sentinel);

    if (discover.cardIo) discover.cardIo.disconnect();
    discover.cardIo = new IntersectionObserver((entries) => {
      for (const en of entries) {
        if (!en.isIntersecting) continue;
        discover.cardIo.unobserve(en.target);
        fillCardPreview(en.target);
      }
    }, { root: null, rootMargin: '240px' });
    discover.host.querySelectorAll('.pl9-card:not([data-pv-done])').forEach((el) => discover.cardIo.observe(el));
  }

  async function loadDiscoverBatch() {
    if (discover.loading) return;
    discover.loading = true;
    if (discover.sentinel) discover.sentinel.textContent = '正在发现新歌单…';
    try {
      const cat = DISCOVER_CATS[discover.catIdx % DISCOVER_CATS.length];
      const off = discover.offsets[cat] || 0;
      const r = await api.v610.discoverPlaylists({ order: 'hot', cat, limit: 24, offset: off });
      const list = (r && r.ok && Array.isArray(r.playlists)) ? r.playlists : [];
      discover.offsets[cat] = off + 24;
      const fresh = [];
      for (const it of list) {
        const key = String(it.id);
        if (!key || discover.seen.has(key)) continue;
        discover.seen.add(key);
        fresh.push(it);
        if (fresh.length >= 18) break;
      }
      // 换分类再拉一页补齐（若当前分类尾部重复过多）
      if (fresh.length < 9) {
        discover.catIdx = (discover.catIdx + 1) % DISCOVER_CATS.length;
        if (discover.catIdx === 0) discover.catIdx = 1;
        discover.page++;
      } else {
        // 每批后轮换分类避免口味单一与重复
        discover.catIdx = (discover.catIdx + 1) % DISCOVER_CATS.length;
      }
      const slice = fresh.slice(0, 12);
      if (!slice.length) {
        if (discover.sentinel) discover.sentinel.textContent = '下拉继续探索更多歌单（已自动切换分类）';
        setTimeout(() => { discover.loading = false; loadDiscoverBatch(); }, 700);
        return;
      }
      for (const it of slice) {
        discover.items.push(it);
        const card = document.createElement('div');
        card.className = 'pl9-card';
        card.dataset.pid = String(it.id);
        card.innerHTML = `
          <div class="pl9-cover" role="img" aria-label="${esc(it.name)}">
            <img class="pl9-main" src="${esc(it.cover || '')}" alt="" loading="lazy" decoding="async">
            <div class="pl9-nine" hidden>${Array.from({ length: 9 }, () => '<span class="pl9-tile"><img alt="" decoding="async"></span>').join('')}</div>
            <span class="pl9-count">${ic('play')} ${Number(it.playCount || 0) >= 10000 ? (Number(it.playCount) / 10000).toFixed(1) + '万' : (it.playCount || 0)}</span>
          </div>
          <div class="pl9-name" title="${esc(it.name)}">${esc(it.name)}</div>
          <div class="pl9-meta">${esc(it.creator || '网易云音乐')}</div>`;
        card.addEventListener('click', () => {
          openPlaylist('netease', it.id, { origin: 'home', meta: { name: it.name, cover: it.cover, count: it.trackCount } });
        });
        discover.host.appendChild(card);
      }
      // 回收旧卡片，释放 DOM 与图片引用，防止无限下滑内存膨胀
      while (discover.host.children.length > 120) {
        const old = discover.host.firstElementChild;
        if (!old) break;
        discover.seen.delete(String(old.dataset.pid));
        old.querySelectorAll('img').forEach((im) => { try { im.removeAttribute('src'); } catch { /* ignore */ } });
        old.remove();
      }
      // 同步裁剪 seen 集合（保留当前 DOM 的 id，保证滑回顶部未渲染页不重复）
      if (discover.seen.size > 1200) discover.seen = new Set(Array.from(discover.seen).slice(-600));
      discover.cardIo && discover.host.querySelectorAll('.pl9-card:not([data-pv-done])').forEach((el) => discover.cardIo.observe(el));
      if (discover.sentinel) discover.sentinel.textContent = '继续下滑探索更多歌单';
    } catch (e) {
      if (discover.sentinel) discover.sentinel.textContent = '歌单广场加载失败，稍后自动重试';
      setTimeout(() => { discover.loading = false; loadDiscoverBatch(); }, 4000);
      return;
    }
    discover.loading = false;
    // 若页面高度不足一屏（刚加载完 sentinel 仍在视口内），继续补一批，防止无限流卡住
    if (discover.sentinel && discover.sentinel.getBoundingClientRect().top < window.innerHeight + 200) {
      setTimeout(() => loadDiscoverBatch(), 120);
    }
  }

  async function fillCardPreview(card) {
    if (!card || card.dataset.pvDone) return;
    card.dataset.pvDone = '1';
    const id = card.dataset.pid;
    if (discover.previewCache.has(id)) {
      applyNinePreview(card, discover.previewCache.get(id));
      return;
    }
    try {
      const mainCover = card.querySelector('.pl9-main')?.src || '';
      const r = await api.accounts.playlistPreview('netease', id, 9, mainCover);
      const arr = Array.isArray(r) ? r : (r && Array.isArray(r.covers) ? r.covers : (r && Array.isArray(r.songs) ? r.songs.map((s) => s.cover || s.al) : null));
      if (arr && arr.length) {
        const urls = arr.map((x) => typeof x === 'string' ? x : (x && (x.cover || x.picUrl || x.url)) || '').filter(Boolean).slice(0, 9);
        if (urls.length) {
          if (discover.previewCache.size > 120) discover.previewCache.delete(discover.previewCache.keys().next().value);
          discover.previewCache.set(id, urls);
          if (card.isConnected) applyNinePreview(card, urls);
        }
      }
    } catch { /* ignore */ }
  }

  function applyNinePreview(card, urls) {
    if (!urls || urls.length < 4) return;
    const main = card.querySelector('.pl9-main');
    const nine = card.querySelector('.pl9-nine');
    if (!nine || !main) return;
    const tiles = nine.querySelectorAll('img');
    for (let i = 0; i < 9; i++) {
      const u = urls[i] || urls[0];
      if (tiles[i]) tiles[i].src = u;
    }
    // 九宫格拼图展示（首张作为主视觉置于正中格）
    nine.hidden = false;
    main.style.opacity = '0';
    card.classList.add('pl9-has-nine');
  }

  function cleanupDiscoverOffHome() {
    if (discover.io) { discover.io.disconnect(); discover.io = null; }
    if (discover.cardIo) { discover.cardIo.disconnect(); discover.cardIo = null; }
    // 离开首页时释放临时歌单与缓存引用，保留 DOM 以便返回时无缝继续
    discover.previewCache.clear();
    if (discover.host) {
      discover.host.querySelectorAll('.pl9-nine img').forEach((im) => { if (!im.dataset.keep) im.removeAttribute('src'); });
    }
  }

  function afterHomeRender(box, feed) {
    if (box) box._v610Feed = feed;
    enhanceHomeSections(box);
    mountDiscoverSection();
    renderFestivalPill();
  }

  function renderFestivalPill() {
    const view = document.getElementById('view-home');
    if (!view) return;
    const info = getFestivalInfo(new Date());
    let el = view.querySelector('.festival-pill');
    if (!info) { if (el) el.remove(); return; }
    if (!el) {
      el = document.createElement('div');
      el.className = 'festival-pill';
      const head = view.querySelector('.page-head') || view.firstElementChild;
      if (head && head.insertAdjacentElement) head.insertAdjacentElement('afterend', el);
      else view.prepend(el);
    }
    el.style.setProperty('--fest-accent', info.color || '#e08a4b');
    el.innerHTML = `<span class="festival-orb">${ic('sparkle')}</span><div class="festival-tx"><b>${esc(info.name || info.label || info.title || '节日快乐')}</b><span>${esc(info.greeting || info.text || info.message || '愿你今天也有喜欢的旋律相伴')}</span></div>`;
  }

  /* ---------------- 歌单链接导入 ---------------- */
  function makeModalMask(id) {
    const mask = document.createElement('div');
    mask.className = 'v610-modal-mask';
    mask.id = id;
    document.body.appendChild(mask);
    return mask;
  }
  function closeModalMask(id) {
    const m = document.getElementById(id);
    if (m) m.remove();
  }

  function openImportPlaylistModal() {
    closeModalMask('v610ImportMask');
    const mask = makeModalMask('v610ImportMask');
    mask.innerHTML = `
      <div class="v610-modal v610-glass" role="dialog" aria-modal="true">
        <div class="v610-modal-head"><h3>导入外部歌单</h3><button type="button" class="btn btn-sm btn-quiet" data-close="1">取消</button></div>
        <div class="set-desc v610-import-desc">支持网易云音乐、QQ音乐、酷狗音乐的歌单链接，以及 B 站收藏夹链接或纯数字歌单 ID。导入后自动创建到「音乐库」。</div>
        <textarea class="v610-textarea" id="v610ImportText" rows="3" placeholder="粘贴歌单链接，例如：https://music.163.com/playlist?id=123456789&#10;或直接粘贴数字 ID（配合下方默认平台）"></textarea>
        <div class="v610-import-row">
          <label>纯数字 ID 所属平台：
            <select class="set-input" id="v610ImportFallback">
              <option value="netease">网易云音乐</option>
              <option value="qq">QQ音乐</option>
              <option value="kugou">酷狗音乐</option>
              <option value="bilibili">B站</option>
            </select>
          </label>
        </div>
        <div class="v610-import-status" id="v610ImportStatus"></div>
        <div class="v610-modal-foot">
          <button type="button" class="btn btn-quiet" data-close="1">关闭</button>
          <button type="button" class="btn btn-accent" id="v610ImportGo">${ic('download')}<span>开始导入</span></button>
        </div>
      </div>`;
    mask.addEventListener('click', (e) => {
      if (e.target === mask || (e.target.closest && e.target.closest('[data-close]'))) closeModalMask('v610ImportMask');
    });
    const go = mask.querySelector('#v610ImportGo');
    const stEl = mask.querySelector('#v610ImportStatus');
    go.addEventListener('click', async () => {
      const text = mask.querySelector('#v610ImportText').value.trim();
      const fb = mask.querySelector('#v610ImportFallback').value;
      if (!text) { stEl.textContent = '请先粘贴歌单链接或歌单 ID'; return; }
      go.disabled = true;
      stEl.textContent = '正在解析链接并拉取歌单曲目，请稍候…';
      try {
        const r = await api.v610.importPlaylistLink(text, fb);
        if (!r || !r.ok || !Array.isArray(r.songs)) {
          stEl.textContent = '导入失败：' + ((r && (r.error || r.message)) || '未识别到有效歌单链接');
          go.disabled = false;
          return;
        }
        const pl = await createLocalPlaylist(
          r.name || '导入的歌单',
          `导入自 ${r.platformName || r.platform || '外部平台'}${r.url ? ' · ' + r.url : ''}`.slice(0, 120),
          r.songs
        );
        closeModalMask('v610ImportMask');
        if (pl && pl.id) {
          routeTo('favorites');
          openFavDetail(pl.id);
        }
      } catch (err) {
        stEl.textContent = '导入异常：' + (err && err.message ? err.message : String(err));
        go.disabled = false;
      }
    });
  }

  /* ---------------- 语言选择面板（设置与引导页共用） ---------------- */
  async function buildLanguagePanel(container, onApplied) {
    if (!container) return;
    container.innerHTML = `<div class="lang-grid">${I18N_LANGS.map((l) => `
      <div class="lang-card" data-lang-card="${l.code}">
        <div class="lang-card-head"><b>${esc(l.label)}</b>${l.builtin ? '<span class="lang-chip">内置</span>' : `<span class="lang-chip lang-chip-dl" data-lang-status="${l.code}">需下载</span>`}</div>
        <div class="lang-card-sub">${esc(l.sub)}</div>
        <div class="lang-card-act">${l.builtin
          ? `<button type="button" class="btn btn-sm ${state.settings.uiLang === 'zh-CN' ? 'btn-accent' : ''}" data-lang-use="${l.code}">使用简体中文</button>`
          : `<button type="button" class="btn btn-sm" data-lang-dl="${l.code}">下载语言包</button>`}</div>
      </div>`).join('')}</div>`;
    container.addEventListener('click', async (e) => {
      const dl = e.target.closest('[data-lang-dl]');
      const use = e.target.closest('[data-lang-use]');
      const i18n = getRenderAccountHooks && getRenderAccountHooks().i18n;
      if (dl) {
        const lang = dl.dataset.langDl;
        dl.disabled = true;
        dl.textContent = '下载中…';
        const r = await i18n.download(lang);
        dl.disabled = false;
        const stBadge = container.querySelector(`[data-lang-status="${lang}"]`);
        if (r && r.ok) {
          if (stBadge) { stBadge.textContent = '已下载'; stBadge.classList.remove('lang-chip-dl'); }
          const card = dl.closest('.lang-card');
          const act = card && card.querySelector('.lang-card-act');
          if (act) act.innerHTML = `<button type="button" class="btn btn-sm btn-accent" data-lang-use="${lang}">切换到 ${esc(I18N_LANGS.find((x) => x.code === lang)?.label || lang)}</button>`;
          toast('语言包下载完成，可直接切换', 'ok', null, 2200);
        } else {
          dl.textContent = '重试下载';
          toast('语言包下载失败，请检查网络后重试', 'warn', null, 2800);
        }
      } else if (use) {
        const lang = use.dataset.langUse;
        const r = await i18n.apply(lang, { allowDownload: true });
        if (r.ok) {
          state.settings.uiLang = lang;
          await persistSettings({ uiLang: lang });
          container.querySelectorAll('[data-lang-use]').forEach((b) => b.classList.toggle('btn-accent', b.dataset.langUse === lang));
          if (onApplied) onApplied(lang);
        }
      }
    });
  }

  /* ---------------- 账号与连接页 ---------------- */
  const PF_LIST = [
    { key: 'netease', name: '网易云音乐' },
    { key: 'qq', name: 'QQ音乐' },
    { key: 'kugou', name: '酷狗音乐' },
    { key: 'bilibili', name: '哔哩哔哩' },
  ];

  async function renderAccountPage() {
    const pfHost = document.getElementById('acctPlatformList');
    let st = {};
    try { st = (await api.accounts.status()) || getAccounts() || {}; } catch { st = getAccounts() || {}; }
    if (pfHost) {
      pfHost.innerHTML = PF_LIST.map((p) => {
        const a = st[p.key] || {};
        const inPlat = !!(a.loggedIn || a.isLogin);
        return `<div class="acct-pf-row">
          <span class="acct-pf-dot" style="background:${p.key === 'netease' ? '#d94c4c' : p.key === 'qq' ? '#36a35c' : p.key === 'kugou' ? '#3b83f6' : '#ec6a9c'}"></span>
          <div class="acct-pf-tx"><b>${esc(p.name)}</b><span>${inPlat ? esc(a.nickname || a.name || '已登录') : '未登录（登录后同步歌单与每日推荐）'}</span></div>
          <button type="button" class="btn btn-sm ${inPlat ? '' : 'btn-accent'}" data-acct-pf="${p.key}">${inPlat ? '账号管理' : '登录'}</button>
        </div>`;
      }).join('');
      pfHost.onclick = (e) => {
        const b = e.target.closest('[data-acct-pf]');
        if (b) openAccountModal(b.dataset.acctPf);
      };
    }
    const nameEl = document.getElementById('acctFairyName');
    if (nameEl) nameEl.textContent = (state.profile && state.profile.name) ? state.profile.name : '尚未设置昵称';

    const mgr = getIdentityMgr && getIdentityMgr();
    const codeEl = document.getElementById('acctPairCode');
    const devEl = document.getElementById('acctMembersList');
    if (mgr && (mgr.getViewState || mgr.state)) {
      let ms = {};
      try { ms = (mgr.getViewState || mgr.state).call(mgr); } catch { /* ignore */ }
      if (codeEl) codeEl.textContent = ms.pairCode ? String(ms.pairCode).slice(0, 3) + ' ' + String(ms.pairCode).slice(3) : '------';
      if (devEl) {
        const members = Array.isArray(ms.members) ? ms.members : [];
        devEl.innerHTML = members.length
          ? members.map((m) => `<span class="v610-tag">${esc(m.name || '设备')}（${m.kind === 'android' ? '手机' : '电脑'}）</span>`).join('')
          : '<span class="v610-muted">尚未绑定其他设备</span>';
      }
    }
  }

  function initAccountPageEvents() {
    const page = document.getElementById('view-account');
    if (!page || page.dataset.acctWired) return;
    page.dataset.acctWired = '1';
    page.addEventListener('click', async (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.id === 'acctOpenTogether') { openTogetherModal(); return; }
      if (b.id === 'acctEditNick' || b.id === 'acctEditNick2') {
        openProfileDialog({ first: false });
        setTimeout(() => renderAccountPage(), 800);
        return;
      }
      if (b.id === 'acctStartPairHost') {
        const mgr = getIdentityMgr && getIdentityMgr();
        if (!mgr) { toast('身份同步服务尚未就绪，请稍后再试', 'info', null, 2200); return; }
        const r = mgr.startPairHost();
        if (r && r.ok) {
          toast('已生成配对码，3 分钟内有效，请在手机版输入', 'ok', null, 3000);
          renderAccountPage();
          setTimeout(renderAccountPage, 1200);
        } else toast('生成配对码失败：' + ((r && r.error) || '信令不可用'), 'warn', null, 2800);
      } else if (b.id === 'acctJoinPair') {
        const inp = document.getElementById('acctPairInput');
        const code = inp ? inp.value.trim() : '';
        const mgr = getIdentityMgr && getIdentityMgr();
        if (!mgr) { toast('身份同步服务尚未就绪', 'info', null, 2200); return; }
        const r = await mgr.joinPair(code);
        if (r && r.ok !== false) {
          toast('已加入同一账号身份，正在同步账号凭证与音乐库', 'ok', null, 3000);
          renderAccountPage();
        } else toast('配对失败：' + ((r && r.error) || '配对码无效或已过期'), 'warn', null, 2800);
      }
    });
  }

  /* ---------------- 主初始化（一次性） ---------------- */
  function init() {
    initSolarTheme();
    initHeavyGuard();
    initAccountPageEvents();

    // 音乐库导入按钮（音乐库标题栏）
    const favActions = document.querySelector('#view-favorites .fav-head-actions') || document.getElementById('favIndexHead');
    if (favActions && !document.getElementById('v610ImportEntryBtn')) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-sm v610-import-entry';
      btn.id = 'v610ImportEntryBtn';
      btn.innerHTML = `${ic('download')}<span>导入歌单</span>`;
      btn.addEventListener('click', (e) => { e.stopPropagation(); openImportPlaylistModal(); });
      const headBox = favActions.classList.contains('fav-head-actions') ? favActions : (favActions.querySelector('.fav-head-actions') || favActions);
      headBox.appendChild(btn);
    }

    // 下载管理页：合并「已下载歌曲」离线歌单块
    const dlList = document.getElementById('dlList');
    if (dlList && !document.getElementById('dlMergedLibSection')) {
      const sec = document.createElement('div');
      sec.id = 'dlMergedLibSection';
      sec.className = 'dl-merged-section';
      sec.innerHTML = `
        <div class="dl-merged-head">
          <div><h3>已下载歌曲（本机离线歌单）</h3><p id="dlMergedSub">与「下载管理」合并后的本地歌曲库</p></div>
          <button type="button" class="btn btn-sm btn-accent" id="dlMergedPlayAll">${ic('play')}<span>播放全部</span></button>
        </div>
        <div id="dlMergedList"></div>`;
      dlList.insertAdjacentElement('afterend', sec);
      const pa = sec.querySelector('#dlMergedPlayAll');
      if (pa) pa.addEventListener('click', () => {
        const songs = (state.library || []).map((e) => e.song).filter(Boolean);
        if (!songs.length) { toast('还没有已下载的歌曲', 'info', null, 2000); return; }
        if (deps.playSongs) deps.playSongs(songs, 0);
      });
    }

    // 浅/深色设置变化时同步日出日落面板显隐
    const themeSeg = document.getElementById('setTheme');
    if (themeSeg) themeSeg.addEventListener('click', () => setTimeout(renderSolarPanel, 60));
  }

  function onRouteChanged(route, box, feed) {
    if (route === 'account') { initAccountPageEvents(); renderAccountPage(); }
    if (route !== 'home') cleanupDiscoverOffHome();
    else afterHomeRender(box, feed);
  }

  return {
    init,
    isAutoLightNow,
    isDisliked,
    filterDisliked,
    afterHomeRender,
    openImportPlaylistModal,
    openDislikeManageDialog,
    buildLanguagePanel,
    renderAccountPage,
    onRouteChanged,
    renderSolarPanel,
  };
}
