/* 桌面悬浮小组件：把主窗口收进托盘后，在桌面悬浮一条可拖动的小型播放控制条 */
define({
  onEnable(api) {
    var self = this;
    var w = window.sona && window.sona.widget;
    if (!w) {
      api.toast('当前版本不支持桌面悬浮小组件', 'err');
      return;
    }
    this._opacity = Number(api.storage.get('opacity', 100)) || 100;
    Promise.resolve(w.setEnabled(true)).then(function (r) {
      if (r && r.ok) api.toast('桌面悬浮小组件已开启：收进托盘后显示在桌面', 'ok', null, 2200);
    }).catch(function () {});
    Promise.resolve(w.setOptions({ opacity: Math.max(0.55, Math.min(1, self._opacity / 100)) })).catch(function () {});

    this._panelOff = api.panel({
      title: '小组件设置',
      render: function (body) {
        self._render(body, api, w);
      },
    });
  },

  onDisable(api) {
    var w = window.sona && window.sona.widget;
    if (w) { try { var p = w.setEnabled(false); if (p && p.catch) p.catch(function () {}); } catch (e) { /* ignore */ } }
    if (typeof this._panelOff === 'function') {
      try { this._panelOff(); } catch (e) { /* ignore */ }
      this._panelOff = null;
    }
  },

  _render(body, api, w) {
    var self = this;
    var op = Math.max(55, Math.min(100, Math.round(Number(this._opacity) || 100)));
    body.innerHTML =
      '<div class="dw-panel">' +
        '<div class="dw-row">' +
          '<span class="dw-label">不透明度</span>' +
          '<input class="dw-range" type="range" min="55" max="100" step="1" value="' + op + '" aria-label="小组件不透明度">' +
          '<span class="dw-val">' + op + '%</span>' +
        '</div>' +
        '<div class="dw-row dw-actions">' +
          '<button class="dw-btn" type="button" data-dw-act="reset">复位到右下角</button>' +
          '<span class="dw-hint">收进托盘 / 最小化时悬浮显示，回到主界面自动隐藏</span>' +
        '</div>' +
      '</div>';
    var range = body.querySelector('.dw-range');
    var val = body.querySelector('.dw-val');
    if (range) {
      range.addEventListener('input', function () {
        var n = Math.max(55, Math.min(100, Number(range.value) || 100));
        self._opacity = n;
        api.storage.set('opacity', n);
        if (val) val.textContent = n + '%';
        try {
          var p = w.setOptions({ opacity: n / 100 });
          if (p && p.catch) p.catch(function () {});
        } catch (e) { /* ignore */ }
      });
    }
    var reset = body.querySelector('[data-dw-act="reset"]');
    if (reset) {
      reset.addEventListener('click', function () {
        try {
          var p = w.setOptions({ resetPos: true });
          if (p && p.catch) p.catch(function () {});
        } catch (e) { /* ignore */ }
        api.toast('小组件位置已复位', 'ok', null, 1800);
      });
    }
  },
});