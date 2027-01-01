/* ======================================================================
 * v6.8  Fairy Music 插件运行时（渲染层）
 *
 * 暴露 window.FairyPlugins：
 *   setHost({ version, toast, getPlayer, playback, openExternal })
 *   boot()          读取已启用插件并执行
 *   shutdown()      停用全部插件
 *   emit(name, p)   向插件广播事件：track / state / lyric / route
 *   renderPanel()   渲染「设置 → 插件」面板
 *
 * 插件脚本通过 define({ onEnable(api), onDisable(api) }) 注册。
 * 权限模型（plugin.json -> permissions）：
 *   appearance  样式注入 / 挂载点 / 读当前曲目与主题变量
 *   lyrics      歌词读取与 lyric 事件
 *   playback    play / pause / toggle / next / prev
 *   storage     插件独立存储
 *   panel       设置页自定义面板
 *   theme       自定义主题注册与换肤订阅
 *   media       MV / 哔哩哔哩视频检索
 *   external    打开 http(s) 外部链接
 * 旧插件未声明 permissions 时以「兼容模式」加载，仍不暴露账号 / 设置 / 文件删除等敏感桥。
 * 宿主统一追踪并兜底清理每个插件的定时器、事件监听、注入样式和挂载节点。
 * ====================================================================== */
