import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SPEED_MIN,
  SPEED_MAX,
  SLEEP_MINUTES_MIN,
  SLEEP_MINUTES_MAX,
  normalizePlaybackSpeed,
  normalizeSleepMinutes,
  sleepModeOf,
  createSpeedSleepModule,
} from '../../src/desktop/modules/speed-sleep.js';

function installFakeDom(t) {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const makeEl = () => ({
    className: '',
    hidden: false,
    innerHTML: '',
    isConnected: true,
    dataset: {},
    style: { setProperty() {} },
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    setAttribute() {},
    getAttribute() { return null; },
    addEventListener() {},
    appendChild() {},
    querySelector() { return makeEl(); },
    querySelectorAll() { return []; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 40 }; },
  });
  globalThis.document = {
    body: { appendChild() {} },
    activeElement: null,
    createElement: () => makeEl(),
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  globalThis.window = { addEventListener() {}, innerWidth: 1280, innerHeight: 800 };
  t.after(() => { globalThis.document = prevDoc; globalThis.window = prevWin; });
}

function makeHarness(t, initialSettings = {}) {
  installFakeDom(t);
  const toasts = [];
  const settings = { ...initialSettings };
  const mkDeck = () => ({ playbackRate: 1, defaultPlaybackRate: 1, paused: true, pause() { this.paused = true; }, addEventListener() {} });
  const decks = [mkDeck(), mkDeck()];
  const state = { settings, isPlaying: true, playbackRate: 1 };
  const ctx = {
    state,
    audioDecks: decks,
    toast: (msg) => toasts.push(msg),
    saveSettings: () => {},
    togglePlay: () => { state.isPlaying = !state.isPlaying; },
  };
  const mod = createSpeedSleepModule(ctx);
  t.after(() => { try { mod.dispose(); } catch { /* ignore */ } });
  return { mod, state, settings, decks, toasts };
}

test('倍速与定时范围常量：倍速 0.5..3x，定时 5..240 分钟', () => {
  assert.equal(SPEED_MIN, 0.5);
  assert.equal(SPEED_MAX, 3);
  assert.equal(SLEEP_MINUTES_MIN, 5);
  assert.equal(SLEEP_MINUTES_MAX, 240);
  assert.equal(normalizePlaybackSpeed(0.25), 0.5);
  assert.equal(normalizePlaybackSpeed(5), 3);
  assert.equal(normalizePlaybackSpeed(1.25), 1.25);
  assert.equal(normalizePlaybackSpeed(1.23), 1.23);
  assert.equal(normalizeSleepMinutes(3), 5);
  assert.equal(normalizeSleepMinutes(999), 240);
  assert.equal(normalizeSleepMinutes(18), 20);
});

test('sleepModeOf 兼容旧版仅 sleepUntil 配置并识别新三种模式', () => {
  const future = Date.now() + 10 * 60 * 1000;
  assert.equal(sleepModeOf({ sleepUntil: future }), 'time');
  assert.equal(sleepModeOf({ sleepUntil: Date.now() - 1000 }), '');
  assert.equal(sleepModeOf({ sleepMode: 'song' }), 'song');
  assert.equal(sleepModeOf({ sleepMode: 'playlist' }), 'playlist');
  assert.equal(sleepModeOf(null), '');
});

test('播完此歌：结束时暂停并清空定时，其他模式不误触发', (t) => {
  const h = makeHarness(t);
  h.mod.setSleepAfterSong();
  assert.equal(sleepModeOf(h.settings), 'song');
  assert.equal(h.mod.sleepBlocksSeamless(), true, '播完此歌期间禁止无缝预切');
  const consumed = h.mod.afterTrackEnded();
  assert.equal(consumed, true);
  assert.equal(sleepModeOf(h.settings), '', '触发后定时模式应清除');
  assert.equal(h.state.isPlaying, false);
  assert.equal(h.mod.afterTrackEnded(), false, '二次触发不重复消费');

  h.mod.setSleepMinutes(60);
  assert.equal(h.mod.afterTrackEnded(), false, '倒计时模式不被歌曲结束提前消费');
  assert.equal(h.mod.afterPlaylistEnded(), false, '倒计时模式不被歌单结束消费');
  h.mod.dispose();
});

test('播完歌单：歌曲结束不暂停，歌单结束才暂停并清除模式', (t) => {
  const h = makeHarness(t);
  h.mod.setSleepAfterPlaylist();
  assert.equal(h.mod.afterTrackEnded(), false, '普通切歌不暂停');
  assert.equal(sleepModeOf(h.settings), 'playlist');
  const consumed = h.mod.afterPlaylistEnded();
  assert.equal(consumed, true);
  assert.equal(sleepModeOf(h.settings), '');
  assert.equal(h.state.isPlaying, false);
  h.mod.dispose();
});

test('applyFromSettings 迁移旧 sleepUntil 并恢复倍速到音轨', (t) => {
  const h = makeHarness(t, { sleepUntil: Date.now() + 30 * 60000, playbackSpeed: 1.5 });
  h.settings.playbackRate = 1.5;
  h.mod.applyFromSettings();
  assert.equal(h.settings.sleepMode, 'time');
  assert.equal(h.decks[0].playbackRate, 1.5);
  h.mod.dispose();
});
