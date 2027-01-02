import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { localDayKey, planUpdateReminder, selectDailyCandidate, hashDayKey } from '../../shared/daily-once.js';
import { createDailyUpdateReminder } from '../../src/desktop/modules/daily-update-reminder.js';
import { createHomeArtistUi } from '../../src/desktop/modules/home-artist.js';

const require = createRequire(import.meta.url);
const { normalizeSettings, DEFAULTS } = require('../../main/store.js');

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

test('每日工具：localDayKey 使用本地自然日，非法日期返回空串', () => {
  assert.equal(localDayKey(new Date(2027, 0, 3, 23, 59, 59)), '2027-01-03');
  assert.equal(localDayKey(new Date(2027, 11, 31, 0, 0, 1)), '2027-12-31');
  assert.equal(localDayKey(new Date('invalid')), '');
});

test('每日设置持久化：normalizeSettings 规范化每日日期与心动歌手记录', () => {
  const def = normalizeSettings({}, DEFAULTS.settings);
  assert.equal(def.homeArtistDaily, null);
  assert.equal(def.updateReminderCheckedDate, '');
  assert.equal(def.updateReminderShownDate, '');
  const ok = normalizeSettings({
    updateReminderCheckedDate: '2027-01-03',
    updateReminderShownDate: '2027-01-03',
    homeArtistDaily: { date: '2027-01-03', key: ' artist a ', name: ' Artist A ', platform: 'netease', extra: 'x' },
  }, DEFAULTS.settings);
  assert.equal(ok.updateReminderCheckedDate, '2027-01-03');
  assert.equal(ok.updateReminderShownDate, '2027-01-03');
  assert.deepEqual(ok.homeArtistDaily, { date: '2027-01-03', key: 'artist a', name: 'Artist A', platform: 'netease' });
  assert.equal(normalizeSettings({ updateReminderCheckedDate: '昨天', updateReminderShownDate: 123, homeArtistDaily: { date: 'bad', key: 'a', name: 'A' } }, DEFAULTS.settings).homeArtistDaily, null);
  assert.equal(normalizeSettings({ updateReminderCheckedDate: '昨天' }, DEFAULTS.settings).updateReminderCheckedDate, '');
});

test('每日更新提醒判定：每天最多提醒一次，跨天恢复，失败不落盘', () => {
  const day1 = new Date(2027, 0, 3, 9, 0);
  const day2 = new Date(2027, 0, 4, 9, 0);
  const available = { version: '6.10.28', state: { status: 'available', hasUpdate: true, latest: { version: '6.10.29' } } };
  const latest = { version: '6.10.28', state: { status: 'latest', hasUpdate: false, latest: { version: '6.10.28' } } };
  const failed = { version: '6.10.28', state: { status: 'error', hasUpdate: false, error: 'timeout' } };
  assert.deepEqual(planUpdateReminder(available, {}, day1), { action: 'show', today: '2027-01-03', version: '6.10.29', hasUpdate: true });
  assert.equal(planUpdateReminder(available, { updateReminderShownDate: '2027-01-03' }, day1).action, 'markChecked');
  assert.equal(planUpdateReminder(available, { updateReminderCheckedDate: '2027-01-03', updateReminderShownDate: '2027-01-03' }, day1).action, 'skip');
  assert.equal(planUpdateReminder(available, { updateReminderCheckedDate: '2027-01-03', updateReminderShownDate: '2027-01-03' }, day2).action, 'show');
  assert.equal(planUpdateReminder(latest, {}, day1).action, 'markChecked');
  assert.equal(planUpdateReminder(failed, {}, day1).action, 'none');
  assert.equal(planUpdateReminder({ state: { status: 'nofeed' } }, {}, day1).action, 'markChecked');
  assert.equal(planUpdateReminder(null, {}, day1).action, 'none');
});

