/* 纸面扁平 · 主题风格插件
 * 把 style.css 里的扁平主题注册到主题管理器；启用后若当前还是默认液态玻璃，直接切换过去。
 * 停用插件时 api.theme.register 的注销函数会自动回退到液态玻璃。 */
define({
  onEnable(api) {
    if (!api.theme || !window.FairyThemes) return;
    this._unreg = api.theme.register({
      id: 'flat',
      name: '纸面扁平',
      kind: 'flat',
      description: '纸感底色、1px 硬朗描边、几何色块与粗体排版，没有毛玻璃与光效。',
      swatch: ['#15161a', '#f2efe8', '#fa2d48'],
      vars: {},
    });
    // v5.38.1：只有用户没有保存其他主题（例如上次选的是 Poweramp 皮肤）时才自动切到扁平；
    // 已保存的主题会在对应插件注册时自动生效，这里不能抢先切走
    if (api.theme.getActive() === 'glass' && !(api.theme.hasPending && api.theme.hasPending())) api.theme.setActive('flat');
  },
  onDisable() {
    if (this._unreg) {
      try { this._unreg(); } catch (err) { /* ignore */ }
      this._unreg = null;
    }
  },
});