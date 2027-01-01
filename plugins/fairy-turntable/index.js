/* 真实黑胶唱片机封面格式插件（fairy-turntable 1.2.1）
 * 质感：高光清漆胡桃木机箱 + 拉丝铝面板 + 镜面铝转盘 + 哑光黑胶实体（密纹槽/曲间带/导引槽，无光泽反光）+ 封面色纸质标签 + 镀铬 S 形唱臂与红宝石轴承。
 * 真实逻辑：
 *  - 直接驱动转盘惯量：目标 33⅓ RPM = 200°/s，起转 tau≈0.45s，停转 tau≈1.35s 惯性滑停；
 *  - 唱臂状态机：停止/暂停都先抬针并自动摆回右侧臂托；播放/继续时先摆到当前进度对应的纹槽位置再落针；
 *    换歌先归位再落针；播放进度推进时唱针沿纹槽缓慢内移（圆-圆相交解算真实针尖位置）。
 *  - 挂载状态每帧同步（不依赖插件沙箱里会静默失效的 MutationObserver），运行中切封面也能立即显示。
 */
(function () {
  var activeInstance = null;
  var UID = 0;

  function stageSvg(uid) {
    var g = function (id) { return id + '-' + uid; };
    var p = '';
    var i;
    // 真实黑胶实体材质：无光泽反光，用密集同心细纹槽（暗槽与槽脊细线交替）还原压片质感
    var grooves = '';
    // 外圈导入槽（较宽较深）与内圈导出槽
    grooves += '<circle cx="142" cy="186" r="115.4" fill="none" stroke="rgba(0,0,0,0.55)" stroke-width="1.6"/>';
    grooves += '<circle cx="142" cy="186" r="114.2" fill="none" stroke="rgba(255,255,255,0.055)" stroke-width="0.5"/>';
    // 密纹槽：每 1.15px 一道，暗槽 + 极淡槽脊，呈现哑光压纹而不是镜面高光
    for (var r = 112.6; r > 52.2; r -= 1.15) {
      grooves += '<circle cx="142" cy="186" r="' + r.toFixed(1) + '" fill="none" stroke="rgba(0,0,0,0.42)" stroke-width="0.62"/>';
      if (r > 53.4) grooves += '<circle cx="142" cy="186" r="' + (r - 0.55).toFixed(1) + '" fill="none" stroke="rgba(255,255,255,0.045)" stroke-width="0.42"/>';
    }
    // 曲目间隙带：略宽的平滑无纹槽区（压唱片时留下的曲间静音带）
    var gaps = [104.6, 88.2, 71.4];
    for (i = 0; i < gaps.length; i++) {
      grooves += '<circle cx="142" cy="186" r="' + gaps[i] + '" fill="none" stroke="rgba(0,0,0,0.78)" stroke-width="2.4"/>';
      grooves += '<circle cx="142" cy="186" r="' + (gaps[i] + 1.5) + '" fill="none" stroke="rgba(255,255,255,0.08)" stroke-width="0.45"/>';
      grooves += '<circle cx="142" cy="186" r="' + (gaps[i] - 1.5) + '" fill="none" stroke="rgba(255,255,255,0.06)" stroke-width="0.45"/>';
    }
    // 内圈导出槽（更密）与中心模压环
    for (var r2 = 51.6; r2 > 46.4; r2 -= 0.85) {
      grooves += '<circle cx="142" cy="186" r="' + r2.toFixed(1) + '" fill="none" stroke="rgba(0,0,0,0.46)" stroke-width="0.6"/>';
    }
    grooves += '<circle cx="142" cy="186" r="45.2" fill="none" stroke="rgba(0,0,0,0.7)" stroke-width="1.8"/>';
    grooves += '<circle cx="142" cy="186" r="46.1" fill="none" stroke="rgba(255,255,255,0.07)" stroke-width="0.5"/>';
    // 极淡的压片纹理与细微划痕（哑光低对比，不形成光斑）
    grooves += '<path d="M 52 145 A 110 110 0 0 1 78 104" fill="none" stroke="rgba(255,255,255,0.07)" stroke-width="0.6" stroke-linecap="round"/>';
    grooves += '<path d="M 198 268 A 110 110 0 0 1 170 286" fill="none" stroke="rgba(255,255,255,0.055)" stroke-width="0.6" stroke-linecap="round"/>';
    grooves += '<path d="M 70 270 A 108 108 0 0 0 60 246" fill="none" stroke="rgba(255,255,255,0.045)" stroke-width="0.5" stroke-linecap="round"/>';
    grooves += '<circle cx="78" cy="228" r="0.45" fill="rgba(255,255,255,0.12)"/>';
    grooves += '<circle cx="202" cy="128" r="0.4" fill="rgba(255,255,255,0.1)"/>';
    // 转盘边频闪点
    var strobes = '';
    for (var s = 0; s < 36; s++) {
      var a = (s / 36) * Math.PI * 2;
      var x1 = 142 + Math.cos(a) * 121.4, y1 = 186 + Math.sin(a) * 121.4;
      var x2 = 142 + Math.cos(a) * 124.6, y2 = 186 + Math.sin(a) * 124.6;
      strobes += '<line x1="' + x1.toFixed(1) + '" y1="' + y1.toFixed(1) + '" x2="' + x2.toFixed(1) + '" y2="' + y2.toFixed(1) + '" stroke="rgba(18,20,26,0.78)" stroke-width="1.5" stroke-linecap="round"/>';
    }

    p += '<svg class="tt-machine" viewBox="0 0 360 360" aria-hidden="true">';
    p += '<defs>';
    // 胡桃木机箱：多段深浅木色 + 清漆高光
    p += '<linearGradient id="' + g('wood') + '" x1="0" y1="0" x2="1" y2="1">';
    p += '<stop offset="0" stop-color="#8a552f"/><stop offset=".18" stop-color="#63391f"/><stop offset=".36" stop-color="#7e4b29"/><stop offset=".54" stop-color="#512e19"/><stop offset=".72" stop-color="#6d4124"/><stop offset=".88" stop-color="#442614"/><stop offset="1" stop-color="#2c180c"/></linearGradient>';
    p += '<linearGradient id="' + g('woodSheen') + '" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffe7c9" stop-opacity=".48"/><stop offset=".07" stop-color="#ffe7c9" stop-opacity=".14"/><stop offset=".2" stop-color="#ffe7c9" stop-opacity="0"/><stop offset=".82" stop-color="#000" stop-opacity="0"/><stop offset=".95" stop-color="#000" stop-opacity=".26"/><stop offset="1" stop-color="#000" stop-opacity=".5"/></linearGradient>';
    p += '<linearGradient id="' + g('woodGloss') + '" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".22"/><stop offset=".3" stop-color="#fff" stop-opacity=".02"/><stop offset=".62" stop-color="#fff" stop-opacity="0"/><stop offset=".8" stop-color="#fff" stop-opacity=".07"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>';
    // 面板：阳极氧化深灰拉丝铝 + 斜向高光带
    p += '<linearGradient id="' + g('plate') + '" x1="0" y1="0" x2="0.25" y2="1"><stop offset="0" stop-color="#444a56"/><stop offset=".22" stop-color="#2c313b"/><stop offset=".58" stop-color="#1c2028"/><stop offset=".86" stop-color="#121419"/><stop offset="1" stop-color="#0c0e12"/></linearGradient>';
    p += '<linearGradient id="' + g('plateSheen') + '" x1="0" y1="0" x2="1" y2="0.25"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".34" stop-color="#fff" stop-opacity=".05"/><stop offset=".48" stop-color="#fff" stop-opacity=".15"/><stop offset=".56" stop-color="#fff" stop-opacity=".04"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>';
    // 铝转盘外圈：镜面镀铬多段反光
    p += '<linearGradient id="' + g('rim') + '" x1="0" y1="0" x2="1" y2="1">';
    p += '<stop offset="0" stop-color="#ffffff"/><stop offset=".1" stop-color="#cfd6e1"/><stop offset=".2" stop-color="#f6f8fb"/><stop offset=".32" stop-color="#98a0ae"/><stop offset=".44" stop-color="#e8edf4"/><stop offset=".56" stop-color="#828a98"/><stop offset=".68" stop-color="#f1f4f9"/><stop offset=".8" stop-color="#8b93a1"/><stop offset=".92" stop-color="#d7dee7"/><stop offset="1" stop-color="#f7f9fc"/></linearGradient>';
    // 黑胶主体：哑光炭黑聚氯乙烯（无镜面光泽，只有均匀的深浅层次）
    p += '<radialGradient id="' + g('vinyl') + '" cx="50%" cy="50%" r="50%">';
    p += '<stop offset="0" stop-color="#1a1b1f"/><stop offset=".3" stop-color="#121317"/><stop offset=".62" stop-color="#0b0c0f"/><stop offset=".9" stop-color="#08090b"/><stop offset="1" stop-color="#121417"/></radialGradient>';
    // 金属唱臂
    p += '<linearGradient id="' + g('arm') + '" x1="0" y1="0" x2="1" y2="0">';
    p += '<stop offset="0" stop-color="#6b7381"/><stop offset=".22" stop-color="#ffffff"/><stop offset=".42" stop-color="#cfd5df"/><stop offset=".62" stop-color="#7e8694"/><stop offset=".82" stop-color="#eef2f7"/><stop offset="1" stop-color="#9aa2af"/></linearGradient>';
    p += '<radialGradient id="' + g('pivotCap') + '" cx="34%" cy="28%" r="74%"><stop offset="0" stop-color="#ffffff"/><stop offset=".4" stop-color="#c3cad5"/><stop offset=".8" stop-color="#7a8390"/><stop offset="1" stop-color="#545c6a"/></radialGradient>';
    p += '<radialGradient id="' + g('glow') + '" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="#ff9a6e" stop-opacity=".85"/><stop offset=".5" stop-color="#ff6a4d" stop-opacity=".3"/><stop offset="1" stop-color="#ff6a4d" stop-opacity="0"/></radialGradient>';
    p += '<radialGradient id="' + g('drop') + '" cx="50%" cy="50%" r="50%"><stop offset=".55" stop-color="#000" stop-opacity=".55"/><stop offset=".8" stop-color="#000" stop-opacity=".26"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient>';
    p += '<radialGradient id="' + g('led') + '" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="#b9ffd9"/><stop offset=".45" stop-color="#4fe09a" stop-opacity=".8"/><stop offset="1" stop-color="#4fe09a" stop-opacity="0"/></radialGradient>';
    p += '<clipPath id="' + g('labelClip') + '"><circle cx="0" cy="0" r="37.5"/></clipPath>';
    p += '<filter id="' + g('soft') + '" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="2.4"/></filter>';
    p += '</defs>';

    // 机箱底影
    p += '<ellipse cx="182" cy="348" rx="176" ry="13" fill="url(#' + g('drop') + ')"/>';
    // 胡桃木机箱
    p += '<rect x="5" y="7" width="350" height="340" rx="27" fill="url(#' + g('wood') + ')"/>';
    p += '<rect x="5" y="7" width="350" height="340" rx="27" fill="url(#' + g('woodSheen') + ')"/>';
    // 木纹：深浅交错的年轮曲线
    p += '<g fill="none" stroke="#2a160b" stroke-opacity=".36" stroke-linecap="round">';
    p += '<path d="M 20 52 C 96 38, 190 60, 342 42" stroke-width="1.5"/>';
    p += '<path d="M 16 76 C 120 62, 232 86, 346 68" stroke-width="1.1"/>';
    p += '<path d="M 18 110 C 84 102, 148 120, 214 110" stroke-width=".9"/>';
    p += '<path d="M 26 324 C 120 306, 240 332, 342 310" stroke-width="1.4"/>';
    p += '<path d="M 22 298 C 96 290, 168 302, 260 292" stroke-width=".9"/>';
    p += '</g>';
    p += '<g fill="none" stroke="#e0ab7c" stroke-opacity=".15" stroke-linecap="round">';
    p += '<path d="M 24 62 C 110 50, 200 72, 338 54" stroke-width="1"/>';
    p += '<path d="M 26 308 C 120 294, 220 312, 336 298" stroke-width="1"/>';
    p += '</g>';
    // 清漆斜向高光
    p += '<rect x="5" y="7" width="350" height="340" rx="27" fill="url(#' + g('woodGloss') + ')"/>';
    // 机箱倒角高光 + 内侧暗边 + 底部厚度
    p += '<rect x="7.5" y="9.5" width="345" height="335" rx="25" fill="none" stroke="rgba(255,230,202,0.42)" stroke-width="1.5"/>';
    p += '<rect x="12" y="14" width="336" height="326" rx="21" fill="none" stroke="rgba(18,9,4,0.5)" stroke-width="1.2"/>';
    p += '<path d="M 24 345 C 120 351, 240 351, 336 345" fill="none" stroke="rgba(0,0,0,0.42)" stroke-width="2" stroke-linecap="round"/>';

    // 拉丝铝面板
    p += '<rect x="20" y="22" width="320" height="310" rx="16" fill="url(#' + g('plate') + ')"/>';
    p += '<rect x="20" y="22" width="320" height="310" rx="16" fill="url(#' + g('plateSheen') + ')"/>';
    p += '<g stroke="rgba(255,255,255,0.032)" stroke-width="1">';
    for (var ly = 34; ly < 330; ly += 7) p += '<line x1="24" y1="' + ly + '" x2="336" y2="' + ly + '"/>';
    p += '</g>';
    p += '<rect x="20" y="22" width="320" height="310" rx="16" fill="none" stroke="rgba(255,255,255,0.2)" stroke-width="1"/>';
    p += '<rect x="21" y="23" width="318" height="308" rx="15" fill="none" stroke="rgba(0,0,0,0.55)" stroke-width="1" opacity=".5"/>';
    // 面板四角螺丝（带一字槽与高光）
    var screws = [[34, 36], [326, 36], [34, 318], [326, 318]];
    for (i = 0; i < screws.length; i++) {
      var sx = screws[i][0], sy = screws[i][1], rot = (i % 2 ? 35 : -25);
      p += '<g transform="rotate(' + rot + ' ' + sx + ' ' + sy + ')">';
      p += '<circle cx="' + sx + '" cy="' + sy + '" r="3.9" fill="#3c4250" stroke="#0b0d11" stroke-width=".9"/>';
      p += '<circle cx="' + sx + '" cy="' + sy + '" r="3" fill="url(#' + g('pivotCap') + ')"/>';
      p += '<line x1="' + (sx - 2.6) + '" y1="' + sy + '" x2="' + (sx + 2.6) + '" y2="' + sy + '" stroke="rgba(20,24,32,0.75)" stroke-width=".9" stroke-linecap="round"/>';
      p += '</g>';
    }

    // 转盘凹槽阴影 + 底座
    p += '<circle cx="142" cy="186" r="133" fill="#05060a" opacity=".62"/>';
    p += '<circle cx="142" cy="186" r="130" fill="#11131a" stroke="#2d313c" stroke-width="1.6"/>';
    p += '<circle cx="142" cy="186" r="128" fill="none" stroke="rgba(255,255,255,0.07)" stroke-width="1"/>';

    // 同步旋转组：铝盘边（频闪点）+ 黑胶 + 标签
    p += '<g id="ttSpin" transform="rotate(0 142 186)">';
    p += '<circle cx="142" cy="186" r="125.5" fill="url(#' + g('rim') + ')"/>';
    p += '<circle cx="142" cy="186" r="125.4" fill="none" stroke="rgba(255,255,255,0.65)" stroke-width=".8"/>';
    p += '<circle cx="142" cy="186" r="122" fill="none" stroke="rgba(0,0,0,0.35)" stroke-width="1.2"/>';
    p += '<circle cx="142" cy="186" r="119" fill="#0a0b0f"/>';
    p += strobes;
    p += '<circle cx="142" cy="186" r="117.2" fill="url(#' + g('vinyl') + ')"/>';
    p += grooves;
    p += '<circle cx="142" cy="186" r="116.4" fill="none" stroke="rgba(0,0,0,0.55)" stroke-width="1.4"/>';
    p += '<circle cx="142" cy="186" r="46" fill="none" stroke="rgba(255,255,255,0.08)" stroke-width="1.4"/>';
    // 中心标签（封面色纸标）
    p += '<g transform="translate(142 186)">';
    p += '<circle cx="0" cy="0" r="41.5" fill="#101218"/>';
    p += '<circle cx="0" cy="0" r="40" fill="rgba(255,255,255,0.12)"/>';
    p += '<image id="ttCoverImg" x="-37.5" y="-37.5" width="75" height="75" preserveAspectRatio="xMidYMid slice" clip-path="url(#' + g('labelClip') + ')"/>';
    p += '<circle cx="0" cy="0" r="37.5" fill="none" stroke="rgba(0,0,0,0.35)" stroke-width=".9"/>';
    p += '<circle cx="0" cy="0" r="40.2" fill="none" stroke="rgba(255,255,255,0.35)" stroke-width="1"/>';
    p += '<circle cx="0" cy="0" r="42.4" fill="none" stroke="rgba(0,0,0,0.5)" stroke-width="1.5"/>';
    p += '<circle cx="0" cy="0" r="36" fill="none" stroke="rgba(255,255,255,0.16)" stroke-width=".7"/>';
    p += '</g>';
    p += '</g>'; // spin end


    // 主轴（不旋转，带高光）
    p += '<circle cx="142" cy="186" r="7" fill="#0c0e13"/>';
    p += '<circle cx="142" cy="186" r="5.4" fill="url(#' + g('pivotCap') + ')" stroke="#2c313b" stroke-width=".9"/>';
    p += '<circle cx="140.2" cy="184.2" r="1.8" fill="rgba(255,255,255,0.85)"/>';

    // 唱针落点光斑
    p += '<circle id="ttStylusGlow" class="tt-needle-light" cx="92" cy="96" r="32" fill="url(#' + g('glow') + ')"/>';

    // 铭牌文字
    p += '<text x="36" y="322" class="tt-plinth-text">FAIRY · DIRECT DRIVE TURNTABLE</text>';
    p += '<text x="36" y="46" class="tt-plinth-text tt-plinth-sub">33⅓ · 45 RPM  ·  HI-FI ANALOG</text>';
    // 左上角装饰细线
    p += '<path d="M 36 54 L 132 54" stroke="rgba(255,255,255,0.14)" stroke-width=".8"/>';

    // 速度按钮 33 / 45 与电源灯
    p += '<g>';
    p += '<rect x="246" y="299" width="36" height="19" rx="4.5" fill="#262b36" stroke="#6a7282" stroke-width="1"/>';
    p += '<rect x="247" y="300" width="34" height="6" rx="3" fill="rgba(255,255,255,0.12)"/>';
    p += '<text x="257.4" y="312.6" class="tt-btn-text">33</text>';
    p += '<rect x="288" y="299" width="36" height="19" rx="4.5" fill="#1a1e27" stroke="#3f4553" stroke-width="1"/>';
    p += '<text x="299.4" y="312.6" class="tt-btn-text tt-btn-dim">45</text>';
    p += '<circle cx="236" cy="308.5" r="8" fill="url(#' + g('led') + ')" opacity=".42"/>';
    p += '<circle id="ttPowerLed" class="tt-power-led" cx="236" cy="308.5" r="3.5" fill="#69707d"/>';
    p += '<circle cx="235" cy="307.5" r="1.1" fill="rgba(255,255,255,0.7)"/>';
    p += '</g>';

    // 唱臂支架（右侧臂托）+ 升降拨杆
    p += '<g>';
    p += '<rect x="317" y="250" width="15" height="46" rx="5.5" fill="#2e333e" stroke="rgba(255,255,255,0.3)" stroke-width="1"/>';
    p += '<rect x="319" y="252" width="3.5" height="42" rx="1.7" fill="rgba(255,255,255,0.14)"/>';
    p += '<path d="M 312 254 Q 324.5 243 337 254" fill="none" stroke="url(#' + g('arm') + ')" stroke-width="3.2" stroke-linecap="round"/>';
    p += '<rect x="338" y="286" width="12" height="8" rx="2.5" fill="#3a404c" stroke="rgba(255,255,255,0.28)" stroke-width=".8"/>';
    p += '<path d="M 340 290 L 350 284" stroke="url(#' + g('arm') + ')" stroke-width="2.6" stroke-linecap="round"/>';
    p += '</g>';

    // 唱臂总成：支点 (298,84)，臂沿局部 -Y 伸出，长 L=176；唱针朝臂的末端（远离支点）
    p += '<g class="tt-arm-wrap is-lifted" id="ttArmWrap">';
    p += '<g transform="translate(298 84)">';
    p += '<g id="ttArmPivot" class="tt-arm-pivot-group" style="transform-origin:0px 0px;transform:rotate(172deg)">';
    // 唱臂在唱片上的柔和投影
    p += '<path d="M 0 12 C 8 -24, -8 -68, 0 -126 L 0 -158" transform="translate(3 5)" fill="none" stroke="rgba(0,0,0,0.42)" stroke-width="7" stroke-linecap="round" filter="url(#' + g('soft') + ')"/>';
    // 尾部配重锤（向 +Y 延伸，带滚花环与高光）
    p += '<rect x="-13" y="10" width="26" height="35" rx="6.5" fill="#343a45" stroke="rgba(255,255,255,0.38)" stroke-width="1.2"/>';
    p += '<rect x="-11" y="12" width="22" height="5" rx="2.5" fill="url(#' + g('arm') + ')"/>';
    p += '<rect x="-13" y="20" width="26" height="2.2" fill="rgba(255,255,255,0.16)"/>';
    p += '<rect x="-13" y="25" width="26" height="2.2" fill="rgba(0,0,0,0.35)"/>';
    p += '<rect x="-13" y="31" width="26" height="2" fill="rgba(255,255,255,0.12)"/>';
    p += '<rect x="-11" y="37" width="22" height="5" rx="2.5" fill="#20242d" stroke="rgba(255,255,255,0.24)" stroke-width=".8"/>';
    // 锁紧环
    p += '<rect x="-7" y="-6" width="14" height="8" rx="2.4" fill="url(#' + g('pivotCap') + ')" stroke="rgba(0,0,0,0.4)" stroke-width=".7"/>';
    // S 形弯管唱臂（深色底 + 镀铬渐变 + 细高光）
    p += '<path d="M 0 12 C 8 -24, -8 -68, 0 -126 L 0 -160" fill="none" stroke="#101318" stroke-width="7.6" stroke-linecap="round"/>';
    p += '<path d="M 0 12 C 8 -24, -8 -68, 0 -126 L 0 -160" fill="none" stroke="url(#' + g('arm') + ')" stroke-width="5.2" stroke-linecap="round"/>';
    p += '<path d="M 1.5 8 C 8.8 -26, -6.4 -68, 1.5 -126 L 1.5 -156" fill="none" stroke="rgba(255,255,255,0.55)" stroke-width="1" stroke-linecap="round"/>';
    p += '<path d="M -1.8 4 C 4.6 -24, -10 -66, -1.8 -122" fill="none" stroke="rgba(0,0,0,0.35)" stroke-width="1" stroke-linecap="round"/>';
    // 唱头壳 + 唱头（可独立抬落）：针尖朝外（-Y，远离支点）
    p += '<g class="tt-cartridge-lift">';
    p += '<g transform="translate(0 -166) rotate(14)">';
    p += '<path d="M -9 12 L 9 12 L 11.5 -3 L 5.5 -12 L -5.5 -12 L -11.5 -3 Z" fill="#171b23" stroke="rgba(255,255,255,0.6)" stroke-width="1.2"/>';
    p += '<path d="M -8.4 10.4 L 8.4 10.4 L 10.4 -2" fill="none" stroke="rgba(255,255,255,0.2)" stroke-width=".9"/>';
    p += '<rect x="-7" y="1" width="14" height="7" rx="1.6" fill="url(#' + g('arm') + ')" opacity=".92"/>';
    // 唱针杆（红）+ 金刚石针尖（白），朝外伸出
    p += '<path d="M -4.6 -12 L 4.6 -12 L 2.2 -17.5 L -2.2 -17.5 Z" fill="#e04545"/>';
    p += '<path d="M -1.4 -17.5 L 1.4 -17.5 L 0.7 -23" fill="none" stroke="#f7f9fc" stroke-width="1.4" stroke-linecap="round"/>';
    p += '<circle cx="-3.4" cy="-14" r=".9" fill="rgba(255,255,255,0.55)"/>';
    p += '</g>';
    p += '</g>';
    p += '</g>';
    // 云台轴承座（不旋转，带金属环与红宝石轴承）
    p += '<circle cx="0" cy="0" r="22" fill="#151920" stroke="rgba(255,255,255,0.36)" stroke-width="1.6"/>';
    p += '<circle cx="0" cy="0" r="19.5" fill="none" stroke="rgba(0,0,0,0.55)" stroke-width="1.4"/>';
    p += '<circle cx="0" cy="0" r="15.5" fill="url(#' + g('pivotCap') + ')" stroke="#333a45" stroke-width="1.2"/>';
    p += '<circle cx="0" cy="0" r="9.5" fill="#1f242e" stroke="rgba(255,255,255,0.35)" stroke-width="1"/>';
    p += '<circle cx="0" cy="0" r="4.6" fill="#a3263a" stroke="rgba(255,255,255,0.55)" stroke-width=".8"/>';
    p += '<circle cx="-1.4" cy="-1.6" r="1.5" fill="rgba(255,255,255,0.82)"/>';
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
    function isNpOpen() {
      try { var np = document.getElementById('nowplaying'); return !!(np && np.classList.contains('open')); } catch (e) { return false; }
    }
    function mountIfNeeded() {
      var art = document.getElementById('npArt');
      if (!art) return;
      if (!host.isConnected || host.parentNode !== art) art.appendChild(host);
    }
    // 每帧同步挂载状态（不依赖在插件沙箱中会静默失效的 MutationObserver）
    var hideTid = 0;
    function doHideStage() {
      var art = document.getElementById('npArt');
      if (host.classList.contains('is-visible')) host.classList.remove('is-visible');
      if (art && art.classList.contains('tt-mounted')) art.classList.remove('tt-mounted');
    }
    function syncStage() {
      // 只有歌词界面打开且封面格式为唱片机时才显示并接收点击；退出歌词界面立即隐藏，避免透明层挡住主界面
      var modeOn = isModeActive();
      var active = modeOn && isNpOpen();
      var art = document.getElementById('npArt');
      if (active && art) {
        if (hideTid) { clearTimeout(hideTid); hideTid = 0; }
        if (!host.isConnected || host.parentNode !== art) art.appendChild(host);
        if (!art.classList.contains('tt-mounted')) art.classList.add('tt-mounted');
        if (!host.classList.contains('is-visible')) host.classList.add('is-visible');
      } else if (modeOn && art) {
        // 唱片机仍是当前封面形式：歌词界面开关状态可能正处于布局过渡的瞬间，延迟 240ms 再隐藏，避免闪回默认封面
        if (!hideTid && (host.classList.contains('is-visible') || art.classList.contains('tt-mounted'))) {
          hideTid = setTimeout(function () { hideTid = 0; if (isModeActive() && isNpOpen()) return; doHideStage(); }, 240);
        }
      } else {
        if (hideTid) { clearTimeout(hideTid); hideTid = 0; }
        doHideStage();
      }
      return active;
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

    function armToRest(returning) {
      armWrapEl.classList.add('is-lifted');
      armWrapEl.classList.remove('is-tracking');
      setArmAngle(REST_DEG, returning !== false);
    }
    function armDrop(delayMs) {
      later(function () {
        if (disposed) return;
        if (!getPlaying()) return;
        st.tracking = true;
        st.phase = 'tracking';
        armWrapEl.classList.remove('is-lifted');
        armWrapEl.classList.add('is-tracking');
      }, delayMs);
    }

    // 换曲：抬针 → 摆回臂托 → 摆到起播纹槽 → 落针
    function choreographNewTrack(wantPlay) {
      clearTimers();
      st.phase = 'rest';
      st.tracking = false;
      armToRest(true);
      later(function () {
        if (disposed || !wantPlay) return;
        setArmAngle(grooveDeg(), false);
        armDrop(900);
      }, 820);
    }
    // 暂停：抬针并自动收臂回到右侧臂托（真实唱机的自动回臂）
    function onPauseState() {
      clearTimers();
      st.tracking = false;
      st.phase = 'rest';
      armToRest(true);
    }
    // 继续播放：从臂托摆回当前进度对应的纹槽位置，再落针起转
    function onResumeState() {
      clearTimers();
      st.tracking = false;
      st.phase = 'moving';
      armWrapEl.classList.add('is-lifted');
      armWrapEl.classList.remove('is-tracking');
      setArmAngle(grooveDeg(), false);
      armDrop(820);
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
      var activeNow = syncStage();
      if (!activeNow || document.hidden || !host.isConnected) {
        lastTs = 0;
        setTimeout(function () { if (!disposed) requestAnimationFrame(tick); }, 120);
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
      if (!isModeActive() || !isNpOpen() || !host.classList.contains('is-visible')) return;
      e.preventDefault();
      e.stopPropagation();
      try { if (api.player && api.player.toggle) api.player.toggle(); } catch (err) { /* ignore */ }
    }
    host.addEventListener('click', onClickMachine);

    mountIfNeeded();
    syncStage();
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