test('每日更新提醒：检查成功当天只提醒一次，点击去更新直达设置，次日再提醒一次', async () => {
  const settings = { onbV2Done: true };
  const calls = { check: 0, persist: [], toast: [], info: [], open: 0 };
  const api = {
    update: {
      check: async () => {
        calls.check += 1;
        return { ok: true, update: { version: '6.10.28', state: { status: 'available', hasUpdate: true, latest: { version: '6.10.29', notes: '更新' } } } };
      },
    },
  };
  const rem = createDailyUpdateReminder({
    api,
    getSettings: () => settings,
    persist: (patch) => { calls.persist.push(patch); return Promise.resolve({ ok: true }); },
    toast: (text, type, action, duration) => calls.toast.push({ text, type, action, duration }),
    onInfo: (info) => calls.info.push(info),
    openSettings: () => { calls.open += 1; },
  });
  const day1 = new Date(2027, 0, 3, 8, 0);
  const r1 = await rem.check(day1);
  assert.equal(r1.action, 'show');
  assert.equal(r1.version, '6.10.29');
  assert.equal(calls.check, 1);
  assert.equal(calls.info.length, 1);
  assert.equal(calls.toast.length, 1);
  assert.match(calls.toast[0].text, /6\.10\.29/);
  assert.equal(calls.toast[0].action.text, '去更新');
  assert.equal(typeof calls.toast[0].action.fn, 'function');
  assert.equal(settings.updateReminderCheckedDate, '2027-01-03');
  assert.equal(settings.updateReminderShownDate, '2027-01-03');
  assert.deepEqual(calls.persist[0], { updateReminderCheckedDate: '2027-01-03', updateReminderShownDate: '2027-01-03' });
  calls.toast[0].action.fn();
  assert.equal(calls.open, 1);

  const r2 = await rem.check(new Date(2027, 0, 3, 22, 0));
  assert.equal(r2.action, 'skip');
  assert.equal(calls.check, 1);
  assert.equal(calls.toast.length, 1);

  const r3 = await rem.check(new Date(2027, 0, 4, 8, 0));
  assert.equal(r3.action, 'show');
  assert.equal(calls.check, 2);
  assert.equal(calls.toast.length, 2);
  assert.equal(settings.updateReminderCheckedDate, '2027-01-04');
  assert.equal(settings.updateReminderShownDate, '2027-01-04');
});

test('每日更新提醒：最新版本只记检查日期不弹窗；检查失败不落盘可重试；未完成引导不检查', async () => {
  const settings = { onbV2Done: true };
  const calls = { check: 0, persist: [], toast: [] };
  let mode = 'latest';
  const api = {
    update: {
      check: async () => {
        calls.check += 1;
        if (mode === 'latest') return { ok: true, update: { state: { status: 'latest', hasUpdate: false, latest: { version: '6.10.28' } } } };
        return { ok: true, update: { state: { status: 'error', hasUpdate: false, error: 'timeout' } } };
      },
    },
  };
  const rem = createDailyUpdateReminder({
    api,
    getSettings: () => settings,
    persist: (patch) => { calls.persist.push(patch); return Promise.resolve({ ok: true }); },
    toast: (...args) => calls.toast.push(args),
  });
  const day = new Date(2027, 0, 5, 9, 0);
  const r1 = await rem.check(day);
  assert.equal(r1.action, 'markChecked');
  assert.equal(settings.updateReminderCheckedDate, '2027-01-05');
  assert.equal(settings.updateReminderShownDate, undefined);
  assert.equal(calls.toast.length, 0);

  // 换一个未记录的设置对象验证错误重试
  const settings2 = { onbV2Done: true };
  const rem2 = createDailyUpdateReminder({ api, getSettings: () => settings2, persist: (patch) => { calls.persist.push(patch); return Promise.resolve({ ok: true }); }, toast: (...args) => calls.toast.push(args) });
  mode = 'error';
  const before = calls.check;
  await rem2.check(day);
  await rem2.check(day);
  assert.equal(calls.check, before + 2);
  assert.equal(settings2.updateReminderCheckedDate, undefined);
  assert.equal(calls.toast.length, 0);

  // 未完成新手引导时直接返回 deferred，不请求网络
  const rem3 = createDailyUpdateReminder({ api, getSettings: () => ({ onbV2Done: false }), persist: () => Promise.resolve({ ok: true }), toast: () => {} });
  const pre = calls.check;
  const r3 = await rem3.check(day);
  assert.equal(r3.action, 'deferred');
  assert.equal(calls.check, pre);
});

