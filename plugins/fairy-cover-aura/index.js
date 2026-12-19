/* 封面氛围光：取封面平均色写入 --fp-aura，CSS 用它在两侧铺弥散光 */
define({
  onEnable(api) {
    var root = document.documentElement;
    root.classList.add('fp-aura-on');
    var seq = 0;

    function apply(info) {
      var song = info && info.song ? info.song : null;
      var cover = song && song.cover ? String(song.cover) : '';
      var mySeq = ++seq;
      if (!cover) {
        root.style.removeProperty('--fp-aura');
        return;
      }
      var img = new Image();
      img.decoding = 'async';
      img.onload = function () {
        if (mySeq !== seq) return;
        try {
          var c = document.createElement('canvas');
          c.width = 10;
          c.height = 10;
          var ctx = c.getContext('2d', { willReadFrequently: true });
          ctx.drawImage(img, 0, 0, 10, 10);
          var d = ctx.getImageData(0, 0, 10, 10).data;
          var r = 0, g = 0, b = 0, n = 0;
          for (var i = 0; i < d.length; i += 4) {
            if (d[i + 3] < 40) continue;
            r += d[i]; g += d[i + 1]; b += d[i + 2]; n++;
          }
          if (!n) return;
          r = r / n; g = g / n; b = b / n;
          // 往浅色提一点并保留色相，深色封面也不会变成一团黑
          var mx = Math.max(r, g, b, 1);
          var k = 200 / mx;
          r = Math.round(Math.min(255, r * k * 0.72 + 74));
          g = Math.round(Math.min(255, g * k * 0.72 + 74));
          b = Math.round(Math.min(255, b * k * 0.72 + 74));
          root.style.setProperty('--fp-aura', r + ', ' + g + ', ' + b);
        } catch (err) { /* 跨域封面读不了像素时保持上一次颜色 */ }
      };
      img.onerror = function () { /* 保持上一次颜色 */ };
      img.src = cover;
    }

    this._offTrack = api.on('track', apply);
    var st = api.player.get();
    if (st && st.song) apply({ song: st.song });
  },
  onDisable() {
    if (this._offTrack) this._offTrack();
    this._offTrack = null;
    var root = document.documentElement;
    root.classList.remove('fp-aura-on');
    root.style.removeProperty('--fp-aura');
  },
});