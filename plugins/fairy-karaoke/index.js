/* 卡拉 OK · 人声分离插件（6.10.0）
 * 复用音效引擎内新增的独立 karaokeMidBus / karaokeSideBus（window.FairyKaraoke）做实时 M/S 中置抵消与配比。
 * 控件同时注入：主界面播放栏「更多」(#pbMoreMenu) 与歌词界面「更多」菜单网格。
 */
(function () {
  var karaokeCleanup = null;
  var MIC_SVG = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/></svg>';

  define({
    onEnable: function (api) {
      var OWNER = api.id;
      var saved = (api.storage && api.storage.get('cfg', null)) || { mode: 'off', vocalPct: 100, bgPct: 100 };
      var cfg = {
        mode: saved.mode || 'off',
        vocalPct: saved.vocalPct !== undefined ? Number(saved.vocalPct) : 100,
        bgPct: saved.bgPct !== undefined ? Number(saved.bgPct) : 100,
      };
      var modal = null;
      var injectTimer = 0;

      function applyToEngine() {
        try {
          window.dispatchEvent(new CustomEvent('fairy-karaoke-cmd', {
            detail: { mode: cfg.mode, vocalPct: cfg.vocalPct, bgPct: cfg.bgPct },
          }));
        } catch (e) { /* ignore */ }
      }

      function persist() {
        try { if (api.storage) api.storage.set('cfg', { mode: cfg.mode, vocalPct: cfg.vocalPct, bgPct: cfg.bgPct }); } catch (e) { /* ignore */ }
      }

      function presetSummary() {
        if (cfg.mode === 'off') return '原声';
        if (cfg.vocalPct <= 5) return '伴奏';
        if (cfg.vocalPct < 80) return '轻人声';
        return '定制';
      }

      function updateMenuBadges() {
        var label = '卡拉OK' + (cfg.mode === 'off' ? '' : ' · ' + presetSummary());
        document.querySelectorAll('[data-fk-menu="1"] .fk-label').forEach(function (el) { el.textContent = label; });
      }

      function buildItem(tag, cls) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = cls;
        b.setAttribute('data-fk-menu', '1');
        b.setAttribute('data-fp-owner', OWNER);
        b.innerHTML = '<span class="fk-ic">' + MIC_SVG + '</span><span class="fk-label">卡拉OK</span>';
        b.addEventListener('click', function (e) {
          e.stopPropagation();
          openModal();
        });
        return b;
      }

      function injectMenus() {
        // 1) 主界面播放栏「更多」菜单
        var pbMenu = document.getElementById('pbMoreMenu');
        if (pbMenu && !pbMenu.querySelector('[data-fk-menu]')) {
          var item = buildItem('button', 'pb-more-item');
          pbMenu.appendChild(item);
        }
        // 2) 歌词界面「更多」菜单：优先与 #npSpeedBtn 同级网格保持一致结构
        var speedBtn = document.getElementById('npSpeedBtn');
        if (speedBtn && speedBtn.parentNode) {
          var grid = speedBtn.parentNode;
          if (!grid.querySelector('[data-fk-menu]')) {
            var sample = grid.querySelector('.np-more-item') || speedBtn;
            var npItem = buildItem('button', sample.className || 'np-more-item');
            // 复用原按钮内的文本标签 span 结构，保持网格排版完全一致
            var refLabel = sample.querySelector('.np-more-label, span:not(.ic)');
            var lab = npItem.querySelector('.fk-label');
            if (refLabel && refLabel.className && lab) lab.className = refLabel.className + ' fk-label';
            grid.appendChild(npItem);
          }
        }
        updateMenuBadges();
      }

      function openModal() {
        closeModal();
        modal = document.createElement('div');
        modal.className = 'fk-mask';
        modal.setAttribute('data-fp-owner', OWNER);
        modal.innerHTML = '' +
          '<div class="fk-card" role="dialog" aria-modal="true" aria-label="卡拉OK 人声与背景调节">' +
          '  <div class="fk-head"><h3>' + MIC_SVG + '<span>卡拉OK · 人声分离</span></h3><button type="button" class="fk-btn" data-fk-close="1">关闭</button></div>' +
          '  <p class="fk-sub">实时分离歌曲中的人声与背景伴奏，可自由调节人声大小与背景声比例。</p>' +
          '  <div class="fk-presets">' +
          '    <button type="button" class="fk-preset" data-fk-preset="off"><b>原声</b><span>恢复原始效果</span></button>' +
          '    <button type="button" class="fk-preset" data-fk-preset="instrumental"><b>卡拉 OK 伴奏</b><span>消除人声留伴奏</span></button>' +
          '    <button type="button" class="fk-preset" data-fk-preset="vocal"><b>人声突出</b><span>伴奏压低突出人声</span></button>' +
          '  </div>' +
          '  <div class="fk-slider-row">' +
          '    <div class="fk-slider-head"><span>人声大小</span><output id="fkVocalOut">' + Math.round(cfg.vocalPct) + '%</output></div>' +
          '    <input type="range" class="fk-range" id="fkVocalRange" min="0" max="150" step="1" value="' + Math.round(cfg.vocalPct) + '">' +
          '  </div>' +
          '  <div class="fk-slider-row">' +
          '    <div class="fk-slider-head"><span>背景伴奏声大小</span><output id="fkBgOut">' + Math.round(cfg.bgPct) + '%</output></div>' +
          '    <input type="range" class="fk-range" id="fkBgRange" min="0" max="150" step="1" value="' + Math.round(cfg.bgPct) + '">' +
          '  </div>' +
          '  <div class="fk-note">原理：立体声信号做 Mid/Side 矩阵分解后独立缩放中置（人声主集中区）与两侧（背景伴奏区）增益，即时无延迟生效。立体声且人声居中的歌曲分离效果最佳；独占直通声卡输出时不经过音效链。一起听推流保持原始歌曲不受影响。</div>' +
          '  <div class="fk-foot"><button type="button" class="fk-btn" id="fkResetBtn">重置原声</button><button type="button" class="fk-btn fk-primary" data-fk-close="1">完成</button></div>' +
          '</div>';
        document.body.appendChild(modal);

        function syncUi() {
          modal.querySelector('#fkVocalRange').value = String(Math.round(cfg.vocalPct));
          modal.querySelector('#fkBgRange').value = String(Math.round(cfg.bgPct));
          modal.querySelector('#fkVocalOut').textContent = Math.round(cfg.vocalPct) + '%';
          modal.querySelector('#fkBgOut').textContent = Math.round(cfg.bgPct) + '%';
          modal.querySelectorAll('[data-fk-preset]').forEach(function (b) {
            var p = b.dataset.fkPreset;
            var on = (p === 'off' && cfg.mode === 'off')
              || (p === 'instrumental' && cfg.vocalPct <= 5 && cfg.bgPct >= 95)
              || (p === 'vocal' && cfg.vocalPct >= 105 && cfg.bgPct < 70);
            b.classList.toggle('is-active', on);
          });
          updateMenuBadges();
        }

        modal.addEventListener('click', function (e) {
          if (e.target === modal || (e.target.closest && e.target.closest('[data-fk-close]'))) { closeModal(); return; }
          var pb = e.target.closest('[data-fk-preset]');
          if (pb) {
            var p = pb.dataset.fkPreset;
            if (p === 'off') { cfg = { mode: 'off', vocalPct: 100, bgPct: 100 }; }
            else if (p === 'instrumental') { cfg = { mode: 'instrumental', vocalPct: 0, bgPct: 115 }; }
            else if (p === 'vocal') { cfg = { mode: 'vocal', vocalPct: 120, bgPct: 58 }; }
            applyToEngine(); persist(); syncUi();
            return;
          }
          if (e.target && e.target.id === 'fkResetBtn') {
            cfg = { mode: 'off', vocalPct: 100, bgPct: 100 };
            applyToEngine(); persist(); syncUi();
          }
        });

        modal.querySelector('#fkVocalRange').addEventListener('input', function (ev) {
          cfg.vocalPct = Number(ev.target.value);
          if (cfg.mode !== 'off') cfg.mode = 'custom';
          else if (cfg.vocalPct !== 100) cfg.mode = 'custom';
          applyToEngine(); persist(); syncUi();
        });
        modal.querySelector('#fkBgRange').addEventListener('input', function (ev) {
          cfg.bgPct = Number(ev.target.value);
          cfg.mode = 'custom';
          applyToEngine(); persist(); syncUi();
        });
        syncUi();
      }

      function closeModal() {
        if (modal && modal.parentNode) modal.parentNode.removeChild(modal);
        modal = null;
      }

      function onKey(e) {
        if (e.key === 'Escape' && modal) {
          e.preventDefault();
          e.stopPropagation();
          closeModal();
        }
      }
      document.addEventListener('keydown', onKey, true);

      applyToEngine();
      injectMenus();
      injectTimer = setInterval(function () { if (!document.hidden) injectMenus(); }, 4200);
      var offMenuClick = function (ev) {
        var t = ev && ev.target && ev.target.closest ? ev.target : null;
        if (t && (t.closest('#npMoreBtn') || t.closest('#pbMoreBtn'))) setTimeout(injectMenus, 60);
      };
      document.addEventListener('click', offMenuClick);

      var offTrack = api.on('track', function () { applyToEngine(); });

      karaokeCleanup = function () {
        clearInterval(injectTimer);
        try { offTrack(); } catch (e) { /* ignore */ }
        document.removeEventListener('keydown', onKey, true);
        closeModal();
        document.querySelectorAll('[data-fk-menu]').forEach(function (el) {
          if (el.parentNode) el.parentNode.removeChild(el);
        });
        try { document.removeEventListener('click', offMenuClick); } catch (e) { /* ignore */ }
        try { window.dispatchEvent(new CustomEvent('fairy-karaoke-cmd', { detail: { mode: 'off', vocalPct: 100, bgPct: 100 } })); } catch (e) { /* ignore */ }
      };
    },
    onDisable: function () {
      if (karaokeCleanup) {
        try { karaokeCleanup(); } catch (e) { /* ignore */ }
        karaokeCleanup = null;
      }
    }
  });
})();
