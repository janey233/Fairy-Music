/* ======================================================================
 * v5.32 Fairy Music 插件运行时（渲染层）
 *
 * 暴露 window.FairyPlugins：
 *   setHost({ version, toast, getPlayer })   由 app.js 注入宿主能力
 *   boot()          读取已启用插件并执行
 *   shutdown()      停用全部插件
 *   emit(name, p)   向插件广播事件：track / state / lyric / route
 *   renderPanel()   渲染「设置 → 插件」面板
 *
 * 插件脚本通过 define({ onEnable(api), onDisable(api) }) 注册。
 * api 能力见 main/plugins.js 的 TEMPLATE_JS 注释。
 * ====================================================================== */
(function () {
  'use strict';
  if (window.FairyPlugins) return;

  var bridge = window.sona && window.sona.plugins ? window.sona.plugins : null;
  var host = { toast: null, getPlayer: null, version: '' };
  var catalog = [];
  var catalogLoaded = false;
  var loadingPanel = false;
  var errors = Object.create(null);
  var active = new Map(); // id -> { api, mod }
  var listeners = Object.create(null); // event -> [fn]

  var CAT_LABEL = { appearance: '外观', theme: '主题', lyrics: '歌词', player: '播放', tool: '工具', other: '其他' };

  /* ----- 小图标（线性、无外部依赖，和插件清单里的 icon 字段对应） ----- */
  var ICON_PATHS = {
    sparkle: '<path d="M12 3l1.9 5.6L19.5 10l-5.6 1.9L12 17.5l-1.9-5.6L4.5 10l5.6-1.4L12 3z"/><path d="M18.5 15.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8.8-2.2z"/>',
    clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
    disc: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="2.2"/><path d="M12 5.2a6.8 6.8 0 0 1 6.5 4.8"/>',
    wave: '<path d="M4 12h2.2l1.6-5 2.4 10 2.4-13 2.4 16 2.2-8H20"/>',
    heart: '<path d="M12 20s-7.2-4.4-7.2-9.6A4.1 4.1 0 0 1 12 7.6a4.1 4.1 0 0 1 7.2 2.8C19.2 15.6 12 20 12 20z"/>',
    star: '<path d="M12 4l2.4 5 5.5.7-4 3.8 1 5.4L12 16.3 7.1 18.9l1-5.4-4-3.8 5.5-.7L12 4z"/>',
    note: '<path d="M9.5 17.2V6.3l8-1.8v10.6"/><ellipse cx="7.2" cy="17.3" rx="2.4" ry="2.1"/><ellipse cx="15.2" cy="15.1" rx="2.4" ry="2.1"/>',
    palette: '<path d="M12 4a8 8 0 1 0 0 16c1.3 0 1.9-.9 1.9-1.8 0-1.4-1-1.8-1-2.9 0-.9.8-1.5 1.8-1.5H17a3.2 3.2 0 0 0 3-3.4C19.7 6.8 16.3 4 12 4z"/><circle cx="8.2" cy="11" r="1"/><circle cx="11" cy="8" r="1"/><circle cx="15" cy="8.6" r="1"/>',
    sliders: '<path d="M5 7h9M18 7h1M5 12h2M11 12h8M5 17h10M19 17h0"/><circle cx="16" cy="7" r="1.8"/><circle cx="9" cy="12" r="1.8"/><circle cx="17" cy="17" r="1.8"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 3.5v2M12 18.5v2M3.5 12h2M18.5 12h2M6 6l1.4 1.4M16.6 16.6L18 18M18 6l-1.4 1.4M7.4 16.6L6 18"/>',
    moon: '<path d="M19 14.5A7.5 7.5 0 0 1 9.5 5a7.5 7.5 0 1 0 9.5 9.5z"/>',
    shield: '<path d="M12 4l7 2.6v5.2c0 4.2-2.9 6.9-7 8.2-4.1-1.3-7-4-7-8.2V6.6L12 4z"/><path d="M9 12l2.1 2.1L15.2 10"/>',
    bolt: '<path d="M13 3.5L5.5 13.5H11l-1 7 7.5-10H12l1-7z"/>',
    folder: '<path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2.2h7a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2V7.5z"/>',
    trash: '<path d="M4.5 7h15M9.5 7V5.2h5V7M6.5 7l.9 12.2h9.2L17.5 7M10 11v5M14 11v5"/>',
    link: '<path d="M10 14a4 4 0 0 0 5.7 0l2.8-2.8a4 4 0 0 0-5.7-5.7L11.5 6.8"/><path d="M14 10a4 4 0 0 0-5.7 0l-2.8 2.8a4 4 0 0 0 5.7 5.7l1.3-1.3"/>',
    video: '<rect x="3.5" y="6" width="12.5" height="12" rx="2.2"/><path d="M16 10.4l4.5-2.4v8l-4.5-2.4"/>',
  };

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function iconSvg(name) {
    var body = ICON_PATHS[name] || ICON_PATHS.sparkle;
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + body + '</svg>';
  }

  function fmtSize(n) {
    n = Number(n) || 0;
    if (n <= 0) return '';
    if (n < 1024) return n + ' B';
    return (n / 1024).toFixed(n < 10240 ? 1 : 0) + ' KB';
  }

  function toast(text, type) {
    if (typeof host.toast === 'function') host.toast(String(text == null ? '' : text), type || 'info');
  }

  /* ----- 事件总线 ----- */
  function emit(name, payload) {
    var arr = listeners[name];
    if (!arr || !arr.length) return;
    arr.slice().forEach(function (fn) {
      try { fn(payload); } catch (err) { console.error('[FairyPlugins] listener error on "' + name + '":', err); }
    });
  }

  function addListener(ev, fn) {
    if (typeof fn !== 'function') return function () {};
    if (!listeners[ev]) listeners[ev] = [];
    listeners[ev].push(fn);
    return function () { removeListener(ev, fn); };
  }
  function removeListener(ev, fn) {
    var arr = listeners[ev];
    if (!arr) return;
    var i = arr.indexOf(fn);
    if (i >= 0) arr.splice(i, 1);
  }

  /* ----- 插件 API ----- */
  function makeApi(id, meta, styleText) {
    var data = {};
    var saveTimer = 0;
    var offs = [];
    var themeOffs = [];
    var panels = [];

    function persist() {
      if (!bridge) return;
      clearTimeout(saveTimer);
      saveTimer = setTimeout(function () {
        try { bridge.dataSet(id, data); } catch (err) { console.warn('[FairyPlugins] 保存插件数据失败：', err); }
      }, 160);
    }

    var api = {
      id: id,
      version: host.version || '',
      meta: meta || {},
      toast: toast,
      /* v5.38：本插件 style.css 原文，方便主题插件把样式注册进主题管理器 */
      styleText: String(styleText == null ? '' : styleText),

      on: function (ev, fn) {
        var off = addListener(ev, fn);
        offs.push(off);
        return off;
      },
      off: removeListener,

      /* 注入 / 替换本插件专属样式；停用或卸载时自动移除 */
      css: function (text) {
        var el = document.getElementById('fp-style-' + id);
        if (!el) {
          el = document.createElement('style');
          el.id = 'fp-style-' + id;
          el.setAttribute('data-fp-owner', id);
          (document.head || document.documentElement).appendChild(el);
        }
        el.textContent = String(text == null ? '' : text);
      },

      /* 往页面挂一块属于本插件的节点；停用时整块移除 */
      mount: function (html, className) {
        var box = document.createElement('div');
        box.className = className || ('fp-mount fp-' + id);
        box.setAttribute('data-fp-owner', id);
        box.innerHTML = String(html == null ? '' : html);
        document.body.appendChild(box);
        return box;
      },

      storage: {
        get: function (key, def) {
          return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : def;
        },
        set: function (key, val) {
          data[key] = val;
          persist();
          return val;
        },
        all: function () {
          var out = {};
          for (var k in data) if (Object.prototype.hasOwnProperty.call(data, k)) out[k] = data[k];
          return out;
        },
      },

      /* v5.38：主题风格注册（自动归属本插件，插件停用时注销）与 Poweramp 风格皮肤导入 */
      theme: {
        register: function (def) {
          if (!window.FairyThemes) return function () {};
          var d = {};
          if (def && typeof def === 'object') {
            for (var k in def) if (Object.prototype.hasOwnProperty.call(def, k)) d[k] = def[k];
          }
          if (!d.author) d.author = (meta && meta.author) || '';
          d.builtin = !!(meta && meta.builtin);
          if (!d.author) d.author = '';
          var unreg = window.FairyThemes.register(d);
          if (typeof unreg === 'function') themeOffs.push(unreg);
          return function () {
            try { unreg(); } catch (err) { /* ignore */ }
            var i = themeOffs.indexOf(unreg);
            if (i >= 0) themeOffs.splice(i, 1);
          };
        },
        unregister: function (themeId) {
          if (window.FairyThemes) window.FairyThemes.unregister(themeId);
        },
        setActive: function (themeId) {
          return window.FairyThemes ? window.FairyThemes.setActive(themeId) : false;
        },
        getActive: function () {
          return window.FairyThemes ? window.FairyThemes.getActive() : 'glass';
        },
        hasPending: function () {
          return !!(window.FairyThemes && typeof window.FairyThemes.hasPending === 'function' && window.FairyThemes.hasPending());
        },
        /* v5.38.1：订阅主题切换（含其他插件 / 设置页触发的切换）；插件停用时自动解除 */
        onChange: function (fn) {
          if (!window.FairyThemes || typeof window.FairyThemes.subscribe !== 'function' || typeof fn !== 'function') return function () {};
          var off = window.FairyThemes.subscribe(fn);
          themeOffs.push(off);
          return function () {
            try { off(); } catch (err) { /* ignore */ }
            var i = themeOffs.indexOf(off);
            if (i >= 0) themeOffs.splice(i, 1);
          };
        },
        list: function () {
          return window.FairyThemes ? window.FairyThemes.list() : [];
        },
        pickSkin: function () {
          try {
            if (window.sona && window.sona.themes && typeof window.sona.themes.pickSkin === 'function') return window.sona.themes.pickSkin();
          } catch (err) { /* ignore */ }
          return Promise.resolve({ ok: false, error: { message: '当前版本不支持导入皮肤文件' } });
        },
      },

      /* v5.38：在「设置 → 插件」对应插件卡片下方追加自定义面板 */
      panel: function (def) {
        if (!def || typeof def.render !== 'function') return function () {};
        var item = { title: String(def.title || ''), render: def.render };
        panels.push(item);
        if (typeof renderPanel === 'function') renderPanel();
        return function () {
          var i = panels.indexOf(item);
          if (i >= 0) panels.splice(i, 1);
          if (typeof renderPanel === 'function') renderPanel();
        };
      },

      player: {
        get: function () {
          try { return typeof host.getPlayer === 'function' ? host.getPlayer() || {} : {}; } catch (err) { return {}; }
        },
      },
    };

    api._loadData = function (d) {
      data = d && typeof d === 'object' ? d : {};
    };
    api._panels = panels;
    api._clear = function () {
      clearTimeout(saveTimer);
      themeOffs.splice(0).forEach(function (off) { try { off(); } catch (err) { /* ignore */ } });
      panels.length = 0;
      offs.splice(0).forEach(function (off) { try { off(); } catch (err) { /* ignore */ } });
    };
    return api;
  }

  /* ----- 生命周期 ----- */
  function teardown(id) {
    var a = active.get(id);
    if (a) {
      active.delete(id);
      try {
        if (a.mod && typeof a.mod.onDisable === 'function') a.mod.onDisable(a.api);
      } catch (err) {
        console.error('[FairyPlugins] onDisable 出错（' + id + '）：', err);
      }
      try { a.api._clear(); } catch (err) { /* ignore */ }
    }
    var st = document.getElementById('fp-style-' + id);
    if (st && st.parentNode) st.parentNode.removeChild(st);
    try {
      var owned = document.querySelectorAll('[data-fp-owner="' + id + '"]');
      for (var i = 0; i < owned.length; i++) {
        if (owned[i].parentNode) owned[i].parentNode.removeChild(owned[i]);
      }
    } catch (err) { /* ignore */ }
    try { document.body.classList.remove('fairy-plugin-' + id); } catch (err) { /* ignore */ }
  }

  async function activate(id) {
    if (!bridge || !id) return false;
    teardown(id);
    var pack = null;
    try {
      pack = await bridge.get(id);
    } catch (err) {
      errors[id] = '读取失败：' + (err && err.message ? err.message : err);
      return false;
    }
    if (!pack || !pack.ok) {
      errors[id] = (pack && pack.error && pack.error.message) || '读取插件失败';
      return false;
    }
    var meta = pack.plugin || { id: id, name: id };
    var api = makeApi(id, meta, pack.style || '');
    try {
      var d = await bridge.dataGet(id);
      api._loadData(d && d.ok ? d.data : {});
    } catch (err) { /* 无历史数据 */ }

    if (pack.style) api.css(pack.style);

    var mod = null;
    try {
      var define = function (m) { mod = m; };
      var code = String(pack.code || '');
      if (!code.trim()) throw new Error('入口脚本是空的');
      var fn = new Function('define', 'api', '"use strict";\n' + code + '\n//# sourceURL=fairy-plugin://' + id + '/index.js');
      fn.call(window, define, api);
    } catch (err) {
      errors[id] = '脚本错误：' + (err && err.message ? err.message : err);
      console.error('[FairyPlugins] 插件 "' + id + '" 执行失败：', err);
      try { api._clear(); } catch (e2) { /* ignore */ }
      teardown(id);
      return false;
    }
    if (!mod || typeof mod !== 'object') {
      errors[id] = '插件没有调用 define({ onEnable, onDisable })';
      try { api._clear(); } catch (e2) { /* ignore */ }
      teardown(id);
      return false;
    }

    active.set(id, { api: api, mod: mod });
    try {
      document.body.classList.add('fairy-plugin-' + id);
      if (typeof mod.onEnable === 'function') mod.onEnable(api);
      delete errors[id];
      return true;
    } catch (err) {
      errors[id] = '启用失败：' + (err && err.message ? err.message : err);
      console.error('[FairyPlugins] 插件 "' + id + '" 启用失败：', err);
      try { api._clear(); } catch (e2) { /* ignore */ }
      teardown(id);
      return false;
    }
  }

  async function refreshCatalog() {
    if (!bridge) {
      catalog = [];
      catalogLoaded = true;
      return catalog;
    }
    try {
      var r = await bridge.list();
      catalog = r && r.ok && Array.isArray(r.plugins) ? r.plugins : [];
    } catch (err) {
      console.warn('[FairyPlugins] 读取插件列表失败：', err);
      catalog = [];
    }
    catalogLoaded = true;
    return catalog;
  }

  async function boot() {
    if (!bridge) return;
    await refreshCatalog();
    var ids = active.size ? Array.from(active.keys()) : [];
    ids.forEach(function (id) { teardown(id); });
    for (var i = 0; i < catalog.length; i++) {
      if (catalog[i] && catalog[i].enabled) await activate(catalog[i].id);
    }
    renderPanel();
  }

  function shutdown() {
    Array.from(active.keys()).forEach(function (id) { teardown(id); });
  }

  async function setEnabled(id, on) {
    if (!bridge || !id) return;
    try {
      var r = await bridge.setEnabled(id, !!on);
      if (r && r.ok && Array.isArray(r.plugins)) catalog = r.plugins;
    } catch (err) {
      toast('切换插件状态失败', 'err');
      return;
    }
    if (on) {
      await activate(id);
      if (errors[id]) toast('插件启用失败：' + errors[id], 'err');
    } else {
      teardown(id);
      delete errors[id];
    }
    renderPanel();
  }

  async function installZip() {
    if (!bridge) return;
    try {
      var r = await bridge.installZip();
      if (!r || !r.ok) { toast((r && r.error && r.error.message) || '安装失败', 'err'); return; }
      if (r.canceled) return;
      if (Array.isArray(r.plugins)) { catalog = r.plugins; catalogLoaded = true; }
      renderPanel();
      var p = r.plugin;
      toast(p ? ('已安装插件「' + p.name + '」') : '插件已安装', 'ok');
      if (p && p.enabled) await activate(p.id);
    } catch (err) {
      toast('安装失败：' + (err && err.message ? err.message : err), 'err');
    }
  }

  async function installFolder() {
    if (!bridge) return;
    try {
      var r = await bridge.installFolder();
      if (!r || !r.ok) { toast((r && r.error && r.error.message) || '安装失败', 'err'); return; }
      if (r.canceled) return;
      if (Array.isArray(r.plugins)) { catalog = r.plugins; catalogLoaded = true; }
      renderPanel();
      var p = r.plugin;
      toast(p ? ('已安装插件「' + p.name + '」') : '插件已安装', 'ok');
      if (p && p.enabled) await activate(p.id);
    } catch (err) {
      toast('安装失败：' + (err && err.message ? err.message : err), 'err');
    }
  }

  async function removePlugin(id) {
    if (!bridge || !id) return;
    teardown(id);
    delete errors[id];
    try {
      var r = await bridge.remove(id);
      if (r && r.ok && Array.isArray(r.plugins)) catalog = r.plugins;
      toast('已删除插件', 'ok');
    } catch (err) {
      toast('删除失败', 'err');
    }
    renderPanel();
  }

  async function exportTemplate() {
    if (!bridge) return;
    try {
      var r = await bridge.exportTemplate();
      if (r && r.ok) toast('示例模板已导出到下载目录', 'ok');
      else toast((r && r.error && r.error.message) || '导出失败', 'err');
    } catch (err) {
      toast('导出失败', 'err');
    }
  }

  async function openDir() {
    if (!bridge) return;
    try {
      var r = await bridge.openDir();
      if (r && !r.ok) toast((r.error && r.error.message) || '打开失败', 'err');
    } catch (err) {
      toast('打开失败', 'err');
    }
  }

  /* ----- 设置 → 插件面板 ----- */
  function plgItemHTML(p) {
    var id = esc(p.id);
    var on = !!p.enabled;
    var err = errors[p.id];
    var metaBits = [];
    if (p.author) metaBits.push(esc(p.author));
    var sz = fmtSize(p.size);
    if (sz) metaBits.push(sz);
    return (
      '<div class="plg-item' + (on ? '' : ' is-off') + '" data-plg-id="' + id + '">' +
        '<span class="plg-ic" aria-hidden="true">' + iconSvg(p.icon) + '</span>' +
        '<div class="plg-main">' +
          '<div class="plg-name">' +
            '<span>' + esc(p.name || p.id) + '</span>' +
            '<span class="plg-ver">v' + esc(p.version || '1.0.0') + '</span>' +
            (p.builtin ? '<span class="plg-badge is-builtin">内置</span>' : '<span class="plg-badge">自制</span>') +
            '<span class="plg-badge is-cat">' + esc(CAT_LABEL[p.category] || '其他') + '</span>' +
          '</div>' +
          (p.description ? '<div class="plg-desc">' + esc(p.description) + '</div>' : '') +
          (metaBits.length || err ? '<div class="plg-meta">' + metaBits.join(' · ') + (err ? (metaBits.length ? ' · ' : '') + '<span class="plg-err">' + esc(err) + '</span>' : '') + '</div>' : '') +
        '</div>' +
        '<div class="plg-side">' +
          '<button class="switch' + (on ? ' on' : '') + '" type="button" role="switch" aria-checked="' + (on ? 'true' : 'false') + '" aria-label="启用或停用 ' + esc(p.name || p.id) + '" title="启用 / 停用" data-plg-toggle="' + id + '"><span class="switch-knob"></span></button>' +
          (p.builtin ? '' : '<button class="plg-del" type="button" title="删除插件" aria-label="删除插件" data-plg-del="' + id + '">' + iconSvg('trash') + '</button>') +
        '</div>' +
      '</div>'
    );
  }

  var panelBound = false;
  function bindPanelOnce() {
    if (panelBound) return;
    panelBound = true;
    var zip = document.getElementById('plgInstallZip');
    if (zip) zip.addEventListener('click', installZip);
    var folder = document.getElementById('plgInstallFolder');
    if (folder) folder.addEventListener('click', installFolder);
    var exp = document.getElementById('plgExport');
    if (exp) exp.addEventListener('click', exportTemplate);
    var dir = document.getElementById('plgOpenDir');
    if (dir) dir.addEventListener('click', openDir);
    var list = document.getElementById('pluginsList');
    if (list) {
      list.addEventListener('click', function (e) {
        var tg = e.target.closest('[data-plg-toggle]');
        if (tg) {
          var turningOn = !tg.classList.contains('on');
          tg.disabled = true;
          setEnabled(tg.dataset.plgToggle, turningOn).finally(function () { tg.disabled = false; });
          return;
        }
        var del = e.target.closest('[data-plg-del]');
        if (del) {
          var pid = del.dataset.plgDel;
          if (del.dataset.armed === '1') {
            removePlugin(pid);
          } else {
            del.dataset.armed = '1';
            del.classList.add('is-armed');
            del.title = '再点一次确认删除';
            setTimeout(function () {
              if (del.isConnected) {
                del.dataset.armed = '';
                del.classList.remove('is-armed');
                del.title = '删除插件';
              }
            }, 2600);
          }
        }
      });
    }
  }

  function renderPanel() {
    var listBox = document.getElementById('pluginsList');
    if (!listBox) return;
    bindPanelOnce();
    var sum = document.getElementById('plgSummary');
    if (!bridge) {
      listBox.innerHTML = '<div class="plg-empty">当前版本不支持插件模块</div>';
      if (sum) sum.textContent = '';
      return;
    }
    if (!catalogLoaded) {
      if (!loadingPanel) {
        loadingPanel = true;
        listBox.innerHTML = '<div class="plg-empty">正在读取插件…</div>';
        refreshCatalog().then(function () {
          loadingPanel = false;
          renderPanel();
        });
      }
      return;
    }
    var enabledCount = 0;
    for (var i = 0; i < catalog.length; i++) if (catalog[i].enabled) enabledCount++;
    if (sum) {
      sum.textContent = catalog.length
        ? ('已安装 ' + catalog.length + ' 个插件，已启用 ' + enabledCount + ' 个。自制插件：在下载目录找到示例模板改好后，把文件夹压缩成 zip 再点「安装 zip 插件」。')
        : '还没有插件。点上方按钮安装 zip / 文件夹插件，或先导出示例模板再改。';
    }
    if (!catalog.length) {
      listBox.innerHTML = '<div class="plg-empty">还没有安装任何插件</div>';
      return;
    }
    listBox.innerHTML = catalog.map(plgItemHTML).join('');
    renderPluginExtras(listBox);
  }

  /* v5.38：已启用插件可在自己的卡片下方挂载自定义面板（如皮肤导入、预设列表） */
  function renderPluginExtras(listBox) {
    active.forEach(function (a, id) {
      var panels = a && a.api && a.api._panels;
      if (!panels || !panels.length) return;
      var item = listBox.querySelector('.plg-item[data-plg-id="' + id + '"]');
      if (!item) return;
      panels.forEach(function (p) {
        var extra = document.createElement('div');
        extra.className = 'plg-extra';
        extra.setAttribute('data-plg-extra', id);
        if (p.title) {
          var hd = document.createElement('div');
          hd.className = 'plg-extra-title';
          hd.textContent = p.title;
          extra.appendChild(hd);
        }
        var body = document.createElement('div');
        body.className = 'plg-extra-body';
        extra.appendChild(body);
        item.parentNode.insertBefore(extra, item.nextSibling);
        try { p.render(body); } catch (err) {
          body.textContent = '面板渲染失败：' + (err && err.message ? err.message : err);
        }
      });
    });
  }

  window.FairyPlugins = {
    setHost: function (h) {
      if (!h || typeof h !== 'object') return;
      if (typeof h.toast === 'function') host.toast = h.toast;
      if (typeof h.getPlayer === 'function') host.getPlayer = h.getPlayer;
      if (h.version) host.version = String(h.version);
    },
    boot: boot,
    shutdown: shutdown,
    emit: emit,
    renderPanel: renderPanel,
    isActive: function (id) { return active.has(id); },
    activeIds: function () { return Array.from(active.keys()); },
  };
})();