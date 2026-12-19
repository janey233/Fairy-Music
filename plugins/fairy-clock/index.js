/* 侧栏时钟：在 #sidebar 的 .sidebar-foot 之前插入一块时间卡片 */
define({
  onEnable(api) {
    var side = document.getElementById('sidebar');
    if (!side) return;
    var box = document.createElement('div');
    box.className = 'fp-clock';
    box.setAttribute('data-fp-owner', api.id);
    box.innerHTML =
      '<div class="fp-clock-time">--:--</div>' +
      '<div class="fp-clock-date">—</div>';
    var foot = side.querySelector('.sidebar-foot');
    if (foot && foot.parentNode === side) side.insertBefore(box, foot);
    else side.appendChild(box);

    var timeEl = box.querySelector('.fp-clock-time');
    var dateEl = box.querySelector('.fp-clock-date');
    var WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
    var last = '';
    function tick() {
      var d = new Date();
      var hh = String(d.getHours()).padStart(2, '0');
      var mm = String(d.getMinutes()).padStart(2, '0');
      var txt = hh + ':' + mm;
      if (txt !== last) {
        last = txt;
        timeEl.textContent = txt;
        dateEl.textContent = (d.getMonth() + 1) + '月' + d.getDate() + '日 · ' + WEEK[d.getDay()];
      }
    }
    tick();
    this._timer = setInterval(tick, 1000);
    this._box = box;
  },
  onDisable() {
    if (this._timer) clearInterval(this._timer);
    this._timer = 0;
    if (this._box && this._box.parentNode) this._box.parentNode.removeChild(this._box);
    this._box = null;
  },
});