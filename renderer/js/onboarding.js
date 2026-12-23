/* Fairy Music v5.74 — 全新分栏系统引导
 * 独立模块：window.FairyOnboarding.open({ onDone })
 * 包含旧版引导全部主题，并覆盖动态 MV、看 MV 插件、内置频谱与主题外观。
 */
(function () {
  'use strict';

  const ic = (name, cls) => (typeof window.icon === 'function' ? window.icon(name, cls || '') : '');

  const SCENES = {
    home() {
      return (
        '<div class="ob2-sc ob2-sc-home">' +
          '<aside class="ob2-mock-side">' +
            '<span class="on">' + ic('home') + '</span>' +
            '<span>' + ic('search') + '</span>' +
            '<span>' + ic('heart') + '</span>' +
            '<span>' + ic('lyrics') + '</span>' +
            '<span>' + ic('settings') + '</span>' +
          '</aside>' +
          '<div class="ob2-mock-main">' +
            '<div class="ob2-mock-search">' + ic('search') + '<span>搜索歌曲、歌手、专辑或歌单</span><kbd>Ctrl K</kbd></div>' +
            '<div class="ob2-mock-hero">' +
              '<div class="ob2-mock-covers"><i class="c1"></i><i class="c2"></i><i class="c3"></i></div>' +
              '<div class="ob2-mock-txt"><b>每日推荐</b><i></i><i></i><i></i></div>' +
            '</div>' +
          '</div>' +
          '<div class="ob2-mock-pb">' +
            '<i class="ob2-mock-art"></i>' +
            '<div class="ob2-mock-meta"><b>正在播放</b><i></i></div>' +
            '<div class="ob2-mock-ctl">' + ic('prev') + '<b>' + ic('play') + '</b>' + ic('next') + '</div>' +
            '<div class="ob2-mock-wave"><i></i><i></i><i></i><i></i><i></i><i></i></div>' +
          '</div>' +
        '</div>'
      );
    },
    accounts() {
      const pf = [
        ['netease', '网易云音乐', '每日推荐 · 歌单'],
        ['qq', 'QQ 音乐', '我喜欢 · 歌单'],
        ['kugou', '酷狗音乐', '每日推荐 · 歌单'],
        ['bilibili', '哔哩哔哩', '收藏 · 视频'],
      ];
      return (
        '<div class="ob2-sc ob2-sc-acc">' +
          '<div class="ob2-pf-grid">' +
            pf.map((p) => (
              '<div class="ob2-pf pf-' + p[0] + '">' +
                '<span class="ob2-pf-ic">' + ic(p[0]) + '</span>' +
                '<div><b>' + p[1] + '</b><i>' + p[2] + '</i></div>' +
              '</div>'
            )).join('') +
          '</div>' +
          '<div class="ob2-acc-card">' +
            '<span class="ob2-acc-ic">' + ic('user') + '</span>' +
            '<div><b>我的音乐</b><span>每日推荐 · 我喜欢的音乐 · 收藏歌单</span></div>' +
            '<em>已同步</em>' +
          '</div>' +
        '</div>'
      );
    },
    hearts() {
      return (
        '<div class="ob2-sc ob2-sc-hearts">' +
          '<div class="ob2-heart-chip yellow">' + ic('heart') + '<b>黄心</b><span>短按 · 收藏到我的歌</span></div>' +
          '<div class="ob2-heart-chip red">' + ic('heart') + '<b>红心</b><span>双击 · 喜欢到平台</span></div>' +
          '<div class="ob2-heart-chip green">' + ic('heart') + '<b>绿心</b><span>长按 · 两者同步</span></div>' +
        '</div>'
      );
    },
    lyrics() {
      return (
        '<div class="ob2-sc ob2-sc-lyr">' +
          '<div class="ob2-lyr-cover"><div class="ob2-lyr-ring"></div><div class="ob2-lyr-disc"></div></div>' +
          '<div class="ob2-lyr-lines">' +
            '<p>故事的小黄花</p>' +
            '<p>从出生那年就飘着</p>' +
            '<p class="on">童年的荡秋千</p>' +
            '<p>随记忆一直晃到现在</p>' +
          '</div>' +
          '<div class="ob2-lyr-bars"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></div>' +
          '<div class="ob2-lyr-tools">' + ic('lyrics') + '<span>A+</span><span>译</span><span>行</span></div>' +
        '</div>'
      );
    },
    mv() {
      return (
        '<div class="ob2-sc ob2-sc-mv">' +
          '<div class="ob2-mv-frame">' +
            '<span class="ob2-mv-badge">MV</span>' +
            '<span class="ob2-mv-play">' + ic('play') + '</span>' +
            '<div class="ob2-mv-progress"><i></i></div>' +
            '<div class="ob2-mv-meta"><b>动态 MV 封面</b><span>静音循环 · 暂停即停</span></div>' +
          '</div>' +
          '<div class="ob2-mv-side">' +
            '<div class="ob2-mv-chip">' + ic('play') + '<span>看 MV · 四平台聚合</span></div>' +
            '<div class="ob2-mv-chip">' + ic('bilibili') + '<span>哔哩哔哩视频</span></div>' +
            '<div class="ob2-mv-chip">' + ic('sparkle') + '<span>优先原版，弱化 Live</span></div>' +
          '</div>' +
        '</div>'
      );
    },
    local() {
      return (
        '<div class="ob2-sc ob2-sc-local">' +
          '<div class="ob2-local-fold">' +
            '<span class="ob2-local-ic">' + ic('folder') + '</span>' +
            '<div><b>本地音乐</b><span>扫描文件夹 · 自动补全封面歌词</span></div>' +
          '</div>' +
          '<div class="ob2-fmt-row"><span>FLAC</span><span>DSD</span><span>APE</span><span>WAV</span><span>AIFF</span><span>WV</span></div>' +
          '<div class="ob2-local-match">' +
            '<i class="ob2-lm-cover"></i>' +
            '<div><b>已匹配封面与歌词</b><span>母带格式首次播放自动转码缓存</span></div>' +
            '<em>' + ic('check') + '</em>' +
          '</div>' +
        '</div>'
      );
    },
    widget() {
      return (
        '<div class="ob2-sc ob2-sc-widget">' +
          '<div class="ob2-widget-card">' +
            '<i class="ob2-w-art"></i>' +
            '<div class="ob2-w-tx"><b>晴天</b><span>周杰伦</span></div>' +
            '<div class="ob2-w-bar"><i></i></div>' +
            '<div class="ob2-w-ctl">' + ic('prev') + '<b>' + ic('play') + '</b>' + ic('next') + '</div>' +
          '</div>' +
          '<div class="ob2-plg-col">' +
            '<div class="ob2-plg-card"><span>' + ic('clock') + '</span><div><b>桌面时钟</b><i>轻量小组件</i></div></div>' +
            '<div class="ob2-plg-card"><span>' + ic('disc') + '</span><div><b>拟物唱片</b><i>旋转与唱针</i></div></div>' +
            '<div class="ob2-plg-card"><span>' + ic('sparkle') + '</span><div><b>插件管理</b><i>安装 / 导出模板</i></div></div>' +
          '</div>' +
        '</div>'
      );
    },
    together() {
      return (
        '<div class="ob2-sc ob2-sc-together">' +
          '<div class="ob2-tg-side">' +
            '<span class="ob2-tg-av a">' + ic('user') + '</span>' +
            '<span class="ob2-tg-av b">' + ic('user') + '</span>' +
            '<div class="ob2-tg-line"><i></i><i></i><i></i><i></i><i></i><i></i><i></i></div>' +
          '</div>' +
          '<div class="ob2-tg-room"><span>房间码</span><b>839 204</b><em>同步播放 · 一起听</em></div>' +
          '<div class="ob2-tg-tags"><span>创建房间</span><span>输入房间码加入</span><span>历史好友邀请</span></div>' +
        '</div>'
      );
    },
    theme() {
      return (
        '<div class="ob2-sc ob2-sc-theme">' +
          '<div class="ob2-th-card glass"><div class="ob2-th-prev"><i></i><span></span><span></span></div><b>玻璃风格</b><em>通透液态玻璃</em></div>' +
          '<div class="ob2-th-card flat"><div class="ob2-th-prev"><i></i><span></span><span></span></div><b>扁平风</b><em>四套配色 · 支持导入皮肤</em></div>' +
          '<div class="ob2-th-swatches"><i></i><i></i><i></i><i></i><i></i></div>' +
        '</div>'
      );
    },
  };

  const STEPS = [
    {
      id: 'home', nav: '首页与播放', ico: 'home', kicker: '欢迎',
      title: '欢迎使用 Fairy Music',
      desc: '多平台歌单、本地音乐与沉浸歌词，在同一个安静的空间里播放。',
      tips: ['左侧栏切换首页、平台、我的歌与设置，顶部搜索可跨平台找歌', '底部播放栏常驻控制播放、收藏、音量与播放队列', '所有设置自动保存，可在「设置 → 关于」随时重看本引导'],
      scene: 'home',
    },
    {
      id: 'accounts', nav: '平台与我的歌', ico: 'link', kicker: '账号',
      title: '关联平台与我的音乐',
      desc: '登录平台账号后，每日推荐、收藏歌单与我喜欢的音乐会自动出现在对应入口。',
      tips: ['左侧平台入口随时切换', '平台歌单与「我的歌」支持列表 / 网格视图', '专辑搜索与排序帮你更快找到想听的音乐'],
      scene: 'accounts',
    },
    {
      id: 'hearts', nav: '心形收藏', ico: 'heart', kicker: '收藏',
      title: '一颗心，三种收藏状态',
      desc: '短按、双击与长按分别对应三种收藏方式，软件收藏与平台喜欢互不混淆。',
      tips: ['短按：收藏到「我的歌」（黄心）', '双击：喜欢到平台（红心）', '长按：同时收藏并喜欢（绿心）'],
      scene: 'hearts',
    },
    {
      id: 'lyrics', nav: '沉浸歌词', ico: 'lyrics', kicker: '歌词',
      title: '沉浸歌词与内置频谱',
      desc: '点击封面进入歌词页，逐字、翻译、读音注释、桌面歌词与频谱一应俱全。',
      tips: ['右侧工具条调整字号、行数与翻译', '「设置 → 通用与外观」更换封面形状、收起排版与频谱形态', '桌面歌词可在「设置 → 歌词」中独立设置字体与颜色'],
      scene: 'lyrics',
    },
    {
      id: 'mv', nav: '动态 MV', ico: 'play', kicker: '视觉',
      title: '动态 MV 与看 MV',
      desc: '封面形状新增「动态 MV」：播放时在封面内静音循环当前歌曲匹配到的 MV。',
      tips: ['找不到 MV 时自动降级为呼吸动态封面并显示「动态」', '内置插件「看 MV · 哔哩哔哩」聚合四平台 MV 与 B 站视频', '点击封面左上角 MV 按钮或播放页视频按钮即可打开，自动带入当前歌曲；点封面其余区域仍查看/下载封面'],
      scene: 'mv',
    },
    {
      id: 'local', nav: '本地与母带', ico: 'folder', kicker: '本地',
      title: '本地音乐与母带格式',
      desc: '扫描本地文件夹，支持 MP3 / FLAC / WAV 以及 DSD、APE、WV、AIFF 等格式。',
      tips: ['自动匹配缺失的封面与歌词', '母带格式首次播放会转码缓存，之后直接播放', '本地歌曲信息会自动补全并缓存'],
      scene: 'local',
    },
    {
      id: 'widget', nav: '组件与插件', ico: 'widget', kicker: '桌面',
      title: '桌面悬浮组件与插件',
      desc: '悬浮组件可在播放栏或设置里开关，插件统一在「设置 → 插件」管理。',
      tips: ['悬浮组件支持卡片 / 沉浸形式，可切歌、收藏、调音量与进度', '插件首次启动默认关闭，按需启用内置插件', '支持安装 zip / 文件夹插件，也可以导出示例模板'],
      scene: 'widget',
    },
    {
      id: 'together', nav: '一起听', ico: 'cupPhone', kicker: '一起听',
      title: '和朋友一起听',
      desc: '在歌词页创建或加入一起听房间，跨网络同步播放同一首歌。',
      tips: ['第一次使用先设置昵称', '输入房间码即可加入远方好友的房间', '历史好友支持一键邀请'],
      scene: 'together',
    },
    {
      id: 'theme', nav: '主题与设置', ico: 'palette', kicker: '个性化',
      title: '主题外观与准备就绪',
      desc: '玻璃风格与扁平风主题随心切换，还可以保存自己的主题与歌词配色。',
      tips: ['「设置 → 通用与外观」调整主题、字体、封面形状与频谱', '左侧栏悬停展开，只保留图标更清爽', '可在「设置 → 关于 → 系统引导」随时重看本引导'],
      scene: 'theme',
    },
  ];

  let layer = null;
  let idx = 0;
  let onDone = null;
  let lastFocus = null;
  let keyHandler = null;

  function shellHTML() {
    const nav = STEPS.map((s, i) => (
      '<button class="ob2-step" type="button" data-step="' + i + '">' +
        '<span class="ob2-step-ic">' + ic(s.ico) + '</span>' +
        '<span class="ob2-step-tx"><b>' + s.nav + '</b></span>' +
        '<span class="ob2-step-no">' + String(i + 1).padStart(2, '0') + '</span>' +
      '</button>'
    )).join('');
    return (
      '<div class="ob2-shell">' +
        '<aside class="ob2-rail">' +
          '<div class="ob2-brand">' +
            '<img src="assets/app-icon.png" alt="" draggable="false">' +
            '<div><b>Fairy Music</b><span>系统引导</span></div>' +
          '</div>' +
          '<nav class="ob2-steps" id="ob2Steps" aria-label="引导步骤">' + nav + '</nav>' +
          '<div class="ob2-rail-foot">' +
            '<span class="ob2-rail-bar"><i id="ob2Progress"></i></span>' +
            '<span class="ob2-rail-count" id="ob2Count">01 / 09</span>' +
          '</div>' +
        '</aside>' +
        '<section class="ob2-main">' +
          '<header class="ob2-top">' +
            '<span class="ob2-kicker" id="ob2Kicker"></span>' +
            '<button class="ob2-skip" id="ob2Skip" type="button">跳过引导</button>' +
          '</header>' +
          '<div class="ob2-stage" id="ob2Stage" aria-hidden="true"></div>' +
          '<div class="ob2-copy">' +
            '<h2 id="ob2Title"></h2>' +
            '<p id="ob2Desc"></p>' +
            '<ul class="ob2-tips" id="ob2Tips"></ul>' +
          '</div>' +
          '<footer class="ob2-foot">' +
            '<div class="ob2-dots" id="ob2Dots" aria-hidden="true"></div>' +
            '<div class="ob2-nav">' +
              '<button class="ob2-btn ghost" id="ob2Prev" type="button">上一步</button>' +
              '<button class="ob2-btn primary" id="ob2Next" type="button">下一步</button>' +
            '</div>' +
          '</footer>' +
        '</section>' +
      '</div>'
    );
  }

  function render(dir) {
    const st = STEPS[idx];
    const $ = (id) => layer.querySelector('#' + id);
    const stage = $('ob2Stage');
    if (stage) {
      stage.innerHTML = '<div class="ob2-scene-wrap">' + SCENES[st.scene]() + '</div>';
      stage.classList.remove('is-next', 'is-prev');
      void stage.offsetWidth;
      if (dir > 0) stage.classList.add('is-next');
      else if (dir < 0) stage.classList.add('is-prev');
    }
    const copy = layer.querySelector('.ob2-copy');
    if (copy) {
      copy.classList.remove('is-in');
      void copy.offsetWidth;
      copy.classList.add('is-in');
    }
    $('ob2Kicker').textContent = st.kicker;
    $('ob2Title').textContent = st.title;
    $('ob2Desc').textContent = st.desc;
    $('ob2Tips').innerHTML = st.tips.map((t) => '<li>' + t + '</li>').join('');
    $('ob2Count').textContent = String(idx + 1).padStart(2, '0') + ' / ' + String(STEPS.length).padStart(2, '0');
    $('ob2Progress').style.width = (((idx + 1) / STEPS.length) * 100).toFixed(2) + '%';
    $('ob2Dots').innerHTML = STEPS.map((_, i) => '<button type="button" class="ob2-dot' + (i === idx ? ' is-on' : '') + '" data-dot="' + i + '" aria-label="第 ' + (i + 1) + ' 步"></button>').join('');
    layer.querySelectorAll('.ob2-step').forEach((b, i) => {
      const on = i === idx;
      b.classList.toggle('is-on', on);
      b.classList.toggle('is-done', i < idx);
      b.setAttribute('aria-current', on ? 'step' : 'false');
    });
    const prev = $('ob2Prev');
    prev.disabled = idx === 0;
    const next = $('ob2Next');
    next.textContent = idx === STEPS.length - 1 ? '开始使用' : '下一步';
  }

  function close(done) {
    if (!layer) return;
    const node = layer;
    const cb = onDone;
    layer = null;
    if (keyHandler) { document.removeEventListener('keydown', keyHandler, true); keyHandler = null; }
    document.body.classList.remove('ob2-open');
    node.classList.add('is-out');
    setTimeout(() => { if (node.parentNode) node.parentNode.removeChild(node); }, 260);
    if (done && typeof cb === 'function') { try { cb(); } catch { /* ignore */ } }
    if (lastFocus && typeof lastFocus.focus === 'function') { try { lastFocus.focus(); } catch { /* ignore */ } }
    lastFocus = null;
    onDone = null;
  }

  function open(opts) {
    if (layer) return;
    onDone = opts && opts.onDone;
    lastFocus = document.activeElement;
    idx = 0;
    layer = document.createElement('div');
    layer.id = 'onboarding';
    layer.className = 'ob2-layer';
    layer.setAttribute('role', 'dialog');
    layer.setAttribute('aria-modal', 'true');
    layer.setAttribute('aria-label', 'Fairy Music 系统引导');
    layer.innerHTML = shellHTML();
    document.body.appendChild(layer);
    document.body.classList.add('ob2-open');
    const $ = (id) => layer.querySelector('#' + id);
    layer.addEventListener('click', (e) => {
      // v5.79：点击引导卡片以外的窗口空白区域即结束引导（等同「跳过引导」）
      if (!e.target.closest('.ob2-shell')) { close(true); return; }
      const stepBtn = e.target.closest('[data-step]');
      if (stepBtn) { const n = Number(stepBtn.dataset.step); if (n !== idx && n >= 0 && n < STEPS.length) { const d = n > idx ? 1 : -1; idx = n; render(d); } return; }
      const dot = e.target.closest('[data-dot]');
      if (dot) { const n = Number(dot.dataset.dot); if (n !== idx && n >= 0 && n < STEPS.length) { const d = n > idx ? 1 : -1; idx = n; render(d); } return; }
      if (e.target.closest('#ob2Skip')) { close(true); return; }
      if (e.target.closest('#ob2Prev')) { if (idx > 0) { idx--; render(-1); } return; }
      if (e.target.closest('#ob2Next')) {
        if (idx >= STEPS.length - 1) { close(true); return; }
        idx++; render(1);
      }
    });
    keyHandler = (e) => {
      if (!layer) return;
      if (e.key === 'Escape') { e.preventDefault(); close(true); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); if (idx < STEPS.length - 1) { idx++; render(1); } }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); if (idx > 0) { idx--; render(-1); } }
    };
    document.addEventListener('keydown', keyHandler, true);
    render(0);
    requestAnimationFrame(() => { if (layer) { layer.classList.add('is-show'); const n = $('ob2Next'); if (n) { try { n.focus({ preventScroll: true }); } catch { /* ignore */ } } } });
  }

  window.FairyOnboarding = {
    open,
    close: () => close(true),
    isOpen: () => !!layer,
  };
})();