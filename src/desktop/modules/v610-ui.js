/* Fairy Music 6.10.0 UI 扩展模块
 * 包含：日出日落主题、不喜欢（仅每日推荐/心动电波/私人雷达）、歌单推荐封面堆叠无限流、
 * 节日祝贺胶囊、歌单链接导入弹窗、大型软件自动减负、账号与连接页面、语言选择面板。
 * 约束：不使用 emoji、不写 backdrop-filter；图标一律走 window.icon。
 */
import { sunTimesForDate, themeLightDecision, CITY_PRESETS } from '../../../shared/solar-time.js';
import { getFestivalInfo } from '../../../shared/festival.js';
import { I18N_LANGS } from './i18n.js';
import { initV61013Ui, captureLayout as v61013CaptureLayout, playLayoutFlip as v61013PlayLayoutFlip } from './v61013-ui.js';

export function createV610Ui(deps) {
  const cleanCoverBase = (u) => {
    if (!u || typeof u !== 'string') return '';
    let out = u.trim();
    if (/^http:\/\/[^/]*(?:126\.net|163\.com)/i.test(out)) out = 'https://' + out.slice(7);
    if (/^https?:\/\/[^/]*(?:126\.net|163\.com)/i.test(out)) {
      const qi = out.indexOf('?');
      if (qi > 0) out = out.slice(0, qi);
      // p2 节点在部分校园网链路抖动较多，统一走 p1 同源哈希 CDN
      out = out.replace('://p2.music.', '://p1.music.');
      return out + '?param=320y320';
    }
    return out;
  };
  const coverUrl = (u) => {
    const c = cleanCoverBase(u);
    if (!c) return '';
    if (/^https?:\/\/[^/]*(?:126\.net|163\.com)/i.test(c)) {
      if (deps && deps.coverUrl) { try { const prox = deps.coverUrl(c, 'netease'); if (prox) return prox; } catch (_) {} }
      try { if (window.Util && typeof window.Util.imgProxy === 'function') return window.Util.imgProxy(c, 'netease', 320); } catch (_) {}
    }
    return c;
  };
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
        <label class="solar-field">匹配城市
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
        row.insertAdjacentHTML('beforeend', '<div class="solar-panel" id="solarThemePanel" hidden></div>');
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

  function syncHeavyGuardSwitch() {
    const on = state.settings.heavyAutoGuard !== false;
    const sw = document.getElementById('setHeavyGuardSwitch');
    if (sw) {
      sw.classList.toggle('on', on);
      sw.setAttribute('aria-checked', String(on));
    }
    const st = document.getElementById('setHeavyGuardState');
    if (st) st.textContent = on ? (document.documentElement.classList.contains('perf-eco') ? '减负中' : '自动巡检中') : '已关闭';
  }

  function initHeavyGuard() {
    syncHeavyGuardSwitch();
    const sw = document.getElementById('setHeavyGuardSwitch');
    if (sw && !sw.dataset.hgBound) {
      sw.dataset.hgBound = '1';
      sw.addEventListener('click', async () => {
        const next = !(state.settings.heavyAutoGuard !== false);
        state.settings.heavyAutoGuard = next;
        if (!next && document.documentElement.classList.contains('perf-eco')) applyHeavyEco(false, '');
        syncHeavyGuardSwitch();
        try { await api.v610.heavyGuardSet(next); } catch { /* ignore */ }
        persistSettings({ heavyAutoGuard: next });
      });
    }
    const clearBtn = document.getElementById('setHeavyGuardClearDislikes');
    if (clearBtn && !clearBtn.dataset.hgBound) {
      clearBtn.dataset.hgBound = '1';
      clearBtn.addEventListener('click', () => openDislikeManageDialog());
    }
    try {
      if (!document.documentElement.dataset.hgIpcBound) {
        document.documentElement.dataset.hgIpcBound = '1';
        api.v610.onHeavyGuard((st) => {
          if (!st) return;
          applyHeavyEco(!!st.active, st.topName || st.procName || '');
          const msg = document.getElementById('setHeavyGuardStatus');
          if (msg) msg.textContent = st.active ? ('已识别大型软件高占用（' + (st.topName || st.procName || '大型程序') + '），已自动降低界面装饰负载。') : '负载已消退，自动恢复标准界面效果。';
          syncHeavyGuardSwitch();
        });
        api.v610.heavyGuardGet().then((r) => {
          if (r && r.ok && r.state) {
            state.settings.heavyAutoGuard = r.state.enabled !== false;
            syncHeavyGuardSwitch();
            applyHeavyEco(!!r.state.active && state.settings.heavyAutoGuard !== false, r.state.topName || '');
          }
        }).catch(() => {});
      }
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
          <button type="button" class="switch${state.settings.dislikeFilterSong !== false ? ' on' : ''}" id="dlPrefFilterSong" role="switch" aria-checked="${state.settings.dislikeFilterSong !== false}"><span class="switch-knob"></span></button>
        </div>
        <div class="set-row">
          <div><div class="set-title">启用「不喜欢本歌手」屏蔽</div><div class="set-desc">开启后可在推荐页点不喜欢屏蔽该歌手所有歌曲</div></div>
          <button type="button" class="switch${state.settings.dislikeFilterArtist !== false ? ' on' : ''}" id="dlPrefFilterArtist" role="switch" aria-checked="${state.settings.dislikeFilterArtist !== false}"><span class="switch-knob"></span></button>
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
        b.classList.toggle('on', state.settings.dislikeFilterSong);
        persistSettings({ dislikeFilterSong: state.settings.dislikeFilterSong });
      } else if (b.id === 'dlPrefFilterArtist') {
        state.settings.dislikeFilterArtist = !(state.settings.dislikeFilterArtist !== false);
        b.setAttribute('aria-checked', String(state.settings.dislikeFilterArtist));
        b.classList.toggle('on', state.settings.dislikeFilterArtist);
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

  /* ---------------- 歌单推荐（平台歌单广场式 3×3 宫格 · 看不到的地方不做） ---------------- */
  const DISCOVER_CATS = ['全部', '华语', '欧美', '日语', '轻音乐', '流行', '摇滚', '民谣', '电子', '说唱', '古典'];
  const discover = {
    catIdx: 0, offsets: Object.create(null), seen: new Set(), seenCovers: new Set(),
    groupsData: [], loading: false, errCount: 0, autoFill: 0, page: 0,
    io: null, groupIo: null, host: null, sentinel: null, sec: null, scrollBound: false, retryTimer: null,
  };
  const DISCOVER_META_GROUPS_MAX = 12; // 内存里最多保留 12 组元数据（108 条轻量对象），不存任何 DOM/图片
  function canDiscoverWork() {
    if (document.hidden) return false;
    const view = document.getElementById('view-home');
    if (!view || view.getBoundingClientRect().height < 1) return false;
    const sec = discover.sec;
    if (!sec || !sec.isConnected) return false;
    const r = sec.getBoundingClientRect();
    const vh = window.innerHeight || 800;
    return !(r.top > vh * 2.2 || r.bottom < -vh * 4);
  }
  function estimateGroupHeight(grp) {
    const w = grp && grp.clientWidth ? grp.clientWidth : Math.max(300, Math.min(1000, window.innerWidth - 280));
    const gap = 20;
    const cols = Math.max(2, Math.floor((w + gap) / (216 + gap)));
    const cardW = Math.max(140, (w - gap * (cols - 1)) / cols);
    const rows = Math.max(1, Math.ceil(9 / cols));
    const coverH = cardW * 0.59 + 24;
    return Math.round(rows * (coverH + 66) + (rows - 1) * 26 + 10);
  }
  function mountGroupShell(items) {
    if (!discover.host || !Array.isArray(items) || !items.length) return null;
    const grp = document.createElement('div');
    grp.className = 'pl-discover-grid pl9-group';
    grp.dataset.built = '0';
    grp._v610Items = items.slice(0, 9);
    grp.style.minHeight = estimateGroupHeight(grp) + 'px';
    discover.host.appendChild(grp);
    if (discover.groupIo) discover.groupIo.observe(grp);
    return grp;
  }
  function buildDiscoverCardEl(it, idx, all) {
    const list = Array.isArray(all) ? all : [];
    const card = document.createElement('div');
    card.className = 'pl9-card';
    card.dataset.pid = String(it.id);
    const pc = Number(it.playCount || 0);
    const pcTxt = pc >= 100000000 ? (pc / 100000000).toFixed(1) + '亿' : pc >= 10000 ? (pc / 10000).toFixed(1) + '万' : String(pc || 0);
    const coverSrcVal = coverUrl(it.cover, 'netease') || '';
    const pick = (off) => {
      if (!list.length) return it;
      for (let k = 1; k <= list.length; k++) {
        const cand = list[(idx + k * off) % list.length];
        if (cand && cand !== it && cleanCoverBase(cand.cover) !== cleanCoverBase(it.cover)) return cand;
      }
      return list[(idx + off) % list.length] || it;
    };
    const sheetA = pick(1);
    const sheetB = pick(2);
    const srcOf = (o) => coverUrl(o && o.cover, 'netease') || '';
    card.innerHTML = `
      <div class="pl9-cover" role="img" aria-label="${esc(it.name)}">
        <span class="pl9-sheet pl9-sheet-b"><img src="${esc(srcOf(sheetB))}" alt="" decoding="async" referrerpolicy="no-referrer" loading="lazy"></span>
        <span class="pl9-sheet pl9-sheet-a"><img src="${esc(srcOf(sheetA))}" alt="" decoding="async" referrerpolicy="no-referrer" loading="lazy"></span>
        <span class="pl9-front"><img class="pl9-main" src="${esc(coverSrcVal)}" alt="" decoding="async" referrerpolicy="no-referrer"><span class="pl9-play">${ic('play')}</span></span>
        <span class="pl9-count">${ic('play')} ${pcTxt}</span>
      </div>
      <div class="pl9-name" title="${esc(it.name)}">${esc(it.name)}</div>
      <div class="pl9-meta">${esc(it.creator || '网易云歌单')}</div>`;
    const mainImg = card.querySelector('.pl9-main');
    if (mainImg) mainImg.addEventListener('error', () => {
      const fb = cleanCoverBase(it.cover);
      if (!mainImg.dataset.fbTried && fb && mainImg.src !== fb) { mainImg.dataset.fbTried = '1'; mainImg.src = fb; return; }
      card.classList.add('pl9-img-fail');
    });
    card.querySelectorAll('.pl9-sheet img').forEach((im) => im.addEventListener('error', () => { im.style.opacity = '0'; }));
    card.addEventListener('click', () => {
      openPlaylist('netease', it.id, { origin: 'home', meta: { name: it.name, cover: it.cover, count: it.trackCount } });
    });
    return card;
  }
  function buildGroupCards(grp) {
    if (!grp || grp.dataset.built === '1' || !grp.isConnected) return;
    const items = grp._v610Items;
    if (!Array.isArray(items) || !items.length) return;
    const frag = document.createDocumentFragment();
    items.forEach((it, idx) => frag.appendChild(buildDiscoverCardEl(it, idx, items)));
    grp.replaceChildren(frag);
    grp.style.minHeight = '';
    grp.dataset.built = '1';
    requestAnimationFrame(() => {
      if (grp.dataset.built === '1' && grp.isConnected) {
        const h = Math.round(grp.getBoundingClientRect().height);
        if (h > 200) grp.dataset.h = String(h);
      }
    });
  }
  function unloadGroupCards(grp) {
    if (!grp || grp.dataset.built !== '1') return;
    const h = Number(grp.dataset.h) || Math.round(grp.getBoundingClientRect().height) || estimateGroupHeight(grp);
    grp.querySelectorAll('img').forEach((im) => { try { im.removeAttribute('src'); } catch { /* ignore */ } });
    grp.replaceChildren();
    grp.dataset.built = '0';
    if (h > 200) grp.style.minHeight = h + 'px';
  }
  function sweepUnseenGroups(forceAll) {
    if (!discover.host) return;
    const vh = window.innerHeight || 800;
    const far = vh * 1.8;
    const groups = discover.host.children;
    for (let i = 0; i < groups.length; i++) {
      const grp = groups[i];
      if (grp.dataset.built !== '1') continue;
      if (forceAll) { unloadGroupCards(grp); continue; }
      const r = grp.getBoundingClientRect();
      if (r.top > vh + far || r.bottom < -far) unloadGroupCards(grp);
    }
  }
  function ensureDiscoverScrollWatch() {
    if (discover.scrollBound) return;
    discover.scrollBound = true;
    let raf = 0;
    const schedule = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const homeHidden = !document.getElementById('view-home') || document.getElementById('view-home').getBoundingClientRect().height < 1;
        sweepUnseenGroups(homeHidden || document.hidden);
      });
    };
    window.addEventListener('scroll', schedule, { passive: true, capture: true });
    document.addEventListener('visibilitychange', schedule);
    document.addEventListener('click', (e) => {
      const nav = e.target && e.target.closest && e.target.closest('[data-route], .nav-item');
      if (nav) setTimeout(schedule, 180);
    }, { passive: true });
  }

  function mountDiscoverSection() {
    const box = (getHomeBody && getHomeBody()) || document.getElementById('homeBody');
    if (!box || !box.isConnected) return;
    if (state.route && state.route !== 'home') return;
    let sec = discover.sec;
    if (!sec || !sec.isConnected) {
      sec = document.createElement('section');
      sec.className = 'home-sec pl-discover-sec';
      sec.id = 'plDiscoverSec';
      sec.innerHTML = `
      <div class="home-sec-head">
        <div class="home-sec-title"><span class="home-sec-ic">${ic('disc')}</span><h2>歌单推荐</h2></div>
      </div>
      <div class="pl9-stack" id="plDiscoverGrid"></div>
      <div class="pl-discover-more"><div id="plDiscoverSentinel" class="pl-discover-sentinel">继续下滑加载更多歌单</div></div>`;
      discover.sec = sec;
    }
    discover.host = sec.querySelector('#plDiscoverGrid');
    discover.sentinel = sec.querySelector('#plDiscoverSentinel');
    if (discover.host) discover.host.style.display = '';
    if (sec.parentNode !== box || box.lastElementChild !== sec) box.appendChild(sec);
    ensureDiscoverObservers();
    ensureDiscoverScrollWatch();
    if (discover.host && !discover.host.children.length) {
      // 只按元数据重建空壳，具体卡片与图片等进入视口再生成
      const restore = discover.groupsData.slice(-DISCOVER_META_GROUPS_MAX);
      for (const g of restore) mountGroupShell(g);
      if (!discover.groupsData.length) loadDiscoverBatch();
    }
  }

  function ensureDiscoverObservers() {
    if (!discover.sentinel || !discover.host || !discover.host.isConnected) return;
    if (discover.io) { discover.io.disconnect(); discover.io = null; }
    discover.io = new IntersectionObserver((entries) => {
      for (const en of entries) {
        if (en.isIntersecting && (!state.route || state.route === 'home')) { discover.autoFill = 0; loadDiscoverBatch(); break; }
      }
    }, { root: null, rootMargin: '180px 0px' });
    discover.io.observe(discover.sentinel);
    if (!discover.groupIo) {
      discover.groupIo = new IntersectionObserver((entries) => {
        for (const en of entries) {
          if (en.isIntersecting) buildGroupCards(en.target);
        }
      }, { root: null, rootMargin: '600px 0px 600px 0px' });
    }
    Array.from(discover.host.children).forEach((grp) => discover.groupIo.observe(grp));
    if (!discover.sentinel.dataset.clickBound) {
      discover.sentinel.dataset.clickBound = '1';
      discover.sentinel.addEventListener('click', () => { discover.errCount = 0; discover.autoFill = 0; loadDiscoverBatch(true); });
    }
  }

  async function loadDiscoverBatch(force) {
    if (discover.loading) return;
    if (!force && !canDiscoverWork()) return;
    discover.loading = true;
    if (discover.sentinel) discover.sentinel.textContent = '正在发现更多歌单…';
    try {
      let slice = [];
      for (let attempt = 0; attempt < 3 && slice.length < 9; attempt++) {
        if (!force && !canDiscoverWork()) break;
        const cat = DISCOVER_CATS[discover.catIdx % DISCOVER_CATS.length];
        const off = discover.offsets[cat] || 0;
        discover.offsets[cat] = off + 24;
        discover.catIdx = (discover.catIdx + 1) % DISCOVER_CATS.length;
        discover.page++;
        const r = await api.v610.discoverPlaylists({ order: 'hot', cat, limit: 24, offset: off });
        const list = (r && r.ok && Array.isArray(r.playlists)) ? r.playlists : [];
        for (const it of list) {
          const key = String(it.id || '');
          const ck = cleanCoverBase(it.cover) || (String(it.name || '') + '|' + String(it.creator || ''));
          if (!key || discover.seen.has(key) || (ck && discover.seenCovers.has(ck))) continue;
          discover.seen.add(key);
          if (ck) discover.seenCovers.add(ck);
          slice.push(it);
          if (slice.length >= 9) break;
        }
        if (!list.length) break;
      }
      if (slice.length < 3) {
        discover.loading = false;
        discover.errCount = (discover.errCount || 0) + 1;
        if (discover.sentinel) discover.sentinel.textContent = discover.errCount < 3 ? '网络波动，稍后自动重试…' : '点击此处换一批歌单';
        if (discover.errCount < 3) {
          clearTimeout(discover.retryTimer);
          discover.retryTimer = setTimeout(() => { if (canDiscoverWork() && discover.host && discover.host.isConnected) loadDiscoverBatch(); }, 2600);
        } else discover.errCount = 0;
        return;
      }
      mountGroupShell(slice.slice(0, 9));
      // 只留最后一组的数据用于回滚恢复，同时维持 seen 去重集合体积有界
      discover.groupsData.push(slice.slice(0, 9));
      if (discover.groupsData.length > DISCOVER_META_GROUPS_MAX) discover.groupsData.splice(0, discover.groupsData.length - DISCOVER_META_GROUPS_MAX);
      if (discover.seen.size > 6000) discover.seen = new Set(Array.from(discover.seen).slice(-4000));
      if (discover.seenCovers.size > 6000) discover.seenCovers = new Set(Array.from(discover.seenCovers).slice(-4000));
      discover.errCount = 0;
      discover.loading = false;
      if (discover.sentinel) discover.sentinel.textContent = '继续下滑加载更多歌单';
      // 只有当哨兵仍在当前屏幕内（首屏未铺满）才最多补 1 组；屏幕外绝不预请求
      const sTop = discover.sentinel ? discover.sentinel.getBoundingClientRect().top : Infinity;
      if (canDiscoverWork() && sTop < window.innerHeight * 0.95 && (discover.autoFill || 0) < 1) {
        discover.autoFill = (discover.autoFill || 0) + 1;
        setTimeout(() => { if (!discover.loading && canDiscoverWork()) loadDiscoverBatch(); }, 200);
      } else discover.autoFill = 0;
    } catch (e) {
      discover.loading = false;
      discover.errCount = (discover.errCount || 0) + 1;
      if (discover.sentinel) discover.sentinel.textContent = discover.errCount < 3 ? '网络波动，稍后自动重试…（点击立即重试）' : '点击加载更多歌单';
      if (discover.errCount < 3) {
        clearTimeout(discover.retryTimer);
        discover.retryTimer = setTimeout(() => { if (canDiscoverWork() && discover.host && discover.host.isConnected) loadDiscoverBatch(); }, 4000);
      } else discover.errCount = 0;
    }
  }

  function cleanupDiscoverOffHome() {
    if (discover.io) { discover.io.disconnect(); discover.io = null; }
    sweepUnseenGroups(true);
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
    const curCode = state.settings.uiLang || 'zh-CN';
    const curItem = I18N_LANGS.find((x) => x.code === curCode) || I18N_LANGS[0];
    const curLabel = document.getElementById('v610LangCurLabel');
    if (curLabel) curLabel.textContent = curItem ? curItem.label : curCode;
    const langListHtml = '<div class="lang-compact-list">' + I18N_LANGS.map((l) => {
      const isCur = curCode === l.code;
      const statusHtml = '<span class="lang-chip' + (l.builtin ? '' : ' lang-chip-dl') + '" data-lang-status="' + l.code + '">' + (l.builtin ? '内置' : '未下载') + '</span>';
      const btnHtml = l.builtin
        ? '<button type="button" class="btn btn-sm ' + (isCur ? 'btn-accent' : '') + '" data-lang-use="' + l.code + '"' + (isCur ? ' disabled' : '') + '>' + (isCur ? '使用中' : '切换') + '</button>'
        : '<button type="button" class="btn btn-sm ' + (isCur ? 'btn-accent' : '') + '" data-lang-use="' + l.code + '"' + (isCur ? '' : ' hidden') + '>' + (isCur ? '使用中' : '切换') + '</button>' +
          '<button type="button" class="btn btn-sm ' + (isCur ? '' : 'btn-accent') + '" data-lang-dl="' + l.code + '">下载</button>';
      return '<div class="lang-row' + (isCur ? ' is-cur' : '') + '" data-lang-row="' + l.code + '">' +
        '<div class="lang-row-tx"><b>' + esc(l.label) + '</b><span>' + esc(l.sub || l.code) + '</span></div>' +
        '<div class="lang-row-act">' + statusHtml + btnHtml + '</div></div>';
    }).join('') + '</div><div class="lang-compact-tip">简体中文已内置；其他语言包首次需联网下载，下载后离线可用。</div>';
    container.innerHTML = langListHtml;
    if (!container.dataset.langBound) {
      container.dataset.langBound = '1';
      container.addEventListener('click', async (e) => {
        const dl = e.target.closest('[data-lang-dl]');
        const use = e.target.closest('[data-lang-use]');
        const i18n = (getRenderAccountHooks && getRenderAccountHooks().i18n) || window.FairyI18N;
        if (!i18n) return;
        if (dl) {
          const lang = dl.dataset.langDl;
          if (dl.dataset.busy === '1') return;
          dl.dataset.busy = '1';
          dl.disabled = true;
          dl.textContent = '下载中…';
          const r = await i18n.download(lang);
          dl.dataset.busy = '';
          dl.disabled = false;
          if (r && r.ok) {
            const stBadge = container.querySelector('[data-lang-status="' + lang + '"]');
            if (stBadge) { stBadge.textContent = '已下载'; stBadge.classList.remove('lang-chip-dl'); }
            dl.hidden = true;
            const row = dl.closest('.lang-row');
            const useBtn = row && row.querySelector('[data-lang-use]');
            if (useBtn) { useBtn.hidden = false; useBtn.disabled = false; useBtn.classList.add('btn-accent'); }
            toast('语言包下载完成，点击「切换」生效', 'ok', null, 2200);
          } else {
            dl.textContent = '重试下载';
            toast('语言包下载失败，请检查网络后重试', 'warn', null, 2800);
          }
        } else if (use && !use.disabled) {
          const lang = use.dataset.langUse;
          use.disabled = true;
          const r = await i18n.apply(lang, { allowDownload: true });
          use.disabled = false;
          if (r && r.ok) {
            state.settings.uiLang = lang;
            await persistSettings({ uiLang: lang });
            const item = I18N_LANGS.find((x) => x.code === lang);
            const lbl = document.getElementById('v610LangCurLabel');
            if (lbl && item) lbl.textContent = item.label;
            container.querySelectorAll('.lang-row').forEach((rowEl) => {
              const code = rowEl.dataset.langRow;
              const on = code === lang;
              rowEl.classList.toggle('is-cur', on);
              const ub = rowEl.querySelector('[data-lang-use]');
              if (ub) { ub.classList.toggle('btn-accent', on); ub.disabled = on; ub.textContent = on ? '使用中' : '切换'; }
            });
            if (onApplied) onApplied(lang);
          } else {
            toast('切换语言失败：' + ((r && r.error) || '语言包不可用'), 'warn', null, 2600);
          }
        }
      });
    }
  }

  /* ---------------- 账号管理页（v6.10.13：全平台卡片平铺、已登录常显、未登录收纳、用户唯一凭证） ---------------- */
  const PF_LIST = [
    { key: 'netease', name: '网易云音乐', color: '#d94c4c', short: '云' },
    { key: 'qq', name: 'QQ音乐', color: '#36a35c', short: 'Q' },
    { key: 'kugou', name: '酷狗音乐', color: '#3b83f6', short: '酷' },
    { key: 'bilibili', name: '哔哩哔哩', color: '#ec6a9c', short: 'B' },
    { key: 'qishui', name: '汽水音乐', color: '#22c55e', short: '汽' },
    { key: 'youtube', name: 'YouTube Music', color: '#ff4e45', short: 'Y' },
    { key: 'spotify', name: 'Spotify', color: '#1db954', short: 'S' },
    { key: 'apple', name: 'Apple Music', color: '#fa5c78', short: 'A' },
  ];
  const CRED_RE = /^FM-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/;
  function makeCredential() {
    try {
      const buf = new Uint8Array(8);
      crypto.getRandomValues(buf);
      const hex = Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
      return 'FM-' + hex.slice(0, 4) + '-' + hex.slice(4, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16);
    } catch {
      const s = () => Math.random().toString(16).slice(2, 6).toUpperCase().padEnd(4, '0');
      return 'FM-' + s() + '-' + s() + '-' + s() + '-' + s();
    }
  }
  function syncAccountPageTitle(hasLogin) {
    const title = hasLogin ? '账号管理' : '登录与账号';
    const h = document.getElementById('acctPageTitle');
    if (h) h.textContent = title;
    const sec = document.getElementById('view-account');
    if (sec) sec.dataset.title = title;
    const sub = document.getElementById('acctPageSub');
    if (sub) sub.textContent = hasLogin ? '管理已登录的音乐平台、用户唯一凭证与 Fairy 跨端账号' : '登录音乐平台账号，同步你的歌单与用户唯一凭证';
    const nav = document.getElementById('sideTogether');
    if (nav) {
      nav.title = title;
      const label = nav.querySelector('span:not(.nav-ic)');
      if (label && label.id !== 'sideAcctIc') label.textContent = title;
    }
  }
  function acctAvatarHtml(avatar, m) {
    const fb = '<span class="acct-pf-fallback" style="background:' + m.color + '">' + esc(m.short) + '</span>';
    if (!avatar) return fb;
    return '<img src="' + esc(avatar) + '" alt="" referrerpolicy="no-referrer" loading="lazy" class="acct-pf-img"><span class="acct-pf-fallback" style="background:' + m.color + ';display:none">' + esc(m.short) + '</span>';
  }
  function buildPfCard(p, st) {
    const a = st[p.key] || {};
    const m = p;
    const inPlat = !!(a.loggedIn || a.isLogin || a.vipInfo || a.vip_label);
    const nick = a.nickname || a.name || a.username || '已登录账号';
    const vip = a.vipLabel || a.vip_label || '';
    const avatar = a.avatar || a.avatarUrl || a.face || a.headImg || '';
    return '<div class="acct-pf-card' + (inPlat ? ' is-logged' : '') + '" data-pf-card="' + p.key + '" title="' + esc(m.name) + '">' +
      '<div class="acct-pf-avatar">' + acctAvatarHtml(avatar, m) + '</div>' +
      '<div class="acct-pf-tx"><b>' + esc(m.name) + '</b>' +
      '<span class="acct-pf-status' + (inPlat ? ' ok' : '') + '">' + (inPlat ? esc(nick) + (vip ? ' · ' + esc(vip) : '') : '未登录') + '</span></div>' +
      '<button type="button" class="btn btn-sm ' + (inPlat ? '' : 'btn-accent') + '" data-acct-pf="' + p.key + '">' + (inPlat ? '管理' : '登录') + '</button></div>';
  }
  function syncCredentialUi() {
    const codeEl = document.getElementById('acctCredential');
    const genBtn = document.getElementById('acctCredGen');
    const refBtn = document.getElementById('acctCredRefresh');
    const copyBtn = document.getElementById('acctCredCopy');
    const raw = String((state.settings && state.settings.userCredential) || '').toUpperCase();
    const code = CRED_RE.test(raw) ? raw : '';
    if (codeEl) {
      codeEl.textContent = code || '尚未生成';
      codeEl.classList.toggle('is-empty', !code);
    }
    if (genBtn) { genBtn.hidden = !!code; genBtn.textContent = '生成凭证'; }
    if (refBtn) refBtn.hidden = !code;
    if (copyBtn) copyBtn.disabled = !code;
  }
  async function renderAccountPage() {
    const pfHost = document.getElementById('acctPlatformList');
    const moreHost = document.getElementById('acctMorePlatformList');
    const moreBox = document.getElementById('acctMorePlatforms');
    const moreCount = document.getElementById('acctMoreCount');
    const moreTile = document.getElementById('acctMoreTile');
    let st = {};
    try {
      const r = await api.accounts.status();
      st = (r && r.accounts && typeof r.accounts === 'object') ? r.accounts : ((r && typeof r === 'object') ? r : {});
    } catch { st = {}; }
    const localAcc = (getAccounts && getAccounts()) || state.accounts || {};
    for (const k of Object.keys(localAcc)) {
      if (localAcc[k] && localAcc[k].loggedIn) {
        st[k] = Object.assign({}, localAcc[k], st[k] || {}, { loggedIn: true });
      }
    }
    const isIn = (p) => { const a = st[p.key] || {}; return !!(a.loggedIn || a.isLogin || a.vipInfo || a.vip_label); };
    const logged = PF_LIST.filter(isIn);
    const rest = PF_LIST.filter((p) => !isIn(p));
    syncAccountPageTitle(logged.length > 0);
    if (pfHost) {
      pfHost.innerHTML = logged.length
        ? logged.map((p) => buildPfCard(p, st)).join('')
        : '<div class="acct-pf-empty">还没有已登录的音乐平台，展开下方「更多平台」开始登录</div>';
    }
    if (moreHost) moreHost.innerHTML = rest.map((p) => buildPfCard(p, st)).join('');
    if (moreCount) moreCount.textContent = String(rest.length);
    if (moreTile) moreTile.hidden = rest.length === 0;
    if (moreBox && rest.length === 0) moreBox.open = false;
    document.querySelectorAll('#acctPlatformList .acct-pf-img, #acctMorePlatformList .acct-pf-img').forEach((im) => {
      im.addEventListener('error', () => {
        im.style.display = 'none';
        const fb = im.nextElementSibling;
        if (fb) fb.style.display = 'flex';
      });
    });
    const onPfClick = (e) => {
      const b = e.target.closest('[data-acct-pf]');
      if (b) openAccountModal(b.dataset.acctPf);
    };
    if (pfHost) pfHost.onclick = onPfClick;
    if (moreHost) moreHost.onclick = onPfClick;
    syncCredentialUi();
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
          ? members.map((m) => '<span class="v610-tag">' + esc(m.name || '设备') + '（' + (m.kind === 'android' ? '手机' : '电脑') + '）</span>').join('')
          : '<span class="v610-muted">尚未绑定其他设备</span>';
      }
    }
  }

  function initAccountPageEvents() {
    const page = document.getElementById('view-account');
    if (!page || page.dataset.acctWired) return;
    page.dataset.acctWired = '1';
    try {
      if (api.accounts && typeof api.accounts.onWebLogin === 'function' && !window.__fmAcctLoginSub) {
        window.__fmAcctLoginSub = true;
        api.accounts.onWebLogin(() => { setTimeout(() => { if (state.route === 'account') renderAccountPage(); }, 900); });
      }
      if (api.accounts && typeof api.accounts.onUpdate === 'function' && !window.__fmAcctUpdateSub) {
        window.__fmAcctUpdateSub = true;
        api.accounts.onUpdate(() => { setTimeout(() => { if (state.route === 'account') renderAccountPage(); }, 300); });
      }
    } catch { /* ignore */ }
    page.addEventListener('click', async (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.id === 'acctCredGen' || b.id === 'acctCredRefresh') {
        const code = makeCredential();
        if (state.settings) state.settings.userCredential = code;
        syncCredentialUi();
        try { await persistSettings({ userCredential: code }); } catch { /* ignore */ }
        toast(b.id === 'acctCredGen' ? '已生成用户唯一凭证' : '已刷新用户唯一凭证', 'ok', null, 2200);
        return;
      }
      if (b.id === 'acctCredCopy') {
        const code = String((state.settings && state.settings.userCredential) || '');
        if (!code) { toast('请先生成用户唯一凭证', 'info', null, 2000); return; }
        try { await navigator.clipboard.writeText(code); toast('凭证已复制到剪贴板', 'ok', null, 2000); }
        catch { toast('复制失败，请手动选择凭证文本', 'warn', null, 2200); }
        return;
      }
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
    try { initV61013Ui({ api, state, persistSettings, toast, escapeHtml: esc }); } catch { /* ignore */ }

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

    initSettingsFolds();
    setTimeout(() => { try { afterHomeRender(document.getElementById('homeBody'), state.homeFeed); } catch { /* ignore */ } }, 500);
    setTimeout(() => { try { afterHomeRender(document.getElementById('homeBody'), state.homeFeed); } catch { /* ignore */ } }, 2200);

    // 浅/深色设置变化时同步日出日落面板显隐
    const themeSeg = document.getElementById('setTheme');
    if (themeSeg) themeSeg.addEventListener('click', () => setTimeout(renderSolarPanel, 60));
  }

  function initSettingsFolds() {
    const root = document.getElementById('view-settings');
    if (!root || root.dataset.v610Folds) return;
    root.dataset.v610Folds = '1';
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem('fm_setfold_v1') || '{}') || {}; } catch { saved = {}; }
    const persistSaved = () => { try { localStorage.setItem('fm_setfold_v1', JSON.stringify(saved)); } catch { /* ignore */ } };
    const groups = Array.from(root.querySelectorAll('.st-panel > .set-group'));
    groups.forEach((g, idx) => {
      if (g.querySelector('details') || g.classList.contains('v610-lang-fold') || g.classList.contains('acct-card')) return;
      if (['setHeavyGuardGroupOuter', 'setVisualQualityGroup'].includes(g.id)) return;
      if (g.classList.contains('set-group-glass')) return;
      const totalRows = g.querySelectorAll('.set-row').length;
      if (totalRows < 3 && !g.id) return;
      if (totalRows < 2) return;
      const labelEl = g.querySelector('.set-label');
      const firstTitle = g.querySelector('.set-row .set-title');
      let titleText = labelEl ? labelEl.textContent.trim() : (firstTitle && firstTitle.childNodes[0] ? String(firstTitle.childNodes[0].textContent || '').trim() : (firstTitle ? firstTitle.textContent.trim() : '高级设置'));
      if (!titleText) titleText = '更多选项';
      const stateBadge = g.querySelector('.set-row .set-state');
      const key = g.id || ((g.closest('.st-panel') && g.closest('.st-panel').dataset.panel) || 'p') + '_' + idx + '_' + titleText.slice(0, 8);
      const isOpen = Object.prototype.hasOwnProperty.call(saved, key) ? !!saved[key] : false;

      const details = document.createElement('details');
      details.className = 'set-fold' + (isOpen ? ' open' : '');
      details.open = isOpen;
      const sum = document.createElement('summary');
      sum.className = 'set-fold-sum';
      const titleSpan = document.createElement('span');
      titleSpan.className = 'set-fold-t';
      titleSpan.textContent = titleText;
      sum.appendChild(titleSpan);
      if (stateBadge) {
        const metaSpan = document.createElement('span');
        metaSpan.className = 'set-fold-meta';
        stateBadge.remove();
        metaSpan.appendChild(stateBadge);
        sum.appendChild(metaSpan);
      }
      const chev = document.createElement('i');
      chev.className = 'v610-fold-arrow';
      chev.setAttribute('aria-hidden', 'true');
      sum.appendChild(chev);
      const body = document.createElement('div');
      body.className = 'set-fold-body';
      const children = Array.from(g.childNodes);
      for (const ch of children) {
        if (ch === labelEl) continue;
        body.appendChild(ch);
      }
      g.classList.add('set-group-folded');
      g.innerHTML = '';
      g.appendChild(details);
      details.appendChild(sum);
      details.appendChild(body);
      details.addEventListener('toggle', () => {
        saved[key] = details.open;
        persistSaved();
      });
    });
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
    captureLayout: v61013CaptureLayout,
    playLayoutFlip: v61013PlayLayoutFlip,
  };
}