test('心动歌手每日候选：喜欢优先，同日固定，跨日避开昨天，轮换池取高权重前五', () => {
  const list = [
    { key: 'b', name: 'B', score: 10, liked: false },
    { key: 'a', name: 'A', score: 5, liked: false },
  ];
  const day = '2027-01-03';
  const first = selectDailyCandidate(list, day);
  const again = selectDailyCandidate(list, day);
  assert.equal(first.key, again.key);
  assert.ok(hashDayKey(day) >= 0);
  const nextDay = selectDailyCandidate(list, '2027-01-04', { avoidKey: first.key });
  assert.notEqual(nextDay.key, first.key);

  const withLiked = [
    { key: 'b', name: 'B', score: 10, liked: false },
    { key: 'c', name: 'C', score: 1, liked: true },
    { key: 'd', name: 'D', score: 1, liked: true },
  ];
  for (const d of ['2027-01-03', '2027-01-04', '2027-01-05', '2027-01-06']) {
    const picked = selectDailyCandidate(withLiked, d);
    assert.ok(picked.liked === true);
  }
  const many = Array.from({ length: 9 }, (_, i) => ({ key: `k${i}`, name: `K${i}`, score: 9 - i, liked: false }));
  for (const d of ['2027-01-03', '2027-01-04', '2027-02-01']) {
    const picked = selectDailyCandidate(many, d, { poolSize: 5 });
    assert.ok(['k0', 'k1', 'k2', 'k3', 'k4'].includes(picked.key));
  }
  assert.equal(selectDailyCandidate([], day), null);
});

test('心动歌手模块：同日固定推荐不随歌单变化，跨天自动换新，手动不喜欢即时换一位', async () => {
  const prevDoc = globalThis.document;
  const slot = { className: '', innerHTML: '', querySelector: () => null };
  const favs = [
    { uid: 'n1:1', platform: 'netease', id: '1', title: 'A1', artist: 'Artist A', cover: '' },
    { uid: 'n1:2', platform: 'netease', id: '2', title: 'B1', artist: 'Artist B', cover: '' },
    { uid: 'n1:3', platform: 'netease', id: '3', title: 'B2', artist: 'Artist B', cover: '' },
  ];
  globalThis.document = {
    getElementById: (id) => (id === 'homeArtistSlot' ? slot : null),
    querySelector: () => null,
  };
  try {
    const clock = new Date(2027, 0, 3, 10, 0);
    const state = { settings: { homeArtistPrefs: { liked: [], disliked: [] } }, favorites: favs, library: [], local: { songs: [] }, recent: [], history: [], homeFeed: {} };
    const persisted = [];
    const ui = createHomeArtistUi({
      state,
      api: { searchExt: async () => ({ ok: true, list: [] }) },
      U: { coverSrc: () => '', platformName: (p) => p, esc: (s) => String(s), imgProxy: (u) => u },
      icon: () => '',
      persistSettings: (patch) => { persisted.push(patch); return Promise.resolve({ ok: true }); },
      toast: () => {},
      openArtist: () => {},
      resetPlaylistView: () => {},
      routeTo: () => {},
      renderPlaylistView: () => {},
      fetchArtistSongs: async () => {},
      extCardHTML: () => '',
      hydrateIcons: () => {},
      isPlatformLogged: () => true,
      now: () => new Date(clock.getTime()),
    });
    ui.afterHomeRender();
    await flush();
    const first = state.settings.homeArtistDaily;
    assert.ok(first && first.date === '2027-01-03' && first.key && first.name);
    assert.equal(state.homeArtist.name, first.name);
    const firstKey = first.key;
    assert.ok(persisted.some((p) => p.homeArtistDaily && p.homeArtistDaily.key === firstKey));

    // 同一天歌单变化：仍然固定同一位
    state.favorites = [
      ...favs,
      { uid: 'n1:4', platform: 'netease', id: '4', title: 'A2', artist: 'Artist A', cover: '' },
      { uid: 'n1:5', platform: 'netease', id: '5', title: 'A3', artist: 'Artist A', cover: '' },
      { uid: 'n1:6', platform: 'netease', id: '6', title: 'A4', artist: 'Artist A', cover: '' },
    ];
    ui.afterHomeRender();
    await flush();
    assert.equal(state.settings.homeArtistDaily.key, firstKey);
    assert.equal(state.homeArtist.name, first.name);

    // 跨天：自动换新（候选多于一位时避开昨天）
    clock.setDate(4);
    ui.afterHomeRender();
    await flush();
    const next = state.settings.homeArtistDaily;
    assert.equal(next.date, '2027-01-04');
    assert.notEqual(next.key, firstKey);
    assert.equal(state.homeArtist.name, next.name);

    // 手动不喜欢：当日推荐立即换成另一位并持久化
    const beforeDislike = next.key;
    ui.handleHomeAction('home-artist-dislike');
    await flush();
    assert.ok(state.settings.homeArtistPrefs.disliked.includes(next.name));
    const afterDislike = state.settings.homeArtistDaily;
    assert.ok(afterDislike && afterDislike.date === '2027-01-04');
    assert.notEqual(afterDislike.key, beforeDislike);
    assert.equal(state.homeArtist.name, afterDislike.name);
  } finally {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
  }
});
