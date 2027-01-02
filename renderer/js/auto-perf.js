/* v6.10.20：自动性能档位。高配设备保持默认（全部玻璃/模糊特效）；仅低配设备降模糊半径（skins.css 的 data-perf="low"）。 */
(function () {
  'use strict';
  try {
    var cores = Number(navigator.hardwareConcurrency) || 8;
    var mem = Number(navigator.deviceMemory) || 8;
    if (cores <= 4 || mem <= 4) document.documentElement.setAttribute('data-perf', 'low');
  } catch (e) { /* ignore */ }
})();
