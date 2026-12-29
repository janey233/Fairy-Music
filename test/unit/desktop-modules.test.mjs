import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSongInfoShareModule } from '../../src/desktop/modules/song-info-share.js';
import { createListenStatsModule } from '../../src/desktop/modules/listen-stats.js';
import { createFxDeckPanelModule } from '../../src/desktop/modules/fx-deck-panel.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('桌面巨石拆分：三个独立 ESM 子系统模块文件与主入口接线契约完整', () => {
  const appSrc = fs.readFileSync(path.join(ROOT, 'src/desktop/app.js'), 'utf8');
  const appLines = appSrc.split('\n').length;
  assert.ok(appLines < 24000, `app.js 应已从 24985 行收敛到 24000 行以内（实际 ${appLines}）`);
  assert.ok(appSrc.includes("from './modules/song-info-share.js'"));
  assert.ok(appSrc.includes("from './modules/listen-stats.js'"));
  assert.ok(appSrc.includes("from './modules/fx-deck-panel.js'"));
  // 保留主入口必要函数声明（crossfade 契约不受本次外移影响）
  assert.ok(appSrc.includes('function driveCrossfade'));
  assert.ok(appSrc.includes('function finalizeCrossfade'));
  assert.ok(appSrc.includes('function cancelCrossfade'));

  for (const rel of ['song-info-share.js', 'listen-stats.js', 'fx-deck-panel.js']) {
    const modSrc = fs.readFileSync(path.join(ROOT, 'src/desktop/modules', rel), 'utf8');
    assert.ok(modSrc.split('\n').length > 100, `${rel} 应具有实质子系统规模`);
    assert.ok(modSrc.includes('(deps)'), `${rel} 应以 deps 注入外部依赖`);
    assert.ok(!/window\.sona/.test(modSrc), `${rel} 不得绕过 platform 适配层直接访问 window.sona`);
  }
});

test('song-info-share 模块：工厂契约与各平台分享链接/文案生成', () => {
  const mod = createSongInfoShareModule({});
  for (const fn of ['closeShare', 'closeSongInfo', 'copyShareText', 'copySongInfo', 'fillShare', 'fillSongInfo', 'openShare', 'openSongInfo', 'shareLinkFor', 'shareTextFor']) {
    assert.equal(typeof mod[fn], 'function', `缺少导出函数 ${fn}`);
  }
  assert.equal(mod.shareLinkFor({ url: 'https://cdn.example.com/a.mp3' }), 'https://cdn.example.com/a.mp3');
  assert.equal(mod.shareLinkFor({ platform: 'netease', id: '12345' }), 'https://music.163.com/#/song?id=12345');
  assert.equal(mod.shareLinkFor({ platform: 'qq', id: 'x', extra: { songmid: 'abc12' } }), 'https://y.qq.com/n/ryqq/songDetail/abc12');
  assert.equal(mod.shareLinkFor({ platform: 'kugou', hash: 'DEADBEEF' }), 'https://www.kugou.com/song/#hash=DEADBEEF');
  assert.equal(mod.shareLinkFor({ matchMeta: { platform: 'netease', id: '77' } }), 'https://music.163.com/#/song?id=77');
  assert.equal(mod.shareLinkFor({ platform: 'unknown', id: '1' }), '');
  assert.equal(
    mod.shareTextFor({ title: '晴天', artist: '周杰伦', platform: 'netease', id: '42' }),
    '我在听《晴天》—— 周杰伦\nhttps://music.163.com/#/song?id=42\n来自 Fairy Music'
  );
  assert.ok(mod.shareTextFor(null).includes('未知歌曲'));
});

test('listen-stats 模块：deps 延迟 getter 读取主入口缓存状态并完成播放派发', () => {
  let cache = [{ uid: 'netease:1', platform: 'netease', id: '1', title: '旧缓存', artist: '歌手' }];
  const played = [];
  let remembered = null;
  const deps = {
    get statsTopSongsCache() { return cache; },
    set statsTopSongsCache(v) { cache = v; },
    state: {
      local: { byUid: new Map() },
      songIndex: new Map([['netease:1', { uid: 'netease:1', platform: 'netease', id: '1', title: '歌名', artist: '歌手', duration: 200 }]]),
      favorites: [],
      history: [],
    },
    rememberSongs(list) { remembered = list; },
    playSongAt(list, idx, src) { played.push({ list, idx, src }); },
    toast() {},
  };
  const mod = createListenStatsModule(deps);
  for (const fn of ['openStatsView', 'removeLibrary', 'renderStats', 'statsFmtDateTime', 'statsPlayFromCache', 'statsResetAll']) {
    assert.equal(typeof mod[fn], 'function');
  }
  assert.equal(mod.statsFmtDateTime(0), '');
  assert.equal(mod.statsFmtDateTime(new Date(2026, 0, 5, 8, 4).getTime()), '1月5日 08:04');

  // 越界索引安全忽略
  mod.statsPlayFromCache(99);
  assert.equal(played.length, 0);

  // 更新主入口 let 缓存引用后，模块通过 deps getter 读到新数组而非初始快照
  cache = [{ uid: 'netease:1', platform: 'netease', title: '更新后标题', artist: '歌手' }, { uid: 'netease:2', platform: 'netease', title: '第二首' }];
  mod.statsPlayFromCache(0);
  assert.equal(played.length, 1);
  assert.equal(played[0].idx, 0);
  assert.equal(played[0].list[0].title, '更新后标题');
  assert.equal(played[0].src.src.type, 'stats');
  assert.equal(Array.isArray(remembered), true);
});

test('fx-deck-panel 模块：FX_KNOBS 常量与纯模板渲染', () => {
  const mod = createFxDeckPanelModule({});
  assert.ok(Array.isArray(mod.FX_KNOBS) && mod.FX_KNOBS.length > 0);
  assert.ok(mod.FX_KNOBS.every((k) => typeof k.key === 'string' && typeof k.label === 'string'));
  const html = mod.fxDeckMarkup();
  assert.ok(html.includes('fx-deck-top'));
  assert.ok(html.includes('data-fx-knobs="tone"'));
  assert.ok(html.includes('data-fx-knobs="space"'));
  assert.ok(html.includes('data-fx-reset'));
});
