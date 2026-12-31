/**
 * v6.10.0 新设置项绑定与状态同步模块（从主入口拆出，保持 app.js 行数收敛在 24000 以内）
 */

/** 不喜欢过滤：只过滤推荐流中的歌曲与歌手，不修改原始 feed 对象 */
export function filterHomeFeedDisliked(feed, ui) {
  if (!feed || !ui || typeof ui.filterDisliked !== 'function') return feed;
  const clean = (arr) => ui.filterDisliked(Array.isArray(arr) ? arr : []);
  return Object.assign({}, feed, {
    radar: feed.radar ? Object.assign({}, feed.radar, { songs: clean(feed.radar.songs) }) : feed.radar,
    daily: Array.isArray(feed.daily) ? feed.daily.map((d) => Object.assign({}, d, { songs: clean(d && d.songs) })) : feed.daily,
  });
}

export function createV610Controls(deps) {
  const {
    api, audio, state, toast, persistSettings, patchLyricsSpec,
    crossfadeSeconds, setCrossfadeSec, loadLyric, updateLyric, refreshChorusWave,
    getLyricTools, setLyricLines, getLyricLines, applyGlassState, applyMotionState,
  } = deps;

  function bindSwitch(id, key, after) {
    const el = document.getElementById(id);
    if (!el || el.dataset.v610Bound === '1') return;
    el.dataset.v610Bound = '1';
    el.addEventListener('click', (e) => {
      e.preventDefault();
      state.settings[key] = !state.settings[key];
      persistSettings({ [key]: state.settings[key] });
      syncSettingsUi();
      if (typeof after === 'function') after(state.settings[key]);
    });
  }

  const VQ_TIPS = {
    low: '性能档：纯色面板关闭毛玻璃模糊，精简非必要过渡动画，运行占用最低',
    mid: '稳定档：轻度毛玻璃保留通透感，配合顺滑的基础过渡动画',
    high: '美观档：完整玻璃质感与全部动效动画，画面最通透华丽',
  };
  function visualQualityLevel() {
    const gl = state.settings.glassLevel || 'full';
    const reduced = state.settings.motion === 'reduced';
    if (gl === 'off') return 'low';
    if (gl === 'full' && !reduced) return 'high';
    return 'mid';
  }
  function syncVisualQuality() {
    const lv = visualQualityLevel();
    const lbl = { low: '性能（低）', mid: '稳定（中）', high: '美观（高）' }[lv];
    const st = document.getElementById('setVisualQualityState');
    if (st) st.textContent = lbl;
    const tip = document.getElementById('setVisualQualityTip');
    if (tip) tip.textContent = VQ_TIPS[lv];
    document.querySelectorAll('#visualQualitySeg [data-vq]').forEach((b) => {
      const on = b.dataset.vq === lv;
      b.classList.toggle('active', on);
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-checked', String(on));
    });
  }
  async function applyVisualQuality(lv) {
    if (!['low', 'mid', 'high'].includes(lv)) lv = 'mid';
    const gl = { low: 'off', mid: 'lite', high: 'full' }[lv];
    const mo = lv === 'low' ? 'reduced' : 'full';
    state.settings.glassLevel = gl;
    state.settings.motion = mo;
    try { if (applyGlassState) applyGlassState(); } catch (e) { /* ignore */ }
    try { if (applyMotionState) applyMotionState(); } catch (e) { /* ignore */ }
    syncVisualQuality();
    await persistSettings({ glassLevel: gl, motion: mo });
    try { toast(VQ_TIPS[lv], 'ok', null, 2000); } catch (e) { /* ignore */ }
  }

  /* v6.10.6：播放条进度点样式（theme 主题菱形 / round 圆形 / custom 自定义 PNG 图片） */
  const PB_DOT_STYLES = ['theme', 'round', 'custom'];
  function pbDotImage() {
    const img = state.settings && state.settings.pbDotImage;
    return (typeof img === 'string' && /^data:image\/png;base64,/.test(img)) ? img : '';
  }
  function applyPbDot() {
    const s = state.settings || {};
    let style = PB_DOT_STYLES.includes(s.pbDotStyle) ? s.pbDotStyle : 'theme';
    const img = pbDotImage();
    if (style === 'custom' && !img) style = 'theme';
    document.documentElement.dataset.pbDot = style;
    const dot = document.getElementById('pbArcDot');
    if (dot) dot.style.backgroundImage = style === 'custom' ? 'url("' + img + '")' : '';
    document.querySelectorAll('#setPbDotStyle [data-pbdot]').forEach((b) => {
      const on = b.dataset.pbdot === style;
      b.classList.toggle('is-active', on);
      b.classList.toggle('active', on);
      b.setAttribute('aria-checked', String(on));
    });
    const row = document.getElementById('setPbDotImportRow');
    if (row) row.style.display = style === 'custom' ? '' : 'none';
    const clr = document.getElementById('setPbDotClear');
    if (clr) clr.style.display = img ? '' : 'none';
    const st = document.getElementById('setPbDotImgState');
    if (st) st.textContent = img ? '已导入 PNG 图片，可点击右侧按钮重新选择；透明底效果更好' : '支持透明底 PNG，建议 64×64 以内，会自动缩放到合适大小';
  }
  function downscalePng(dataUrl) {
    return new Promise((resolve, reject) => {
      const im = new Image();
      im.onload = () => {
        try {
          const size = 64;
          const cv = document.createElement('canvas');
          cv.width = size; cv.height = size;
          const ctx = cv.getContext('2d');
          const iw = im.naturalWidth || size;
          const ih = im.naturalHeight || size;
          const scale = Math.min(1, size / iw, size / ih);
          const dw = Math.max(1, Math.round(iw * scale));
          const dh = Math.max(1, Math.round(ih * scale));
          ctx.clearRect(0, 0, size, size);
          ctx.drawImage(im, (size - dw) / 2, (size - dh) / 2, dw, dh);
          resolve(cv.toDataURL('image/png'));
        } catch (e) { reject(e); }
      };
      im.onerror = () => reject(new Error('decode failed'));
      im.src = dataUrl;
    });
  }
  function importPbDotFile(file) {
    if (!file) return;
    const isPng = file.type === 'image/png' || /\.png$/i.test(file.name || '');
    if (!isPng) { try { toast('请选择 PNG 格式的图片', 'err'); } catch (e) { /* ignore */ } return; }
    if (file.size > 8 * 1024 * 1024) { try { toast('PNG 图片过大（超过 8MB）', 'err'); } catch (e) { /* ignore */ } return; }
    const fr = new FileReader();
    fr.onload = () => {
      downscalePng(String(fr.result || '')).then((small) => {
        state.settings.pbDotImage = small;
        state.settings.pbDotStyle = 'custom';
        persistSettings({ pbDotImage: small, pbDotStyle: 'custom' });
        applyPbDot();
        try { toast('已应用自定义进度点图片', 'ok', null, 1600); } catch (e) { /* ignore */ }
      }).catch(() => { try { toast('图片解析失败，请更换 PNG 图片', 'err'); } catch (e) { /* ignore */ } });
    };
    fr.onerror = () => { try { toast('读取图片失败', 'err'); } catch (e) { /* ignore */ } };
    fr.readAsDataURL(file);
  }

  function syncSettingsUi() {
    const s = state.settings || {};
    const sw = (id, on) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.classList.toggle('on', !!on);
      el.setAttribute('aria-checked', String(!!on));
    };
    sw('setAiCharAlign', s.aiCharAlign);
    sw('setChorusWave', s.chorusWave);
    sw('setBiliSkipNonMusic', s.biliSkipNonMusic);
    sw('setBiliSkipSponsor', s.biliSkipSponsor);
    document.querySelectorAll('#setLyricZhConvert [data-zhmode]').forEach((b) => {
      const on = (s.lyricZhMode || 'off') === b.dataset.zhmode;
      b.classList.toggle('is-active', on);
      b.classList.toggle('active', on);
      b.setAttribute('aria-checked', String(on));
    });
    document.querySelectorAll('#specStyleGroup [data-spec-style]').forEach((b) => {
      const on = (s.lyricsSpecStyle || 'bars') === b.dataset.specStyle;
      b.classList.toggle('is-on', on);
      b.classList.toggle('is-active', on);
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    });
    syncVisualQuality();
    applyPbDot();
  }

  function runAlignNow() {
    const lt = getLyricTools ? getLyricTools() : null;
    const lines = getLyricLines ? getLyricLines() : [];
    if (state.current && lines.length && lt) {
      const key = state.current.uid + '|' + lines.length + '|' + (lines[0] ? lines[0].t : 0);
      lt.runAlignment(lines, state.duration, (audio && (audio.currentSrc || audio.src)) || '', key, (applied) => {
        if (applied) {
          const cur = getLyricLines ? getLyricLines() : lines;
          if (cur === lines) {
            if (setLyricLines) setLyricLines(lines);
            updateLyric(true);
            toast('逐字时间轴对齐完成', 'ok');
          }
        }
      });
    }
  }

  function bindControls() {
    const xfR = document.getElementById('setCrossfadeRange');
    if (xfR) {
      xfR.addEventListener('input', () => {
        const v = Number(xfR.value) || 0;
        const st = document.getElementById('setCrossfadeState');
        if (st) st.textContent = v > 0 ? v + ' 秒' : '关闭';
      });
      xfR.addEventListener('change', () => setCrossfadeSec(Number(xfR.value)));
    }
    const pfR = document.getElementById('playFadeRange');
    if (pfR) {
      pfR.addEventListener('input', () => {
        const v = Math.min(6, Math.max(0, Math.round(Number(pfR.value) * 2) / 2));
        state.settings.playFadeSec = v;
        const st = document.getElementById('playFadeState');
        if (st) st.textContent = v > 0 ? (v + ' 秒渐入') : '关闭（0 秒）';
      });
      pfR.addEventListener('change', () => {
        persistSettings({ playFadeSec: state.settings.playFadeSec || 0 });
        try { toast('播放起播淡入：' + (state.settings.playFadeSec || 0) + ' 秒', 'info', null, 1400); } catch (e) { /* ignore */ }
      });
    }
    document.querySelectorAll('#setLyricZhConvert [data-zhmode]').forEach((b) => {
      b.addEventListener('click', () => {
        const m = b.dataset.zhmode || 'off';
        if ((state.settings.lyricZhMode || 'off') === m) return;
        state.settings.lyricZhMode = m;
        persistSettings({ lyricZhMode: m });
        syncSettingsUi();
        if (state.current) loadLyric(state.current, state.loadSeq);
      });
    });
    bindSwitch('setAiCharAlign', 'aiCharAlign', (on) => { if (on) runAlignNow(); });
    bindSwitch('setChorusWave', 'chorusWave', () => { state.chorusWaveLoadedUid = ''; refreshChorusWave(); });
    bindSwitch('setBiliSkipNonMusic', 'biliSkipNonMusic', () => {
      const lt = getLyricTools ? getLyricTools() : null;
      if (lt) lt.refreshSkipSegments();
    });
    bindSwitch('setBiliSkipSponsor', 'biliSkipSponsor', () => {
      const lt = getLyricTools ? getLyricTools() : null;
      if (lt) lt.refreshSkipSegments();
    });
    document.querySelectorAll('#specStyleGroup [data-spec-style]').forEach((b) => {
      b.addEventListener('click', () => {
        const patch = { lyricsSpecStyle: b.dataset.specStyle };
        if (state.settings.lyricsSpec === false) patch.lyricsSpec = true;
        patchLyricsSpec(patch);
        syncSettingsUi();
      });
    });
    const vqSeg = document.getElementById('visualQualitySeg');
    if (vqSeg) vqSeg.addEventListener('click', (e) => {
      const b = e.target && e.target.closest ? e.target.closest('[data-vq]') : null;
      if (b) applyVisualQuality(b.dataset.vq);
    });
    const dotSeg = document.getElementById('setPbDotStyle');
    if (dotSeg) dotSeg.addEventListener('click', (e) => {
      const b = e.target && e.target.closest ? e.target.closest('[data-pbdot]') : null;
      if (!b) return;
      const want = b.dataset.pbdot;
      if (want === 'custom' && !pbDotImage()) {
        const row = document.getElementById('setPbDotImportRow');
        if (row) row.style.display = '';
        const fi = document.getElementById('setPbDotFile');
        if (fi) { fi.value = ''; fi.click(); }
        return;
      }
      state.settings.pbDotStyle = want;
      persistSettings({ pbDotStyle: want });
      applyPbDot();
    });
    const pbDotPick = document.getElementById('setPbDotPick');
    if (pbDotPick) pbDotPick.addEventListener('click', () => {
      const fi = document.getElementById('setPbDotFile');
      if (fi) { fi.value = ''; fi.click(); }
    });
    const pbDotFile = document.getElementById('setPbDotFile');
    if (pbDotFile) pbDotFile.addEventListener('change', () => {
      const f = pbDotFile.files && pbDotFile.files[0];
      if (f) importPbDotFile(f);
      pbDotFile.value = '';
    });
    const pbDotClear = document.getElementById('setPbDotClear');
    if (pbDotClear) pbDotClear.addEventListener('click', () => {
      state.settings.pbDotImage = '';
      state.settings.pbDotStyle = 'theme';
      persistSettings({ pbDotImage: '', pbDotStyle: 'theme' });
      applyPbDot();
      try { toast('已清除自定义进度点图片', 'info', null, 1400); } catch (e) { /* ignore */ }
    });
    if (audio && !audio._v610PlayFadeBound) {
      audio._v610PlayFadeBound = true;
      audio.addEventListener('play', () => {
        const sec = Number(state.settings.playFadeSec) || 0;
        if (sec > 0 && crossfadeSeconds() <= 0 && window.Engine && typeof window.Engine.fadeInDeck === 'function') {
          try { window.Engine.fadeInDeck(audio, sec); } catch (e) { /* ignore */ }
        }
      });
    }
    document.addEventListener('click', (e) => {
      const btn = e.target && e.target.closest ? e.target.closest('[data-cover-shape="turntable"]') : null;
      if (!btn) return;
      if (api.plugins && typeof api.plugins.setEnabled === 'function') {
        api.plugins.setEnabled('fairy-turntable', true).then(() => {
          try {
            if (window.FairyPlugins && !window.FairyPlugins.isActive('fairy-turntable')) {
              window.FairyPlugins.shutdown();
              window.FairyPlugins.boot();
            }
          } catch (err) { /* ignore */ }
        }).catch(() => {});
      }
    });
    syncSettingsUi();
  }

  return { bindControls, syncSettingsUi, syncVisualQuality, bindSwitch, applyPbDot };
}
