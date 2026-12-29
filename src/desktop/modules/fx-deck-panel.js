/**
 * 拟物调音台音效面板子系统（从桌面主入口拆出的独立 ESM 模块）
 * 状态由调用方持有，外部依赖通过 deps 延迟 getter/setter 注入，避免闭包快照过期与初始化顺序耦合。
 */
export function createFxDeckPanelModule(deps) {
  'use strict';

const FX_KNOBS = [
    { key: 'bass', label: '低音', sub: 'BASS', min: 0, max: 100, step: 1, fmt: (v) => `${v}%` },
    { key: 'sub', label: '超低音', sub: 'SUB', min: 0, max: 100, step: 1, fmt: (v) => `${v}%` },
    { key: 'treble', label: '高音', sub: 'TREBLE', min: 0, max: 100, step: 1, fmt: (v) => `${v}%` },
    { key: 'clarity', label: '清晰度', sub: 'CLARITY', min: 0, max: 100, step: 1, fmt: (v) => `${v}%` },
    { key: 'stereo', label: '声场宽度', sub: 'STEREO', min: 0, max: 100, step: 1, fmt: (v) => `${v}%` },
    { key: 'reverb', label: '空间混响', sub: 'REVERB', min: 0, max: 100, step: 1, fmt: (v) => `${v}%` },
    { key: 'air', label: '空气感', sub: 'AIR', min: 0, max: 100, step: 1, fmt: (v) => `${v}%` },
    { key: 'balance', label: '左右平衡', sub: 'BALANCE', min: -100, max: 100, step: 1, fmt: (v) => (v === 0 ? '居中' : v < 0 ? `左 ${-v}%` : `右 ${v}%`) },
  ];

function fxKnobTicksMarkup() {
    const cx = 44, cy = 44, r1 = 39.5, r2 = 43.5;
    let out = '';
    for (let i = 0; i <= 10; i++) {
      const a = ((-135 + i * 27) * Math.PI) / 180;
      const x1 = cx + Math.sin(a) * r1, y1 = cy - Math.cos(a) * r1;
      const x2 = cx + Math.sin(a) * r2, y2 = cy - Math.cos(a) * r2;
      out += `<line x1="${x1.toFixed(2)}" y1="${y1.toFixed(2)}" x2="${x2.toFixed(2)}" y2="${y2.toFixed(2)}"/>`;
    }
    return out;
  }

const FX_TONE_KEYS = ['bass', 'sub', 'treble', 'clarity'];

const FX_SPACE_KEYS = ['stereo', 'reverb', 'air', 'balance'];

function fxKnobHtml(key) {
    const d = FX_KNOBS.find((k) => k.key === key);
    if (!d) return '';
    return `<div class="fx-knob" role="slider" tabindex="0" data-fx-knob="${d.key}" aria-label="${deps.U.esc(d.label)}" aria-valuemin="${d.min}" aria-valuemax="${d.max}" aria-valuenow="0" title="上下拖动调节 · 双击归零">
      <div class="fx-knob-wrap">
        <svg class="fx-knob-ticks" viewBox="0 0 88 88" aria-hidden="true">${fxKnobTicksMarkup()}</svg>
        <span class="fx-knob-arc" aria-hidden="true"></span>
        <span class="fx-knob-cap" aria-hidden="true"><i></i></span>
      </div>
      <span class="fx-knob-val">—</span>
      <span class="fx-knob-name">${deps.U.esc(d.label)}</span>
      <span class="fx-knob-sub">${d.sub}</span>
    </div>`;
  }

function fxPresetsMarkup() {
    return Object.keys(deps.Engine.PRESETS)
      .map((k) => `<button class="fx-preset" type="button" data-fx-preset="${k}">${deps.U.esc(deps.Engine.PRESETS[k].name)}</button>`)
      .join('');
  }

function fxFadersMarkup() {
    return deps.Engine.BANDS.map(
      (_f, i) => `<div class="fx-fader">
        <span class="fx-fader-val" data-fx-band-val="${i}">0</span>
        <div class="fx-fader-slot">
          <input class="fx-fader-input" type="range" min="-12" max="12" step="1" value="0" data-fx-band="${i}" aria-label="${deps.EQ_FREQ_LABELS[i]}Hz 增益" orient="vertical">
        </div>
        <span class="fx-fader-freq">${deps.EQ_FREQ_LABELS[i]}</span>
      </div>`
    ).join('');
  }

function fxPreampMarkup() {
    return `<div class="fx-preamp-row">
      <span class="fx-preamp-label">前级</span>
      <input class="fx-preamp-range" data-fx-preamp type="range" min="-12" max="12" step="0.5" value="0" aria-label="前级增益">
      <span class="fx-preamp-val" data-fx-preamp-val>0.0 dB</span>
    </div>`;
  }

function fxLimiterMarkup() {
    return `<div class="fx-limiter">
      <div class="fx-limiter-text">
        <b>防削波限幅</b>
        <small>大音量自动压低峰值，避免破音</small>
      </div>
      <button class="fx-switch on" data-fx-limiter type="button" role="switch" aria-checked="true" aria-label="防削波限幅"><span></span></button>
    </div>`;
  }

function hydrateFxDeck(root) {
    if (!root) return;
    const tone = deps.$('[data-fx-knobs="tone"]', root);
    if (tone) tone.innerHTML = FX_TONE_KEYS.map(fxKnobHtml).join('');
    const space = deps.$('[data-fx-knobs="space"]', root);
    if (space) space.innerHTML = FX_SPACE_KEYS.map(fxKnobHtml).join('');
    const presets = deps.$('[data-fx-presets]', root);
    if (presets) presets.innerHTML = fxPresetsMarkup();
    const faders = deps.$('[data-fx-faders]', root);
    if (faders) faders.innerHTML = fxFadersMarkup();
  }

function fxDeckMarkup() {
    return `
      <div class="fx-deck-top">
        <div class="fx-deck-brand">
          <span class="fx-deck-badge">FX DECK</span>
          <span class="fx-deck-title">音色 · 声场 · 十段均衡器</span>
        </div>
        <button class="fx-reset-mini" data-fx-reset type="button" title="重置全部音效">重置全部</button>
      </div>
      <div class="fx-deck-pair">
        <section class="fx-section">
          <div class="fx-sec-head"><b>音色</b><small>TONE · 拖动旋钮 / 双击归零</small></div>
          <div class="fx-knob-grid" data-fx-knobs="tone"></div>
        </section>
        <section class="fx-section">
          <div class="fx-sec-head"><b>声场</b><small>SPACE · 宽度 / 混响 / 空气感 / 平衡</small></div>
          <div class="fx-knob-grid" data-fx-knobs="space"></div>
        </section>
      </div>
      <section class="fx-section fx-eq-section fx-deck-eq">
        <div class="fx-sec-head"><b>十段均衡器</b><small>GRAPHIC EQ · 31Hz – 16kHz · ±12dB</small></div>
        <div class="fx-presets" data-fx-presets></div>
        <div class="fx-faders" data-fx-faders></div>
        ${fxPreampMarkup()}
      </section>
      <div class="fx-foot fx-deck-foot">${fxLimiterMarkup()}</div>
      <div id="setPeaceCard" class="peace-card"></div>`;
  }

function buildNpFxPanel() {
    if (deps.state.fxBuilt) return;
    const body = deps.$('#npFxBody');
    if (!body) return;
    body.innerHTML = `
      <div class="fx-top">
        <div class="fx-power">
          <span class="fx-power-label">音效引擎</span>
          <button class="fx-switch on" data-fx-toggle type="button" role="switch" aria-checked="true" aria-label="开启或关闭音效"><span></span></button>
          <span class="fx-power-state" data-fx-state>已开启</span>
        </div>
        <button class="fx-reset-mini" data-fx-reset type="button" title="重置全部音效">重置</button>
      </div>
      <div class="fx-note">独占直通输出时由声卡原声输出，不经过此处处理。</div>
      <div class="fx-loudness-quick">
        <div class="fx-power">
          <span class="fx-power-label">智能响度均衡（歌词页快捷开关）</span>
          <button class="fx-switch" data-loudness-quick type="button" role="switch" aria-checked="true" aria-label="开启或关闭智能响度均衡"><span></span></button>
        </div>
        <span class="fx-power-state" data-loudness-state>已开启 · 非位完美处理</span>
      </div>
      <div class="fx-note" data-loudness-note>参考响度约 -14 LUFS，正增益封顶 +6dB；开启后属于非位完美处理，独占 / 原生直通自动旁路。</div>
      <section class="fx-section">
        <div class="fx-sec-head"><b>音色</b><small>TONE · 拖动旋钮 / 双击归零</small></div>
        <div class="fx-knob-grid" data-fx-knobs="tone"></div>
      </section>
      <section class="fx-section">
        <div class="fx-sec-head"><b>声场</b><small>SPACE · 宽度 / 混响 / 空气感 / 平衡</small></div>
        <div class="fx-knob-grid" data-fx-knobs="space"></div>
      </section>
      <section class="fx-section fx-eq-section">
        <div class="fx-sec-head"><b>十段均衡器</b><small>GRAPHIC EQ · 31Hz – 16kHz · ±12dB</small></div>
        <div class="fx-presets" data-fx-presets></div>
        <div class="fx-faders" data-fx-faders></div>
        ${fxPreampMarkup()}
      </section>
      <div class="fx-foot">${fxLimiterMarkup()}</div>
      <div class="peace-mini" id="npPeaceMini"></div>`;
    hydrateFxDeck(body);
    deps.bindFxEvents(body);
    deps.state.fxBuilt = true;
  }

function renderFxScope(root) {
    if (!root) return;
    const eq = deps.ensureEq();
    const enabled = eq.enabled !== false;
    root.classList.toggle('fx-off', !enabled);
    deps.$$('[data-fx-toggle]', root).forEach((toggle) => {
      toggle.classList.toggle('on', enabled);
      toggle.setAttribute('aria-checked', String(enabled));
    });
    deps.$$('[data-fx-state]', root).forEach((st) => {
      st.textContent = enabled ? '已开启' : '已关闭';
      st.classList.toggle('off', !enabled);
    });
    deps.$$('[data-fx-knob]', root).forEach((el) => {
      const d = FX_KNOBS.find((k) => k.key === el.dataset.fxKnob);
      if (!d) return;
      const v = Math.max(d.min, Math.min(d.max, Number(eq[d.key]) || 0));
      const p = (v - d.min) / (d.max - d.min);
      el.style.setProperty('--ang', `${(-135 + p * 270).toFixed(1)}deg`);
      el.style.setProperty('--arc', `${(p * 270).toFixed(1)}deg`);
      el.setAttribute('aria-valuenow', String(v));
      el.setAttribute('aria-valuetext', d.fmt(v));
      const val = deps.$('.fx-knob-val', el);
      if (val) val.textContent = d.fmt(v);
    });
    deps.$$('[data-fx-preset]', root).forEach((b) => b.classList.toggle('active', b.dataset.fxPreset === eq.preset));
    deps.$$('[data-fx-band]', root).forEach((sl) => {
      const i = Number(sl.dataset.fxBand);
      const v = eq.bands[i] || 0;
      if (sl.value !== String(v)) sl.value = String(v);
      sl.style.setProperty('--p', `${((v + 12) / 24) * 100}%`);
      const lab = deps.$(`[data-fx-band-val="${i}"]`, root);
      if (lab) {
        lab.textContent = v > 0 ? `+${v}` : String(v);
        lab.classList.toggle('pos', v > 0);
        lab.classList.toggle('neg', v < 0);
      }
    });
    const pre = deps.$('[data-fx-preamp]', root);
    if (pre) {
      const pv = eq.preamp || 0;
      if (pre.value !== String(pv)) pre.value = String(pv);
      pre.style.setProperty('--p', `${((pv + 12) / 24) * 100}%`);
    }
    deps.$$('[data-fx-preamp-val]', root).forEach((el) => {
      el.textContent = `${deps.fmtDb(eq.preamp)} dB`;
    });
    deps.$$('[data-fx-limiter]', root).forEach((lim) => {
      const on = eq.limiter !== false;
      lim.classList.toggle('on', on);
      lim.setAttribute('aria-checked', String(on));
    });
    deps.renderPeaceMini(root);
  }

  return {
    FX_KNOBS,
    buildNpFxPanel,
    fxDeckMarkup,
    hydrateFxDeck,
    renderFxScope,
  };
}
