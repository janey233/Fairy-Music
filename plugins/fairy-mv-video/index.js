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
      offCustom: null,
      bgBox: null,
      bgVideo: null,
      bgEnabled: !!(api.storage && api.storage.get('bgMv', false) === true),
      bgKey: '',
      bgSeq: 0,
      bgMissed: [],
      userPaused: false,
      bgObs: null,
      seekWired: false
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
        + '      <div class="fmv-seek-row">'
        + '        <span class="fmv-time-cur">0:00</span>'
        + '        <input type="range" class="fmv-seek-range" min="0" max="1000" value="0" step="1" aria-label="MV 播放进度">'
        + '        <span class="fmv-time-dur">0:00</span>'
        + '        <button type="button" class="fmv-skip-btn" data-skip="-15" title="后退 15 秒">-15s</button>'
        + '        <button type="button" class="fmv-skip-btn" data-skip="15" title="快进 15 秒">+15s</button>'
        + '      </div>'
        + '      <div class="fmv-now">'
        + '        <div class="fmv-now-meta">'
        + '          <b class="fmv-now-title"></b>'
        + '          <span class="fmv-now-sub"></span>'
        + '        </div>'
        + '        <div class="fmv-now-actions">'
        + '          <button type="button" class="fmv-ext fmv-toggle-bg-in-modal" title="开关歌词背景 MV">背景MV：开</button>'
        + '          <button type="button" class="fmv-ext fmv-pause-bg-in-modal" title="暂停或继续 MV 画面（不影响声音）">暂停MV画面</button>'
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
      wireSeekControls();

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

    /* ---------------- 6.10.0 弹窗时长调节条 & 背景无声 MV ---------------- */
    function wireSeekControls() {
      if (state.seekWired || !state.layer || !state.video) return;
      state.seekWired = true;
      var layer = state.layer;
      var video = state.video;
      var range = layer.querySelector('.fmv-seek-range');
      var curEl = layer.querySelector('.fmv-time-cur');
      var durEl = layer.querySelector('.fmv-time-dur');
      var dragging = false;
      function syncBar() {
        if (!video) return;
        var d = Number(video.duration) || 0;
        var t = Number(video.currentTime) || 0;
        if (range && !dragging) range.value = String(d > 0 ? Math.round(t / d * 1000) : 0);
        if (curEl) curEl.textContent = fmtDur(t) || '0:00';
        if (durEl) durEl.textContent = d > 0 ? fmtDur(d) : '0:00';
      }
      if (range) {
        range.addEventListener('input', function () {
          dragging = true;
          var d = Number(video.duration) || 0;
          if (d > 0 && curEl) curEl.textContent = fmtDur(d * Number(range.value) / 1000);
        });
        range.addEventListener('change', function () {
          var d = Number(video.duration) || 0;
          if (d > 0) {
            try { video.currentTime = d * Number(range.value) / 1000; } catch (e) { /* ignore */ }
          }
          dragging = false;
          syncBar();
        });
      }
      layer.querySelectorAll('.fmv-skip-btn').forEach(function (b) {
        b.addEventListener('click', function (e) {
          e.stopPropagation();
          var delta = Number(b.getAttribute('data-skip')) || 0;
          var d = Number(video.duration) || 0;
          var next = (Number(video.currentTime) || 0) + delta;
          if (next < 0) next = 0;
          if (d > 0 && next > d - 0.5) next = Math.max(0, d - 0.5);
          try { video.currentTime = next; } catch (err) { /* ignore */ }
          syncBar();
        });
      });
      video.addEventListener('timeupdate', syncBar);
      video.addEventListener('durationchange', syncBar);
      video.addEventListener('loadedmetadata', syncBar);
    }

    function bgLabelBtn() { return document.querySelector('.fmv-bg-toggle-btn'); }
    function syncBgButtons() {
      var tBtn = document.querySelector('.fmv-bg-toggle-btn');
      if (tBtn) {
        tBtn.classList.toggle('is-on', !!state.bgEnabled);
        tBtn.title = state.bgEnabled ? '背景 MV：已开启（点击关闭）' : '背景 MV：已关闭（点击开启）';
      }
      var pBtn = document.querySelector('.fmv-bg-pause-btn');
      if (pBtn) {
        pBtn.classList.toggle('is-paused', !!state.userPaused);
        pBtn.title = state.userPaused ? 'MV 画面已暂停（点击继续画面）' : '暂停 MV 画面（不影响歌曲声音）';
        pBtn.innerHTML = state.userPaused ? SVG_PLAY : '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><rect x="6.5" y="5" width="3.6" height="14" rx="1.2"/><rect x="13.9" y="5" width="3.6" height="14" rx="1.2"/></svg>';
      }
      var mp = state.layer && state.layer.querySelector('.fmv-toggle-bg-in-modal');
      if (mp) mp.textContent = state.bgEnabled ? '背景MV：开' : '背景MV：关';
      var mpp = state.layer && state.layer.querySelector('.fmv-pause-bg-in-modal');
      if (mpp) mpp.textContent = state.userPaused ? '继续MV画面' : '暂停MV画面';
    }

    function ensureBgLayer() {
      if (state.bgBox && state.bgBox.isConnected && state.bgVideo) return true;
      var np = document.getElementById('nowplaying');
      if (!np) return false;
      var box = document.createElement('div');
      box.className = 'fmv-bg-layer';
      box.setAttribute('data-fp-owner', OWNER);
      box.innerHTML = '<video class="fmv-bg-video" muted playsinline loop preload="none" tabindex="-1"></video><div class="fmv-bg-tint"></div>';
      np.insertBefore(box, np.firstChild);
      state.bgBox = box;
      state.bgVideo = box.querySelector('video');
      try { state.bgVideo.muted = true; state.bgVideo.volume = 0; state.bgVideo.defaultMuted = true; } catch (e) { /* ignore */ }
      if (state.bgObs) { try { state.bgObs.disconnect(); } catch (e) {} }
      try {
        state.bgObs = new MutationObserver(function () { syncBgPlayback(); });
        state.bgObs.observe(np, { attributes: true, attributeFilter: ['class'] });
      } catch (e) { /* ignore */ }
      return true;
    }

    function npIsOpen() {
      var np = document.getElementById('nowplaying');
      return !!(np && np.classList.contains('open'));
    }

    function syncBgPlayback() {
      if (!state.bgVideo) return;
      if (state.open0 && state.video && !state.video.paused) {
        // 用户正在看有声 MV 时暂停背景无声 MV 画面，避免解码重叠与观感冲突
        try { state.bgVideo.pause(); } catch (e) {}
        return;
      }
      var p = getPlayer();
      var np = document.getElementById('nowplaying');
      var toneLight = np && np.classList.contains('np-tone-light');
      state.bgBox.classList.toggle('is-light-tint', !!toneLight);
      var shouldPlay = !!(state.bgEnabled && !state.userPaused && p.playing && npIsOpen() && !document.hidden && state.bgVideo.getAttribute('src'));
      try {
        if (shouldPlay) {
          var pr = state.bgVideo.play();
          if (pr && pr.catch) pr.catch(function () {});
        } else state.bgVideo.pause();
      } catch (e) { /* ignore */ }
    }

    function loadBgForSong(song) {
      if (!state.bgEnabled || !song || !song.title) {
        clearBgLayer();
        return;
      }
      var key = [song.platform || '', song.id || song.uid || '', song.title, song.artist || ''].join('|');
      if (key === state.bgKey) { syncBgPlayback(); return; }
      if (state.bgMissed.indexOf(key) >= 0) { clearBgLayer(); return; }
      if (!ensureBgLayer()) return;
      state.bgKey = key;
      var seq = ++state.bgSeq;
      state.bgBox.classList.remove('is-ready');
      document.documentElement.classList.remove('fmv-bg-ready');
      try { state.bgVideo.pause(); } catch (e) {}
      state.bgVideo.removeAttribute('src');
      var payload = { title: song.title || '', artist: song.artist || '', duration: Number(song.duration) || 0, platform: song.platform || '', id: song.id || song.bvid || '', cover: song.cover || '', album: song.album || '' };
      media.mvForSong(payload, { prefer: 'normal' }).then(function (r) {
        if (seq !== state.bgSeq || key !== state.bgKey) return;
        if (!r || !r.ok || !r.found || !r.stream || !r.stream.url) {
          state.bgMissed.push(key);
          if (state.bgMissed.length > 50) state.bgMissed.shift();
          return;
        }
        state.bgVideo.muted = true;
        state.bgVideo.volume = 0;
        state.bgVideo.src = r.stream.url;
        try { state.bgVideo.load(); } catch (e) {}
      }).catch(function () {
        if (seq !== state.bgSeq) return;
        state.bgMissed.push(key);
        if (state.bgMissed.length > 50) state.bgMissed.shift();
      });
    }

    function clearBgLayer() {
      state.bgKey = '';
      state.bgSeq++;
      if (state.bgBox) state.bgBox.classList.remove('is-ready');
      document.documentElement.classList.remove('fmv-bg-ready');
      if (state.bgVideo) {
        try { state.bgVideo.pause(); } catch (e) {}
        state.bgVideo.removeAttribute('src');
        try { state.bgVideo.load(); } catch (e) {}
      }
    }

    function injectBgButtons() {
      var host = document.querySelector('#nowplaying .np-extra-icons');
      if (!host) return false;
      if (!host.querySelector('.fmv-bg-toggle-btn')) {
        var t = document.createElement('button');
        t.type = 'button';
        t.className = 'fmv-bg-toggle-btn';
        t.setAttribute('data-fp-owner', OWNER);
        t.title = '背景 MV 开关';
        t.innerHTML = SVG_VIDEO + '<i class="fmv-bg-dot"></i>';
        t.addEventListener('click', function (e) {
          e.stopPropagation();
          state.bgEnabled = !state.bgEnabled;
          try { if (api.storage) api.storage.set('bgMv', state.bgEnabled); } catch (err) {}
          if (state.bgEnabled) loadBgForSong(getCurrentSong());
          else clearBgLayer();
          syncBgButtons();
          syncBgPlayback();
        });
        host.appendChild(t);
      }
      if (!host.querySelector('.fmv-bg-pause-btn')) {
        var p = document.createElement('button');
        p.type = 'button';
        p.className = 'fmv-bg-pause-btn';
        p.setAttribute('data-fp-owner', OWNER);
        p.title = '暂停 MV 画面';
        p.addEventListener('click', function (e) {
          e.stopPropagation();
          state.userPaused = !state.userPaused;
          syncBgButtons();
          syncBgPlayback();
        });
        host.appendChild(p);
      }
      syncBgButtons();
      return true;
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
      syncBgPlayback();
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

    state.offTrack = api.on('track', function (info) {
      if (state.layer) renderCurChip();
      var s = (info && info.song) || getCurrentSong();
      loadBgForSong(s);
    });
    var offBgState = api.on('state', function () { syncBgPlayback(); });
    docListeners.push(function () { try { offBgState(); } catch (e) {} });

    // 绑定弹窗内背景 MV 控制按钮（事件委托一次即可）
    if (!window.__fmvBgHooksBoundV2) {
      window.__fmvBgHooksBoundV2 = true;
    }
    document.addEventListener('click', onBgModalBtnClick, true);
    docListeners.push(function () { document.removeEventListener('click', onBgModalBtnClick, true); });
    function onBgModalBtnClick(e) {
      var t = e.target && e.target.closest ? e.target : null;
      if (!t) return;
      if (t.closest('.fmv-toggle-bg-in-modal')) {
        e.stopPropagation();
        var b1 = document.querySelector('.fmv-bg-toggle-btn');
        if (b1) b1.click();
        syncBgButtons();
      } else if (t.closest('.fmv-pause-bg-in-modal')) {
        e.stopPropagation();
        var b2 = document.querySelector('.fmv-bg-pause-btn');
        if (b2) b2.click();
        syncBgButtons();
      }
    }

    var bgLoadedHandler = function () {
      if (!state.bgBox) return;
      state.bgBox.classList.add('is-ready');
      document.documentElement.classList.add('fmv-bg-ready');
      syncBgPlayback();
    };
    ensureBgLayer();
    if (state.bgVideo) state.bgVideo.addEventListener('loadeddata', bgLoadedHandler);
    docListeners.push(function () { if (state.bgVideo) state.bgVideo.removeEventListener('loadeddata', bgLoadedHandler); });
    var bgStateTimer = setInterval(function () {
      if (document.hidden) return;
      if (!state.bgEnabled && !state.bgBox) return;
      injectBgButtons();
      syncBgPlayback();
      if (!state.bgEnabled && state.bgVideo && state.bgVideo.getAttribute('src')) clearBgLayer();
    }, 2000);
    docListeners.push(function () { clearInterval(bgStateTimer); });

    scheduleInject();
    injectBgButtons();
    renderCurChip();
    if (state.bgEnabled && getCurrentSong()) loadBgForSong(getCurrentSong());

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
      if (state.bgObs) { try { state.bgObs.disconnect(); } catch (e) {} state.bgObs = null; }
      document.documentElement.classList.remove('fmv-bg-ready');
      if (state.bgBox && state.bgBox.parentNode) state.bgBox.parentNode.removeChild(state.bgBox);
      if (state.bgVideo) { try { state.bgVideo.pause(); state.bgVideo.removeAttribute('src'); } catch (e) {} }
      document.querySelectorAll('.fmv-bg-toggle-btn, .fmv-bg-pause-btn').forEach(function (el) { if (el.parentNode) el.parentNode.removeChild(el); });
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