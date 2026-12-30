/**
 * Fairy Music 歌词页「更多」菜单内的倍速与定时暂停模块（v6.9.93）
 * - 倍速：0.75 / 1 / 1.25 / 1.5 / 2 倍速（不变调 preservesPitch），写两个共享音频 Deck 的 playbackRate 与 defaultPlaybackRate，
 *   非 1 倍速时自动从原生独占切到共享 <audio>（原生独占不支持改速），并在 loadedmetadata / play 时保持倍速。
 * - 定时：15/30/45/60 分钟倒计时，到点自动暂停并清理；持久化 sleepUntil 时间戳，重启应用仍能恢复剩余倒计时。
 * - 一起听听众非 selfDj 时锁定倍速（与安卓 speedLockedForTogether 策略一致）。
 */

const SPEED_OPTIONS = [0.75, 1, 1.25, 1.5, 2];
const SLEEP_OPTIONS = [0, 15, 30, 45, 60];

export function normalizePlaybackSpeed(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0.5 || n > 3) return 1;
  const exact = SPEED_OPTIONS.find((s) => Math.abs(s - n) < 0.001);
  return exact || Math.round(n * 100) / 100;
}

export function formatSleepRemaining(ms) {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function createSpeedSleepModule(ctx) {
  const { state } = ctx;
  const $ = (sel) => document.querySelector(sel);
  const curSpeed = () => normalizePlaybackSpeed(state.settings && state.settings.playbackSpeed);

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
    };
    d.addEventListener('loadedmetadata', enforce);
    d.addEventListener('play', enforce);
  }

  function refreshUi() {
    const sp = curSpeed();
    const speedBtn = $('#npSpeedBtn');
    if (speedBtn) {
      const label = speedBtn.querySelector('.np-more-t');
      const txt = sp === 1 ? '倍速' : `${sp}x`;
      if (label && label.textContent !== txt) label.textContent = txt;
      speedBtn.classList.toggle('is-on', sp !== 1);
      speedBtn.title = `歌曲倍速（当前 ${sp} 倍速）`;
    }
    document.querySelectorAll('#npSpeedPanel [data-speed]').forEach((b) => {
      b.classList.toggle('is-on', Math.abs(Number(b.dataset.speed) - sp) < 0.001);
    });
    refreshSleepUi();
  }

  let lastSleepText = '';
  function refreshSleepUi() {
    const until = Number(state.settings && state.settings.sleepUntil) || 0;
    const remain = until - Date.now();
    const active = remain > 1000;
    const txt = active ? formatSleepRemaining(remain) : '定时';
    const sleepBtn = $('#npSleepBtn');
    if (sleepBtn) {
      if (txt !== lastSleepText) {
        const label = sleepBtn.querySelector('.np-more-t');
        if (label) label.textContent = txt;
        sleepBtn.title = active ? `定时暂停：剩余 ${txt}（点击修改或取消）` : '定时暂停播放';
      }
      sleepBtn.classList.toggle('is-on', active);
    }
    const minsMatch = active ? SLEEP_OPTIONS.find((m) => Math.abs(until - Date.now() - m * 60000) < 65000) : 0;
    document.querySelectorAll('#npSleepPanel [data-sleep]').forEach((b) => {
      const bm = Number(b.dataset.sleep) || 0;
      b.classList.toggle('is-on', active ? bm === minsMatch : bm === 0);
    });
    lastSleepText = txt;
  }

  function setSpeed(sp) {
    sp = normalizePlaybackSpeed(sp);
    const T = state.together || {};
    if (T.role === 'guest' && !T.selfDj) {
      ctx.toast('一起听跟随房主播放时由房主统一节奏，开启「允许听众播放自己的歌」当 DJ 后可单独调速', 'info', null, 2800);
      return false;
    }
    if (sp !== 1 && state.currentStream && state.currentStream.nativeOnly) {
      ctx.toast('当前本地母带走原生直通解码，不支持倍速；请先播放普通音质歌曲', 'info', null, 2800);
      return false;
    }
    const prev = curSpeed();
    state.settings.playbackSpeed = sp;
    applyDeckRates(sp);
    try { ctx.persistSettings({ playbackSpeed: sp }); } catch { /* ignore */ }
    refreshUi();
    if (sp !== 1 && state.exclusiveActive && prev === 1) {
      const pos = ctx.currentPos();
      const wasPlaying = state.isPlaying;
      ctx.toast(`已开启 ${sp} 倍速（切到共享输出播放，下次 1 倍速或换曲后恢复独占）`, 'info', null, 2600);
      ctx.loadCurrent(wasPlaying, { resumeAt: pos }).catch(() => {});
    } else {
      ctx.toast(sp === 1 ? '已恢复正常倍速 1.0x' : `已切换为 ${sp} 倍速（保持原音调）`, 'ok', null, 1500);
    }
    return true;
  }

  function setSleepMinutes(m) {
    m = Number(m) || 0;
    const until = m > 0 ? Date.now() + m * 60000 : 0;
    state.settings.sleepUntil = until;
    try { ctx.persistSettings({ sleepUntil: until }); } catch { /* ignore */ }
    refreshSleepUi();
    ctx.toast(until ? `定时已开启：${m} 分钟后自动暂停播放` : '定时关闭已取消', 'ok', null, 2000);
  }

  function closePanels() {
    for (const id of ['#npSpeedPanel', '#npSleepPanel']) {
      const p = $(id);
      if (p) p.hidden = true;
    }
    $('#npSpeedBtn')?.setAttribute('aria-expanded', 'false');
    $('#npSleepBtn')?.setAttribute('aria-expanded', 'false');
  }

  function togglePanel(which) {
    const spP = $('#npSpeedPanel');
    const slP = $('#npSleepPanel');
    const spB = $('#npSpeedBtn');
    const slB = $('#npSleepBtn');
    const target = which === 'speed' ? spP : slP;
    if (!target) return;
    const willOpen = target.hidden;
    if (spP) spP.hidden = !(which === 'speed' && willOpen);
    if (slP) slP.hidden = !(which === 'sleep' && willOpen);
    if (spB) spB.setAttribute('aria-expanded', String(which === 'speed' && willOpen));
    if (slB) slB.setAttribute('aria-expanded', String(which === 'sleep' && willOpen));
  }

  $('#npSpeedBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    togglePanel('speed');
  });
  $('#npSleepBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    togglePanel('sleep');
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
    if (until && Date.now() >= until) {
      state.settings.sleepUntil = 0;
      try { ctx.persistSettings({ sleepUntil: 0 }); } catch { /* ignore */ }
      if (state.isPlaying) {
        try { ctx.togglePlay(); } catch { /* ignore */ }
      }
      ctx.toast('定时时间到，已暂停播放', 'info', null, 3000);
    }
    refreshSleepUi();
  }, 1000);

  return {
    setSpeed,
    setSleepMinutes,
    closePanels,
    applyFromSettings: () => { applyDeckRates(curSpeed()); refreshUi(); },
    dispose: () => clearInterval(timer),
  };
}
