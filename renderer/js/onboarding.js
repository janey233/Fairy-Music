/* Fairy Music 全新精致引导页（6.10.17 · v2 引导流程）
 * 6 步：语言包选择 → 外观实时调节 → 功能导览 → 选择性开启功能 → 界面图标说明 → 5 秒阅读开源用户协议。
 * 通过 JS 注入 <style>（不占用 10 个 CSS 构建预算文件），不使用 backdrop-filter 与 emoji，图标用内联 SVG。
 */
(function () {
  'use strict';

  var LANGS = [
    { code: 'zh-CN', label: '简体中文', sub: '内置语言包', builtin: true },
    { code: 'zh-TW', label: '繁體中文', sub: '繁體 · 需下载', builtin: false },
    { code: 'en-US', label: 'English', sub: 'English', builtin: false },
    { code: 'ja-JP', label: '日本語', sub: 'にほんご', builtin: false },
    { code: 'ko-KR', label: '한국어', sub: '한국어', builtin: false },
    { code: 'es-ES', label: 'Español', sub: 'Español', builtin: false },
    { code: 'fr-FR', label: 'Français', sub: 'Français', builtin: false },
  ];

  var CSS = '' +
    '.fob-mask{position:fixed;inset:0;z-index:12500;display:flex;align-items:center;justify-content:center;background:radial-gradient(120% 90% at 20% 10%,rgba(48,32,68,0.55),rgba(8,10,18,0.78));font-family:inherit}' +
    '.fob-card{position:relative;width:min(880px,94vw);max-height:91vh;display:flex;flex-direction:column;border-radius:26px;overflow:hidden;' +
    'background:linear-gradient(155deg,rgba(32,36,52,0.97),rgba(20,23,34,0.98));color:#eef1f8;' +
    'border:1px solid rgba(255,255,255,0.13);box-shadow:0 40px 110px rgba(0,0,0,0.55),inset 0 1px 0 rgba(255,255,255,0.1);' +
    'animation:fobIn 0.42s cubic-bezier(0.2,0.9,0.3,1)}' +
    '.fob-card::before{content:"";position:absolute;inset:0;pointer-events:none;' +
    'background:radial-gradient(420px 260px at 8% 0%,rgba(var(--accent-rgb,232,92,128),0.24),transparent 70%),radial-gradient(380px 260px at 96% 100%,rgba(var(--accent-2-rgb,110,150,255),0.2),transparent 70%)}' +
    '@keyframes fobIn{from{opacity:0;transform:translateY(22px) scale(0.96)}to{opacity:1;transform:translateY(0) scale(1)}}' +
    '.fob-top{position:relative;display:flex;align-items:center;justify-content:space-between;padding:22px 28px 12px;gap:16px}' +
    '.fob-brand{display:flex;align-items:center;gap:11px}' +
    '.fob-logo{width:36px;height:36px;border-radius:11px;display:flex;align-items:center;justify-content:center;background:linear-gradient(135deg,var(--accent,#e85c80),#8b5cf6);color:#fff;box-shadow:0 8px 20px rgba(var(--accent-rgb,232,92,128),0.32)}' +
    '.fob-brand b{font-size:16px;letter-spacing:.4px;display:block}.fob-brand span{font-size:12px;opacity:.62}' +
    '.fob-skip{border:none;background:rgba(255,255,255,0.06);color:rgba(238,241,248,0.76);border-radius:10px;padding:7px 12px;font-size:12px;cursor:pointer;transition:background .18s}' +
    '.fob-skip:hover{background:rgba(255,255,255,0.12);color:#fff}' +
    '.fob-steps{position:relative;display:flex;gap:8px;padding:4px 28px 14px}' +
    '.fob-step-pill{flex:1;min-width:0;display:flex;align-items:center;justify-content:center;gap:6px;padding:8px 6px;border-radius:12px;background:rgba(255,255,255,0.04);font-size:12px;color:rgba(238,241,248,0.5);transition:all .25s ease;white-space:nowrap}' +
    '.fob-step-pill i{font-style:normal;width:20px;height:20px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;background:rgba(255,255,255,0.08);font-size:11px;flex:none}' +
    '.fob-step-pill.is-cur{background:rgba(var(--accent-rgb,232,92,128),0.16);color:#fff;box-shadow:inset 0 0 0 1px rgba(var(--accent-rgb,232,92,128),0.35)}' +
    '.fob-step-pill.is-cur i{background:var(--accent,#e85c80);color:#fff}' +
    '.fob-step-pill.is-done{color:rgba(238,241,248,0.8)}.fob-step-pill.is-done i{background:rgba(var(--accent-rgb,232,92,128),0.45);color:#fff}' +
    '.fob-body{position:relative;padding:6px 28px 14px;overflow-y:auto;min-height:330px}' +
    '.fob-pane{animation:fobPane .34s cubic-bezier(0.2,0.85,0.3,1)}' +
    '@keyframes fobPane{from{opacity:0;transform:translateX(14px)}to{opacity:1;transform:translateX(0)}}' +
    '.fob-h{font-size:21px;font-weight:700;margin:0 0 6px;letter-spacing:.3px}' +
    '.fob-p{font-size:13px;line-height:1.6;opacity:.68;margin:0 0 18px}' +
    '.fob-lang-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}' +
    '.fob-lang{padding:14px;border-radius:14px;border:1px solid rgba(255,255,255,0.1);background:rgba(255,255,255,0.035);cursor:pointer;text-align:left;color:inherit;transition:all .18s ease}' +
    '.fob-lang:hover{background:rgba(255,255,255,0.08);transform:translateY(-2px)}' +
    '.fob-lang.is-on{border-color:var(--accent,#e85c80);background:rgba(var(--accent-rgb,232,92,128),0.16);box-shadow:0 6px 22px rgba(var(--accent-rgb,232,92,128),0.16)}' +
    '.fob-lang b{display:block;font-size:15px;margin-bottom:4px}.fob-lang small{display:block;font-size:11px;opacity:.66}' +
    '.fob-lang .fob-dl{margin-top:10px;display:inline-block;font-size:11px;padding:3px 9px;border-radius:8px;background:rgba(255,255,255,0.09);color:var(--accent,#ff8fa8)}' +
    '.fob-opt-label{font-size:13px;font-weight:600;margin:14px 0 8px;opacity:.88}' +
    '.fob-chips{display:flex;flex-wrap:wrap;gap:8px}' +
    '.fob-chip{border:1px solid rgba(255,255,255,0.13);background:rgba(255,255,255,0.05);color:inherit;padding:8px 14px;border-radius:10px;font-size:12.5px;cursor:pointer;transition:all .16s}' +
    '.fob-chip:hover{background:rgba(255,255,255,0.1)}.fob-chip.is-on{background:var(--accent,#e85c80);border-color:transparent;color:#fff;font-weight:600}' +
    '.fob-skins{display:grid;grid-template-columns:repeat(2,1fr);gap:9px}' +
    '.fob-skin-card{position:relative;border:1.5px solid rgba(255,255,255,0.12);background:rgba(255,255,255,0.045);color:inherit;border-radius:12px;padding:8px 9px;cursor:pointer;text-align:left;transition:border-color .16s,background .16s,transform .16s}' +
    '.fob-skin-card:hover{border-color:rgba(255,255,255,0.28);background:rgba(255,255,255,0.08)}.fob-skin-card.is-on{border-color:var(--accent,#e85c80);background:rgba(var(--accent-rgb,232,92,128),0.13)}' +
    '.fob-skin-bar{display:block;height:16px;border-radius:7px;margin-bottom:7px;box-shadow:inset 0 0 0 1px rgba(255,255,255,0.18)}' +
    '.fob-skin-info{display:flex;align-items:center;justify-content:space-between;gap:6px}.fob-skin-info b{font-size:12.5px;font-weight:600}' +
    '.fob-skin-tick{display:none;width:16px;height:16px;border-radius:50%;background:var(--accent,#e85c80);color:#fff;align-items:center;justify-content:center}.fob-skin-card.is-on .fob-skin-tick{display:inline-flex}' +
    '.fob-tour-grid{display:grid;grid-template-columns:1fr 1fr;gap:12px}' +
    '.fob-tour-item{border-radius:16px;padding:16px;background:rgba(255,255,255,0.045);border:1px solid rgba(255,255,255,0.09)}' +
    '.fob-tour-ic{width:40px;height:40px;border-radius:12px;display:flex;align-items:center;justify-content:center;background:rgba(var(--accent-rgb,232,92,128),0.16);color:var(--accent,#ff8fa8);margin-bottom:10px}' +
    '.fob-tour-item b{font-size:14px;display:block;margin-bottom:5px}.fob-tour-item p{margin:0;font-size:12px;line-height:1.55;opacity:.66}' +
    '.fob-glyph-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}' +
    '.fob-glyph{display:flex;align-items:flex-start;gap:10px;padding:12px;border-radius:13px;background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.085);min-width:0}' +
    '.fob-glyph-ic{flex:none;width:34px;height:34px;border-radius:10px;display:flex;align-items:center;justify-content:center;color:var(--accent,#ff8fa8);background:rgba(var(--accent-rgb,232,92,128),0.15);box-shadow:inset 0 0 0 1px rgba(var(--accent-rgb,232,92,128),0.18)}' +
    '.fob-glyph-ic svg{width:18px;height:18px}' +
    '.fob-glyph b{display:block;font-size:12.5px;margin-bottom:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
    '.fob-glyph span{display:block;font-size:11px;line-height:1.5;opacity:.62}' +
    '.fob-glyph-note{margin-top:12px;padding:10px 12px;border-radius:11px;background:rgba(var(--accent-rgb,232,92,128),0.08);border:1px solid rgba(var(--accent-rgb,232,92,128),0.16);font-size:11.5px;line-height:1.6;opacity:.8}' +
    '.fob-feat-list{display:flex;flex-direction:column;gap:9px}' +
    '.fob-feat{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:12px 14px;border-radius:13px;background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.08);cursor:pointer}' +
    '.fob-feat:hover{background:rgba(255,255,255,0.075)}.fob-feat-tx b{display:block;font-size:13.5px;margin-bottom:3px}.fob-feat-tx span{font-size:11.5px;opacity:.62}' +
    '.fob-check{width:22px;height:22px;border-radius:7px;border:1.5px solid rgba(255,255,255,0.3);display:flex;align-items:center;justify-content:center;flex:none;color:transparent;transition:all .18s}' +
    '.fob-feat.is-checked .fob-check{background:var(--accent,#e85c80);border-color:transparent;color:#fff}' +
    '.fob-agree-box{max-height:235px;overflow-y:auto;padding:16px 18px;border-radius:14px;background:rgba(255,255,255,0.045);border:1px solid rgba(255,255,255,0.1);font-size:12.8px;line-height:1.75;color:rgba(238,241,248,0.88)}' +
    '.fob-agree-box p{margin:0 0 9px}.fob-agree-box b{color:#fff}' +
    '.fob-cd-bar{height:4px;border-radius:4px;background:rgba(255,255,255,0.08);overflow:hidden;margin:12px 0 4px}' +
    '.fob-cd-fill{height:100%;background:linear-gradient(90deg,var(--accent,#e85c80),#8b5cf6);width:0%;transition:width .1s linear}' +
    '.fob-foot{position:relative;display:flex;align-items:center;justify-content:space-between;padding:14px 28px 22px;gap:12px;border-top:1px solid rgba(255,255,255,0.07)}' +
    '.fob-foot-l{font-size:12px;opacity:.56}' +
    '.fob-foot-r{display:flex;gap:10px}' +
    '.fob-btn{border:1px solid rgba(255,255,255,0.14);background:rgba(255,255,255,0.06);color:inherit;padding:10px 20px;border-radius:12px;font-size:13px;font-weight:600;cursor:pointer;transition:all .18s}' +
    '.fob-btn:hover{background:rgba(255,255,255,0.12)}' +
    '.fob-btn.is-primary{background:linear-gradient(135deg,var(--accent,#e85c80),var(--accent-2,#9b6dff));border:none;color:#fff;box-shadow:0 8px 24px rgba(var(--accent-rgb,232,92,128),0.3)}' +
    '.fob-btn.is-primary:hover{filter:brightness(1.07);transform:translateY(-1px)}' +
    '.fob-btn:disabled{opacity:.48;cursor:not-allowed;transform:none;filter:none}' +
    '.fob-err{font-size:12px;color:#ff9aa8;margin-top:8px;min-height:16px}';

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; });
  }

  function noteSvg() {
    return '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l11-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/></svg>';
  }
  function iconSvg(kind) {
    var paths = {
      lang: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3.5 3 14.5 0 18M12 3c-3 3.5-3 14.5 0 18"/>',
      look: '<circle cx="12" cy="12" r="4"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M19.1 4.9L17 7M7 17l-2.1 2.1"/>',
      tour: '<rect x="3" y="4" width="18" height="14" rx="3"/><path d="M8 21h8M10 9l5 2-5 2z"/>',
      pick: '<path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>',
      doc: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h5"/>',
      grid: '<rect x="3" y="3" width="7" height="7" rx="1.6"/><rect x="14" y="3" width="7" height="7" rx="1.6"/><rect x="3" y="14" width="7" height="7" rx="1.6"/><rect x="14" y="14" width="7" height="7" rx="1.6"/>',
      home: '<path d="M3 11l9-8 9 8"/><path d="M5 10v10h14V10"/>',
      search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4.2-4.2"/>',
      library: '<path d="M4 4v16M9 4v16M14 5l6 15"/>',
      heart: '<path d="M12 21s-7.5-4.6-9.3-9.2C1.4 8.3 3.4 5 6.6 5c2 0 3.6 1.1 4.4 2.6C11.8 6.1 13.4 5 15.4 5c3.2 0 5.2 3.3 3.9 6.8C19.5 16.4 12 21 12 21z"/>',
      lyrics: '<path d="M4 6h16M4 11h12M4 16h8"/><path d="M19 14v5M19 19a2 2 0 1 0-2-2"/>',
      volume: '<path d="M4 9v6h4l5 4V5L8 9H4z"/><path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12"/>',
      more: '<circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/>',
      queue: '<path d="M4 6h12M4 12h12M4 18h8"/><path d="M18 15v6M15 18l3 3 3-3"/>',
      disc: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.5"/>',
      wave: '<path d="M2 12c3-8 6 8 9 0s6 8 11 0"/>',
      plug: '<rect x="4" y="4" width="7" height="7" rx="2"/><rect x="13" y="13" width="7" height="7" rx="2"/><path d="M11 7.5h4v9M7.5 11v4"/>',
      sync: '<path d="M17 2l4 4-4 4"/><path d="M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4"/><path d="M21 13v2a3 3 0 0 1-3 3H3"/>',
      check: '<path d="M5 12l4.5 4.5L19 7"/>',
    };
    return '<svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">' + (paths[kind] || paths.tour) + '</svg>';
  }

  var currentMask = null;

  function open(opts) {
    opts = opts || {};
    if (currentMask && currentMask.isConnected) currentMask.remove();
    var api = opts.api || (window.sona || {});
    var st = opts.settings || {};
    var i18n = opts.i18n || null;

    var langCode = st.uiLang || 'zh-CN';
    var optFlags = {
      aiCharAlign: st.aiCharAlign === true,
      biliSkipNonMusic: st.biliSkipNonMusic === true,
      chorusWave: st.chorusWave === true,
      heavyAutoGuard: st.heavyAutoGuard !== false,
      turntable: true,
      mv: true,
      karaoke: true,
    };
    var curStep = 0;
    var cdLeft = 5;
    var cdTimer = 0;
    var closed = false;

    var mask = document.createElement('div');
    mask.className = 'fob-mask';
    currentMask = mask;
    if (!document.getElementById('fob-style-v2')) {
      var stEl = document.createElement('style');
      stEl.id = 'fob-style-v2';
      stEl.textContent = CSS;
      document.head.appendChild(stEl);
    }

    var STEP_DEFS = [
      { label: '语言', ic: 'lang' },
      { label: '外观', ic: 'look' },
      { label: '导览', ic: 'tour' },
      { label: '功能', ic: 'pick' },
      { label: '图标', ic: 'grid' },
      { label: '协议', ic: 'doc' },
    ];

    mask.innerHTML = '' +
      '<div class="fob-card" role="dialog" aria-modal="true" aria-label="Fairy Music 首次启动引导">' +
      '  <div class="fob-top">' +
      '    <div class="fob-brand"><span class="fob-logo">' + noteSvg() + '</span><div><b>Fairy Music</b><span>欢迎开启你的私人音乐空间</span></div></div>' +
      '    <button type="button" class="fob-skip" data-fob-skip="1">跳过导览直接读协议</button>' +
      '  </div>' +
      '  <div class="fob-steps" id="fobStepsBar">' + STEP_DEFS.map(function (s, i) {
        return '<div class="fob-step-pill" data-step-pill="' + i + '"><i>' + (i + 1) + '</i><span>' + s.label + '</span></div>';
      }).join('') + '</div>' +
      '  <div class="fob-body" id="fobBody"></div>' +
      '  <div class="fob-foot">' +
      '    <span class="fob-foot-l" id="fobFootHint"></span>' +
      '    <div class="fob-foot-r">' +
      '      <button type="button" class="fob-btn" id="fobPrevBtn">上一步</button>' +
      '      <button type="button" class="fob-btn is-primary" id="fobNextBtn">下一步</button>' +
      '    </div>' +
      '  </div>' +
      '</div>';

    document.body.appendChild(mask);
    var bodyEl = mask.querySelector('#fobBody');
    var prevBtn = mask.querySelector('#fobPrevBtn');
    var nextBtn = mask.querySelector('#fobNextBtn');
    var footHint = mask.querySelector('#fobFootHint');

    function preview(patch) {
      try { if (typeof opts.onPreview === 'function') opts.onPreview(patch); } catch (e) { /* ignore */ }
    }

    function renderPills() {
      mask.querySelectorAll('[data-step-pill]').forEach(function (el) {
        var i = Number(el.getAttribute('data-step-pill'));
        el.classList.toggle('is-cur', i === curStep);
        el.classList.toggle('is-done', i < curStep);
        var idxEl = el.querySelector('i');
        if (idxEl) idxEl.innerHTML = i < curStep ? iconSvg('check') : String(i + 1);
      });
    }

    function stopCountdown() {
      if (cdTimer) { clearInterval(cdTimer); cdTimer = 0; }
    }

    function render() {
      stopCountdown();
      renderPills();
      prevBtn.style.visibility = curStep === 0 ? 'hidden' : 'visible';
      nextBtn.disabled = false;
      footHint.textContent = '所有选项稍后都可以在「设置」中重新调整';

      if (curStep === 0) {
        bodyEl.innerHTML = '<div class="fob-pane"><h2 class="fob-h">选择界面语言</h2>' +
          '<p class="fob-p">简体中文已内置随软件附带；繁体中文、英语、日语、韩语、西语、法语需联网下载轻量词典包，下载后立即生效。</p>' +
          '<div class="fob-lang-grid">' + LANGS.map(function (l) {
            var on = langCode === l.code;
            return '<button type="button" class="fob-lang' + (on ? ' is-on' : '') + '" data-fob-lang="' + l.code + '">' +
              '<b>' + esc(l.label) + '</b><small>' + esc(l.sub) + '</small>' +
              '<span class="fob-dl" data-lang-badge="' + l.code + '">' + (l.builtin ? '内置可用' : (on ? '已下载使用中' : '点击下载并应用')) + '</span></button>';
          }).join('') + '</div><div class="fob-err" id="fobLangErr"></div></div>';
        nextBtn.textContent = '下一步：调节外观';
      } else if (curStep === 1) {
        var themes = [];
        try { if (window.FairyThemes && typeof window.FairyThemes.list === 'function') themes = window.FairyThemes.list().slice(0, 8); } catch (e) { themes = []; }
        bodyEl.innerHTML = '<div class="fob-pane"><h2 class="fob-h">调出你喜欢的第一眼</h2>' +
          '<p class="fob-p">点击下面的选项会实时预览软件外观，所见即所得。</p>' +
          '<div class="fob-opt-label">界面明暗模式</div><div class="fob-chips" id="fobThemeModeChips">' +
            '<button type="button" class="fob-chip' + (st.theme !== 'light' && st.theme !== 'dark' ? ' is-on' : '') + '" data-fob-theme="auto">跟随日出日落</button>' +
            '<button type="button" class="fob-chip' + (st.theme === 'light' ? ' is-on' : '') + '" data-fob-theme="light">浅色</button>' +
            '<button type="button" class="fob-chip' + (st.theme === 'dark' ? ' is-on' : '') + '" data-fob-theme="dark">深色</button>' +
          '</div>' +
          '<div class="fob-opt-label">主题风格（点击实时预览并保存）</div><div class="fob-skins">' + (themes.length ? themes : [{ id: 'glass', name: '玻璃风格', swatch: ['#15161a', '#e85c80', '#7c6cf6', '#f4f5f8'], active: true }]).map(function (t) {
            var sw = (t.swatch && t.swatch.length >= 2 ? t.swatch.slice(0, 4) : ['#15161a', '#8e8e93', '#ffffff']);
            while (sw.length < 4) sw.push(sw[sw.length - 1]);
            var bar = 'linear-gradient(90deg,' + sw[0] + ' 0 25%,' + sw[1] + ' 25% 50%,' + sw[2] + ' 50% 75%,' + sw[3] + ' 75% 100%)';
            var activeSkinId = '';
            try { activeSkinId = (window.FairyThemes && window.FairyThemes.getActive) ? window.FairyThemes.getActive() : (st.themeStyle || 'glass'); } catch (e) { activeSkinId = st.themeStyle || 'glass'; }
            var on = t.id === activeSkinId || t.active && activeSkinId === t.id;
            return '<button type="button" class="fob-skin-card' + (on ? ' is-on' : '') + '" data-fob-skin="' + esc(t.id) + '" role="radio" aria-checked="' + (on ? 'true' : 'false') + '">' +
              '<span class="fob-skin-bar" style="background:' + bar + '"></span>' +
              '<span class="fob-skin-info"><b>' + esc(t.name || t.id) + '</b><i class="fob-skin-tick" aria-hidden="true"><svg viewBox="0 0 16 16" width="10" height="10"><path d="M3 8.5l3 3 7-7" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg></i></span></button>';
          }).join('') + '</div>' +
          '<div class="fob-opt-label">歌词界面色调</div><div class="fob-chips">' +
            '<button type="button" class="fob-chip' + (st.npTone !== 'light' ? ' is-on' : '') + '" data-fob-nptone="dark">深色歌词界面</button>' +
            '<button type="button" class="fob-chip' + (st.npTone === 'light' ? ' is-on' : '') + '" data-fob-nptone="light">浅色封面渲染</button>' +
          '</div>' +
          '<div class="fob-opt-label">频谱动画（开启歌词页背景律动）</div><div class="fob-chips">' +
            [['bars', '律动柱'], ['halo', '光圈波纹'], ['orbit', '粒子环绕碰撞'], ['aurora', '丝线飘荡'], ['tunnel', '星尘隧道']].map(function (p) {
              return '<button type="button" class="fob-chip' + ((st.lyricsSpecStyle || 'bars') === p[0] ? ' is-on' : '') + '" data-fob-spec="' + p[0] + '">' + p[1] + '</button>';
            }).join('') +
          '</div></div>';
        nextBtn.textContent = '下一步：认识功能';
      } else if (curStep === 2) {
        bodyEl.innerHTML = '<div class="fob-pane"><h2 class="fob-h">两分钟看懂核心玩法</h2>' +
          '<p class="fob-p">软件已按 Windows 桌面使用习惯重新整理，常用功能都能在两步内找到。</p>' +
          '<div class="fob-tour-grid">' +
          '  <div class="fob-tour-item"><div class="fob-tour-ic">' + iconSvg('disc') + '</div><b>全网音乐与无限歌单推荐</b><p>聚合多平台搜索；首页「为你推荐」下方是封面堆叠式歌单广场，宽度与上方模块两端对齐，无限下滑不重复。「音乐库」整合收藏、自建歌单与「下载歌曲」，支持链接导入外部歌单。</p></div>' +
          '  <div class="fob-tour-item"><div class="fob-tour-ic">' + iconSvg('wave') + '</div><b>歌词、注音与卡拉 OK</b><p>日文注音覆盖假名与汉字且不误伤英文；支持简繁转换、智能逐字对齐、高潮波浪进度条。浅色歌词界面采用低过曝奶白面板，音量与播控不再出现多余方框。卡拉OK 在播放栏「更多」与歌词页「更多」中一键开启。</p></div>' +
          '  <div class="fob-tour-item"><div class="fob-tour-ic">' + iconSvg('plug') + '</div><b>唱片机封面与收起布局动画</b><p>封面形状新增真实拟物唱片机（落针摆臂、转速惯性与真实黑胶材质）；任何收起布局（经典、左栏、中轴、角落、舞台）都保持唱片机样式，展开与收起带流畅的 FLIP 位移缩放过渡。「看 MV」插件支持歌词背景播放无声 MV。</p></div>' +
          '  <div class="fob-tour-item"><div class="fob-tour-ic">' + iconSvg('sync') + '</div><b>账号管理与一起听</b><p>多平台登录、Fairy 跨设备同步与用户唯一凭证生成/刷新集中在「账号管理」卡片页，已登录平台优先展示并堆叠头像，更多未登录平台收纳展开；「一起听」与设备管理同处主播放栏，连接房客稳定可用。</p></div>' +
          '</div></div>';
        nextBtn.textContent = '下一步：定制功能';
      } else if (curStep === 3) {
        var feats = [
          ['heavyAutoGuard', '大型软件 / 游戏运行时自动减负', '每 25 秒低频识别外部高占用软件，自动降低装饰动画与流光负载，负荷消失后自动恢复'],
          ['chorusWave', '歌曲高潮点波浪进度条', '自动联网识别歌曲高潮区间，在主播放条上连成一道贴合圆弧的波浪（可开关）'],
          ['aiCharAlign', '智能逐字歌词对齐', '在本地分析音频能量包络对齐逐字时间戳，音频不上传；失败时自动按字重平滑分配'],
          ['biliSkipNonMusic', 'B站歌曲自动跳过非音乐片段', '参考社区标注自动跳过开场白与闲话（依赖公开标注数据，可在设置中关闭）'],
          ['turntable', '启用「真实唱片机」外观插件', '包含木质机箱、金属转盘与摆臂落针模型，可随时在封面形状中选择'],
          ['mv', '启用「看 MV」增强插件', '提供背景无声 MV 画面、画面暂停按钮与 MV 时长调节'],
          ['karaoke', '启用「卡拉 OK · 人声分离」插件', '支持消人声伴奏、人声突出与独立人声/背景大小滑块'],
        ];
        bodyEl.innerHTML = '<div class="fob-pane"><h2 class="fob-h">按需开启增强功能</h2>' +
          '<p class="fob-p">勾选你想要的功能，立即生效并保存为默认偏好。不需要的功能不开启，保持轻量运行。</p>' +
          '<div class="fob-feat-list">' + feats.map(function (f) {
            return '<div class="fob-feat' + (optFlags[f[0]] ? ' is-checked' : '') + '" data-fob-flag="' + f[0] + '" role="checkbox" aria-checked="' + (optFlags[f[0]] ? 'true' : 'false') + '" tabindex="0">' +
              '<div class="fob-feat-tx"><b>' + f[1] + '</b><span>' + f[2] + '</span></div><span class="fob-check">' + iconSvg('check') + '</span></div>';
          }).join('') + '</div></div>';
        nextBtn.textContent = '下一步：图标说明';
      } else if (curStep === 4) {
        var glyphs = [
          ['home', '首页', '推荐、每日推荐与平台歌单广场'],
          ['search', '搜索', '多平台聚合搜索歌曲、歌手与歌单'],
          ['library', '音乐库', '收藏、自建歌单、下载歌曲与本地音乐'],
          ['heart', '收藏', '点亮红心，加入喜欢与歌单'],
          ['lyrics', '桌面歌词', '悬浮歌词窗口，可切换桌面歌词显示'],
          ['queue', '播放队列', '查看接下来要播放的歌曲并拖动排序'],
          ['more', '更多', '卡拉 OK、倍速、定时与音效等工具入口'],
          ['volume', '音量', '调节音量与静音，也可切换输出设备'],
          ['grid', '设置', '主题、外观、歌词与插件等功能开关'],
        ];
        bodyEl.innerHTML = '<div class="fob-pane"><h2 class="fob-h">认识界面里的图标</h2>' +
          '<p class="fob-p">第一次打开软件时，先花十秒认一认常用按钮，之后就能更快找到想用的功能。</p>' +
          '<div class="fob-glyph-grid">' + glyphs.map(function (g) {
            return '<div class="fob-glyph"><span class="fob-glyph-ic">' + iconSvg(g[0]) + '</span><div><b>' + g[1] + '</b><span>' + g[2] + '</span></div></div>';
          }).join('') + '</div>' +
          '<div class="fob-glyph-note">左侧栏在鼠标移入时会自动展开，显示对应文字标签；右上角的悬浮按钮与播放栏「更多」里也使用同一套图标语言。忘记图标含义时，把鼠标停在按钮上就能看到文字提示。</div></div>';
        nextBtn.textContent = '下一步：用户协议';
      } else {
        footHint.textContent = '感谢阅读，祝你在 Fairy Music 找到喜欢的歌';
        bodyEl.innerHTML = '<div class="fob-pane"><h2 class="fob-h">用户同意与免责声明</h2>' +
          '<p class="fob-p">请完整阅读以下说明（倒计时结束后方可确认进入）。</p>' +
          '<div class="fob-agree-box">' +
          '<p><b>一、开源与免费性质</b><br>这是一款由个人开发者利用业余时间独立开发的<strong>开源、免费音乐软件</strong>（源码公开于 GitHub 项目仓库），仅供个人学习、技术研究与日常音乐收听使用，不以盈利为目的。</p>' +
          '<p><b>二、音乐内容与版权</b><br>本软件本身<strong>不托管、不存储、不分发任何受版权保护的音乐文件</strong>。所有音频流、歌词、封面与歌单信息均通过用户自行选择连接的第三方公开平台接口或用户本机文件获取，相关音乐、歌词与图片的著作权归原权利人及原平台所有。请尊重版权，并在条件允许时支持正版音乐。</p>' +
          '<p><b>三、使用规范</b><br>使用本软件时请遵守所在国家/地区的法律法规以及第三方平台的服务协议。请勿将本软件用于商业售卖、批量抓取、盗链分发或其他违反法律与平台规则的行为。</p>' +
          '<p><b>四、免责声明</b><br>本软件按「现状」免费提供，不作任何明示或默示的担保。因使用或无法使用本软件（包括但不限于第三方接口变更或失效、账号登录状态异常、网络波动、插件兼容问题、音频驱动或音效设置差异等）导致的任何数据、账号或其他直接或间接损失，<strong>开发者不承担任何法律责任</strong>。</p>' +
          '<p><b>五、协议生效</b><br>点击「我已阅读并同意」即表示你已充分理解并自愿接受上述全部内容。如不同意，请勿继续使用并卸载本软件。</p>' +
          '</div>' +
          '<div class="fob-cd-bar"><div class="fob-cd-fill" id="fobCdFill"></div></div>' +
          '<div class="fob-err" id="fobCdLabel">请阅读协议 · 倒计时 5 秒</div></div>';
        prevBtn.style.visibility = 'visible';
        nextBtn.textContent = '请阅读并等待 5 秒（5s）';
        nextBtn.disabled = true;
        cdLeft = 5;
        var startedAt = Date.now();
        var fillEl = mask.querySelector('#fobCdFill');
        var labelEl = mask.querySelector('#fobCdLabel');
        cdTimer = setInterval(function () {
          var elapsed = (Date.now() - startedAt) / 1000;
          var remain = Math.max(0, Math.ceil(5 - elapsed));
          if (fillEl) fillEl.style.width = Math.min(100, (elapsed / 5) * 100).toFixed(1) + '%';
          if (remain > 0) {
            nextBtn.textContent = '请阅读并等待 ' + remain + ' 秒（' + remain + 's）';
            if (labelEl) labelEl.textContent = '请阅读协议 · 倒计时 ' + remain + ' 秒';
          } else {
            stopCountdown();
            nextBtn.disabled = false;
            nextBtn.textContent = '我已阅读并同意，开启音乐之旅';
            if (labelEl) labelEl.textContent = '已完成阅读倒计时，点击下方按钮确认同意';
          }
        }, 100);
      }
    }

    function finish() {
      stopCountdown();
      closed = true;
      // 批量写入设置与插件开关
      var curThemeStyle = st.themeStyle;
      try { if (window.FairyThemes && window.FairyThemes.getActive) curThemeStyle = window.FairyThemes.getActive(); } catch (e) { /* ignore */ }
      var settingsPatch = Object.assign({}, optFlags.settingsPatch || {}, {
        uiLang: langCode,
        themeStyle: curThemeStyle || st.themeStyle || 'glass',
        aiCharAlign: optFlags.aiCharAlign,
        biliSkipNonMusic: optFlags.biliSkipNonMusic,
        chorusWave: optFlags.chorusWave,
        heavyAutoGuard: optFlags.heavyAutoGuard,
        onboardingDone: true,
        onbV2Done: true,
      });
      try {
        if (api && api.plugins && typeof api.plugins.setEnabled === 'function') {
          api.plugins.setEnabled('fairy-turntable', !!optFlags.turntable).catch(function () {});
          api.plugins.setEnabled('fairy-mv-video', !!optFlags.mv).catch(function () {});
          api.plugins.setEnabled('fairy-karaoke', !!optFlags.karaoke).catch(function () {});
        }
      } catch (e) { /* ignore */ }
      try { if (window.FairyKaraoke) window.FairyKaraoke.set({ mode: 'off', vocalPct: 100, bgPct: 100 }); } catch (e) {}
      try {
        if (typeof opts.onDone === 'function') opts.onDone(settingsPatch);
      } catch (e) { /* ignore */ }
      if (mask.parentNode) mask.parentNode.removeChild(mask);
      currentMask = null;
    }

    mask.addEventListener('click', function (e) {
      var target = e.target;
      if (!target || !target.closest) return;
      if (target.closest('[data-fob-skip]')) { curStep = 5; render(); return; }
      if (target.closest('#fobPrevBtn')) { if (curStep > 0) { curStep--; render(); } return; }
      if (target.closest('#fobNextBtn')) { if (curStep < 5) { curStep++; render(); } else if (!nextBtn.disabled) finish(); return; }

      var lb = target.closest('[data-fob-lang]');
      if (lb) {
        var code = lb.dataset.fobLang;
        var meta = LANGS.find(function (l) { return l.code === code; });
        var badge = mask.querySelector('[data-lang-badge="' + code + '"]');
        var errEl = mask.querySelector('#fobLangErr');
        if (meta && meta.builtin) {
          langCode = code;
          if (i18n) i18n.apply('zh-CN', { toast: false });
          render();
          return;
        }
        lb.disabled = true;
        if (badge) badge.textContent = '正在下载语言包…';
        if (errEl) errEl.textContent = '';
        var doApply = function () {
          if (!i18n) { langCode = code; render(); return; }
          return i18n.apply(code, { allowDownload: false, toast: false }).then(function (r) {
            if (r && r.ok) { langCode = code; render(); }
            else { if (badge) badge.textContent = '下载未完成 · 重试'; lb.disabled = false; }
          });
        };
        if (api && api.v610 && typeof api.v610.i18nFetch === 'function') {
          api.v610.i18nFetch(code).then(function (r) {
            if (r && r.ok) return doApply();
            if (badge) badge.textContent = '下载失败 · 点击重试';
            lb.disabled = false;
            if (errEl) errEl.textContent = '语言包下载失败：请检查网络连接（需访问 GitHub / jsDelivr）后重试。简体中文无需下载可继续使用。';
          }).catch(function () {
            if (badge) badge.textContent = '下载失败 · 点击重试';
            lb.disabled = false;
            if (errEl) errEl.textContent = '语言包下载失败，请稍后重试。';
          });
        } else doApply();
        return;
      }

      var tm = target.closest('[data-fob-theme]');
      if (tm) {
        var tv = tm.dataset.fobTheme;
        preview({ theme: tv });
        st.theme = tv;
        mask.querySelectorAll('[data-fob-theme]').forEach(function (b) { b.classList.toggle('is-on', b.dataset.fobTheme === tv); });
        return;
      }
      var sk = target.closest('[data-fob-skin]');
      if (sk) {
        var sid = sk.dataset.fobSkin;
        try {
          if (typeof opts.changeThemeStyle === 'function') opts.changeThemeStyle(sid);
          else if (window.FairyThemes && typeof window.FairyThemes.setActive === 'function') window.FairyThemes.setActive(sid);
        } catch (err) { /* ignore */ }
        st.themeStyle = sid;
        mask.querySelectorAll('[data-fob-skin]').forEach(function (b) {
          var on = b.dataset.fobSkin === sid;
          b.classList.toggle('is-on', on);
          b.setAttribute('aria-checked', on ? 'true' : 'false');
        });
        return;
      }
      var nt = target.closest('[data-fob-nptone]');
      if (nt) {
        var nv = nt.dataset.fobNptone;
        preview({ npTone: nv });
        st.npTone = nv;
        mask.querySelectorAll('[data-fob-nptone]').forEach(function (b) { b.classList.toggle('is-on', b.dataset.fobNptone === nv); });
        return;
      }
      var sp = target.closest('[data-fob-spec]');
      if (sp) {
        var sv = sp.dataset.fobSpec;
        preview({ lyricsSpec: true, lyricsSpecStyle: sv });
        st.lyricsSpecStyle = sv;
        mask.querySelectorAll('[data-fob-spec]').forEach(function (b) { b.classList.toggle('is-on', b.dataset.fobSpec === sv); });
        return;
      }
      var fl = target.closest('[data-fob-flag]');
      if (fl) {
        var k = fl.dataset.fobFlag;
        optFlags[k] = !optFlags[k];
        fl.classList.toggle('is-checked', !!optFlags[k]);
        fl.setAttribute('aria-checked', String(!!optFlags[k]));
      }
    });

    render();
  }

  window.FairyOnboarding = { open: open };
})();
