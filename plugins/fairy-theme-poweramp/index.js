/* Poweramp 风格皮肤插件
 * · 4 套内置预设 + 用户导入的配色皮肤（存入 api.storage）
 * · 每套皮肤注册成一个主题（id 以 pa- 开头，kind = 'poweramp'），变量 --pa-* 写在 <html> 行内
 * · 面板负责导入 / 应用 / 删除；插件停用时全部注销并回退到液态玻璃 */
(function () {
  function hexToRgb(hex) {
    var s = String(hex || '').trim().replace('#', '');
    if (s.length === 3) s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2];
    if (s.length === 8) s = s.slice(2); // AARRGGBB → RRGGBB
    if (!/^[0-9a-fA-F]{6}$/.test(s)) return null;
    return { r: parseInt(s.slice(0, 2), 16), g: parseInt(s.slice(2, 4), 16), b: parseInt(s.slice(4, 6), 16) };
  }
  function rgbStr(hex, fb) {
    var c = hexToRgb(hex) || hexToRgb(fb) || { r: 250, g: 45, b: 72 };
    return c.r + ', ' + c.g + ', ' + c.b;
  }
  function rgba(hex, a, fb) {
    var c = hexToRgb(hex) || hexToRgb(fb) || { r: 250, g: 45, b: 72 };
    return 'rgba(' + c.r + ', ' + c.g + ', ' + c.b + ', ' + a + ')';
  }
  function toHex(c) {
    return '#' + [c.r, c.g, c.b].map(function (v) { return Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0'); }).join('');
  }
  function mix(a, b, t) {
    var x = hexToRgb(a), y = hexToRgb(b);
    if (!x || !y) return a || b || '#888888';
    return toHex({ r: x.r + (y.r - x.r) * t, g: x.g + (y.g - x.g) * t, b: x.b + (y.b - x.b) * t });
  }
  function lum(hex) {
    var c = hexToRgb(hex);
    if (!c) return 0;
    return (0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b) / 255;
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  var PRESETS = [
    {
      id: 'pa-preset-amber', name: '琥珀电台', author: 'Fairy Music', description: '暖炭底色与琥珀橙，像深夜电台的调谐灯',
      bg: '#121110', bg2: '#1c1916', accent: '#ff9f1c', accent2: '#ffc857', card: '#1d1a16',
      border: '#3a332a', text: '#f5efe2', text2: '#b3a68f', radius: 14, light: false,
    },
    {
      id: 'pa-preset-ocean', name: '深海蓝调', author: 'Fairy Music', description: '深蓝底色与清透海蓝，冷静而干净',
      bg: '#0c1420', bg2: '#112033', accent: '#3da9fc', accent2: '#7fd4ff', card: '#132235',
      border: '#27415f', text: '#eaf4ff', text2: '#8fa9c4', radius: 12, light: false,
    },
    {
      id: 'pa-preset-mono', name: '墨黑磁带', author: 'Fairy Music', description: '纯黑白与硬朗小圆角，复古磁带机质感',
      bg: '#0f0f10', bg2: '#17171a', accent: '#f2f2f2', accent2: '#bdbdbd', card: '#1a1a1d',
      border: '#34343a', text: '#fafafa', text2: '#a0a0a8', radius: 6, light: false,
    },
    {
      id: 'pa-preset-sand', name: '暖沙唱片', author: 'Fairy Music', description: '暖米色纸感搭配陶土红，午后唱片封套',
      bg: '#f3ece1', bg2: '#e8dece', accent: '#c8553d', accent2: '#e07a5f', card: '#fbf6ec',
      border: '#d5c7b2', text: '#2b2620', text2: '#6f6252', radius: 12, light: true,
    },
  ];

  function enrich(raw, imported) {
    var sk = Object.assign({}, raw);
    sk.bg = /^#[0-9a-fA-F]{6}$/.test(sk.bg || '') ? sk.bg : '#101114';
    sk.bg2 = /^#[0-9a-fA-F]{6}$/.test(sk.bg2 || '') ? sk.bg2 : mix(sk.bg, '#ffffff', 0.06);
    sk.accent = /^#[0-9a-fA-F]{6}$/.test(sk.accent || '') ? sk.accent : '#ff9f1c';
    sk.accent2 = /^#[0-9a-fA-F]{6}$/.test(sk.accent2 || '') ? sk.accent2 : mix(sk.accent, '#ffffff', 0.25);
    sk.card = /^#[0-9a-fA-F]{6}$/.test(sk.card || '') ? sk.card : mix(sk.bg, '#ffffff', 0.05);
    sk.border = /^#[0-9a-fA-F]{6}$/.test(sk.border || '') ? sk.border : mix(sk.bg, '#ffffff', 0.16);
    sk.light = typeof sk.light === 'boolean' ? sk.light : lum(sk.bg) > 0.55;
    sk.text = /^#[0-9a-fA-F]{6}$/.test(sk.text || '') ? sk.text : (sk.light ? '#1b1c1f' : '#f3f4f6');
    sk.text2 = /^#[0-9a-fA-F]{6}$/.test(sk.text2 || '') ? sk.text2 : mix(sk.text, sk.bg, 0.42);
    sk.radius = Math.max(0, Math.min(28, parseInt(sk.radius, 10) || 12));
    sk.name = String(sk.name || '未命名皮肤').slice(0, 40);
    sk.author = String(sk.author || '导入的皮肤').slice(0, 40);
    sk.description = String(sk.description || '').slice(0, 120);
    sk.imported = !!imported;
    sk.onAccent = lum(sk.accent) > 0.62 ? '#111214' : '#ffffff';
    sk.accentRgb = rgbStr(sk.accent);
    sk.accentSoft = rgba(sk.accent, 0.16, sk.accent);
    sk.accentGlow = rgba(sk.accent, 0.32, sk.accent);
    return sk;
  }

  function themeVars(sk) {
    return {
      '--pa-bg': sk.bg,
      '--pa-bg2': sk.bg2,
      '--pa-accent': sk.accent,
      '--pa-accent2': sk.accent2,
      '--pa-card': sk.card,
      '--pa-border': sk.border,
      '--pa-text': sk.text,
      '--pa-text2': sk.text2,
      '--pa-on-accent': sk.onAccent,
      '--pa-radius': sk.radius + 'px',
      '--pa-accent-soft': sk.accentSoft,
      '--pa-accent-glow': sk.accentGlow,
      /* 让全局主题色 / 文字色也跟随皮肤 */
      '--accent': sk.accent,
      '--accent-2': sk.accent2,
      '--accent-rgb': sk.accentRgb,
      '--accent-soft': sk.accentSoft,
      '--accent-glow': sk.accentGlow,
      '--accent-deep': mix(sk.accent, '#000000', 0.22),
      '--text': sk.text,
      '--text-2': sk.text2,
      '--text-3': rgba(sk.text2, 0.72, sk.text),
    };
  }

  define({
    onEnable(api) {
      var self = this;
      this.api = api;
      var saved = api.storage.get('skins', []);
      this._imported = Array.isArray(saved) ? saved.filter(function (s) { return s && typeof s === 'object' && s.id && /^pa-[a-zA-Z0-9_-]{2,40}$/.test(s.id); }) : [];
      this._regs = {};
      PRESETS.forEach(function (p) { self._register(enrich(p, false)); });
      this._imported.forEach(function (p) { self._register(enrich(p, true)); });
      api.panel({
        title: 'Poweramp 风格皮肤 · 预设与导入',
        render: function (body) { self._body = body; self._render(body); },
      });
      // v5.38.1：无论主题是从设置页卡片、其他插件还是面板本身切换，面板状态都跟着刷新
      this._offTheme = api.theme.onChange(function () { self._renderRoot(); });
    },
    onDisable() {
      var self = this;
      if (typeof this._offTheme === 'function') {
        try { this._offTheme(); } catch (e) { /* ignore */ }
        this._offTheme = null;
      }
      Object.keys(this._regs || {}).forEach(function (id) {
        try { self._regs[id](); } catch (e) { /* ignore */ }
      });
      this._regs = {};
      this._body = null;
    },

    _all() {
      var presets = PRESETS.map(function (p) { return enrich(p, false); });
      var imported = (this._imported || []).map(function (p) { return enrich(p, true); });
      return presets.concat(imported);
    },
    _find(id) {
      return this._all().filter(function (s) { return s.id === id; })[0] || null;
    },
    _register(sk) {
      var self = this;
      if (this._regs[sk.id]) {
        try { this._regs[sk.id](); } catch (e) { /* ignore */ }
        delete this._regs[sk.id];
      }
      // 避免 api.theme.register 内部重复累积：注销函数同时从插件 themeOffs 中移除自身
      this._regs[sk.id] = this.api.theme.register({
        id: sk.id,
        name: sk.name,
        kind: 'poweramp',
        tone: sk.light ? 'light' : 'dark',
        description: (sk.author ? sk.author + ' · ' : '') + (sk.description || 'Poweramp 风格皮肤'),
        swatch: [sk.bg, sk.accent, sk.card],
        vars: themeVars(sk),
      });
    },
    _apply(id) {
      var sk = this._find(id);
      if (!sk) return;
      if (this.api.theme.getActive() === id) {
        this.api.toast('已是当前主题风格', 'info');
        return;
      }
      var ok = this.api.theme.setActive(id);
      if (ok) this.api.toast('已应用 Poweramp 风格「' + sk.name + '」', 'ok');
      else this.api.toast('应用皮肤失败，请重试', 'err');
    },
    _toGlass() {
      if (this.api.theme.getActive() === 'glass') { this.api.toast('当前已是液态玻璃', 'info'); return; }
      this.api.theme.setActive('glass');
      this.api.toast('已切回液态玻璃', 'ok');
    },
    _importFile() {
      var self = this;
      Promise.resolve(this.api.theme.pickSkin()).then(function (r) {
        if (!r) return;
        if (r.ok === false) {
          self.api.toast((r.error && r.error.message) || '导入失败', 'err');
          return;
        }
        if (r.canceled) return;
        if (!r.skin || !r.skin.id) { self.api.toast('文件里没有可识别的配色', 'err'); return; }
        var raw = Object.assign({}, r.skin);
        if (!/^#[0-9a-fA-F]{6}$/.test(raw.accent || '') || !/^#[0-9a-fA-F]{6}$/.test(raw.bg || '')) {
          self.api.toast('这个文件里没有完整的背景色与强调色', 'err');
          return;
        }
        raw.imported = true;
        var list = (self._imported || []).slice();
        var idx = -1;
        for (var i = 0; i < list.length; i++) if (list[i].id === raw.id) { idx = i; break; }
        if (idx >= 0) list[idx] = raw; else list.push(raw);
        self._imported = list;
        self.api.storage.set('skins', list);
        self._register(enrich(raw, true));
        self.api.theme.setActive(raw.id);
        self.api.toast('已导入并应用皮肤「' + String(raw.name || '未命名').slice(0, 24) + '」', 'ok');
      }).catch(function (err) {
        var msg = (err && err.message) || '导入失败';
        // Electron invoke 抛错时前缀 "Error invoking remote method 'themes:pickSkin': Error: "
        msg = String(msg).replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, '');
        self.api.toast(msg, 'err');
      });
    },
    _remove(id) {
      var sk = this._find(id);
      if (!sk || !sk.imported) return;
      var self = this;
      if (this._regs[id]) {
        try { this._regs[id](); } catch (e) { /* ignore */ }
        delete this._regs[id];
      }
      this._imported = (this._imported || []).filter(function (s) { return s.id !== id; });
      this.api.storage.set('skins', this._imported);
      this.api.toast('已删除皮肤「' + sk.name + '」' + (this.api.theme.getActive() === 'glass' ? '，已回到液态玻璃' : ''), 'info');
    },
    _renderRoot() {
      if (this._body && this._body.isConnected) this._render(this._body);
    },
    _render(body) {
      if (!body) return;
      var self = this;
      var active = this.api.theme.getActive();
      var all = this._all();
      var cards = all.map(function (sk) {
        var isOn = active === sk.id;
        var sw = '<i style="background:' + sk.bg + '"></i><i style="background:' + sk.accent + '"></i><i style="background:' + sk.card + '"></i>';
        var act = isOn
          ? '<button class="pa-btn" disabled>已应用</button>'
          : '<button class="pa-btn is-primary" data-pa-act="apply" data-pa-id="' + esc(sk.id) + '">应用</button>';
        if (sk.imported) act += '<button class="pa-btn is-danger" data-pa-act="remove" data-pa-id="' + esc(sk.id) + '" title="删除这套导入的皮肤">删除</button>';
        return '<div class="pa-skin' + (isOn ? ' is-active' : '') + '">' +
          '<span class="pa-skin-sw" aria-hidden="true">' + sw + '</span>' +
          '<span class="pa-skin-tx"><b>' + esc(sk.name) + '</b><i>' + esc((sk.imported ? '导入 · ' : '') + sk.author) + '</i></span>' +
          '<span class="pa-skin-act">' + act + '</span>' +
          '</div>';
      }).join('');
      // v5.38.1：当前主题名从完整主题列表解析（flat / glass / 其他插件的主题也能正确显示中文名，而不是原始 id）
      var themeList = this.api.theme.list() || [];
      var curDef = themeList.filter(function (t) { return t && t.id === active; })[0] || null;
      var activeName = curDef ? curDef.name : (active === 'glass' ? '液态玻璃' : active);
      body.innerHTML =
        '<div class="pa-panel">' +
          '<div class="pa-note">内置 4 套 Poweramp 风格配色，也可以导入皮肤文件：<b>配色 JSON / XML</b>，或包含它们的 <b>ZIP / APK</b>。' +
          '安卓的 Poweramp APK 皮肤是编译后的资源包，无法直接运行；Fairy Music 会尝试读取其中可识别的颜色表（如 colors.xml / theme.json），读不到时请使用作者附带的配色文件。</div>' +
          '<div class="pa-actions">' +
            '<button class="pa-btn is-primary" data-pa-act="import">导入皮肤文件…</button>' +
            '<button class="pa-btn" data-pa-act="glass"' + (active === 'glass' ? ' disabled' : '') + '>切回液态玻璃</button>' +
          '</div>' +
          '<div class="pa-grid">' + cards + '</div>' +
          '<div class="pa-note">当前主题风格：<b>' + esc(activeName) + '</b>　·　皮肤只能影响 Fairy Music 的界面配色，不会改动音质或音效设置。</div>' +
        '</div>';
      var on = function (sel, fn) {
        var el = body.querySelector(sel);
        if (el) el.addEventListener('click', fn);
      };
      on('[data-pa-act="import"]', function () { self._importFile(); });
      on('[data-pa-act="glass"]', function () { self._toGlass(); });
      Array.prototype.forEach.call(body.querySelectorAll('[data-pa-act="apply"]'), function (b) {
        b.addEventListener('click', function () { self._apply(b.getAttribute('data-pa-id')); });
      });
      Array.prototype.forEach.call(body.querySelectorAll('[data-pa-act="remove"]'), function (b) {
        b.addEventListener('click', function () { self._remove(b.getAttribute('data-pa-id')); });
      });
    },
  });
})();