(function () {
  'use strict';
  if (window.FairyPlugins) return;

  var bridge = window.sona && window.sona.plugins ? window.sona.plugins : null;
  var host = { toast: null, getPlayer: null, playback: null, openExternal: null, version: '' };
  var catalog = [];
  var catalogLoaded = false;
  var loadingPanel = false;
  var errors = Object.create(null);
  var active = new Map(); // id -> rec { api, mod, meta, grants, resources, panels, ... }
  var listeners = Object.create(null); // event -> [{ owner, fn }]
  var tearing = Object.create(null);
  var rawSetTimeout = window.setTimeout.bind(window);
  var rawClearTimeout = window.clearTimeout.bind(window);
  var rawSetInterval = window.setInterval.bind(window);
  var rawClearInterval = window.clearInterval.bind(window);
  var rawRAF = typeof window.requestAnimationFrame === 'function' ? window.requestAnimationFrame.bind(window) : function (fn) { return rawSetTimeout(fn, 16); };
  var rawCAF = typeof window.cancelAnimationFrame === 'function' ? window.cancelAnimationFrame.bind(window) : rawClearTimeout;

  var ALL_PERMISSIONS = ['appearance', 'lyrics', 'playback', 'storage', 'panel', 'theme', 'media', 'external'];
  var PERM_LABEL = {
    appearance: '外观增强', lyrics: '歌词', playback: '播放控制', storage: '独立存储',
    panel: '设置面板', theme: '主题', media: '视频检索', external: '外部链接',
  };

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
    folder: '<path d="M3.5 7.5a2 2 0 0 0 2-2h4l2 2.2h7a2 2 0 0 0 2 2V17a2 2 0 0 0-2 2h-13a2 2 0 0 0-2-2V7.5z"/>',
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

  function errMsg(err) {
    return err && err.message ? String(err.message) : String(err == null ? '未知错误' : err);
  }
  function errStack(err) {
    if (!err) return '';
    return String(err.stack || err.message || err);
  }

  /* ----- 事件总线 ----- */
  function emit(name, payload) {
    var arr = listeners[name];
    if (!arr || !arr.length) return;
    arr.slice().forEach(function (item) {
      if (!item || (item.owner && !active.has(item.owner))) return;
      try { item.fn(payload); } catch (err) { console.error('[FairyPlugins] listener error on "' + name + '":', err); }
    });
  }

  function addListener(ev, fn, owner) {
    if (typeof fn !== 'function') return function () {};
    if (!listeners[ev]) listeners[ev] = [];
    var item = { owner: owner || '', fn: fn };
    listeners[ev].push(item);
    return function () {
      var arr = listeners[ev];
      if (!arr) return;
      var i = arr.indexOf(item);
      if (i >= 0) arr.splice(i, 1);
    };
  }

  /* ----- 插件错误隔离与兜底清理 ----- */
  function persistDisabled(id) {
    if (!bridge || !id) return;
    try {
      Promise.resolve(bridge.setEnabled(id, false)).then(function (r) {
        if (r && r.ok && Array.isArray(r.plugins)) catalog = r.plugins;
        renderPanel();
      }).catch(function () {});
    } catch (err) { /* ignore */ }
  }

  function failPlugin(rec, err, label) {
    if (!rec || rec.torn) return;
    var id = rec.id;
    var cur = active.get(id);
    if (!cur || cur !== rec || tearing[id]) return;
    errors[id] = (label || '运行出错') + '：' + errMsg(err);
    console.error('[FairyPlugins] 插件 "' + id + '" ' + (label || '运行出错') + '：', err);
    teardown(id, { fromError: true });
    toast('插件「' + ((rec.meta && rec.meta.name) || id) + '」运行出错，已自动停用', 'err');
    persistDisabled(id);
    renderPanel();
  }

  function clearTimerHandle(id, handle) {
    var rec = active.get(id);
    var tracked = rec && rec.resources && rec.resources.timers && rec.resources.timers.delete(handle);
    rawClearTimeout(handle);
    rawClearInterval(handle);
    return tracked;
  }

  function cleanupRec(rec) {
    if (!rec) return;
    var res = rec.resources;
    if (rec.saveTimer) { rawClearTimeout(rec.saveTimer); rec.saveTimer = 0; }
    res.timers.forEach(function (kind, handle) {
      rawClearTimeout(handle);
      rawClearInterval(handle);
    });
    res.timers.clear();
    res.rafs.forEach(function (handle) { rawCAF(handle); });
    res.rafs.clear();
    res.listeners.slice().forEach(function (l) {
      try {
        if (l.prop) l.target[l.prop] = null;
        else l.target.removeEventListener(l.type, l.realListener, l.options);
      } catch (err) { /* ignore */ }
    });
    res.listeners.length = 0;
    res.offs.splice(0).forEach(function (off) { try { off(); } catch (err) { /* ignore */ } });
    res.themeOffs.splice(0).forEach(function (off) { try { off(); } catch (err) { /* ignore */ } });
    rec.panels.length = 0;
    res.styles.forEach(function (el) {
      try { if (el && el.parentNode) el.parentNode.removeChild(el); } catch (err) { /* ignore */ }
    });
    res.styles.clear();
    res.nodes.forEach(function (node) {
      try { if (node && node.parentNode) node.parentNode.removeChild(node); } catch (err) { /* ignore */ }
    });
    res.nodes.clear();
  }

  function teardown(id, opts) {
    if (!id) return;
    var rec = active.get(id);
    if (rec) {
      tearing[id] = true;
      active.delete(id);
      try {
        if (rec.mod && typeof rec.mod.onDisable === 'function') {
          var ret = rec.mod.onDisable(rec.api);
          if (ret && typeof ret.then === 'function') {
            ret.catch(function (err) { console.error('[FairyPlugins] onDisable Promise 异常（' + id + '）：', err); });
          }
        }
      } catch (err) {
        console.error('[FairyPlugins] onDisable 出错（' + id + '）：', err);
      }
      rec.torn = true;
      cleanupRec(rec);
      delete tearing[id];
    }
    // 宿主兜底：无论插件自己的 onDisable 是否写清理，都按 owner 清理残余
    try {
      var st = document.getElementById('fp-style-' + id);
      if (st && st.parentNode) st.parentNode.removeChild(st);
      var owned = document.querySelectorAll('[data-fp-owner="' + id + '"]');
      for (var i = 0; i < owned.length; i++) {
        if (owned[i].parentNode) owned[i].parentNode.removeChild(owned[i]);
      }
    } catch (err) { /* ignore */ }
    try { document.body.classList.remove('fairy-plugin-' + id); } catch (err) { /* ignore */ }
  }

  /* ----- 受控沙箱：追踪定时器 / 事件监听 / DOM 节点，屏蔽敏感全局 ----- */
  function buildSandbox(rec) {
    var id = rec.id;
    var grants = rec.grants;
    var proxyToRaw = new WeakMap();
    var rawToProxy = new WeakMap();
    var bag = Object.create(null);

    function unwrap(v) {
      return (v && typeof v === 'object' && proxyToRaw.has(v)) ? proxyToRaw.get(v) : v;
    }

    function onRuntimeError(err, label) {
      failPlugin(rec, err, label || '运行异常');
    }

    function trackNode(node, parent) {
      var n = unwrap(node);
      if (!n) return null;
      if (n.nodeType === 11) {
        Array.prototype.slice.call(n.childNodes || []).forEach(function (c) { trackNode(c, parent); });
        return n;
      }
      if (n.nodeType === 1 || n.nodeType === 3 || n.nodeType === 8) {
        try {
          if (n.nodeType === 9 || n === document.documentElement || n === document.body || n === document.head) return n;
          if (n.getAttribute && n.getAttribute('data-fp-host') === '1') return n;
        } catch (err) { /* ignore */ }
        rec.resources.nodes.add(n);
      }
      return n;
    }

    function addTrackedListener(target, type, listener, options) {
      if (!target || !listener || (typeof listener !== 'function' && typeof listener !== 'object')) return;
      var capture = typeof options === 'boolean' ? options : !!(options && options.capture);
      var realListener = typeof listener === 'function' ? function (ev) {
        if (!active.has(id)) return;
        try {
          var r = listener.call(this, ev);
          if (r && typeof r.then === 'function') {
            r.catch(function (err) { onRuntimeError(err, '事件回调 Promise 异常'); });
          }
        } catch (err) {
          onRuntimeError(err, '事件回调异常');
        }
      } : listener;
      rec.resources.listeners.push({ target: target, type: String(type), listener: listener, realListener: realListener, options: capture ? true : false });
      try { target.addEventListener(type, realListener, options); } catch (err) { /* ignore */ }
    }

    function removeTrackedListener(target, type, listener, options) {
      var capture = typeof options === 'boolean' ? options : !!(options && options.capture);
      var list = rec.resources.listeners;
      for (var i = list.length - 1; i >= 0; i--) {
        var l = list[i];
        if (l.target === target && l.type === String(type) && l.listener === listener && !!l.options === capture) {
          list.splice(i, 1);
          try { target.removeEventListener(type, l.realListener, l.options); } catch (err) { /* ignore */ }
          return;
        }
      }
      try { target.removeEventListener(type, listener, options); } catch (err) { /* ignore */ }
    }

    function tSetTimeout(fn, ms) {
      var extra = Array.prototype.slice.call(arguments, 2);
      if (typeof fn !== 'function') return rawSetTimeout(fn, ms);
      var handle = 0;
      var wrapped = function () {
        if (!active.has(id)) return;
        rec.resources.timers.delete(handle);
        try {
          var r = fn.apply(null, arguments);
          if (r && typeof r.then === 'function') r.catch(function (err) { onRuntimeError(err, '定时器 Promise 异常'); });
        } catch (err) { onRuntimeError(err, '定时器回调异常'); }
      };
      handle = rawSetTimeout.apply(null, [wrapped, ms].concat(extra));
      rec.resources.timers.set(handle, 'timeout');
      return handle;
    }
    function tSetInterval(fn, ms) {
      var extra = Array.prototype.slice.call(arguments, 2);
      if (typeof fn !== 'function') return rawSetInterval(fn, ms);
      var wrapped = function () {
        if (!active.has(id)) return;
        try {
          var r = fn.apply(null, arguments);
          if (r && typeof r.then === 'function') r.catch(function (err) { onRuntimeError(err, '定时器 Promise 异常'); });
        } catch (err) { onRuntimeError(err, '定时器回调异常'); }
      };
      var handle = rawSetInterval.apply(null, [wrapped, ms].concat(extra));
      rec.resources.timers.set(handle, 'interval');
      return handle;
    }
    function tClearTimer(handle) {
      if (!handle) return;
      rec.resources.timers.delete(handle);
      rawClearTimeout(handle);
      rawClearInterval(handle);
    }
    function tRAF(fn) {
      var handle = 0;
      var wrapped = function (ts) {
        if (!active.has(id)) return;
        rec.resources.rafs.delete(handle);
        try {
          var r = fn(ts);
          if (r && typeof r.then === 'function') r.catch(function (err) { onRuntimeError(err, '动画回调 Promise 异常'); });
        } catch (err) { onRuntimeError(err, '动画回调异常'); }
      };
      handle = rawRAF(wrapped);
      rec.resources.rafs.set(handle, true);
      return handle;
    }
    function tCAF(handle) {
      if (!handle) return;
      rec.resources.rafs.delete(handle);
      rawCAF(handle);
    }
    function tImage(w, h) {
      var img = h === undefined ? new window.Image(w) : new window.Image(w, h);
      return wrapNode(img);
    }

    function wrapNode(raw) {
      if (!raw || typeof raw !== 'object' || typeof raw.nodeType !== 'number') return raw;
      if (rawToProxy.has(raw)) return rawToProxy.get(raw);
      if (proxyToRaw.has(raw)) return raw;
      var p = new Proxy(raw, {
        get: function (t, prop) {
          if (prop === '__fpRaw') return t;
          if (prop === 'parentNode' || prop === 'firstChild' || prop === 'lastChild' || prop === 'nextSibling' || prop === 'previousSibling' || prop === 'firstElementChild' || prop === 'lastElementChild' || prop === 'nextElementSibling' || prop === 'previousElementSibling') {
            return wrapNode(Reflect.get(t, prop, t));
          }
          if (prop === 'children' || prop === 'childNodes') {
            return Array.prototype.slice.call(Reflect.get(t, prop, t) || []).map(wrapNode);
          }
          if (prop === 'ownerDocument') return documentProxy;
          if (prop === 'body' || prop === 'head' || prop === 'documentElement' || prop === 'activeElement' || prop === 'scrollingElement') {
            return wrapNode(Reflect.get(t, prop, t));
          }
          if (prop === 'addEventListener') return function (type, listener, opts) { addTrackedListener(t, type, listener, opts); };
          if (prop === 'removeEventListener') return function (type, listener, opts) { removeTrackedListener(t, type, listener, opts); };
          if (prop === 'querySelector') return function (sel) { return wrapNode(t.querySelector(sel)); };
          if (prop === 'querySelectorAll') return function (sel) { return Array.prototype.slice.call(t.querySelectorAll(sel)).map(wrapNode); };
          if (prop === 'closest') return function (sel) { return wrapNode(t.closest(sel)); };
          if (prop === 'getElementById' && typeof t.getElementById === 'function') return function (eid) { return wrapNode(t.getElementById(eid)); };
          if (prop === 'getElementsByClassName' || prop === 'getElementsByTagName') return function () { return Array.prototype.slice.call(t[prop].apply(t, arguments)).map(wrapNode); };
          if (prop === 'createElement' || prop === 'createElementNS') return function () { return wrapNode(t[prop].apply(t, arguments)); };
          if (prop === 'createTextNode') return function () { return wrapNode(t.createTextNode.apply(t, arguments)); };
          if (prop === 'createDocumentFragment') return function () { return wrapNode(t.createDocumentFragment()); };
          if (prop === 'write' || prop === 'writeln' || prop === 'open') return function () {};
          if (prop === 'appendChild' || prop === 'insertBefore' || prop === 'replaceChild') {
            return function (a, b) {
              var aa = unwrap(a);
              var bb = b === undefined ? b : unwrap(b);
              var r = t[prop](aa, bb);
              trackNode(aa, t);
              return wrapNode(r);
            };
          }
          if (prop === 'removeChild') {
            return function (a) { return wrapNode(t.removeChild(unwrap(a))); };
          }
          if (prop === 'append' || prop === 'prepend' || prop === 'before' || prop === 'after') {
            return function () {
              var args = Array.prototype.slice.call(arguments).map(unwrap);
              var parent = (prop === 'append' || prop === 'prepend') ? t : (t.parentNode || t);
              args.forEach(function (a) { trackNode(a, parent); });
              return t[prop].apply(t, args);
            };
          }
          if (prop === 'insertAdjacentElement' || prop === 'insertAdjacentHTML') {
            return function (pos, html) {
              var r = t[prop](pos, html);
              if (prop === 'insertAdjacentElement') trackNode(r, t);
              return wrapNode(r);
            };
          }
          var val = Reflect.get(t, prop, t);
          if (typeof val === 'function') return val.bind(t);
          return val;
        },
        set: function (t, prop, value) {
          try {
            var v = unwrap(value);
            if (typeof prop === 'string' && /^on[a-z]+$/.test(prop) && typeof v === 'function') {
              var ev = prop.slice(2);
              var wrapped = function (event) {
                if (!active.has(id)) return;
                try {
                  var r = v.call(this, event);
                  if (r && typeof r.then === 'function') r.catch(function (err) { onRuntimeError(err, '事件回调 Promise 异常'); });
                } catch (err) { onRuntimeError(err, '事件回调异常'); }
              };
              rec.resources.listeners.push({ target: t, type: ev, listener: v, realListener: wrapped, options: false, prop: prop });
              t[prop] = wrapped;
              return true;
            }
            t[prop] = v;
          } catch (err) { /* ignore */ }
          return true;
        },
      });
      proxyToRaw.set(p, raw);
      rawToProxy.set(raw, p);
      return p;
    }

    var documentProxy = wrapNode(document);
    var safeMedia = grants.media && window.sona && window.sona.media ? {
      mvSearch: function (opts) { return window.sona.media.mvSearch(opts || {}); },
      mvResolve: function (item, opts) { return window.sona.media.mvResolve(item || {}, opts || {}); },
      mvForSong: function (song, opts) { return window.sona.media.mvForSong(song || {}, opts || {}); },
    } : undefined;
    var safeSona = (safeMedia || grants.external) ? {
      media: safeMedia,
      openExternal: function (url) { if (grants.external && rec.api && rec.api.external) return rec.api.external.open(url); },
    } : undefined;
    var safeUtil = (window.Util && typeof window.Util.coverSrc === 'function') ? {
      coverSrc: function (song) {
        try { return window.Util.coverSrc(song); } catch (err) { return song && song.cover ? String(song.cover) : ''; }
      },
    } : undefined;

    var windowProxy = new Proxy({}, {
      get: function (_t, prop) {
        if (prop === 'document') return documentProxy;
        if (prop === 'setTimeout') return tSetTimeout;
        if (prop === 'setInterval') return tSetInterval;
        if (prop === 'clearTimeout') return tClearTimer;
        if (prop === 'clearInterval') return tClearTimer;
        if (prop === 'requestAnimationFrame') return tRAF;
        if (prop === 'cancelAnimationFrame') return tCAF;
        if (prop === 'addEventListener') return function (type, listener, opts) { addTrackedListener(window, type, listener, opts); };
        if (prop === 'removeEventListener') return function (type, listener, opts) { removeTrackedListener(window, type, listener, opts); };
        if (prop === 'dispatchEvent') return window.dispatchEvent.bind(window);
        if (prop === 'CustomEvent') return window.CustomEvent;
        if (prop === 'Event') return window.Event;
        if (prop === 'innerWidth') return window.innerWidth;
        if (prop === 'innerHeight') return window.innerHeight;
        if (prop === 'devicePixelRatio') return window.devicePixelRatio || 1;
        if (prop === 'matchMedia') return window.matchMedia ? window.matchMedia.bind(window) : function () { return { matches: false, addEventListener: function () {}, removeEventListener: function () {} }; };
        if (prop === 'getComputedStyle') return window.getComputedStyle.bind(window);
        if (prop === 'console') return window.console;
        if (prop === 'sona') return safeSona;
        if (prop === 'Util') return safeUtil;
        if (prop === 'Image') return tImage;
        if (prop === 'top' || prop === 'parent' || prop === 'opener' || prop === 'frames' || prop === 'localStorage' || prop === 'sessionStorage' || prop === 'indexedDB' || prop === 'location' || prop === 'navigator' || prop === 'fetch' || prop === 'XMLHttpRequest' || prop === 'WebSocket') return undefined;
        if (Object.prototype.hasOwnProperty.call(bag, prop)) return bag[prop];
        return undefined;
      },
      set: function (_t, prop, value) { bag[prop] = value; return true; },
      has: function (_t, prop) {
        return Object.prototype.hasOwnProperty.call(bag, prop) || ['document', 'setTimeout', 'setInterval', 'addEventListener', 'requestAnimationFrame'].indexOf(String(prop)) >= 0;
      },
    });

    rec.unwrap = unwrap;
    rec.wrapNode = wrapNode;
    rec.trackNode = trackNode;
    rec.documentProxy = documentProxy;
    rec.windowProxy = windowProxy;
    rec.timers = { setTimeout: tSetTimeout, setInterval: tSetInterval, clearTimeout: tClearTimer, clearInterval: tClearTimer, raf: tRAF, caf: tCAF };
    rec.imageCtor = tImage;
    return rec;
  }

  /* ----- 插件 API（按 permissions 收敛的白名单） ----- */
  function makeApi(rec, styleText) {
    var id = rec.id;
    var meta = rec.meta || {};
    var grants = rec.grants;
    var data = rec.data || {};
    var panels = rec.panels;

    function persist() {
      if (!bridge) return;
      if (rec.saveTimer) rawClearTimeout(rec.saveTimer);
      rec.saveTimer = rawSetTimeout(function () {
        rec.saveTimer = 0;
        if (!active.has(id)) return;
        try { bridge.dataSet(id, data); } catch (err) { console.warn('[FairyPlugins] 保存插件数据失败：', err); }
      }, 160);
    }

    function getPlayer() {
      try {
        var p = typeof host.getPlayer === 'function' ? host.getPlayer() || {} : {};
        var s = p.song;
        return {
          song: s ? { uid: s.uid, title: s.title, artist: s.artist, platform: s.platform || '', cover: s.cover || '' } : null,
          playing: !!p.playing,
          time: Number(p.time) || 0,
          duration: Number(p.duration) || 0,
          route: String(p.route || ''),
          lyricIndex: Number(p.lyricIndex) || 0,
          lyricText: String(p.lyricText || ''),
        };
      } catch (err) {
        return { song: null, playing: false, time: 0, duration: 0, route: '', lyricIndex: 0, lyricText: '' };
      }
    }

    function playbackCall(name) {
      return function () {
        try {
          if (host.playback && typeof host.playback[name] === 'function') return host.playback[name]();
        } catch (err) { console.error('[FairyPlugins] 播放控制失败（' + id + '）：', err); }
        return null;
      };
    }

    var api = {
      id: id,
      version: host.version || '',
      meta: { id: id, name: String(meta.name || id), version: String(meta.version || ''), author: String(meta.author || ''), category: String(meta.category || '') },
      permissions: Object.keys(grants).filter(function (k) { return grants[k]; }),
      compatMode: !!rec.compatMode,
      toast: toast,
      /* v5.38：本插件 style.css 原文，方便主题插件把样式注册进主题管理器 */
      styleText: String(styleText == null ? '' : styleText),
      /* 基础 DOM / 定时器安全接口（宿主自动追踪清理） */
      timers: rec.timers,

      on: function (ev, fn) {
        if (typeof fn !== 'function') return function () {};
        if (String(ev) === 'lyric' && !grants.lyrics) return function () {};
        var entry = { fn: fn, off: null };
        var wrapped = function (payload) {
          if (!active.has(id)) return;
          try {
            var r = fn(payload);
            if (r && typeof r.then === 'function') r.catch(function (err) { failPlugin(rec, err, '事件回调 Promise 异常'); });
          } catch (err) { failPlugin(rec, err, '事件回调异常'); }
        };
        entry.off = addListener(ev, wrapped, id);
        rec.resources.offs.push(entry.off);
        rec.eventEntries = rec.eventEntries || [];
        rec.eventEntries.push({ ev: String(ev), fn: fn, entry: entry });
        return function () {
          try { entry.off(); } catch (err) { /* ignore */ }
          var arr = rec.resources.offs;
          var i = arr.indexOf(entry.off);
          if (i >= 0) arr.splice(i, 1);
        };
      },
      off: function (ev, fn) {
        var list = rec.eventEntries || [];
        for (var i = list.length - 1; i >= 0; i--) {
          if (list[i].ev === String(ev) && list[i].fn === fn) {
            try { list[i].entry.off(); } catch (err) { /* ignore */ }
            var j = rec.resources.offs.indexOf(list[i].entry.off);
            if (j >= 0) rec.resources.offs.splice(j, 1);
            list.splice(i, 1);
          }
        }
      },

      player: Object.assign({ get: getPlayer }, grants.playback ? {
        play: playbackCall('play'), pause: playbackCall('pause'), toggle: playbackCall('toggle'),
        next: playbackCall('next'), prev: playbackCall('prev'),
      } : {}),
    };

    if (grants.playback) {
      api.playback = {
        play: playbackCall('play'), pause: playbackCall('pause'), toggle: playbackCall('toggle'),
        next: playbackCall('next'), prev: playbackCall('prev'),
      };
    }
    if (grants.lyrics) {
      api.lyrics = { current: function () { var p = getPlayer(); return { index: p.lyricIndex, text: p.lyricText }; } };
    }

    if (grants.appearance) {
      api.css = function (text) {
        var el = document.getElementById('fp-style-' + id);
        if (!el) {
          el = document.createElement('style');
          el.id = 'fp-style-' + id;
          el.setAttribute('data-fp-owner', id);
          (document.head || document.documentElement).appendChild(el);
          rec.resources.styles.add(el);
        }
        el.textContent = String(text == null ? '' : text);
      };
      api.mount = function (html, className) {
        var box = document.createElement('div');
        box.className = className || ('fp-mount fp-' + id);
        box.setAttribute('data-fp-owner', id);
        box.innerHTML = String(html == null ? '' : html);
        document.body.appendChild(box);
        rec.resources.nodes.add(box);
        return rec.wrapNode(box);
      };
      api.mountPoint = function (name) {
        var sel = {
          sidebar: '#sidebar', 'sidebar-foot': '#sidebar .sidebar-foot',
          nowplaying: '#nowplaying', 'nowplaying-extra': '#nowplaying .np-extra-icons',
        }[String(name || '')];
        var raw = sel ? document.querySelector(sel) : (String(name) === 'body' ? document.body : null);
        return raw ? rec.wrapNode(raw) : null;
      };
      api.themeVars = function () {
        var out = {};
        try {
          var cs = window.getComputedStyle(document.documentElement);
          ['--accent', '--accent-2', '--accent-rgb', '--text', '--text-2', '--surface-1', '--glass-panel', '--base-solid', '--pa-accent', '--card-2'].forEach(function (k) {
            out[k] = String(cs.getPropertyValue(k) || '').trim();
          });
        } catch (err) { /* ignore */ }
        return out;
      };
      api.appearance = {
        css: api.css, mount: api.mount, mountPoint: api.mountPoint, themeVars: api.themeVars,
      };
    } else {
      api.css = function () {};
      api.mount = function () { return null; };
      api.mountPoint = function () { return null; };
      api.themeVars = function () { return {}; };
    }

    if (grants.storage) {
      api.storage = {
        get: function (key, def) { return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : def; },
        set: function (key, val) { data[key] = val; persist(); return val; },
        all: function () {
          var out = {};
          for (var k in data) if (Object.prototype.hasOwnProperty.call(data, k)) out[k] = data[k];
          return out;
        },
      };
    }

    if (grants.theme) {
      api.theme = {
        register: function (def) {
          if (!window.FairyThemes) return function () {};
          var d = {};
          if (def && typeof def === 'object') {
            for (var k in def) if (Object.prototype.hasOwnProperty.call(def, k)) d[k] = def[k];
          }
          if (!d.author) d.author = (meta && meta.author) || '';
          d.builtin = !!(meta && meta.builtin);
          var unreg = window.FairyThemes.register(d);
          if (typeof unreg === 'function') rec.resources.themeOffs.push(unreg);
          return function () {
            try { unreg(); } catch (err) { /* ignore */ }
            var i = rec.resources.themeOffs.indexOf(unreg);
            if (i >= 0) rec.resources.themeOffs.splice(i, 1);
          };
        },
        unregister: function (themeId) { if (window.FairyThemes) window.FairyThemes.unregister(themeId); },
        setActive: function (themeId) { return window.FairyThemes ? window.FairyThemes.setActive(themeId) : false; },
        getActive: function () { return window.FairyThemes ? window.FairyThemes.getActive() : 'glass'; },
        hasPending: function () { return !!(window.FairyThemes && typeof window.FairyThemes.hasPending === 'function' && window.FairyThemes.hasPending()); },
        onChange: function (fn) {
          if (!window.FairyThemes || typeof window.FairyThemes.subscribe !== 'function' || typeof fn !== 'function') return function () {};
          var wrapped = function (themeId) {
            if (!active.has(id)) return;
            try {
              var r = fn(themeId);
              if (r && typeof r.then === 'function') r.catch(function (err) { failPlugin(rec, err, '主题回调 Promise 异常'); });
            } catch (err) { failPlugin(rec, err, '主题回调异常'); }
          };
          var off = window.FairyThemes.subscribe(wrapped);
          rec.resources.themeOffs.push(off);
          return function () {
            try { off(); } catch (err) { /* ignore */ }
            var i = rec.resources.themeOffs.indexOf(off);
            if (i >= 0) rec.resources.themeOffs.splice(i, 1);
          };
        },
        list: function () { return window.FairyThemes ? window.FairyThemes.list() : []; },
        pickSkin: function () {
          try {
            if (window.sona && window.sona.themes && typeof window.sona.themes.pickSkin === 'function') return window.sona.themes.pickSkin();
          } catch (err) { /* ignore */ }
          return Promise.resolve({ ok: false, error: { message: '当前版本不支持导入皮肤文件' } });
        },
      };
    }

    if (grants.panel) {
      api.panel = function (def) {
        if (!def || typeof def.render !== 'function') return function () {};
        var item = { title: String(def.title || ''), render: def.render };
        panels.push(item);
        if (typeof renderPanel === 'function') renderPanel();
        return function () {
          var i = panels.indexOf(item);
          if (i >= 0) panels.splice(i, 1);
          if (typeof renderPanel === 'function') renderPanel();
        };
      };
    } else {
      api.panel = function () { return function () {}; };
    }

    if (grants.media && window.sona && window.sona.media) {
      api.media = {
        mvSearch: function (opts) { return window.sona.media.mvSearch(opts || {}); },
        mvResolve: function (item, opts) { return window.sona.media.mvResolve(item || {}, opts || {}); },
        mvForSong: function (song, opts) { return window.sona.media.mvForSong(song || {}, opts || {}); },
      };
    }
    if (grants.external) {
      api.external = {
        open: function (url) {
          var u = String(url == null ? '' : url);
          if (!/^https?:\/\//i.test(u)) return Promise.resolve({ ok: false });
          try {
            if (typeof host.openExternal === 'function') return host.openExternal(u);
            if (window.sona && typeof window.sona.openExternal === 'function') return window.sona.openExternal(u);
          } catch (err) { /* ignore */ }
          return Promise.resolve({ ok: false });
        },
      };
    }

    return api;
  }

  function createRec(id, meta, styleText, initialData) {
    var grants = {};
    var compat = !!meta.compatMode;
    if (compat) ALL_PERMISSIONS.forEach(function (k) { grants[k] = true; });
    else (Array.isArray(meta.permissions) ? meta.permissions : []).forEach(function (k) { if (ALL_PERMISSIONS.indexOf(k) >= 0) grants[k] = true; });
    var rec = {
      id: id, meta: meta || { id: id, name: id }, compatMode: compat, grants: grants,
      mod: null, api: null, torn: false, panels: [], saveTimer: 0, eventEntries: [],
      data: initialData && typeof initialData === 'object' ? initialData : {},
      resources: { timers: new Map(), rafs: new Map(), listeners: [], styles: new Set(), nodes: new Set(), offs: [], themeOffs: [] },
    };
    buildSandbox(rec);
    rec.api = makeApi(rec, styleText);
    return rec;
  }

  /* ----- 生命周期 ----- */
  async function activate(id) {
    if (!bridge || !id) return false;
    teardown(id);
    delete errors[id];
    var pack = null;
    try {
      pack = await bridge.get(id);
    } catch (err) {
      errors[id] = '读取失败：' + errMsg(err);
      return false;
    }
    if (!pack || !pack.ok) {
      errors[id] = (pack && pack.error && pack.error.message) || '读取插件失败';
      return false;
    }
    var meta = pack.plugin || { id: id, name: id };
    var initialData = {};
    try {
      var d = await bridge.dataGet(id);
      initialData = d && d.ok ? d.data : {};
    } catch (err) { /* 无历史数据 */ }

    var rec = createRec(id, meta, pack.style || '', initialData);
    active.set(id, rec);

    if (pack.style) rec.api.css(pack.style);

    var mod = null;
    try {
      var define = function (m) { mod = m; };
      var code = String(pack.code || '');
      if (!code.trim()) throw new Error('入口脚本是空的');
      var fn = new Function(
        'define', 'api', 'window', 'document', 'self', 'globalThis',
        'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'requestAnimationFrame', 'cancelAnimationFrame', 'Image',
        'fetch', 'XMLHttpRequest', 'WebSocket', 'localStorage', 'sessionStorage', 'navigator', 'location',
        '"use strict";\n' + code + '\n//# sourceURL=fairy-plugin://' + id + '/index.js'
      );
      fn.call(rec.windowProxy, define, rec.api, rec.windowProxy, rec.documentProxy, rec.windowProxy, rec.windowProxy,
        rec.timers.setTimeout, rec.timers.setInterval, rec.timers.clearTimeout, rec.timers.clearInterval, rec.timers.raf, rec.timers.caf, rec.imageCtor,
        undefined, undefined, undefined, undefined, undefined, undefined, undefined);
    } catch (err) {
      errors[id] = '脚本错误：' + errMsg(err);
      console.error('[FairyPlugins] 插件 "' + id + '" 执行失败：', err);
      teardown(id, { fromError: true });
      toast('插件「' + (meta.name || id) + '」启用失败，已停用：' + errMsg(err), 'err');
      persistDisabled(id);
      return false;
    }
    if (!mod || typeof mod !== 'object') {
      errors[id] = '插件没有调用 define({ onEnable, onDisable })';
      teardown(id, { fromError: true });
      toast('插件「' + (meta.name || id) + '」启用失败，已停用：入口没有调用 define', 'err');
      persistDisabled(id);
      return false;
    }
    rec.mod = mod;
    try {
      document.body.classList.add('fairy-plugin-' + id);
      if (typeof mod.onEnable === 'function') {
        var ret = mod.onEnable(rec.api);
        if (ret && typeof ret.then === 'function') {
          await ret;
          if (rec.torn || !active.has(id)) return false;
        }
      }
      delete errors[id];
      return true;
    } catch (err) {
      errors[id] = '启用失败：' + errMsg(err);
      console.error('[FairyPlugins] 插件 "' + id + '" 启用失败：', err);
      teardown(id, { fromError: true });
      toast('插件「' + (meta.name || id) + '」运行出错，已自动停用', 'err');
      persistDisabled(id);
      return false;
    }
  }

  /* 插件未捕获的 Promise rejection：按 sourceURL 栈归属到具体插件并自动停用 */
  window.addEventListener('unhandledrejection', function (ev) {
    try {
      var stack = errStack(ev && ev.reason);
      var m = stack.match(/fairy-plugin:\/\/([a-z0-9_-]+)\/index\.js/i);
      if (!m) return;
      var rec = active.get(m[1]);
      if (!rec) return;
      if (ev.preventDefault) ev.preventDefault();
      failPlugin(rec, ev.reason, 'Promise 异常');
    } catch (err) { /* ignore */ }
  });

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
    // v6.10.13：增量启动——已在运行的插件不重建 iframe，避免重复 boot 时唱片机等插件短暂卸载而闪回默认封面
    var want = Object.create(null);
    for (var j = 0; j < catalog.length; j++) {
      if (catalog[j] && catalog[j].enabled) want[catalog[j].id] = true;
    }
    Array.from(active.keys()).forEach(function (id) {
      if (!want[id]) teardown(id);
    });
    for (var i = 0; i < catalog.length; i++) {
      if (catalog[i] && catalog[i].enabled && !active.has(catalog[i].id)) await activate(catalog[i].id);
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
      var ok = await activate(id);
      if (!ok && errors[id]) {
        // activate 已经在内部提示并持久化停用；这里只刷新面板
        renderPanel();
        return;
      }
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
      toast('安装失败：' + errMsg(err), 'err');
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
      toast('安装失败：' + errMsg(err), 'err');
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
    var compat = !!p.compatMode;
    var permText = '';
    if (!compat && Array.isArray(p.permissions) && p.permissions.length) {
      permText = p.permissions.map(function (k) { return PERM_LABEL[k] || k; }).join('、');
    }
    return (
      '<div class="plg-item' + (on ? '' : ' is-off') + (compat ? ' is-compat' : '') + '" data-plg-id="' + id + '">' +
        '<span class="plg-ic" aria-hidden="true">' + iconSvg(p.icon) + '</span>' +
        '<div class="plg-main">' +
          '<div class="plg-name">' +
            '<span>' + esc(p.name || p.id) + '</span>' +
            '<span class="plg-ver">v' + esc(p.version || '1.0.0') + '</span>' +
            (p.builtin ? '<span class="plg-badge is-builtin">内置</span>' : '<span class="plg-badge">自制</span>') +
            '<span class="plg-badge is-cat">' + esc(CAT_LABEL[p.category] || '其他') + '</span>' +
            (compat ? '<span class="plg-badge is-compat" title="旧插件未声明 permissions，已按兼容模式加载">兼容模式</span>' : '') +
          '</div>' +
          (p.description ? '<div class="plg-desc">' + esc(p.description) + '</div>' : '') +
          (compat ? '<div class="plg-compat-note">未声明权限，已按旧版兼容模式加载；不影响使用，建议在 plugin.json 补充 permissions 声明。</div>' : (permText ? '<div class="plg-perms">权限：' + esc(permText) + '</div>' : '')) +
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
    var compatCount = 0;
    for (var i = 0; i < catalog.length; i++) {
      if (catalog[i] && catalog[i].enabled) enabledCount++;
      if (catalog[i] && catalog[i].compatMode) compatCount++;
    }
    if (sum) {
      sum.textContent = catalog.length
        ? ('已安装 ' + catalog.length + ' 个插件，已启用 ' + enabledCount + ' 个。' + (compatCount ? ('其中 ' + compatCount + ' 个未声明权限，按兼容模式加载。') : '') + '自制插件：在下载目录找到示例模板改好后，把文件夹压缩成 zip 再点「安装 zip 插件」。')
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
      var panels = a && a.panels;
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
          body.textContent = '面板渲染失败：' + errMsg(err);
        }
      });
    });
  }

  window.FairyPlugins = {
    setHost: function (h) {
      if (!h || typeof h !== 'object') return;
      if (typeof h.toast === 'function') host.toast = h.toast;
      if (typeof h.getPlayer === 'function') host.getPlayer = h.getPlayer;
      if (h.playback && typeof h.playback === 'object') host.playback = h.playback;
      if (typeof h.openExternal === 'function') host.openExternal = h.openExternal;
      if (h.version) host.version = String(h.version);
    },
    boot: boot,
    shutdown: shutdown,
    emit: emit,
    renderPanel: renderPanel,
    isActive: function (id) { return active.has(id); },
    activeIds: function () { return Array.from(active.keys()); },
    /* 供真实冒烟测试检查插件资源是否清理干净 */
    _debugResourceCounts: function (id) {
      var rec = active.get(id);
      if (!rec) return null;
      return {
        timers: rec.resources.timers.size,
        rafs: rec.resources.rafs.size,
        listeners: rec.resources.listeners.length,
        styles: rec.resources.styles.size,
        nodes: rec.resources.nodes.size,
        panels: rec.panels.length,
      };
    },
  };
})();