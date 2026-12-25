/* 看 MV · 哔哩哔哩：搜索各平台 MV 与 B 站视频，支持动态 MV 封面联动 */
var mvPluginCleanup = null;
define({
  onEnable(api) {
    var OWNER = 'fairy-mv-video';
    var media = api.media || (window.sona && window.sona.media);
    if (!media) {
      api.toast('当前版本不支持视频检索', 'error');
      return;
    }

    var SVG_VIDEO = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="6" width="12.5" height="12" rx="2.4"/><path d="M16 10.4l4.5-2.4v8L16 13.6"/></svg>';
    var SVG_SEARCH = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="6.4"/><path d="M15.8 15.8L20 20"/></svg>';
    var SVG_PLAY = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13l11-6.5z"/></svg>';

    var SOURCES = [
      { id: 'all', label: '全部' },
      { id: 'netease', label: '网易云' },
      { id: 'qq', label: 'QQ 音乐' },
      { id: 'kugou', label: '酷狗' },
      { id: 'bilibili', label: '哔哩哔哩' }
    ];
    var PF_NAME = { netease: '网易云', qq: 'QQ 音乐', kugou: '酷狗', bilibili: '哔哩哔哩' };

    var state = {
      layer: null,
      input: null,
      video: null,
      source: 'all',
      keyword: '',
      items: [],
      current: null,
      searchSeq: 0,
      playSeq: 0,
      searchTimer: 0,
      launcher: null,
      injectTimer: 0,
      open0: false,
      offPanel: null,
      offTrack: null,
      offCustom: null
    };
    var docListeners = [];

    function esc(s) {
      return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
      });
    }
    function fmtDur(sec) {
      var n = Math.round(Number(sec) || 0);
      if (n <= 0) return '';
      var m = Math.floor(n / 60);
      var s = n % 60;
      return m + ':' + (s < 10 ? '0' : '') + s;
    }
    function fmtCount(n) {
      n = Number(n) || 0;
      if (n >= 100000000) return (n / 100000000).toFixed(1).replace(/\.0$/, '') + ' 亿';
      if (n >= 10000) return (n / 10000).toFixed(1).replace(/\.0$/, '') + ' 万';
      return n > 0 ? String(n) : '';
    }
    // 封面走应用内图片代理，避免外部站点防盗链或内容安全策略拦截
    function coverUrl(cover, platform) {
      var c = String(cover || '').trim();
      if (!c) return '';
      try {
        if (window.Util && typeof window.Util.coverSrc === 'function') {
          return window.Util.coverSrc({ cover: c, platform: platform || '' });
        }
      } catch (e) { /* ignore */ }
      return c;
    }
    // 按关键词为聚合结果排序：标题 / 歌手命中优先，官方与常见高清版本略加分，翻唱 / 合集 / 现场降权
    function rankItems(list, kw) {
      var norm = function (s) { return String(s == null ? '' : s).toLowerCase().replace(/[\s\u3000]+/g, ' ').trim(); };
      var compact = function (s) {
        return norm(s).replace(/[()[\]{}（）【】《》〈〉「」『』"'“”‘’·•・,，.。!！?？:：;；、~～_\-—–/\\|+&@#%^*=]/g, '');
      };
      var tokens = norm(kw).split(/\s+/).map(compact).filter(function (t) {
        return t && !/^(mv|official|video|高清|超清|官方|完整版|歌词版)$/i.test(t);
      });
      if (!tokens.length) return list.slice();
      var kwC = compact(kw);
      var scored = list.map(function (it, i) {
        var rawTitle = String(it.title || '');
        var t = norm(rawTitle);
        var tc = compact(rawTitle);
        var a = norm(it.artist);
        var ac = compact(it.artist);
        var tCore = compact(rawTitle.replace(/[（(【\[].*?[）)】\]]/g, ' '));
        var sc = 0;
        for (var k = 0; k < tokens.length; k++) {
          var tok = tokens[k];
          var inT = t.indexOf(tok) >= 0 || tc.indexOf(tok) >= 0;
          var inA = a.indexOf(tok) >= 0 || ac.indexOf(tok) >= 0;
          if (inT) sc += 20;
          if (inA) sc += 18;
          if (inT && inA) sc += 6;
        }
        if (kwC && tc.indexOf(kwC) >= 0) sc += 16;
        if (tokens[0] && (tCore === tokens[0] || tc === tokens[0])) sc += 12;
        if (/(live|现场|演唱会|音乐节|饭拍|翻唱|cover|remix|dj版|伴奏|纯音乐|翻弹|指弹)/i.test(rawTitle)) sc -= 28;
        if (/(教程|教学|合集|串烧|歌单|盘点|reaction|解说|混剪|挑战)/i.test(rawTitle)) sc -= 24;
        if (/(官方|official|\bmv\b|1080p|4k|高清|超清|完整版|黑胶|无损|hi-res)/i.test(rawTitle)) sc += 5;
        var pc = Number(it.playCount) || 0;
        if (pc > 0) sc += Math.min(8, Math.log10(pc + 1) * 1.4);
        if (it.platform !== 'bilibili') sc += 3;
        return { it: it, i: i, sc: sc };
      });
      scored.sort(function (x, y) { return (y.sc - x.sc) || (x.i - y.i); });
      return scored.map(function (x) { return x.it; });
    }
    function getPlayer() {
      try { return api.player.get() || {}; } catch (e) { return {}; }
    }
    function getCurrentSong() {
      var p = getPlayer();
      return p && p.song ? p.song : null;
    }
    function songKeyword(s) {
      if (!s) return '';
      return [s.title || '', s.artist || ''].filter(Boolean).join(' ').trim();
    }
    function safeToast(msg, type) {
      try { api.toast(String(msg || ''), type || 'info'); } catch (e) { /* ignore */ }
    }

    /* ---------------- 入口按钮（歌曲播放页右上角图标） ---------------- */
    function injectLauncher() {
      if (state.launcher && state.launcher.isConnected) return true;
      var host = document.querySelector('#nowplaying .np-extra-icons');
      if (!host) return false;
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'fmv-launch-btn';
      btn.setAttribute('data-fp-owner', OWNER);
      btn.title = '看 MV / B 站视频';
      btn.setAttribute('aria-label', '看 MV 和哔哩哔哩视频');
      btn.innerHTML = SVG_VIDEO;
      var toolsBtn = host.querySelector('#npToolsBtn');
      if (toolsBtn && toolsBtn.parentNode === host) host.insertBefore(btn, toolsBtn);
      else host.appendChild(btn);
      btn.addEventListener('click', function (e) {
        e.stopPropagation();
        openWithSong(false);
      });
      state.launcher = btn;
      return true;
    }
    function scheduleInject() {
      if (injectLauncher()) return;
      var tries = 0;
      clearInterval(state.injectTimer);
      state.injectTimer = setInterval(function () {
        tries++;
        if (injectLauncher() || tries >= 40) clearInterval(state.injectTimer);
      }, 300);
    }

    /* ---------------- 弹层 DOM ---------------- */
    function buildLayer() {
      if (state.layer && state.layer.isConnected) return;
      var layer = document.createElement('div');
      layer.className = 'fmv-layer';
      layer.setAttribute('data-fp-owner', OWNER);
      layer.setAttribute('role', 'dialog');
      layer.setAttribute('aria-modal', 'true');
      layer.setAttribute('aria-label', '看 MV 和哔哩哔哩视频');
      layer.setAttribute('aria-hidden', 'true');
      layer.innerHTML = ''
        + '<div class="fmv-backdrop" data-fmv-close></div>'
        + '<div class="fmv-shell">'
        + '  <header class="fmv-head">'
        + '    <div class="fmv-brand">'
        + '      <span class="fmv-brand-ic">' + SVG_VIDEO + '</span>'
        + '      <span class="fmv-brand-tx"><b>看 MV</b><em>MV · 哔哩哔哩</em></span>'
        + '    </div>'
        + '    <button type="button" class="fmv-close" data-fmv-close aria-label="关闭" title="关闭（Esc）">'
        + '      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>'
        + '    </button>'
        + '  </header>'
        + '  <div class="fmv-searchrow">'
        + '    <div class="fmv-search">'
        + '      <span class="fmv-search-ic">' + SVG_SEARCH + '</span>'
        + '      <input class="fmv-input" type="search" placeholder="搜索歌曲、歌手或 B 站视频" autocomplete="off" spellcheck="false" maxlength="80">'
        + '      <button type="button" class="fmv-clear" aria-label="清空" title="清空">'
        + '        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M7 7l10 10M17 7L7 17"/></svg>'
        + '      </button>'
        + '    </div>'
        + '    <button type="button" class="fmv-go">搜索</button>'
        + '    <button type="button" class="fmv-cur" title="按当前播放的歌曲搜索"><span class="fmv-cur-dot"></span><span class="fmv-cur-tx">当前歌曲</span></button>'
        + '  </div>'
        + '  <div class="fmv-filters" role="tablist" aria-label="视频来源">'
        + SOURCES.map(function (s, i) {
          return '<button type="button" role="tab" class="fmv-filter' + (i === 0 ? ' is-on' : '') + '" data-src="' + s.id + '" aria-selected="' + (i === 0 ? 'true' : 'false') + '">' + esc(s.label) + '</button>';
        }).join('')
        + '  </div>'
        + '  <div class="fmv-body">'
        + '    <section class="fmv-stage" hidden>'
        + '      <div class="fmv-stagebar">'
        + '        <button type="button" class="fmv-back" title="回到搜索结果">'
        + '          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.5 6l-6 6 6 6"/></svg><span>返回结果</span>'
        + '        </button>'
        + '        <span class="fmv-stage-q"></span>'
        + '      </div>'
        + '      <div class="fmv-player">'
        + '        <video class="fmv-video" controls playsinline preload="metadata"></video>'
        + '        <button type="button" class="fmv-bigplay" aria-label="播放">' + SVG_PLAY + '</button>'
        + '        <div class="fmv-player-state" aria-live="polite"></div>'
        + '      </div>'
        + '      <div class="fmv-now">'
        + '        <div class="fmv-now-meta">'
        + '          <b class="fmv-now-title"></b>'
        + '          <span class="fmv-now-sub"></span>'
        + '        </div>'
        + '        <div class="fmv-now-actions">'
        + '          <span class="fmv-q"></span>'
        + '          <button type="button" class="fmv-ext" title="在浏览器打开原视频">原站打开</button>'
        + '        </div>'
        + '      </div>'
        + '    </section>'
        + '    <div class="fmv-results-head"><span class="fmv-res-head-tx">搜索结果</span><span class="fmv-res-kw"></span><span class="fmv-res-n"></span></div>'
        + '    <div class="fmv-results" role="list"></div>'
        + '    <div class="fmv-empty">'
        + '      <div class="fmv-empty-ic">' + SVG_VIDEO + '</div>'
        + '      <b class="fmv-empty-t">搜一首歌的 MV，或者找点想看的 B 站视频</b>'
        + '      <span class="fmv-empty-s">支持网易云、QQ 音乐、酷狗与哔哩哔哩，点歌曲播放页的「看 MV」会自动带入当前歌曲</span>'
        + '    </div>'
        + '  </div>'
        + '</div>';
      document.body.appendChild(layer);
      state.layer = layer;
      state.input = layer.querySelector('.fmv-input');
      state.video = layer.querySelector('.fmv-video');

      var input = state.input;
      var video = state.video;

      layer.querySelectorAll('[data-fmv-close]').forEach(function (n) {
        n.addEventListener('click', function () { close(); });
      });
      layer.querySelector('.fmv-go').addEventListener('click', function () {
        runSearch(input.value);
      });
      layer.querySelector('.fmv-clear').addEventListener('click', function () {
        input.value = '';
        input.focus();
        updateClear();
        resetResults('输入歌名或歌手开始搜索');
      });
      input.addEventListener('input', updateClear);
      input.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') {
          e.preventDefault();
          runSearch(input.value);
        }
      });
      layer.querySelector('.fmv-filters').addEventListener('click', function (e) {
        var b = e.target.closest('.fmv-filter');
        if (!b) return;
        setSource(b.getAttribute('data-src'));
      });
      layer.querySelector('.fmv-cur').addEventListener('click', function () {
        openWithSong(true);
      });
      layer.querySelector('.fmv-back').addEventListener('click', function () {
        hideStage();
      });
      layer.querySelector('.fmv-bigplay').addEventListener('click', function () {
        if (!video.getAttribute('src')) return;
        try { video.play().catch(function () {}); } catch (e) { /* ignore */ }
      });
      layer.querySelector('.fmv-video').addEventListener('click', function () {
        if (video.paused && video.getAttribute('src')) {
          try { video.play().catch(function () {}); } catch (e) { /* ignore */ }
        }
      });
      layer.querySelector('.fmv-ext').addEventListener('click', function () {
        var cur = state.current;
        var u = cur && cur.url ? String(cur.url) : '';
        if (/^https?:\/\//i.test(u)) {
          try {
            if (api.external && typeof api.external.open === 'function') api.external.open(u);
            else if (window.sona && typeof window.sona.openExternal === 'function') window.sona.openExternal(u);
          } catch (e) { /* ignore */ }
        }
      });
      layer.querySelector('.fmv-results').addEventListener('click', function (e) {
        var card = e.target.closest('.fmv-card');
        if (!card) return;
        var idx = Number(card.getAttribute('data-idx'));
        var item = state.items[idx];
        if (item) playItem(item);
      });

      video.addEventListener('playing', function () {
        setPlayerState('playing');
      });
      video.addEventListener('canplay', function () {
        if (!video.paused) setPlayerState('playing');
        else setPlayerState('paused');
      });
      video.addEventListener('waiting', function () {
        if (video.getAttribute('src')) setPlayerState('loading', '正在缓冲…');
      });
      video.addEventListener('pause', function () {
        if (video.getAttribute('src') && !video.ended) setPlayerState('paused');
      });
      video.addEventListener('ended', function () {
        setPlayerState('ended');
      });
      video.addEventListener('error', function () {
        if (!video.getAttribute('src')) return;
        setPlayerState('error', '这个视频暂时播放不了，换一个来源试试');
      });

      layer.addEventListener('keydown', function (e) {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          close();
          return;
        }
        e.stopPropagation();
      }, true);
    }

    function updateClear() {
      if (!state.layer || !state.input) return;
      var clr = state.layer.querySelector('.fmv-clear');
      if (clr) clr.classList.toggle('is-on', !!state.input.value.trim());
    }

    function renderCurChip() {
      if (!state.layer) return;
      var tx = state.layer.querySelector('.fmv-cur-tx');
      var s = getCurrentSong();
      if (tx) tx.textContent = s && s.title ? ('当前：' + s.title) : '当前歌曲';
      var btn = state.layer.querySelector('.fmv-cur');
      if (btn) btn.classList.toggle('is-empty', !(s && s.title));
    }

    /* ---------------- 搜索 ---------------- */
    function setSource(src) {
      if (!SOURCES.some(function (s) { return s.id === src; })) return;
      state.source = src;
      if (!state.layer) return;
      state.layer.querySelectorAll('.fmv-filter').forEach(function (b) {
        var on = b.getAttribute('data-src') === src;
        b.classList.toggle('is-on', on);
        b.setAttribute('aria-selected', on ? 'true' : 'false');
      });
      var placeholder = src === 'bilibili' ? '搜索哔哩哔哩视频，例如：晴天 MV、音乐现场' : '搜索歌曲、歌手或 B 站视频';
      if (state.input) state.input.placeholder = placeholder;
      if (state.keyword) runSearch(state.keyword);
    }

    function resetResults(text) {
      if (!state.layer) return;
      state.items = [];
      var grid = state.layer.querySelector('.fmv-results');
      var head = state.layer.querySelector('.fmv-results-head');
      var empty = state.layer.querySelector('.fmv-empty');
      if (grid) { grid.innerHTML = ''; grid.hidden = true; }
      if (head) head.hidden = true;
      if (empty) {
        empty.hidden = false;
        var t = empty.querySelector('.fmv-empty-t');
        if (t && text) t.textContent = text;
      }
    }

    function setSearchBusy(busy) {
      if (!state.layer) return;
      state.layer.classList.toggle('is-searching', !!busy);
      var go = state.layer.querySelector('.fmv-go');
      if (go) {
        go.disabled = !!busy;
        go.textContent = busy ? '搜索中…' : '搜索';
      }
    }

    function skeleton(n) {
      var out = '';
      for (var i = 0; i < n; i++) {
        out += '<div class="fmv-card fmv-skel" aria-hidden="true"><div class="fmv-thumb"></div><div class="fmv-card-meta"><b></b><span></span></div></div>';
      }
      return out;
    }

    function runSearch(raw) {
      var kw = String(raw == null ? '' : raw).trim().replace(/\s+/g, ' ').slice(0, 80);
      state.keyword = kw;
      if (!state.layer) buildLayer();
      if (!kw) {
        state.searchSeq++;
        setSearchBusy(false);
        resetResults('输入歌名或歌手开始搜索');
        return;
      }
      var seq = ++state.searchSeq;
      setSearchBusy(true);
      resetResults('');
      var grid = state.layer.querySelector('.fmv-results');
      var empty = state.layer.querySelector('.fmv-empty');
      if (empty) empty.hidden = true;
      grid.hidden = false;
      grid.innerHTML = skeleton(8);
      state.layer.querySelector('.fmv-body').scrollTop = 0;

      var opts = { keyword: kw, limit: 8 };
      if (state.source !== 'all') opts.platforms = [state.source];
      Promise.resolve().then(function () {
        return media.mvSearch(opts);
      }).then(function (res) {
        if (seq !== state.searchSeq) return;
        setSearchBusy(false);
        var items = res && Array.isArray(res.items) ? res.items : [];
        state.items = rankItems(items, kw);
        renderResults(kw, state.items, (res && res.errors) || []);
      }).catch(function (err) {
        if (seq !== state.searchSeq) return;
        setSearchBusy(false);
        var msg = err && err.message ? err.message : '搜索失败，请稍后重试';
        resetResults('搜索失败：' + msg);
      });
    }

    function renderResults(kw, items, errors) {
      var layer = state.layer;
      if (!layer) return;
      var grid = layer.querySelector('.fmv-results');
      var head = layer.querySelector('.fmv-results-head');
      var empty = layer.querySelector('.fmv-empty');
      var kwEl = layer.querySelector('.fmv-res-kw');
      var nEl = layer.querySelector('.fmv-res-n');
      if (kwEl) kwEl.textContent = '「' + kw + '」';
      if (!items.length) {
        grid.hidden = true;
        grid.innerHTML = '';
        if (head) head.hidden = true;
        if (empty) {
          empty.hidden = false;
          var t = empty.querySelector('.fmv-empty-t');
          var s = empty.querySelector('.fmv-empty-s');
          if (t) t.textContent = '没有找到匹配的视频';
          if (s) s.textContent = errors && errors.length ? ('部分来源暂时不可用：' + errors[0]) : '换个关键词，或切到「哔哩哔哩」直接搜视频试试';
        }
        return;
      }
      if (empty) empty.hidden = true;
      if (head) {
        head.hidden = false;
        if (nEl) nEl.textContent = '共 ' + items.length + ' 条';
      }
      grid.hidden = false;
      grid.innerHTML = items.map(function (it, i) {
        var pf = it.platform || 'other';
        var dur = fmtDur(it.duration);
        var pc = fmtCount(it.playCount);
        var thumb = coverUrl(it.cover, pf);
        return ''
          + '<button type="button" class="fmv-card fmv-pf-' + esc(pf) + (state.current && state.current.id === it.id && state.current.platform === it.platform ? ' is-current' : '') + '" data-idx="' + i + '" role="listitem" title="播放：' + esc(it.title) + '">'
          + '  <span class="fmv-thumb">'
          + (thumb ? '    <img class="fmv-thumb-img" loading="lazy" decoding="async" alt="" src="' + esc(thumb) + '">' : '')
          + '    <span class="fmv-thumb-fb">' + SVG_VIDEO + '</span>'
          + '    <span class="fmv-thumb-shade"></span>'
          + '    <span class="fmv-play">' + SVG_PLAY + '</span>'
          + (dur ? '    <span class="fmv-dur">' + esc(dur) + '</span>' : '')
          + '    <span class="fmv-pf">' + esc(PF_NAME[pf] || it.platformName || pf) + '</span>'
          + '  </span>'
          + '  <span class="fmv-card-meta">'
          + '    <b class="fmv-card-title">' + esc(it.title || '未命名视频') + '</b>'
          + '    <span class="fmv-card-sub"><em>' + esc(it.artist || '未知歌手') + '</em>' + (pc ? '<i>' + esc(pc) + ' 次播放</i>' : '') + '</span>'
          + '  </span>'
          + '</button>';
      }).join('');
      grid.querySelectorAll('img.fmv-thumb-img').forEach(function (img) {
        img.addEventListener('error', function () {
          img.style.display = 'none';
        });
      });
    }

    /* ---------------- 播放 ---------------- */
    function setPlayerState(kind, text) {
      if (!state.layer) return;
      var player = state.layer.querySelector('.fmv-player');
      var box = state.layer.querySelector('.fmv-player-state');
      if (!player || !box) return;
      player.classList.toggle('is-loading', kind === 'loading');
      player.classList.toggle('is-playing', kind === 'playing');
      player.classList.toggle('is-paused', kind === 'paused');
      player.classList.toggle('is-error', kind === 'error');
      player.classList.toggle('is-idle', kind === 'idle' || kind === 'paused' || kind === 'ended');
      if (kind === 'error') {
        box.innerHTML = '<span class="fmv-state-t">' + esc(text || '播放失败') + '</span>'
          + '<button type="button" class="fmv-retry">重试</button>';
        var r = box.querySelector('.fmv-retry');
        if (r) r.addEventListener('click', function () {
          if (state.current) playItem(state.current);
        });
      } else if (kind === 'loading') {
        box.innerHTML = '<span class="fmv-spin"></span><span class="fmv-state-t">' + esc(text || '正在加载视频…') + '</span>';
      } else {
        box.innerHTML = '';
      }
    }

    function showStage(item) {
      if (!state.layer) return;
      var stage = state.layer.querySelector('.fmv-stage');
      if (stage) stage.hidden = false;
      state.layer.classList.add('has-stage');
      var q = state.layer.querySelector('.fmv-stage-q');
      if (q) q.textContent = item && item.title ? ('正在播放：' + item.title) : '';
      var body = state.layer.querySelector('.fmv-body');
      if (body) body.scrollTop = 0;
      var v = state.video;
      if (v) v.controls = true;
    }

    function hideStage() {
      if (!state.layer) return;
      state.playSeq++;
      var v = state.video;
      if (v) {
        try { v.pause(); } catch (e) { /* ignore */ }
        v.removeAttribute('src');
        try { v.load(); } catch (e) { /* ignore */ }
      }
      var stage = state.layer.querySelector('.fmv-stage');
      if (stage) stage.hidden = true;
      state.layer.classList.remove('has-stage');
      if (state.layer) {
        state.layer.querySelectorAll('.fmv-card.is-current').forEach(function (c) { c.classList.remove('is-current'); });
      }
      state.current = null;
      var body = state.layer.querySelector('.fmv-body');
      if (body) body.scrollTop = 0;
    }

    function playItem(item) {
      if (!item) return;
      buildLayer();
      var layer = state.layer;
      var video = state.video;
      var seq = ++state.playSeq;
      state.current = item;
      showStage(item);
      layer.querySelectorAll('.fmv-card').forEach(function (c) {
        var it = state.items[Number(c.getAttribute('data-idx'))];
        c.classList.toggle('is-current', !!it && it.platform === item.platform && it.id === item.id);
      });
      try { video.pause(); } catch (e) { /* ignore */ }
      video.removeAttribute('src');
      video.removeAttribute('poster');
      try { video.load(); } catch (e) { /* ignore */ }
      setPlayerState('loading', '正在解析视频地址…');
      var nowTitle = layer.querySelector('.fmv-now-title');
      var nowSub = layer.querySelector('.fmv-now-sub');
      var qEl = layer.querySelector('.fmv-q');
      if (nowTitle) nowTitle.textContent = item.title || '未命名视频';
      if (nowSub) nowSub.textContent = [PF_NAME[item.platform] || item.platformName || item.platform, item.artist || ''].filter(Boolean).join(' · ');
      if (qEl) qEl.textContent = '';

      media.mvResolve({ platform: item.platform, id: item.id, title: item.title, artist: item.artist, cover: item.cover, duration: item.duration, url: item.url }, { prefer: 'high' }).then(function (res) {
        if (seq !== state.playSeq || !state.layer) return;
        var st = res && res.stream ? res.stream : (res && res.data && res.data.stream ? res.data.stream : res);
        if (!st || !st.url) throw new Error('没有拿到可播放的视频地址');
        if (nowTitle && st.title) nowTitle.textContent = st.title;
        if (nowSub) nowSub.textContent = [PF_NAME[item.platform] || item.platformName || item.platform, (rArtist(st) || item.artist || '')].filter(Boolean).join(' · ');
        if (qEl) qEl.textContent = st.quality || '';
        if (st.cover && !item.cover) video.setAttribute('poster', coverUrl(st.cover, item.platform));
        setPlayerState('loading', '正在加载视频…');
        video.src = st.url;
        video.load();
        try { video.volume = 0.9; } catch (e) { /* ignore */ }
        var p = video.play();
        if (p && typeof p.catch === 'function') {
          p.catch(function () {
            if (seq !== state.playSeq) return;
            // 自动播放被拦截：保留原生控件，显示中央播放键
            if (!video.error) setPlayerState('paused');
          });
        }
      }).catch(function (err) {
        if (seq !== state.playSeq || !state.layer) return;
        var msg = err && err.message ? err.message : '视频解析失败';
        setPlayerState('error', msg);
      });
    }
    function rArtist(st) {
      return st && st.artist ? st.artist : '';
    }

    /* ---------------- 打开 / 关闭 ---------------- */
    function open(keyword) {
      buildLayer();
      renderCurChip();
      if (state.open0) {
        if (keyword) { state.input.value = keyword; updateClear(); runSearch(keyword); }
        setTimeout(function () { try { state.input.focus(); } catch (e) {} }, 30);
        return;
      }
      state.open0 = true;
      state.layer.classList.add('is-open');
      state.layer.setAttribute('aria-hidden', 'false');
      document.documentElement.classList.add('fmv-open');
      updateClear();
      if (keyword) {
        state.input.value = keyword;
        updateClear();
        runSearch(keyword);
      } else {
        renderCurChip();
        setTimeout(function () { try { state.input.focus(); } catch (e) {} }, 120);
      }
    }

    function openWithSong(focusInput) {
      buildLayer();
      renderCurChip();
      var s = getCurrentSong();
      var kw = songKeyword(s);
      if (!kw) {
        safeToast('先播放一首歌，再按当前歌曲搜索', 'info');
        open('');
        return;
      }
      open(kw);
      if (!focusInput) {
        setTimeout(function () { try { state.input.blur(); } catch (e) {} }, 60);
      }
    }

    function close() {
      if (!state.layer || !state.open0) return;
      state.open0 = false;
      state.searchSeq++;
      state.playSeq++;
      var v = state.video;
      if (v) {
        try { v.pause(); } catch (e) { /* ignore */ }
        v.removeAttribute('src');
        try { v.load(); } catch (e) { /* ignore */ }
      }
      state.layer.classList.remove('is-open');
      state.layer.setAttribute('aria-hidden', 'true');
      document.documentElement.classList.remove('fmv-open');
      if (state.input) { try { state.input.blur(); } catch (e) { /* ignore */ } }
      setSearchBusy(false);
    }

    /* ---------------- 动态 MV 封面点击联动 ---------------- */
    function onDocClickCapture(e) {
      if (e.button !== 0) return;
      // v1.0.1：只有点击独立的 MV 控件才打开看 MV；封面其余区域仍交给应用打开封面查看/下载
      var badge = e.target && e.target.closest ? e.target.closest('#npMvBadge') : null;
      if (!badge) return;
      var mode = '';
      try { mode = document.documentElement.getAttribute('data-cover-mode') || ''; } catch (err) { mode = ''; }
      if (mode !== 'mv') return;
      e.preventDefault();
      e.stopPropagation();
      if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
      openWithSong(false);
    }
    function onDocKey(e) {
      // 弹层打开时避免应用全局快捷键（尤其是空格播放/暂停）干扰视频播放
      if (!state.open0) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        close();
        return;
      }
      var t = e.target;
      if (t && state.layer && state.layer.contains(t)) e.stopPropagation();
    }
    document.addEventListener('click', onDocClickCapture, true);
    docListeners.push(function () { document.removeEventListener('click', onDocClickCapture, true); });
    document.addEventListener('keydown', onDocKey, false);
    docListeners.push(function () { document.removeEventListener('keydown', onDocKey, false); });

    function onCustomOpen(e) {
      var d = e && e.detail ? e.detail : {};
      if (d.keyword) open(String(d.keyword));
      else openWithSong(false);
    }
    window.addEventListener('fairy-open-mv', onCustomOpen);
    docListeners.push(function () { window.removeEventListener('fairy-open-mv', onCustomOpen); });

    /* ---------------- 设置面板 ---------------- */
    state.offPanel = api.panel({
      title: '看 MV · 哔哩哔哩',
      render: function (body) {
        body.innerHTML = ''
          + '<div class="fmv-panel">'
          + '  <div class="fmv-panel-tx"><b>看 MV · 哔哩哔哩</b><span>播放歌曲时点封面左上角的 MV 按钮或播放页右上角的视频图标，就能直接看 MV；点封面其余区域仍是查看 / 下载封面。也可以搜索任意歌曲、歌手或 B 站视频。</span></div>'
          + '  <button type="button" class="fmv-panel-btn">' + SVG_VIDEO + '<span>打开看 MV</span></button>'
          + '</div>';
        var btn = body.querySelector('.fmv-panel-btn');
        if (btn) btn.addEventListener('click', function () { openWithSong(false); });
      }
    });

    state.offTrack = api.on('track', function () {
      if (state.layer) renderCurChip();
    });

    scheduleInject();
    renderCurChip();

    state._cleanup = function () {
      clearInterval(state.injectTimer);
      if (state.offPanel) { try { state.offPanel(); } catch (e) { /* ignore */ } }
      if (state.offTrack) { try { state.offTrack(); } catch (e) { /* ignore */ } }
      docListeners.forEach(function (off) { try { off(); } catch (e) { /* ignore */ } });
      docListeners = [];
      if (state.video) {
        try { state.video.pause(); } catch (e) { /* ignore */ }
        try { state.video.removeAttribute('src'); state.video.load(); } catch (e) { /* ignore */ }
      }
      if (state.launcher && state.launcher.parentNode) state.launcher.parentNode.removeChild(state.launcher);
      if (state.layer && state.layer.parentNode) state.layer.parentNode.removeChild(state.layer);
      document.documentElement.classList.remove('fmv-open');
      state.layer = null;
      state.video = null;
      state.input = null;
      state.launcher = null;
      state.open0 = false;
    };
    mvPluginCleanup = state._cleanup;
  },

  onDisable(api) {
    try {
      if (mvPluginCleanup) mvPluginCleanup();
      mvPluginCleanup = null;
    } catch (e) { /* ignore */ }
  }
});