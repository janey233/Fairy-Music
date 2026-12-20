/* ======================================================================
 * v5.38 Fairy Music 主题风格管理器
 *
 * 默认主题：glass（玻璃风格，原有外观）。
 * 插件通过 api.theme.register({ id, name, author, description, kind, swatch, css, vars })
 * 注册新的界面风格；激活后 html[data-fairy-theme="<id>"] 生效，
 * 同时注入主题 CSS 与行内 CSS 变量。停用插件或主题时会自动回退到 glass。
 * ====================================================================== */
(function () {
  'use strict';
  if (window.FairyThemes) return;

  var DEFAULT_ID = 'glass';
  var defs = new Map();
  var activeId = DEFAULT_ID;
  var desiredId = null;
  var appliedVars = [];
  var host = { persist: null, onChange: null };
  var subs = [];

  function normId(id) {
    return String(id == null ? '' : id).trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48);
  }

  function normalizeDef(d) {
    var id = normId(d && d.id);
    if (!id || id === DEFAULT_ID) return null;
    var vars = {};
    if (d.vars && typeof d.vars === 'object') {
      Object.keys(d.vars).forEach(function (k) {
        var name = String(k).charAt(0) === '-' ? String(k) : ('--' + String(k));
        if (/^--[a-zA-Z0-9_-]+$/.test(name)) vars[name] = String(d.vars[k]);
      });
    }
    return {
      id: id,
      name: String(d.name || id).slice(0, 40),
      author: String(d.author || '').slice(0, 40),
      description: String(d.description || '').slice(0, 120),
      kind: String(d.kind || 'custom').slice(0, 24),
      /* v5.55：可选明暗基调（light / dark），让弹窗、调音台等组件跟随当前主题风格的明暗 */
      tone: (d.tone === 'light' || d.tone === 'dark') ? d.tone : '',
      swatch: Array.isArray(d.swatch) ? d.swatch.slice(0, 5).map(String) : [],
      css: typeof d.css === 'string' ? d.css : '',
      vars: vars,
      builtin: !!d.builtin,
    };
  }

  function clearApplied() {
    var root = document.documentElement;
    for (var i = 0; i < appliedVars.length; i++) {
      try { root.style.removeProperty(appliedVars[i]); } catch (err) { /* ignore */ }
    }
    appliedVars = [];
  }

  function apply() {
    var root = document.documentElement;
    var styleEl = document.getElementById('fairy-theme-css');
    clearApplied();
    var d = defs.get(activeId);
    if (!d) {
      activeId = DEFAULT_ID;
      delete root.dataset.fairyTheme;
      delete root.dataset.fairyThemeKind;
      delete root.dataset.fairyThemeTone;
      if (styleEl && styleEl.parentNode) styleEl.parentNode.removeChild(styleEl);
      return;
    }
    root.dataset.fairyTheme = d.id;
    root.dataset.fairyThemeKind = d.kind || 'custom';
    if (d.tone) root.dataset.fairyThemeTone = d.tone;
    else delete root.dataset.fairyThemeTone;
    if (d.css) {
      if (!styleEl) {
        styleEl = document.createElement('style');
        styleEl.id = 'fairy-theme-css';
        styleEl.setAttribute('data-fairy-theme-css', d.id);
        (document.head || document.documentElement).appendChild(styleEl);
      }
      styleEl.textContent = d.css;
    } else if (styleEl && styleEl.parentNode) {
      styleEl.parentNode.removeChild(styleEl);
    }
    Object.keys(d.vars).forEach(function (name) {
      try {
        root.style.setProperty(name, d.vars[name]);
        appliedVars.push(name);
      } catch (err) { /* ignore */ }
    });
  }

  function notify() {
    var snapshot = subs.slice();
    for (var i = 0; i < snapshot.length; i++) {
      try { snapshot[i](activeId); } catch (err) { console.error('[FairyThemes] 主题订阅回调出错：', err); }
    }
    if (typeof host.onChange === 'function') {
      try { host.onChange(activeId); } catch (err) { console.error('[FairyThemes] onChange 出错：', err); }
    }
  }

  /* v5.38.1：主题切换订阅（插件 / 面板用）。返回取消订阅函数。 */
  function subscribe(fn) {
    if (typeof fn !== 'function') return function () {};
    subs.push(fn);
    return function () {
      var i = subs.indexOf(fn);
      if (i >= 0) subs.splice(i, 1);
    };
  }

  function persist() {
    if (typeof host.persist === 'function') {
      try { host.persist(activeId); } catch (err) { /* ignore */ }
    }
  }

  function register(def) {
    var d = normalizeDef(def);
    if (!d) return function () {};
    defs.set(d.id, d);
    if (desiredId === d.id) {
      activeId = d.id;
      desiredId = null;
    }
    apply();
    notify();
    return function () { unregister(d.id); };
  }

  function unregister(id) {
    id = normId(id);
    if (!defs.has(id)) return;
    defs.delete(id);
    if (activeId === id) {
      activeId = DEFAULT_ID;
      desiredId = null;
      persist();
    }
    apply();
    notify();
  }

  function setActive(id, opts) {
    id = id ? normId(id) : DEFAULT_ID;
    if (id !== DEFAULT_ID && !defs.has(id)) return false;
    desiredId = null;
    if (activeId === id) {
      apply();
      return true;
    }
    activeId = id;
    apply();
    if (!opts || opts.persist !== false) persist();
    notify();
    return true;
  }

  function list() {
    var out = [{
      id: DEFAULT_ID,
      name: '玻璃风格',
      author: 'Fairy Music',
      description: '默认的玻璃风格外观：通透、光泽与背景折射。',
      kind: 'glass',
      swatch: ['#15161a', '#8e8e93', '#ffffff'],
      builtin: true,
      active: activeId === DEFAULT_ID,
    }];
    defs.forEach(function (d) {
      out.push({
        id: d.id,
        name: d.name,
        author: d.author,
        description: d.description,
        kind: d.kind,
        tone: d.tone || '',
        swatch: d.swatch,
        builtin: d.builtin,
        active: activeId === d.id,
      });
    });
    return out;
  }

  function configure(opts) {
    if (!opts || typeof opts !== 'object') return;
    if (typeof opts.persist === 'function') host.persist = opts.persist;
    if (typeof opts.onChange === 'function') host.onChange = opts.onChange;
    if (typeof opts.initial === 'string') {
      var want = normId(opts.initial) || DEFAULT_ID;
      // v5.58：flat 已成为正式扁平风主题，不再回落到液态玻璃
      if (want === DEFAULT_ID) {
        activeId = DEFAULT_ID;
        desiredId = null;
      } else if (defs.has(want)) {
        activeId = want;
        desiredId = null;
      } else {
        // 主题插件稍后才启用：先记住选择，注册时自动生效
        activeId = DEFAULT_ID;
        desiredId = want;
      }
      apply();
    }
  }

  /* v5.58：更新已注册主题的配色 / 描述 / 明暗基调（扁平风切换皮肤时用） */
  function update(def) {
    if (!def || typeof def !== 'object') return false;
    var id = normId(def.id);
    if (!id || !defs.has(id)) return false;
    var prev = defs.get(id);
    var next = normalizeDef(Object.assign({}, prev, def, { id: id, builtin: prev.builtin }));
    if (!next) return false;
    defs.set(id, next);
    if (activeId === id) { apply(); notify(); }
    return true;
  }

  window.FairyThemes = {
    DEFAULT_ID: DEFAULT_ID,
    configure: configure,
    register: register,
    unregister: unregister,
    update: update,
    setActive: setActive,
    getActive: function () { return activeId; },
    /* v5.38.1：是否有一个已保存、但对应主题插件还没加载完的待应用主题 */
    hasPending: function () { return !!desiredId; },
    get: function (id) { return defs.get(normId(id)) || null; },
    list: list,
    subscribe: subscribe,
    apply: apply,
    reapply: apply,
  };
})();