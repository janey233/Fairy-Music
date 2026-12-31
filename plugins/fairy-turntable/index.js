/* 真实黑胶唱片机（6.10.0 封面格式插件）
 * 物理与动作模型：
 *  - 转盘惯量模型：目标角速度 33⅓ RPM = 200 deg/s；通电加速 tau=0.42s，断电滑行 tau=1.35s 缓慢停稳。
 *  - 唱臂几何：圆-圆相交精确解出唱针沿唱片有效针尖轨迹的位置；摆臂旋转 CSS 缓动 + 唱头独立抬落。
 *  - 状态机：待机（收针在支架）→ 切歌归位摆臂 → 落针 → 循迹（随播放进度内移）；
 *    暂停时唱针原地抬起悬停，恢复时先落针后加速；切歌时先抬针摆回支架再重新落针。
 */
(function () {
  var activeInstance = null;

  var STAGE_HTML = '' +
    '<svg class="tt-machine" viewBox="0 0 380 300" aria-hidden="true">' +
    '  <defs>' +
    '    <linearGradient id="ttWoodG" x1="0" y1="0" x2="1" y2="1">' +
    '      <stop offset="0" stop-color="#5a3722"/><stop offset=".35" stop-color="#7a4b2e"/>' +
    '      <stop offset=".7" stop-color="#4b2c1b"/><stop offset="1" stop-color="#321d11"/>' +
    '    </linearGradient>' +
    '    <linearGradient id="ttDeckG" x1="0" y1="0" x2="0" y2="1">' +
    '      <stop offset="0" stop-color="#262a33"/><stop offset="1" stop-color="#161920"/>' +
    '    </linearGradient>' +
    '    <linearGradient id="ttRimG" x1="0" y1="0" x2="1" y2="1">' +
    '      <stop offset="0" stop-color="#eef1f6"/><stop offset=".3" stop-color="#9ea5b2"/>' +
    '      <stop offset=".55" stop-color="#e4e8ef"/><stop offset=".8" stop-color="#7c8492"/><stop offset="1" stop-color="#cfd5df"/>' +
    '    </linearGradient>' +
    '    <radialGradient id="ttVinylG" cx="42%" cy="36%" r="68%">' +
    '      <stop offset="0" stop-color="#2b2d35"/><stop offset=".45" stop-color="#131419"/>' +
    '      <stop offset=".8" stop-color="#0b0c10"/><stop offset="1" stop-color="#1f2129"/>' +
    '    </radialGradient>' +
    '    <linearGradient id="ttArmMetal" x1="0" y1="0" x2="1" y2="0">' +
    '      <stop offset="0" stop-color="#7e8592"/><stop offset=".45" stop-color="#f6f8fc"/><stop offset="1" stop-color="#9aa2af"/>' +
    '    </linearGradient>' +
    '    <radialGradient id="ttStrobeLight" cx="50%" cy="50%" r="50%">' +
    '      <stop offset="0" stop-color="#ff6a4d" stop-opacity=".75"/><stop offset="1" stop-color="#ff6a4d" stop-opacity="0"/>' +
    '    </radialGradient>' +
    '    <clipPath id="ttLabelClip"><circle cx="0" cy="0" r="36"/></clipPath>' +
    '  </defs>' +

    // 木质底座 + 金属控制面板
    '  <rect x="4" y="12" width="372" height="278" rx="20" fill="url(#ttWoodG)"/>' +
    '  <rect x="8" y="10" width="364" height="276" rx="18" fill="none" stroke="rgba(255,225,195,0.22)" stroke-width="1.5"/>' +
    '  <rect x="16" y="20" width="348" height="258" rx="13" fill="url(#ttDeckG)" stroke="#0c0e13" stroke-width="2"/>' +
    // 螺丝与型号铭牌
    '  <g fill="#626977" stroke="#101218" stroke-width="1">' +
    '    <circle cx="26" cy="30" r="3"/><circle cx="354" cy="30" r="3"/><circle cx="26" cy="268" r="3"/><circle cx="354" cy="268" r="3"/>' +
    '  </g>' +
    '  <text x="36" y="268" class="tt-plinth-text">DIRECT DRIVE · 33⅓</text>' +
    // 电源灯与速度按钮
    '  <circle class="tt-power-led" id="ttPowerLed" cx="334" cy="264" r="3.4" fill="#54e39c"/>' +
    '  <rect x="294" y="258" width="30" height="11" rx="3" fill="#2c313c" stroke="#4b5262" stroke-width="1"/>' +
    '  <text x="300" y="266" class="tt-plinth-text" style="font-size:6.5px;letter-spacing:.4px">33</text>' +

    // 唱针落针照明光斑（跟随转盘唱针位置，在落针时亮起）
    '  <circle id="ttStylusGlow" class="tt-needle-light" cx="92" cy="72" r="24" fill="url(#ttStrobeLight)"/>' +

    // 唱盘组（铝盘边 + 转速点环 + 黑胶 + 封面标签，整体绕中心旋转）
    '  <circle cx="132" cy="166" r="108" fill="#0e1015"/>' +
    '  <g id="ttPlatterSpin" transform="rotate(0 132 166)">' +
    '    <circle cx="132" cy="166" r="106" fill="none" stroke="url(#ttRimG)" stroke-width="7"/>' +
    '    <circle cx="132" cy="166" r="106" fill="none" stroke="#2a2e38" stroke-width="1.4" stroke-dasharray="1.8 4.4"/>' +
    '    <circle cx="132" cy="166" r="100.5" fill="url(#ttVinylG)"/>' +
    '    <circle cx="132" cy="166" r="96" fill="none" stroke="rgba(255,255,255,0.055)" stroke-width="1"/>' +
    '    <circle cx="132" cy="166" r="88" fill="none" stroke="rgba(255,255,255,0.05)" stroke-width="1"/>' +
    '    <circle cx="132" cy="166" r="79" fill="none" stroke="rgba(255,255,255,0.05)" stroke-width="1"/>' +
    '    <circle cx="132" cy="166" r="70" fill="none" stroke="rgba(255,255,255,0.05)" stroke-width="1"/>' +
    '    <circle cx="132" cy="166" r="61" fill="none" stroke="rgba(255,255,255,0.05)" stroke-width="1"/>' +
    // 盘面高光扇形（随盘面旋转的光泽反射）
    '    <path d="M132 166 L52 132 A92 92 0 0 1 82 90 Z" fill="rgba(255,255,255,0.045)"/>' +
    '    <path d="M132 166 L212 200 A92 92 0 0 1 182 242 Z" fill="rgba(255,255,255,0.04)"/>' +
    // 唱片标签：居中在 (0,0) 局部坐标旋转组
    '    <g transform="translate(132 166)">' +
    '      <circle cx="0" cy="0" r="38" fill="#1c1f28"/>' +
    '      <image id="ttCoverImg" x="-36" y="-36" width="72" height="72" preserveAspectRatio="xMidYMid slice" clip-path="url(#ttLabelClip)"/>' +
    '      <circle cx="0" cy="0" r="37" fill="none" stroke="rgba(255,255,255,0.28)" stroke-width="1.2"/>' +
    '    </g>' +
    '  </g>' +
    // 主轴（不随盘旋转）
    '  <circle cx="132" cy="166" r="4.6" fill="url(#ttRimG)" stroke="#3a3f4a" stroke-width="1"/>' +

    // 唱臂支架（右侧固定臂托）
    '  <rect x="340" y="216" width="9" height="22" rx="3" fill="#454b57" stroke="#c5cad4" stroke-width="1.2"/>' +
    '  <path d="M338 219 Q344.5 213 351 219" fill="none" stroke="#d5dae3" stroke-width="2"/>' +

    // 唱臂旋转总成：支点在 (268, 74)，唱针初始位于局部 (0, -176) 正上方
    '  <g class="tt-arm-wrap is-lifted" id="ttArmWrap">' +
    '    <g transform="translate(268 74)">' +
    '    <g id="ttArmPivot" class="tt-arm-pivot-group" style="transform-origin:0px 0px;transform:rotate(-206deg)">' +
    // 尾部配重锤（沿杆轴线向支点后方延伸）
    '      <rect x="-11" y="14" width="22" height="28" rx="4" fill="#4c525f" stroke="#c8ced8" stroke-width="1.4"/>' +
    '      <rect x="-9" y="18" width="18" height="4" rx="1.5" fill="#9ba3b2"/>' +
    // S 形弯管唱臂（金属拉丝）
    '      <path d="M 0 16 C 7 -18, -7 -56, 0 -112 L 0 -162" fill="none" stroke="#14171d" stroke-width="7" stroke-linecap="round"/>' +
    '      <path d="M 0 16 C 7 -18, -7 -56, 0 -112 L 0 -162" fill="none" stroke="url(#ttArmMetal)" stroke-width="5" stroke-linecap="round"/>' +
    // 唱头抬起/落下独立层
    '      <g class="tt-cartridge-lift">' +
    '        <g transform="translate(0 -164) rotate(14)">' +
    '          <rect x="-7" y="-8" width="14" height="18" rx="3" fill="#1d212b" stroke="#d0d5df" stroke-width="1.2"/>' +
    '          <path d="M-5 10 L5 10 L3 16 L-2 16 Z" fill="#d43d3d"/>' +
    '          <path d="M0.5 15 L0.5 20" stroke="#e9ecf2" stroke-width="1.2" stroke-linecap="round"/>' +
    '        </g>' +
    '      </g>' +
    '    </g>' +
    '    </g>' +
    // 支点云台轴承座（不旋转，压在唱臂根部之上）
    '    <circle cx="268" cy="74" r="19" fill="#20242d" stroke="#b8bfca" stroke-width="2.2"/>' +
    '    <circle cx="268" cy="74" r="12" fill="url(#ttRimG)" stroke="#3a3f4b" stroke-width="1.4"/>' +
    '    <circle cx="268" cy="74" r="4" fill="#2a2f39"/>' +
    '  </g>' +
    '</svg>';

  function createInstance(api) {
    var host = document.createElement('div');
    host.className = 'tt-stage';
    host.setAttribute('data-fp-owner', api.id);
    host.innerHTML = STAGE_HTML;

    var platterEl = host.querySelector('#ttPlatterSpin');
    var pivotEl = host.querySelector('#ttArmPivot');
    var armWrapEl = host.querySelector('#ttArmWrap');
    var coverEl = host.querySelector('#ttCoverImg');
    var powerLed = host.querySelector('#ttPowerLed');
    var glowEl = host.querySelector('#ttStylusGlow');

    // 几何常量（与 SVG 一致）
    var PX = 268, PY = 74, CX = 132, CY = 166, L = 176;
    var DX = CX - PX, DY = CY - PY, D2 = DX * DX + DY * DY;
    var DIST = Math.sqrt(D2);

    var angle = 0;           // 当前盘片角度 deg
    var omega = 0;           // 当前角速度 deg/s
    var targetDeg = -206;    // 当前唱臂目标角
    var lastTs = 0;
    var rafId = 0;
    var timers = [];
    var disposed = false;
    var visible = false;

    var st = {
      playing: false,
      songUid: '',
      time: 0,
      duration: 0,
      tracking: false,       // 唱针是否落在碟面
      phase: 'rest',         // rest | moving | tracking
    };

    function grooveDeg() {
      var frac = st.duration > 0 ? Math.max(0, Math.min(1, st.time / st.duration)) : 0;
      var rg = 100.5 - frac * 50; // 有效播放半径由外圈 100.5 内移到 50.5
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
      var id = setTimeout(function () {
        timers = timers.filter(function (x) { return x !== id; });
        if (!disposed) fn();
      }, ms);
      timers.push(id);
      return id;
    }

    function clearTimers() {
      timers.forEach(function (id) { clearTimeout(id); });
      timers = [];
    }

    function syncVisualFlags() {
      var active = isModeActive();
      host.classList.toggle('is-visible', active);
      var art = document.getElementById('npArt');
      if (active) {
        mountIfNeeded();
        if (art) art.classList.add('tt-mounted');
        visible = true;
      } else {
        if (art) art.classList.remove('tt-mounted');
        visible = false;
      }
    }

    function isModeActive() {
      try { return document.documentElement.getAttribute('data-cover-mode') === 'turntable'; } catch (e) { return false; }
    }

    function mountIfNeeded() {
      var art = document.getElementById('npArt');
      if (!art) return;
      if (!host.isConnected || host.parentNode !== art) art.appendChild(host);
    }

    function applyCover(song) {
      var url = '';
      if (song && song.cover) {
        try {
          if (window.Util && typeof window.Util.coverSrc === 'function') url = window.Util.coverSrc(song, 320) || song.cover;
          else url = song.cover;
        } catch (e) { url = song.cover; }
      }
      if (!url) { try { var npImg = document.getElementById('npCover'); if (npImg && (npImg.currentSrc || npImg.src)) url = npImg.currentSrc || npImg.src; } catch (e) {} }
      if (coverEl) {
        if (url) {
          if (coverEl.getAttribute('href') !== url) { coverEl.setAttribute('href', url); coverEl.setAttributeNS('http://www.w3.org/1999/xlink', 'xlink:href', url); }
        } else {
          coverEl.removeAttribute('href');
          coverEl.removeAttributeNS('http://www.w3.org/1999/xlink', 'xlink:href');
        }
      }
    }

    // 完整换曲动作：先抬针 → 摆回支架 → 摆到起播纹槽上方 → 落针
    function choreographNewTrack(wantPlay) {
      clearTimers();
      st.phase = 'rest';
      st.tracking = false;
      armWrapEl.classList.add('is-lifted');
      armWrapEl.classList.remove('is-tracking');
      setArmAngle(-206, true); // 归位到右侧臂托
      later(function () {
        if (!wantPlay) { st.phase = 'rest'; return; }
        setArmAngle(grooveDeg(), false);
        later(function () {
          st.tracking = true;
          st.phase = 'tracking';
          armWrapEl.classList.remove('is-lifted');
          armWrapEl.classList.add('is-tracking');
        }, 880);
      }, 780);
    }

    function onPauseState() {
      if (!st.tracking) return;
      // 暂停：唱针原地抬起悬停（不摆回支架），盘片惯性减速
      st.tracking = false;
      armWrapEl.classList.add('is-lifted');
      armWrapEl.classList.remove('is-tracking');
    }

    function onResumeState() {
      clearTimers();
      if (st.phase === 'rest' || !st.tracking) {
        setArmAngle(grooveDeg(), false);
      }
      later(function () {
        if (!getPlaying()) return;
        st.tracking = true;
        st.phase = 'tracking';
        armWrapEl.classList.remove('is-lifted');
        armWrapEl.classList.add('is-tracking');
      }, 420);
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

    function tick(ts) {
      if (disposed) return;
      if (isModeActive() && !host.isConnected && document.getElementById('npArt')) { mountIfNeeded(); var artT = document.getElementById('npArt'); if (artT) artT.classList.add('tt-mounted'); }
      if (!isModeActive() || document.hidden || !host.isConnected) {
        lastTs = 0;
        setTimeout(function () { if (!disposed) requestAnimationFrame(tick); }, 600);
        return;
      }
      rafId = requestAnimationFrame(tick);
      var dt = lastTs ? Math.min(0.12, (ts - lastTs) / 1000) : 0.016;
      lastTs = ts;
      var targetOmega = (st.playing && st.tracking) ? 200 : 0; // 33⅓ RPM = 200 deg/s
      var tau = targetOmega > omega ? 0.42 : 1.35; // 直接驱动快速启动、断电慢惯性停转
      omega += (targetOmega - omega) * (1 - Math.exp(-dt / tau));
      if (omega < 0.02 && targetOmega === 0) omega = 0;
      if (omega > 0) {
        angle = (angle + omega * dt) % 360;
        platterEl.setAttribute('transform', 'rotate(' + angle.toFixed(2) + ' 132 166)');
      }
      // 循迹中随播放进度缓慢内移
      if (st.phase === 'tracking' && st.tracking) {
        var gd = grooveDeg();
        if (Math.abs(gd - targetDeg) > 0.05) {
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
      var pNode = host.parentNode; if (pNode && pNode.classList) pNode.classList.remove('tt-mounted'); if (pNode) pNode.removeChild(host);
    };
  }

  define({
    onEnable: function (api) {
      if (activeInstance) activeInstance();
      activeInstance = createInstance(api);
    },
    onDisable: function () {
      if (activeInstance) { try { activeInstance(); } catch (e) { /* ignore */ } activeInstance = null; }
    }
  });
})();
