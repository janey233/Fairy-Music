/* 真实黑胶唱片机封面格式插件（fairy-turntable 1.1.0）
 * 质感：胡桃木纹机箱 + 拉丝铝面板 + 厚铝转盘 + 细密纹槽黑胶 + 封面色纸质标签 + 金属唱臂；
 * 画风：拟物 Hi-Fi 唱片机，唱片纹槽与标签随转盘旋转，高光反射固定不动（更贴近真实黑胶观感）。
 * 真实逻辑：
 *  - 直接驱动转盘惯量：目标 33⅓ RPM = 200°/s，起转 tau≈0.45s，停转 tau≈1.35s 惯性滑停；
 *  - 唱臂状态机：停止（收在臂托）→ 换歌先抬针、摆回臂托、再摆到外圈起播纹槽、最后落针；
 *    暂停原地抬针悬停、继续先落针再起转；播放进度推进时唱针沿纹槽缓慢内移（圆-圆相交解算真实针尖位置）。
 */
(function () {
  var activeInstance = null;
  var UID = 0;

  function stageSvg(uid) {
    var g = function (id) { return id + '-' + uid; };
    var p = '';
    // 细密纹槽（半透明圆环，随盘旋转）
    var grooves = '';
    var radii = [112, 109.2, 106.4, 103.6, 100.8, 98, 95.2, 92.4, 89.6, 86.8, 84, 81.2, 78.4, 75.6, 72.8, 70, 67.2, 64.4, 61.6, 58.8, 56, 53.2];
    for (var i = 0; i < radii.length; i++) {
      var op = i % 2 ? 0.075 : 0.045;
      grooves += '<circle cx="142" cy="186" r="' + radii[i] + '" fill="none" stroke="rgba(255,255,255,' + op + ')" stroke-width="0.55"/>';
    }
    // 曲目间隙（略宽的亮环）
    grooves += '<circle cx="142" cy="186" r="104.5" fill="none" stroke="rgba(255,255,255,0.12)" stroke-width="1.1"/>';
    grooves += '<circle cx="142" cy="186" r="87.5" fill="none" stroke="rgba(255,255,255,0.1)" stroke-width="1"/>';
    grooves += '<circle cx="142" cy="186" r="70.5" fill="none" stroke="rgba(255,255,255,0.09)" stroke-width="1"/>';
    // 纹槽里的细小反光颗粒，随盘旋转才能看出唱片在动
    grooves += '<path d="M 44 140 A 112 112 0 0 1 86 94" fill="none" stroke="rgba(255,255,255,0.18)" stroke-width="0.8" stroke-linecap="round"/>';
    grooves += '<path d="M 206 258 A 112 112 0 0 1 168 288" fill="none" stroke="rgba(255,255,255,0.12)" stroke-width="0.8" stroke-linecap="round"/>';
    // 转盘边频闪点
    var strobes = '';
    for (var s = 0; s < 36; s++) {
      var a = (s / 36) * Math.PI * 2;
      var x1 = 142 + Math.cos(a) * 121.5, y1 = 186 + Math.sin(a) * 121.5;
      var x2 = 142 + Math.cos(a) * 124.6, y2 = 186 + Math.sin(a) * 124.6;
      strobes += '<line x1="' + x1.toFixed(1) + '" y1="' + y1.toFixed(1) + '" x2="' + x2.toFixed(1) + '" y2="' + y2.toFixed(1) + '" stroke="rgba(20,22,28,0.75)" stroke-width="1.6" stroke-linecap="round"/>';
    }

    p += '<svg class="tt-machine" viewBox="0 0 360 360" aria-hidden="true">';
    p += '<defs>';
    // 胡桃木机箱
    p += '<linearGradient id="' + g('wood') + '" x1="0" y1="0" x2="1" y2="1">';
    p += '<stop offset="0" stop-color="#7b4a2c"/><stop offset=".26" stop-color="#5c3520"/><stop offset=".52" stop-color="#7a4a2b"/><stop offset=".78" stop-color="#4a2a18"/><stop offset="1" stop-color="#2f1a0e"/></linearGradient>';
    // 木纹高光
    p += '<linearGradient id="' + g('woodSheen') + '" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffe3c4" stop-opacity=".35"/><stop offset=".18" stop-color="#ffe3c4" stop-opacity="0"/><stop offset=".86" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".34"/></linearGradient>';
    // 面板（阳极氧化深灰拉丝铝）
    p += '<linearGradient id="' + g('plate') + '" x1="0" y1="0" x2="0.3" y2="1"><stop offset="0" stop-color="#3a3f4a"/><stop offset=".32" stop-color="#262a33"/><stop offset=".72" stop-color="#1b1e26"/><stop offset="1" stop-color="#12141a"/></linearGradient>';
    p += '<linearGradient id="' + g('plateSheen') + '" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".35" stop-color="#fff" stop-opacity=".07"/><stop offset=".5" stop-color="#fff" stop-opacity=".12"/><stop offset=".65" stop-color="#fff" stop-opacity=".06"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>';
    // 铝转盘外圈（金属拉丝渐变）
    p += '<linearGradient id="' + g('rim') + '" x1="0" y1="0" x2="1" y2="1">';
    p += '<stop offset="0" stop-color="#f7f9fc"/><stop offset=".14" stop-color="#b9c1cd"/><stop offset=".3" stop-color="#eef2f7"/><stop offset=".48" stop-color="#8d95a3"/><stop offset=".62" stop-color="#dfe5ee"/><stop offset=".8" stop-color="#8a92a0"/><stop offset="1" stop-color="#c9d0db"/></linearGradient>';
    // 黑胶主体：径向渐变
    p += '<radialGradient id="' + g('vinyl') + '" cx="40%" cy="34%" r="72%">';
    p += '<stop offset="0" stop-color="#3a3d47"/><stop offset=".28" stop-color="#1e2028"/><stop offset=".62" stop-color="#0e0f14"/><stop offset=".86" stop-color="#08090c"/><stop offset="1" stop-color="#1a1c23"/></radialGradient>';
    // 黑胶固定反光（不随盘转）
    p += '<linearGradient id="' + g('sheen') + '" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".22"/><stop offset=".45" stop-color="#fff" stop-opacity=".05"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>';
    p += '<linearGradient id="' + g('sheen2') + '" x1="1" y1="1" x2="0" y2="0"><stop offset="0" stop-color="#fff" stop-opacity=".16"/><stop offset=".5" stop-color="#fff" stop-opacity=".03"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>';
    // 金属唱臂
    p += '<linearGradient id="' + g('arm') + '" x1="0" y1="0" x2="1" y2="0">';
    p += '<stop offset="0" stop-color="#6f7785"/><stop offset=".3" stop-color="#f8fafc"/><stop offset=".55" stop-color="#cfd5df"/><stop offset=".78" stop-color="#8b93a1"/><stop offset="1" stop-color="#e6eaf1"/></linearGradient>';
    p += '<radialGradient id="' + g('pivotCap') + '" cx="36%" cy="30%" r="72%"><stop offset="0" stop-color="#f5f7fb"/><stop offset=".5" stop-color="#aab1bd"/><stop offset="1" stop-color="#5c6472"/></radialGradient>';
    p += '<radialGradient id="' + g('glow') + '" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="#ff8e63" stop-opacity=".8"/><stop offset=".55" stop-color="#ff6a4d" stop-opacity=".28"/><stop offset="1" stop-color="#ff6a4d" stop-opacity="0"/></radialGradient>';
    p += '<radialGradient id="' + g('drop') + '" cx="50%" cy="50%" r="50%"><stop offset=".55" stop-color="#000" stop-opacity=".5"/><stop offset=".78" stop-color="#000" stop-opacity=".26"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient>';
    p += '<clipPath id="' + g('labelClip') + '"><circle cx="0" cy="0" r="38"/></clipPath>';
    p += '</defs>';

    // 机箱底影
    p += '<ellipse cx="182" cy="346" rx="172" ry="12" fill="url(#' + g('drop') + ')"/>';
    // 胡桃木机箱
    p += '<rect x="6" y="8" width="348" height="338" rx="26" fill="url(#' + g('wood') + ')"/>';
    p += '<rect x="6" y="8" width="348" height="338" rx="26" fill="url(#' + g('woodSheen') + ')"/>';
    // 木纹线条（几道柔和年轮曲线）
    p += '<g fill="none" stroke="#2a160b" stroke-opacity=".34" stroke-linecap="round">';
    p += '<path d="M 20 54 C 96 40, 190 62, 340 44" stroke-width="1.4"/>';
    p += '<path d="M 16 78 C 120 64, 232 88, 344 70" stroke-width="1"/>';
    p += '<path d="M 18 112 C 84 104, 148 122, 214 112" stroke-width=".9"/>';
    p += '<path d="M 30 322 C 120 306, 240 330, 338 310" stroke-width="1.3"/>';
    p += '<path d="M 24 296 C 96 288, 168 300, 260 290" stroke-width=".8"/>';
    p += '</g>';
    p += '<g fill="none" stroke="#d8a273" stroke-opacity=".12" stroke-linecap="round">';
    p += '<path d="M 24 64 C 110 52, 200 74, 336 56" stroke-width="1"/>';
    p += '<path d="M 26 306 C 120 292, 220 310, 334 298" stroke-width="1"/>';
    p += '</g>';
    // 机箱倒角描边
    p += '<rect x="8.5" y="10.5" width="343" height="333" rx="24" fill="none" stroke="rgba(255,226,196,0.30)" stroke-width="1.4"/>';
    p += '<rect x="12" y="14" width="336" height="326" rx="21" fill="none" stroke="rgba(20,10,4,0.45)" stroke-width="1"/>';

    // 拉丝铝面板
    p += '<rect x="20" y="22" width="320" height="310" rx="16" fill="url(#' + g('plate') + ')"/>';
    p += '<rect x="20" y="22" width="320" height="310" rx="16" fill="url(#' + g('plateSheen') + ')"/>';
    // 面板拉丝细纹
    p += '<g stroke="rgba(255,255,255,0.03)" stroke-width="1">';
    for (var ly = 34; ly < 330; ly += 9) p += '<line x1="24" y1="' + ly + '" x2="336" y2="' + ly + '"/>';
    p += '</g>';
    p += '<rect x="20" y="22" width="320" height="310" rx="16" fill="none" stroke="rgba(255,255,255,0.16)" stroke-width="1"/>';
    // 面板四角螺丝
    p += '<g fill="#4c5260" stroke="#0c0e12" stroke-width=".9">';
    p += '<circle cx="34" cy="36" r="3.2"/><circle cx="326" cy="36" r="3.2"/><circle cx="34" cy="318" r="3.2"/><circle cx="326" cy="318" r="3.2"/></g>';
    p += '<g stroke="rgba(255,255,255,0.28)" stroke-width=".8" stroke-linecap="round">';
    p += '<line x1="32" y1="35" x2="36" y2="37"/><line x1="324" y1="35" x2="328" y2="37"/><line x1="32" y1="317" x2="36" y2="319"/><line x1="324" y1="317" x2="328" y2="319"/></g>';

    // 转盘凹槽阴影 + 底座
    p += '<circle cx="142" cy="186" r="132" fill="#08090c" opacity=".55"/>';
    p += '<circle cx="142" cy="186" r="129" fill="#101218" stroke="#2a2e38" stroke-width="1.5"/>';

    // 同步旋转组：铝盘边（频闪点）+ 黑胶 + 标签
    p += '<g id="ttSpin" transform="rotate(0 142 186)">';
    p += '<circle cx="142" cy="186" r="125.5" fill="url(#' + g('rim') + ')"/>';
    p += '<circle cx="142" cy="186" r="124.5" fill="none" stroke="rgba(255,255,255,0.55)" stroke-width=".8"/>';
    p += '<circle cx="142" cy="186" r="119" fill="#0b0c10"/>';
    p += strobes;
    p += '<circle cx="142" cy="186" r="117" fill="url(#' + g('vinyl') + ')"/>';
    p += grooves;
    // 唱片内圈压纹与导引槽
    p += '<circle cx="142" cy="186" r="116.2" fill="none" stroke="rgba(255,255,255,0.08)" stroke-width="1"/>';
    p += '<circle cx="142" cy="186" r="46" fill="none" stroke="rgba(255,255,255,0.07)" stroke-width="1.4"/>';
    // 中心标签（封面色纸标，随盘旋转）
    p += '<g transform="translate(142 186)">';
    p += '<circle cx="0" cy="0" r="41" fill="#16181f"/>';
    p += '<circle cx="0" cy="0" r="39.2" fill="rgba(255,255,255,0.1)"/>';
    p += '<image id="ttCoverImg" x="-38" y="-38" width="76" height="76" preserveAspectRatio="xMidYMid slice" clip-path="url(#' + g('labelClip') + ')"/>';
    p += '<circle cx="0" cy="0" r="38" fill="none" stroke="rgba(255,255,255,0.35)" stroke-width="1"/>';
    p += '<circle cx="0" cy="0" r="40.5" fill="none" stroke="rgba(0,0,0,0.45)" stroke-width="1.4"/>';
    p += '</g>';
    p += '</g>'; // spin end

    // 固定高光反射（盖在黑胶上，不随盘转动）
    p += '<path d="M 142 186 L 46 132 A 116 116 0 0 1 88 82 Z" fill="url(#' + g('sheen') + ')"/>';
    p += '<path d="M 142 186 L 238 240 A 116 116 0 0 1 196 290 Z" fill="url(#' + g('sheen2') + ')"/>';
    p += '<path d="M 60 236 A 116 116 0 0 0 132 301" fill="none" stroke="rgba(255,255,255,0.10)" stroke-width="1.2" stroke-linecap="round"/>';

    // 主轴（不旋转）
    p += '<circle cx="142" cy="186" r="6.4" fill="#14161c"/>';
    p += '<circle cx="142" cy="186" r="5" fill="url(#' + g('pivotCap') + ')" stroke="#2c313b" stroke-width=".9"/>';
    p += '<circle cx="140.4" cy="184.4" r="1.6" fill="rgba(255,255,255,0.75)"/>';

    // 唱针落点光斑
    p += '<circle id="ttStylusGlow" class="tt-needle-light" cx="92" cy="96" r="30" fill="url(#' + g('glow') + ')"/>';

    // 铭牌文字
    p += '<text x="36" y="322" class="tt-plinth-text">FAIRY · DIRECT DRIVE TURNTABLE</text>';
    p += '<text x="36" y="46" class="tt-plinth-text tt-plinth-sub">33⅓ · 45 RPM  ·  HI-FI ANALOG</text>';

    // 速度按钮 33 / 45 与电源灯（面板左下）
    p += '<g>';
    p += '<rect x="248" y="300" width="34" height="18" rx="4" fill="#232833" stroke="#565e6e" stroke-width="1"/>';
    p += '<text x="258" y="313" class="tt-btn-text">33</text>';
    p += '<rect x="288" y="300" width="34" height="18" rx="4" fill="#1b1f28" stroke="#3f4553" stroke-width="1"/>';
    p += '<text x="298" y="313" class="tt-btn-text tt-btn-dim">45</text>';
    p += '<circle id="ttPowerLed" class="tt-power-led" cx="236" cy="309" r="3.4" fill="#69707d"/>';
    p += '</g>';

    // 唱臂支架（右侧臂托）
    p += '<g>';
    p += '<rect x="318" y="252" width="14" height="44" rx="5" fill="#3d434f" stroke="rgba(255,255,255,0.28)" stroke-width="1"/>';
    p += '<path d="M 314 256 Q 325 246 336 256" fill="none" stroke="url(#' + g('arm') + ')" stroke-width="3" stroke-linecap="round"/>';
    p += '</g>';

    // 唱臂总成：支点 (298,84)，臂沿局部 -Y 方向伸出，长 L=176
    p += '<g class="tt-arm-wrap is-lifted" id="ttArmWrap">';
    p += '<g transform="translate(298 84)">';
    p += '<g id="ttArmPivot" class="tt-arm-pivot-group" style="transform-origin:0px 0px;transform:rotate(172deg)">';
    // 尾部配重锤（向 +Y 延伸）
    p += '<rect x="-13" y="10" width="26" height="34" rx="6" fill="#3a404c" stroke="rgba(255,255,255,0.35)" stroke-width="1.2"/>';
    p += '<rect x="-13" y="14" width="26" height="4" rx="2" fill="url(#' + g('arm') + ')"/>';
    p += '<rect x="-11" y="36" width="22" height="5" rx="2.5" fill="#20242d" stroke="rgba(255,255,255,0.22)" stroke-width=".8"/>';
    // S 形弯管唱臂
    p += '<path d="M 0 12 C 8 -24, -8 -68, 0 -126 L 0 -160" fill="none" stroke="#14171d" stroke-width="7.4" stroke-linecap="round"/>';
    p += '<path d="M 0 12 C 8 -24, -8 -68, 0 -126 L 0 -160" fill="none" stroke="url(#' + g('arm') + ')" stroke-width="5" stroke-linecap="round"/>';
    p += '<path d="M 1.4 8 C 8.6 -26, -6.6 -68, 1.4 -126 L 1.4 -156" fill="none" stroke="rgba(255,255,255,0.45)" stroke-width="1.1" stroke-linecap="round"/>';
    // 唱头壳 + 唱头（可独立抬落）
    p += '<g class="tt-cartridge-lift">';
    p += '<g transform="translate(0 -166) rotate(16)">';
    p += '<path d="M -9 -10 L 9 -10 L 11 4 L 6 12 L -6 12 L -11 4 Z" fill="#1b1f28" stroke="rgba(255,255,255,0.55)" stroke-width="1.2"/>';
    p += '<rect x="-7" y="-7" width="14" height="7" rx="1.6" fill="url(#' + g('arm') + ')" opacity=".9"/>';
    p += '<path d="M -5 12 L 5 12 L 2.4 18 L -2.4 18 Z" fill="#e04a4a"/>';
    p += '<path d="M 0.6 17 L 0.6 22" stroke="#f3f5f9" stroke-width="1.3" stroke-linecap="round"/>';
    p += '</g>';
    p += '</g>';
    p += '</g>';
    // 云台轴承座（不旋转）
    p += '<circle cx="0" cy="0" r="21" fill="#1a1e26" stroke="rgba(255,255,255,0.32)" stroke-width="1.6"/>';
    p += '<circle cx="0" cy="0" r="15" fill="url(#' + g('pivotCap') + ')" stroke="#3a3f4b" stroke-width="1.2"/>';
    p += '<circle cx="0" cy="0" r="6" fill="#232833" stroke="rgba(255,255,255,0.3)" stroke-width="1"/>';
    p += '<circle cx="-1.6" cy="-1.8" r="1.8" fill="rgba(255,255,255,0.7)"/>';
    p += '</g>';
    p += '</g>';
    p += '</svg>';
    return p;
  }

  function createInstance(api) {
    UID += 1;
    var host = document.createElement('div');
    host.className = 'tt-stage';
    host.setAttribute('data-fp-owner', api.id);
    host.innerHTML = stageSvg(UID);

    var platterEl = host.querySelector('[id^="ttSpin"]');
    var pivotEl = host.querySelector('[id^="ttArmPivot"]');
    var armWrapEl = host.querySelector('[id^="ttArmWrap"]');
    var coverEl = host.querySelector('[id^="ttCoverImg"]');
    var powerLed = host.querySelector('[id^="ttPowerLed"]');
    var glowEl = host.querySelector('[id^="ttStylusGlow"]');

    // 几何常量（与 SVG 一致）：转盘中心 (142,186)，唱臂支点 (298,84)，臂长 176
    var PX = 298, PY = 84, CX = 142, CY = 186, L = 176;
    var DX = CX - PX, DY = CY - PY, D2 = DX * DX + DY * DY;
    var DIST = Math.sqrt(D2);
    var REST_DEG = 172;          // 唱臂停在右侧臂托的角度
    var GROOVE_OUT = 110;        // 起播外圈纹槽半径
    var GROOVE_IN = 54;          // 播完时内圈半径

    var angle = 0;
    var omega = 0;
    var targetDeg = REST_DEG;
    var lastTs = 0;
    var rafId = 0;
    var timers = [];
    var disposed = false;

    var st = {
      playing: false,
      songUid: '',
      time: 0,
      duration: 0,
      tracking: false,
      phase: 'rest',
    };

    function grooveDeg() {
      var frac = st.duration > 0 ? Math.max(0, Math.min(1, st.time / st.duration)) : 0;
      var rg = GROOVE_OUT - frac * (GROOVE_OUT - GROOVE_IN);
      var a = (L * L - rg * rg + D2) / (2 * DIST);
      var h2 = L * L - a * a;
      if (h2 < 0) h2 = 0;
      var h = Math.sqrt(h2);
      var ux = DX / DIST, uy = DY / DIST;
      var mx = PX + a * ux, my = PY + a * uy;
      var p1x = mx + h * (-uy), p1y = my + h * ux;
      var p2x = mx - h * (-uy), p2y = my - h * ux;
      var sx = p1x < p2x ? p1x : p2x;
      var sy = p1x < p2x ? p1y : p2y;
      var deg = Math.atan2(sx - PX, -(sy - PY)) * 180 / Math.PI;
      var tipX = PX + L * Math.sin(deg * Math.PI / 180);
      var tipY = PY - L * Math.cos(deg * Math.PI / 180);
      if (glowEl) { glowEl.setAttribute('cx', tipX.toFixed(1)); glowEl.setAttribute('cy', tipY.toFixed(1)); }
      return deg;
    }

    function setArmAngle(deg, returning) {
      targetDeg = deg;
      if (returning) pivotEl.classList.add('is-returning');
      else pivotEl.classList.remove('is-returning');
      pivotEl.style.transform = 'rotate(' + deg.toFixed(2) + 'deg)';
    }
    function later(fn, ms) {
      var tid = setTimeout(function () {
        timers = timers.filter(function (x) { return x !== tid; });
        if (!disposed) fn();
      }, ms);
      timers.push(tid);
      return tid;
    }
    function clearTimers() { timers.forEach(function (id) { clearTimeout(id); }); timers = []; }

    function isModeActive() {
      try { return document.documentElement.getAttribute('data-cover-mode') === 'turntable'; } catch (e) { return false; }
    }
    function mountIfNeeded() {
      var art = document.getElementById('npArt');
      if (!art) return;
      if (!host.isConnected || host.parentNode !== art) art.appendChild(host);
    }
    function syncVisualFlags() {
      var active = isModeActive();
      host.classList.toggle('is-visible', active);
      var art = document.getElementById('npArt');
      if (active) {
        mountIfNeeded();
        if (art) art.classList.add('tt-mounted');
      } else if (art) {
        art.classList.remove('tt-mounted');
      }
    }
    function applyCover(song) {
      var url = '';
      if (song && song.cover) {
        try {
          if (window.Util && typeof window.Util.coverSrc === 'function') url = window.Util.coverSrc(song, 320) || song.cover;
          else url = song.cover;
        } catch (e) { url = song.cover; }
      }
      if (!url) { try { var npImg = document.getElementById('npCover'); if (npImg && (npImg.currentSrc || npImg.src)) url = npImg.currentSrc || npImg.src; } catch (e) { /* ignore */ } }
      if (coverEl) {
        if (url) {
          if (coverEl.getAttribute('href') !== url) { coverEl.setAttribute('href', url); coverEl.setAttributeNS('http://www.w3.org/1999/xlink', 'xlink:href', url); }
        } else {
          coverEl.removeAttribute('href');
          coverEl.removeAttributeNS('http://www.w3.org/1999/xlink', 'xlink:href');
        }
      }
    }

    // 换曲：抬针 → 摆回臂托 → 摆到起播纹槽 → 落针
    function choreographNewTrack(wantPlay) {
      clearTimers();
      st.phase = 'rest';
      st.tracking = false;
      armWrapEl.classList.add('is-lifted');
      armWrapEl.classList.remove('is-tracking');
      setArmAngle(REST_DEG, true);
      later(function () {
        if (!wantPlay) { st.phase = 'rest'; return; }
        setArmAngle(grooveDeg(), false);
        later(function () {
          if (disposed) return;
          st.tracking = true;
          st.phase = 'tracking';
          armWrapEl.classList.remove('is-lifted');
          armWrapEl.classList.add('is-tracking');
        }, 900);
      }, 820);
    }
    function onPauseState() {
      if (!st.tracking) return;
      st.tracking = false;
      armWrapEl.classList.add('is-lifted');
      armWrapEl.classList.remove('is-tracking');
    }
    function onResumeState() {
      clearTimers();
      if (st.phase === 'rest' || !st.tracking) setArmAngle(grooveDeg(), false);
      later(function () {
        if (disposed || !getPlaying()) return;
        st.tracking = true;
        st.phase = 'tracking';
        armWrapEl.classList.remove('is-lifted');
        armWrapEl.classList.add('is-tracking');
      }, 440);
    }
    function getPlaying() {
      try { return !!(api.player.get() && api.player.get().playing); } catch (e) { return false; }
    }
    function readPlayer() {
      try {
        var p = api.player.get() || {};
        st.time = Number(p.time) || 0;
        st.duration = Number(p.duration) || 0;
        var playing = !!p.playing;
        var uid = p.song && p.song.uid ? String(p.song.uid) : '';
        if (uid && uid !== st.songUid) {
          st.songUid = uid;
          applyCover(p.song);
          choreographNewTrack(playing);
        } else if (playing !== st.playing) {
          if (playing) onResumeState(); else onPauseState();
        } else {
          applyCover(p.song);
        }
        st.playing = playing;
        if (powerLed) powerLed.setAttribute('fill', st.tracking ? '#54e39c' : (playing ? '#f0b34c' : '#69707d'));
      } catch (e) { /* ignore */ }
    }

    // v6.10.8：每一帧都同步挂载状态，不依赖 MutationObserver（插件沙箱里 observe(代理节点) 会静默失败，
    // 导致运行中从其他封面切到唱片机时不加 tt-mounted、不显示唱片机而留成方框）
    function syncStage() {
      var active = isModeActive();
      var art = document.getElementById('npArt');
      if (active && art) {
        if (!host.isConnected || host.parentNode !== art) art.appendChild(host);
        if (!art.classList.contains('tt-mounted')) art.classList.add('tt-mounted');
        if (!host.classList.contains('is-visible')) host.classList.add('is-visible');
      } else {
        if (host.classList.contains('is-visible')) host.classList.remove('is-visible');
        if (art && art.classList.contains('tt-mounted')) art.classList.remove('tt-mounted');
      }
      return active;
    }
    function tick(ts) {
      if (disposed) return;
      var activeNow = syncStage();
      if (!activeNow || document.hidden || !host.isConnected) {
        lastTs = 0;
        setTimeout(function () { if (!disposed) requestAnimationFrame(tick); }, 350);
        return;
      }
      rafId = requestAnimationFrame(tick);
      var dt = lastTs ? Math.min(0.12, (ts - lastTs) / 1000) : 0.016;
      lastTs = ts;
      var targetOmega = (st.playing && st.tracking) ? 200 : 0; // 33⅓ RPM = 200°/s
      var tau = targetOmega > omega ? 0.45 : 1.35;
      omega += (targetOmega - omega) * (1 - Math.exp(-dt / tau));
      if (omega < 0.02 && targetOmega === 0) omega = 0;
      if (omega > 0) {
        angle = (angle + omega * dt) % 360;
        platterEl.setAttribute('transform', 'rotate(' + angle.toFixed(2) + ' 142 186)');
      }
      if (st.phase === 'tracking' && st.tracking) {
        var gd = grooveDeg();
        if (Math.abs(gd - targetDeg) > 0.04) {
          targetDeg += (gd - targetDeg) * 0.06;
          pivotEl.style.transform = 'rotate(' + targetDeg.toFixed(3) + 'deg)';
        }
      }
    }

    function onClickMachine(e) {
      if (!isModeActive()) return;
      e.stopPropagation();
      try { if (api.player && api.player.toggle) api.player.toggle(); } catch (err) { /* ignore */ }
    }
    host.addEventListener('click', onClickMachine);

    var mo = null;
    try {
      mo = new MutationObserver(function () { syncVisualFlags(); });
      mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-cover-mode'] });
    } catch (e) { /* ignore */ }

    mountIfNeeded();
    syncVisualFlags();
    readPlayer();
    choreographNewTrack(!!st.playing);
    rafId = requestAnimationFrame(tick);

    var offTrack = api.on('track', function () { readPlayer(); });
    var offState = api.on('state', function () { readPlayer(); });
    var timer = setInterval(function () {
      if (!isModeActive() || document.hidden) return;
      var np = document.getElementById('nowplaying');
      if (np && !np.classList.contains('open')) return;
      readPlayer();
    }, 650);

    return function cleanup() {
      disposed = true;
      cancelAnimationFrame(rafId);
      clearInterval(timer);
      clearTimers();
      if (mo) { try { mo.disconnect(); } catch (e) { /* ignore */ } }
      try { offTrack(); } catch (e) { /* ignore */ }
      try { offState(); } catch (e) { /* ignore */ }
      host.removeEventListener('click', onClickMachine);
      var pNode = host.parentNode;
      if (pNode && pNode.classList) pNode.classList.remove('tt-mounted');
      if (pNode) pNode.removeChild(host);
    };
  }

  define({
    onEnable: function (api) {
      if (activeInstance) activeInstance();
      activeInstance = createInstance(api);
    },
    onDisable: function () {
      if (activeInstance) { try { activeInstance(); } catch (e) { /* ignore */ } activeInstance = null; }
    },
  });
})();
