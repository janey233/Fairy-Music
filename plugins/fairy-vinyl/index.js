/* 黑胶唱盘：右下角悬浮唱片，封面居中，播放时旋转 */
define({
  onEnable(api) {
    var box = api.mount(
      '<div class="fp-vinyl-disc">' +
        '<img class="fp-vinyl-cover" alt="" draggable="false">' +
        '<span class="fp-vinyl-hole"></span>' +
      '</div>',
      'fp-vinyl'
    );
    box.setAttribute('data-fp-owner', api.id);
    this._box = box;

    var disc = box.querySelector('.fp-vinyl-disc');
    var img = box.querySelector('.fp-vinyl-cover');
    var self = this;

    this._apply = function (info) {
      var song = info && info.song ? info.song : null;
      if (!song || !song.cover) {
        box.classList.add('is-empty');
        img.removeAttribute('src');
        return;
      }
      box.classList.remove('is-empty');
      if (img.getAttribute('src') !== song.cover) img.src = song.cover;
    };

    this._setPlaying = function (playing) {
      disc.classList.toggle('is-spinning', !!playing);
      box.classList.toggle('is-playing', !!playing);
    };

    this._offTrack = api.on('track', this._apply.bind ? this._apply : function (i) { self._apply(i); });
    this._offState = api.on('state', function (s) { self._setPlaying(s && s.playing); });

    var st = api.player.get();
    if (st) {
      this._apply(st.song ? { song: st.song } : null);
      this._setPlaying(st.playing);
    }
  },
  onDisable(api) {
    if (this._offTrack) this._offTrack();
    if (this._offState) this._offState();
    this._offTrack = this._offState = null;
    if (this._box && this._box.parentNode) this._box.parentNode.removeChild(this._box);
    this._box = null;
  },
});