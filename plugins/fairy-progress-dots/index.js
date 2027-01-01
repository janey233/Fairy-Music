/* 播放条进度点样式插件（fairy-progress-dots）
 * 在「设置 → 插件」里为这个插件选择进度点样式：
 *   theme 主题菱形 / round 经典圆点 / ring 光环 / beam 光柱 / star 星芒 / pixel 像素方块 / vinyl 迷你黑胶 / custom 自定义 PNG
 * 样式只通过 html[data-pb-dot] 与 #pbArcDot 的 backgroundImage 生效，停用插件即恢复内置主题菱形。
 */
(function () {
  var STYLES = [
    { id: 'theme', name: '主题菱形', desc: '随主题变色' },
    { id: 'round', name: '经典圆点', desc: '封面配色圆点' },
    { id: 'ring', name: '光环', desc: '空心发光圆环' },
    { id: 'beam', name: '光柱', desc: '竖向发光条' },
    { id: 'star', name: '星芒', desc: '四角星闪光' },
    { id: 'pixel', name: '像素方块', desc: '硬朗方块' },
    { id: 'vinyl', name: '迷你黑胶', desc: '小黑胶唱片' },
    { id: 'custom', name: '自定义 PNG', desc: '导入自己的图片' },
  ];
  var PNG_MAGIC = [137, 80, 78, 71, 13, 10, 26, 10];
  var MAX_PNG_BYTES = 1024 * 1024;

  function isPngDataUrl(v) {
    return typeof v === 'string' && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(v);
  }
  function bytesToBase64(bytes) {
    var chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    var out = '';
    var len = bytes.length;
    for (var i = 0; i < len; i += 3) {
      var b0 = bytes[i];
      var b1 = i + 1 < len ? bytes[i + 1] : 0;
      var b2 = i + 2 < len ? bytes[i + 2] : 0;
      var tri = (b0 << 16) | (b1 << 8) | b2;
      out += chars[(tri >> 18) & 63] + chars[(tri >> 12) & 63];
      out += i + 1 < len ? chars[(tri >> 6) & 63] : '=';
      out += i + 2 < len ? chars[tri & 63] : '=';
    }
    return out;
  }

  var activeCleanup = null;
  define({
    onEnable: function (api) {
      var style = api.storage.get('style', 'theme');
      var image = api.storage.get('image', '');
      if (!STYLES.some(function (s) { return s.id === style; })) style = 'theme';
      if (!isPngDataUrl(image)) image = '';

      function effective() {
        return (style === 'custom' && image) ? 'custom' : (style === 'custom' ? 'theme' : style);
      }
      function apply() {
        var eff = effective();
        try { document.documentElement.setAttribute('data-pb-dot', eff); } catch (e) { /* ignore */ }
        try { document.documentElement.style.setProperty('--pbd-img', eff === 'custom' ? 'url("' + image + '")' : 'none'); } catch (e) { /* ignore */ }
        var dot = document.getElementById('pbArcDot');
        if (dot) {
          try { dot.style.backgroundImage = eff === 'custom' ? 'url("' + image + '")' : ''; } catch (e) { /* ignore */ }
        }
      }
      function toast(text, type) {
        try { if (typeof api.toast === 'function') api.toast(text, type || 'info', null, 1800); } catch (e) { /* ignore */ }
      }

      var ui = null;
      function refreshUi() {
        if (!ui || !ui.grid) return;
        var eff = effective();
        var items = ui.grid.querySelectorAll('.pbd-item');
        for (var i = 0; i < items.length; i++) {
          var on = items[i].getAttribute('data-pbd-style') === eff;
          items[i].classList.toggle('is-on', on);
          items[i].setAttribute('aria-pressed', on ? 'true' : 'false');
        }
        if (ui.prevCustom) {
          ui.prevCustom.innerHTML = image ? '<img src="' + image + '" alt="">' : '<span>PNG</span>';
        }
        if (ui.state) {
          ui.state.textContent = image ? '已导入 PNG 图片，可重新选择；透明底效果更好。' : '支持透明底 PNG（不超过 1MB），原图显示为进度点；未导入时会先用主题菱形。';
        }
        if (ui.clear) ui.clear.style.display = image ? '' : 'none';
      }
      function choose(id) {
        if (id === 'custom' && !image) {
          style = 'custom';
          api.storage.set('style', 'custom');
          if (ui && ui.file) { try { ui.file.value = ''; ui.file.click(); } catch (e) { /* ignore */ } }
          refreshUi();
          return;
        }
        style = id;
        api.storage.set('style', id);
        apply();
        refreshUi();
      }
      function handleFile(file) {
        if (!file) return;
        var name = String(file.name || '');
        var type = String(file.type || '');
        if (!(type === 'image/png' || /\.png$/i.test(name))) { toast('请选择 PNG 格式的图片', 'err'); return; }
        if (file.size > MAX_PNG_BYTES) { toast('PNG 图片过大（超过 1MB）', 'err'); return; }
        var reader = typeof file.arrayBuffer === 'function' ? file.arrayBuffer() : null;
        if (!reader) { toast('当前环境无法读取文件', 'err'); return; }
        reader.then(function (buf) {
          var bytes = new Uint8Array(buf);
          if (bytes.length < 8) { toast('PNG 文件内容为空', 'err'); return; }
          for (var k = 0; k < 8; k++) {
            if (bytes[k] !== PNG_MAGIC[k]) { toast('文件内容不是有效的 PNG 图片', 'err'); return; }
          }
          var dataUrl = 'data:image/png;base64,' + bytesToBase64(bytes);
          if (dataUrl.length > 1500000) { toast('PNG 图片过大，换一张小一点的 PNG 试试', 'err'); return; }
          image = dataUrl;
          style = 'custom';
          api.storage.set('image', dataUrl);
          api.storage.set('style', 'custom');
          apply();
          refreshUi();
          toast('已应用自定义进度点图片', 'ok');
        }).catch(function () { toast('读取图片失败', 'err'); });
      }

      var unpanel = api.panel({
        title: '播放条进度点样式',
        render: function (body) {
          try {
            var html = '<div class="pbd-panel"><div class="pbd-grid">';
            for (var i = 0; i < STYLES.length; i++) {
              var st = STYLES[i];
              var prev = st.id === 'custom'
                ? ('<span class="pbd-prev" data-shape="custom">' + (image ? '<img src="' + image + '" alt="">' : '<span>PNG</span>') + '</span>')
                : ('<span class="pbd-prev" data-shape="' + st.id + '"><i></i></span>');
              html += '<button type="button" class="pbd-item" data-pbd-style="' + st.id + '" aria-pressed="false">' + prev
                + '<span class="pbd-item-name">' + st.name + '</span><span class="pbd-item-desc">' + st.desc + '</span></button>';
            }
            html += '</div><div class="pbd-custom"><span class="pbd-custom-state"></span>'
              + '<button type="button" class="pbd-pick">导入 PNG 图片</button>'
              + '<button type="button" class="pbd-clear">清除图片</button>'
              + '<input type="file" accept="image/png,.png"></div></div>';
            body.innerHTML = html;
            var grid = body.querySelector('.pbd-grid');
            var stateEl = body.querySelector('.pbd-custom-state');
            var clearBtn = body.querySelector('.pbd-clear');
            var pickBtn = body.querySelector('.pbd-pick');
            var fileInp = body.querySelector('input[type="file"]');
            ui = { grid: grid, state: stateEl, clear: clearBtn, file: fileInp, prevCustom: body.querySelector('.pbd-prev[data-shape="custom"]') };
            var btns = body.querySelectorAll('.pbd-item');
            for (var k = 0; k < btns.length; k++) {
              (function (btn) {
                btn.addEventListener('click', function () { choose(btn.getAttribute('data-pbd-style')); });
              })(btns[k]);
            }
            pickBtn.addEventListener('click', function () { try { fileInp.value = ''; fileInp.click(); } catch (e) { /* ignore */ } });
            fileInp.addEventListener('change', function () {
              var f = fileInp.files && fileInp.files[0];
              if (f) handleFile(f);
              try { fileInp.value = ''; } catch (e) { /* ignore */ }
            });
            clearBtn.addEventListener('click', function () {
              image = '';
              if (style === 'custom') style = 'theme';
              api.storage.set('image', '');
              api.storage.set('style', style);
              apply();
              refreshUi();
              toast('已清除自定义进度点图片', 'info');
            });
            refreshUi();
          } catch (e) { /* ignore */ }
        },
      });

      apply();
      var offs = [];
      try {
        if (api.on) {
          offs.push(api.on('route', function (ev) { if (ev && ev.route === 'settings') apply(); }));
        }
      } catch (e) { /* ignore */ }

      activeCleanup = function () {
        try { if (unpanel) unpanel(); } catch (e) { /* ignore */ }
        try { document.documentElement.removeAttribute('data-pb-dot'); } catch (e) { /* ignore */ }
        try { document.documentElement.style.removeProperty('--pbd-img'); } catch (e) { /* ignore */ }
        try { var d = document.getElementById('pbArcDot'); if (d) d.style.backgroundImage = ''; } catch (e) { /* ignore */ }
        offs.forEach(function (off) { try { off(); } catch (e) { /* ignore */ } });
      };
    },
    onDisable: function () {
      try { if (activeCleanup) activeCleanup(); } catch (e) { /* ignore */ }
      activeCleanup = null;
      try { document.documentElement.removeAttribute('data-pb-dot'); } catch (e) { /* ignore */ }
      try { document.documentElement.style.removeProperty('--pbd-img'); } catch (e) { /* ignore */ }
      try { var d = document.getElementById('pbArcDot'); if (d) d.style.backgroundImage = ''; } catch (e) { /* ignore */ }
      try { var panel = document.querySelector('.pbd-panel'); if (panel && panel.parentNode) panel.parentNode.removeChild(panel); } catch (e) { /* ignore */ }
    },
  });
})();
