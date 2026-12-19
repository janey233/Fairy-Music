/* 歌词呼吸：给 body 挂一个播放态 class，动画本身写在 style.css */
define({
  onEnable(api) {
    function sync(playing) {
      document.body.classList.toggle('fp-lyric-playing', !!playing);
    }
    this._offState = api.on('state', function (s) { sync(s && s.playing); });
    var st = api.player.get();
    sync(st && st.playing);
  },
  onDisable() {
    if (this._offState) this._offState();
    this._offState = null;
    document.body.classList.remove('fp-lyric-playing');
  },
});