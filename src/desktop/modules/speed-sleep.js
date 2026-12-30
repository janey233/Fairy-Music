/**
 * Fairy Music 倍速与定时暂停模块（v6.9.95）
 * - 点击倍速 / 定时后，从触发控件上方弹出轻量浮层，并灰化其余界面（类似歌词页浮层）。
 * - 倍速范围 0.50x – 3.00x（保持原音调 preservesPitch），滑杆 + 预设同时可用。
 * - 定时支持 5 – 240 分钟倒计时，以及「播完此歌后暂停」「播完此歌单后暂停」。
 * - 一起听听众非 selfDj 时锁定倍速（与安卓 speedLockedForTogether 策略一致）。
 * - 持久化 playbackSpeed / sleepMode / sleepMinutes / sleepUntil，重启仍可恢复。
 */

export const SPEED_MIN = 0.5;
export const SPEED_MAX = 3;
export const SPEED_PRESETS = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3];
export const SLEEP_MINUTES_MIN = 5;
export const SLEEP_MINUTES_MAX = 240;
export const SLEEP_PRESETS = [15, 30, 45, 60, 90, 120, 180, 240];

export function normalizePlaybackSpeed(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 1;
  const clamped = Math.max(SPEED_MIN, Math.min(SPEED_MAX, n));
  const exact = SPEED_PRESETS.find((s) => Math.abs(s - clamped) < 0.001);
  return exact || Math.round(clamped * 100) / 100;
}

export function normalizeSleepMinutes(v) {
  const n = Math.round(Number(v) / 5) * 5;
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.max(SLEEP_MINUTES_MIN, Math.min(SLEEP_MINUTES_MAX, n));
}

export function sleepModeOf(settings) {
  const s = settings || {};
  if (s.sleepMode === 'song' || s.sleepMode === 'playlist' || s.sleepMode === 'time') return s.sleepMode;
  return Number(s.sleepUntil) > Date.now() ? 'time' : '';
}

export function formatSleepRemaining(ms) {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function createSpeedSleepModule(ctx) {
  const { state } = ctx;
  const $ = (sel) => document.querySelector(sel);
  const curSpeed = () => normalizePlaybackSpeed(state.settings && state.settings.playbackSpeed);
  const curSleepMode = () => sleepModeOf(state.settings);
  const curSleepMinutes = () => normalizeSleepMinutes(state.settings && (state.settings.sleepMinutes || 30)) || 30;

  function applyDeckRates(sp) {
    const rate = normalizePlaybackSpeed(sp);
    for (const d of (ctx.audioDecks || [])) {
      try { d.defaultPlaybackRate = rate; } catch { /* ignore */ }
      try { if (Math.abs(d.playbackRate - rate) > 0.001) d.playbackRate = rate; } catch { /* ignore */ }
      try { d.preservesPitch = true; } catch { /* ignore */ }
    }
  }

  // Deck 切歌/换源后保持倍速，不依赖外部切歌函数逐个传参
  for (const d of (ctx.audioDecks || [])) {
    const enforce = () => {
      const want = curSpeed();
      try { if (d.defaultPlaybackRate !== want) d.defaultPlaybackRate = want; } catch { /* ignore */ }
      try { if (Math.abs(d.playbackRate - want) > 0.001) d.playbackRate = want; } catch { /* ignore */ }
      try { d.preservesPitch = true; } catch { /* ignore */ }
    };
    d.addEventListener('loadedmetadata', enforce);
    d.addEventListener('play', enforce);
  }

  /* ---------------------------------------------------------------- 控件状态 */
  let lastSleepText = '';
  let lastSpeedText = '';
  function refreshUi() {
    const sp = curSpeed();
    const txt = sp === 1 ? '倍速' : `${sp}x`;
    const speedBtn = $('#npSpeedBtn');
    if (speedBtn) {
      const label = speedBtn.querySelector('.np-more-t');
      if (label && label.textContent !== txt) label.textContent = txt;
      speedBtn.classList.toggle('is-on', sp !== 1);
      speedBtn.title = `歌曲倍速（当前 ${sp} 倍速，范围 0.5x–3.0x）`;
    }
    document.querySelectorAll('#npSpeedPanel [data-speed]').forEach((b) => {
      b.classList.toggle('is-on', Math.abs(Number(b.dataset.speed) - sp) < 0.001);
    });
    const qsp = $('#qpopSpeedVal');
    if (qsp && Math.abs(Number(qsp.dataset.speed || NaN) - sp) > 0.001) {
      qsp.dataset.speed = String(sp);
      qsp.textContent = `${sp.toFixed(2)}x`;
      const sr = $('#qpopSpeedRange');
      if (sr && document.activeElement !== sr) sr.value = String(sp);
      document.querySelectorAll('#quickPopBody [data-qp-speed]').forEach((b) => {
        b.classList.toggle('is-on', Math.abs(Number(b.dataset.qpSpeed) - sp) < 0.001);
      });
    } else if (qsp && qsp.textContent !== `${sp.toFixed(2)}x`) {
      qsp.dataset.speed = String(sp);
      qsp.textContent = `${sp.toFixed(2)}x`;
    }
    lastSpeedText = txt;
    refreshSleepUi();
  }

  function refreshSleepUi() {
    const mode = curSleepMode();
    const until = Number(state.settings && state.settings.sleepUntil) || 0;
    const remain = until - Date.now();
    const active = mode === 'time' && remain > 1000;
    const txt = mode === 'song' ? '单曲停' : mode === 'playlist' ? '歌单停' : active ? formatSleepRemaining(remain) : '定时';
    const sleepBtn = $('#npSleepBtn');
    if (sleepBtn) {
      if (txt !== lastSleepText) {
        const label = sleepBtn.querySelector('.np-more-t');
        if (label && label.textContent !== txt) label.textContent = txt;
        sleepBtn.title = mode === 'song' ? '定时暂停：播完当前歌曲后暂停（点击修改或取消）'
          : mode === 'playlist' ? '定时暂停：播完当前歌单后暂停（点击修改或取消）'
          : active ? `定时暂停：剩余 ${txt}（点击修改或取消）` : '定时暂停播放';
      }
      sleepBtn.classList.toggle('is-on', !!mode);
    }
    const pbMoreBtn = $('#pbMoreBtn');
    if (pbMoreBtn) pbMoreBtn.classList.toggle('is-on', !!mode || curSpeed() !== 1);
    document.querySelectorAll('#npSleepPanel [data-sleep]').forEach((b) => {
      const bm = Number(b.dataset.sleep) || 0;
      b.classList.toggle('is-on', active ? false : (mode ? false : bm === 0));
    });
    const rem = $('#qpopSleepRemain');
    if (rem) {
      rem.textContent = mode === 'time' && remain > 0 ? `剩余 ${formatSleepRemaining(remain)}` : '';
    }
    const qmodeBtns = document.querySelectorAll('#quickPopBody [data-qp-sleep-mode]');
    if (qmodeBtns.length) {
      const shown = popSleepMode || mode || 'time';
      qmodeBtns.forEach((b) => {
        const on = b.dataset.qpSleepMode === shown;
        b.classList.toggle('is-on', on);
        b.setAttribute('aria-selected', String(on));
      });
    }
    lastSleepText = txt;
  }

  /* ---------------------------------------------------------------- 倍速 */
  function setSpeed(sp, opts = {}) {
    sp = normalizePlaybackSpeed(sp);
    const T = state.together || {};
    if (T.role === 'guest' && !T.selfDj) {
      if (!opts.silent) ctx.toast('一起听跟随房主播放时由房主统一节奏，开启「允许听众播放自己的歌」当 DJ 后可单独调速', 'info', null, 2800);
      return false;
    }
    if (sp !== 1 && state.currentStream && state.currentStream.nativeOnly) {
      if (!opts.silent) ctx.toast('当前本地母带走原生直通解码，不支持倍速；请先播放普通音质歌曲', 'info', null, 2800);
      return false;
    }
    const prev = curSpeed();
    state.settings.playbackSpeed = sp;
    applyDeckRates(sp);
    if (!opts.preview) {
      try { ctx.persistSettings({ playbackSpeed: sp }); } catch { /* ignore */ }
    }
    refreshUi();
    if (!opts.silent) {
      if (sp !== 1 && state.exclusiveActive && prev === 1) {
        const pos = ctx.currentPos();
        const wasPlaying = state.isPlaying;
        ctx.toast(`已开启 ${sp} 倍速（切到共享输出播放，下次 1 倍速或换曲后恢复独占）`, 'info', null, 2600);
        ctx.loadCurrent(wasPlaying, { resumeAt: pos }).catch(() => {});
      } else {
        ctx.toast(sp === 1 ? '已恢复正常倍速 1.0x' : `已切换为 ${sp.toFixed(2)} 倍速（保持原音调）`, 'ok', null, 1500);
      }
    }
    return true;
  }

  /* ---------------------------------------------------------------- 定时 */
  function persistSleep(patch) {
    try { ctx.persistSettings(patch); } catch { /* ignore */ }
  }

  function setSleepMinutes(m) {
    m = normalizeSleepMinutes(m);
    if (m <= 0) { clearSleep(); return false; }
    const until = Date.now() + m * 60000;
    state.settings.sleepMode = 'time';
    state.settings.sleepMinutes = m;
    state.settings.sleepUntil = until;
    persistSleep({ sleepMode: 'time', sleepMinutes: m, sleepUntil: until });
    refreshUi();
    ctx.toast(`定时已开启：${m} 分钟后自动暂停播放`, 'ok', null, 2000);
    return true;
  }

  function setSleepAfterSong() {
    state.settings.sleepMode = 'song';
    state.settings.sleepUntil = 0;
    persistSleep({ sleepMode: 'song', sleepUntil: 0 });
    try { if (typeof ctx.cancelSeamless === 'function') ctx.cancelSeamless(); } catch { /* ignore */ }
    refreshUi();
    ctx.toast('已设置：播完当前歌曲后暂停播放', 'ok', null, 2200);
    return true;
  }

  function setSleepAfterPlaylist() {
    state.settings.sleepMode = 'playlist';
    state.settings.sleepUntil = 0;
    persistSleep({ sleepMode: 'playlist', sleepUntil: 0 });
    refreshUi();
    ctx.toast('已设置：播完当前歌单后暂停播放', 'ok', null, 2200);
    return true;
  }

  function clearSleep(silent) {
    state.settings.sleepMode = '';
    state.settings.sleepUntil = 0;
    persistSleep({ sleepMode: '', sleepUntil: 0 });
    refreshUi();
    if (!silent) ctx.toast('定时关闭已取消', 'ok', null, 1800);
  }

  /** 歌曲自然播完时由播放器调用：返回 true 表示已按「播完此歌后暂停」拦截切歌 */
  function pauseDecksForSleep() {
    state.isPlaying = false;
    for (const d of (ctx.audioDecks || [])) { try { d.pause(); } catch { /* ignore */ } }
  }

  function afterTrackEnded() {
    if (state.settings && state.settings.sleepMode === 'song') {
      pauseDecksForSleep();
      clearSleep(true);
      ctx.toast('本曲播放完毕，已自动暂停播放', 'info', null, 3000);
      return true;
    }
    return false;
  }

  /** 歌单播放到队尾时由播放器调用 */
  function afterPlaylistEnded() {
    if (state.settings && state.settings.sleepMode === 'playlist') {
      pauseDecksForSleep();
      clearSleep(true);
      ctx.toast('歌单播放完毕，已自动暂停播放', 'info', null, 3000);
      return true;
    }
    return false;
  }

  /** 播完此歌暂停时关闭无缝衔接 / 交叉淡化预载，避免下一首提前响起 */
  function sleepBlocksSeamless() {
    return !!(state.settings && state.settings.sleepMode === 'song');
  }

  /* ---------------------------------------------------------------- 浮层 UI */
  let popEl = null, backdropEl = null, popWhich = '', popAnchor = null, popOpen = false;

  function ensurePopover() {
    if (popEl && popEl.isConnected) return;
    backdropEl = document.createElement('div');
    backdropEl.id = 'quickPopBackdrop';
    backdropEl.className = 'quick-pop-backdrop';
    backdropEl.hidden = true;
    popEl = document.createElement('div');
    popEl.id = 'quickPop';
    popEl.className = 'quick-pop';
    popEl.setAttribute('role', 'dialog');
    popEl.setAttribute('aria-modal', 'true');
    popEl.hidden = true;
    popEl.innerHTML = '<div class="quick-pop-head"><span class="quick-pop-title" id="quickPopTitle"></span><button type="button" class="quick-pop-close" id="quickPopClose" aria-label="关闭"></button></div><div class="quick-pop-body" id="quickPopBody"></div><span class="quick-pop-arrow" aria-hidden="true"></span>';
    document.body.appendChild(backdropEl);
    document.body.appendChild(popEl);
    backdropEl.addEventListener('click', () => closePanels());
    popEl.querySelector('#quickPopClose')?.addEventListener('click', () => closePanels());
    popEl.addEventListener('click', (e) => {
      e.stopPropagation();
      const spBtn = e.target.closest('[data-qp-speed]');
      if (spBtn) { setSpeed(Number(spBtn.dataset.qpSpeed)); renderPopover(); positionPopover(); return; }
      const sleepPreset = e.target.closest('[data-qp-sleep]');
      if (sleepPreset) {
        popSleepMinutes = normalizeSleepMinutes(sleepPreset.dataset.qpSleep) || 30;
        const sv = $('#qpopSleepVal'); if (sv) sv.textContent = `${popSleepMinutes} 分钟`;
        const sr = $('#qpopSleepRange'); if (sr) sr.value = String(popSleepMinutes);
        document.querySelectorAll('#quickPopBody [data-qp-sleep]').forEach((b) => b.classList.toggle('is-on', Number(b.dataset.qpSleep) === popSleepMinutes));
        return;
      }
      const smBtn = e.target.closest('[data-qp-sleep-mode]');
      if (smBtn) {
        const nextMode = smBtn.dataset.qpSleepMode === 'song' ? 'song' : smBtn.dataset.qpSleepMode === 'playlist' ? 'playlist' : 'time';
        if (nextMode === 'time' && popSleepMode !== 'time') popSleepMinutes = curSleepMinutes();
        popSleepMode = nextMode;
        renderPopover(); positionPopover(); return;
      }
      if (e.target.closest('#qpopSleepStart')) { setSleepMinutes(popSleepMinutes); renderPopover(); positionPopover(); return; }
      if (e.target.closest('#qpopSleepSong')) { setSleepAfterSong(); renderPopover(); positionPopover(); return; }
      if (e.target.closest('#qpopSleepPlaylist')) { setSleepAfterPlaylist(); renderPopover(); positionPopover(); return; }
      if (e.target.closest('#qpopSleepCancel')) { clearSleep(); renderPopover(); positionPopover(); return; }
    });
    popEl.addEventListener('input', (e) => {
      if (e.target.id === 'qpopSpeedRange') {
        const sp = normalizePlaybackSpeed(e.target.value);
        const val = $('#qpopSpeedVal');
        if (val) { val.dataset.speed = String(sp); val.textContent = `${sp.toFixed(2)}x`; }
        document.querySelectorAll('#quickPopBody [data-qp-speed]').forEach((b) => b.classList.toggle('is-on', Math.abs(Number(b.dataset.qpSpeed) - sp) < 0.001));
        setSpeed(sp, { silent: true, preview: true });
      } else if (e.target.id === 'qpopSleepRange') {
        popSleepMinutes = normalizeSleepMinutes(e.target.value) || 30;
        const val = $('#qpopSleepVal');
        if (val) val.textContent = `${popSleepMinutes} 分钟`;
        document.querySelectorAll('#quickPopBody [data-qp-sleep]').forEach((b) => b.classList.toggle('is-on', Number(b.dataset.qpSleep) === popSleepMinutes));
      }
    });
    popEl.addEventListener('change', (e) => {
      if (e.target.id === 'qpopSpeedRange') setSpeed(Number(e.target.value));
      else if (e.target.id === 'qpopSleepRange') { popSleepMinutes = normalizeSleepMinutes(e.target.value) || 30; }
    });
    window.addEventListener('resize', () => { if (popOpen) positionPopover(); }, { passive: true });
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && popOpen) { e.preventDefault(); e.stopPropagation(); closePanels(); }
    }, true);
  }

  let popSleepMode = 'time';
  let popSleepMinutes = 30;
  let popSleepLastRenderMode = '';

  function renderPopover() {
    if (!popEl) return;
    const title = popEl.querySelector('#quickPopTitle');
    const body = popEl.querySelector('#quickPopBody');
    if (!body) return;
    if (popWhich === 'speed') {
      const sp = curSpeed();
      if (title) title.textContent = '播放倍速';
      body.innerHTML = `
        <div class="quick-pop-readout"><strong id="qpopSpeedVal" data-speed="${sp}">${sp.toFixed(2)}x</strong><span>0.50x – 3.00x · 保持原音调</span></div>
        <input type="range" class="quick-pop-range" id="qpopSpeedRange" min="${SPEED_MIN}" max="${SPEED_MAX}" step="0.05" value="${sp}" aria-label="播放倍速">
        <div class="quick-pop-scale"><span>0.5x</span><span>1x</span><span>2x</span><span>3x</span></div>
        <div class="quick-pop-chips">${SPEED_PRESETS.map((v) => `<button type="button" class="quick-pop-chip${Math.abs(v - sp) < 0.001 ? ' is-on' : ''}" data-qp-speed="${v}">${v}x</button>`).join('')}</div>
        <p class="quick-pop-tip">倍速只改变播放速度，不改变人声音调；一起听跟随房主播放时由房主统一节奏。</p>`;
    } else {
      const mode = curSleepMode();
      const activeMode = popSleepMode || mode || 'time';
      popSleepMode = activeMode;
      if (title) title.textContent = '定时暂停';
      const modes = [['time', '倒计时'], ['song', '播完此歌'], ['playlist', '播完歌单']];
      let sub = '';
      if (activeMode === 'time') {
        const remain = mode === 'time' ? (Number(state.settings.sleepUntil) || 0) - Date.now() : 0;
        sub = `
          <div class="quick-pop-readout"><strong id="qpopSleepVal">${popSleepMinutes} 分钟</strong><span id="qpopSleepRemain">${remain > 0 ? `剩余 ${formatSleepRemaining(remain)}` : ''}</span></div>
          <input type="range" class="quick-pop-range" id="qpopSleepRange" min="${SLEEP_MINUTES_MIN}" max="${SLEEP_MINUTES_MAX}" step="5" value="${popSleepMinutes}" aria-label="定时分钟数">
          <div class="quick-pop-scale"><span>5 分钟</span><span>120</span><span>240 分钟</span></div>
          <div class="quick-pop-chips">${SLEEP_PRESETS.map((m) => `<button type="button" class="quick-pop-chip${m === popSleepMinutes ? ' is-on' : ''}" data-qp-sleep="${m}">${m} 分</button>`).join('')}</div>
          <button type="button" class="quick-pop-primary" id="qpopSleepStart">开始定时</button>`;
      } else if (activeMode === 'song') {
        sub = `<p class="quick-pop-desc">当前歌曲自然播放完后暂停播放，不再切到下一首。无缝衔接与交叉淡化会暂时停用。</p>
          <button type="button" class="quick-pop-primary" id="qpopSleepSong">${mode === 'song' ? '已开启 · 播完此歌后暂停' : '播完此歌后暂停'}</button>`;
      } else {
        sub = `<p class="quick-pop-desc">当前播放列表（歌单队列）最后一首播放完后暂停播放，不自动循环。</p>
          <button type="button" class="quick-pop-primary" id="qpopSleepPlaylist">${mode === 'playlist' ? '已开启 · 播完此歌单后暂停' : '播完此歌单后暂停'}</button>`;
      }
      body.innerHTML = `
        <div class="quick-pop-seg" role="tablist">${modes.map(([k, label]) => `<button type="button" role="tab" data-qp-sleep-mode="${k}" class="${activeMode === k ? 'is-on' : ''}" aria-selected="${activeMode === k}">${label}</button>`).join('')}</div>
        ${sub}
        ${mode ? '<button type="button" class="quick-pop-ghost" id="qpopSleepCancel">取消定时</button>' : ''}
        <p class="quick-pop-tip">倒计时最长 240 分钟；关闭弹窗不会取消已开启的定时。</p>`;
      popSleepLastRenderMode = activeMode;
    }
    // 旧内联面板保持隐藏，避免与新浮层同时出现
    for (const id of ['#npSpeedPanel', '#npSleepPanel']) {
      const p = $(id);
      if (p) p.hidden = true;
    }
  }

  function positionPopover() {
    if (!popEl || !popOpen) return;
    const vw = window.innerWidth || 1200;
    const vh = window.innerHeight || 800;
    const w = Math.min(340, vw - 24);
    const rect = popEl.getBoundingClientRect();
    const h = rect.height || 300;
    let left = vw / 2 - w / 2;
    let top = vh / 2 - h / 2;
    if (popAnchor && popAnchor.isConnected) {
      const ar = popAnchor.getBoundingClientRect();
      const barEl = popAnchor.closest ? popAnchor.closest('#playerbar') : null;
      const barTop = barEl ? barEl.getBoundingClientRect().top : null;
      const topRef = barTop !== null ? barTop : ar.top;
      const botRef = barTop !== null ? barEl.getBoundingClientRect().bottom : ar.bottom;
      left = ar.left + ar.width / 2 - w / 2;
      top = topRef - h - (barTop !== null ? 10 : 12);
      if (top < 12) top = botRef + 10;
      popEl.dataset.below = top >= botRef - 1 ? '1' : '0';
    } else {
      popEl.dataset.below = '0';
    }
    left = Math.max(12, Math.min(vw - w - 12, left));
    top = Math.max(12, Math.min(vh - h - 12, top));
    popEl.style.left = `${Math.round(left)}px`;
    popEl.style.top = `${Math.round(top)}px`;
    popEl.style.width = `${w}px`;
    let arrowLeft = w / 2;
    if (popAnchor && popAnchor.isConnected) {
      const ar = popAnchor.getBoundingClientRect();
      arrowLeft = Math.max(20, Math.min(w - 20, ar.left + ar.width / 2 - left));
    }
    popEl.style.setProperty('--qpop-arrow-x', `${Math.round(arrowLeft)}px`);
  }

  function openPopover(which, anchor) {
    ensurePopover();
    const kind = which === 'sleep' ? 'sleep' : 'speed';
    if (popOpen && popWhich === kind && popAnchor === anchor) { closePanels(); return; }
    // 关闭歌词页旧「更多」菜单，避免两层浮层叠加
    const more = $('#npMoreMenu');
    if (more) {
      more.classList.remove('open');
      more.setAttribute('aria-hidden', 'true');
      const mb = $('#npMoreBtn');
      if (mb) { mb.classList.remove('is-on'); mb.setAttribute('aria-expanded', 'false'); }
    }
    closePbMoreMenuLocal();
    popWhich = kind;
    popAnchor = anchor || null;
    if (kind === 'sleep') {
      const mode = curSleepMode();
      popSleepMode = mode || 'time';
      const remMs = (Number(state.settings.sleepUntil) || 0) - Date.now();
      popSleepMinutes = (mode === 'time' && remMs > 0)
        ? Math.min(SLEEP_MINUTES_MAX, Math.max(SLEEP_MINUTES_MIN, Math.ceil(remMs / 300000) * 5))
        : curSleepMinutes();
    }
    popOpen = true;
    renderPopover();
    popEl.hidden = false;
    backdropEl.hidden = false;
    popEl.style.visibility = 'hidden';
    requestAnimationFrame(() => {
      if (!popOpen) return;
      positionPopover();
      popEl.style.visibility = '';
      popEl.classList.add('open');
      backdropEl.classList.add('show');
    });
    $('#npSpeedBtn')?.setAttribute('aria-expanded', String(kind === 'speed'));
    $('#npSleepBtn')?.setAttribute('aria-expanded', String(kind === 'sleep'));
  }

  function closePbMoreMenuLocal() {
    const m = $('#pbMoreMenu');
    if (m) { m.classList.remove('open'); m.hidden = true; }
    const b = $('#pbMoreBtn');
    if (b) b.setAttribute('aria-expanded', 'false');
  }

  function closePanels() {
    if (!popEl) return;
    popOpen = false;
    popEl.classList.remove('open');
    backdropEl?.classList.remove('show');
    popEl.hidden = true;
    if (backdropEl) backdropEl.hidden = true;
    popAnchor = null;
    popEl.style.visibility = '';
    $('#npSpeedBtn')?.setAttribute('aria-expanded', 'false');
    $('#npSleepBtn')?.setAttribute('aria-expanded', 'false');
    for (const id of ['#npSpeedPanel', '#npSleepPanel']) {
      const p = $(id);
      if (p) p.hidden = true;
    }
  }

  /* ---------------------------------------------------------------- 触发绑定 */
  ensurePopover();
  $('#npSpeedBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    openPopover('speed', e.currentTarget);
  });
  $('#npSleepBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    openPopover('sleep', e.currentTarget);
  });
  $('#npSpeedPanel')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const b = e.target.closest('[data-speed]');
    if (b) setSpeed(Number(b.dataset.speed));
  });
  $('#npSleepPanel')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const b = e.target.closest('[data-sleep]');
    if (b) setSleepMinutes(Number(b.dataset.sleep));
  });

  applyDeckRates(curSpeed());
  refreshUi();

  const timer = setInterval(() => {
    const until = Number(state.settings && state.settings.sleepUntil) || 0;
    if (sleepModeOf(state.settings) === 'time' && until && Date.now() >= until) {
      clearSleep(true);
      if (state.isPlaying) {
        try { ctx.togglePlay(); } catch { /* ignore */ }
      }
      ctx.toast('定时时间到，已暂停播放', 'info', null, 3000);
      if (popOpen && popWhich === 'sleep') { renderPopover(); positionPopover(); }
    }
    refreshSleepUi();
  }, 1000);

  return {
    setSpeed,
    setSleepMinutes,
    setSleepAfterSong,
    setSleepAfterPlaylist,
    clearSleep,
    afterTrackEnded,
    afterPlaylistEnded,
    sleepBlocksSeamless,
    openPopover,
    closePanels,
    applyFromSettings: () => {
      if (state.settings && !state.settings.sleepMode && Number(state.settings.sleepUntil) > Date.now()) state.settings.sleepMode = 'time';
      applyDeckRates(curSpeed()); refreshUi();
    },
    dispose: () => clearInterval(timer),
  };
}
