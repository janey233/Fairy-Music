import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { normalizeCustomIceInput, createTogetherIceUi } from '../../src/desktop/modules/together-ice-ui.js';

const require = createRequire(import.meta.url);
const { normalizeSettings, DEFAULTS } = require('../../main/store.js');

test('自建穿透输入校验：仅允许 stun/stuns/turn/turns，TURN 必须带凭据并限制 8 条', () => {
  const ok = normalizeCustomIceInput('stun:a.example.com:3478, turns:b.example.com:443?transport=tcp\nstun:a.example.com:3478', ' user ', ' pass ');
  assert.equal(ok.ok, true);
  assert.equal(ok.urls, 'stun:a.example.com:3478\nturns:b.example.com:443?transport=tcp');
  assert.equal(ok.username, 'user');
  assert.equal(ok.credential, 'pass');
  assert.equal(ok.hasTurn, true);
  assert.equal(normalizeCustomIceInput('http://a.example.com', '', '').ok, false);
  assert.equal(normalizeCustomIceInput('turn:b.example.com:3478', '', 'p').ok, false, 'TURN 缺用户名必须拒绝');
  assert.equal(normalizeCustomIceInput('turn:b.example.com:3478', 'u', '').ok, false, 'TURN 缺密码必须拒绝');
  const stunOnly = normalizeCustomIceInput('stuns:a.example.com:5349', '', '');
  assert.equal(stunOnly.ok, true);
  assert.equal(stunOnly.hasTurn, false);
  const nine = Array.from({ length: 9 }, (_, i) => `stun:s${i}.example.com:3478`).join('\n');
  assert.equal(normalizeCustomIceInput(nine, '', '').ok, false);
  const empty = normalizeCustomIceInput('  ', 'user', 'pass');
  assert.deepEqual(empty, { ok: true, urls: '', username: '', credential: '', hasTurn: false, empty: true });
});

test('自建穿透设置保存与状态展示：校验失败不写入，成功写入三项设置', async () => {
  const oldDoc = globalThis.document;
  globalThis.document = { getElementById: () => null };
  try {
    const tips = [];
    const saved = [];
    const ui = createTogetherIceUi({
      getValues: () => ({ urls: saved.at(-1)?.tgCustomIceUrl || '', username: saved.at(-1)?.tgCustomIceUser || '', credential: saved.at(-1)?.tgCustomIceCred || '' }),
      setValues: (v) => { saved.push(v); return Promise.resolve(); },
      toast: (m) => tips.push(m),
    });
    ui.render();
    const bad = await ui.save({ urls: 'turn:x.example.com:3478', username: '', credential: '' });
    assert.equal(bad, false);
    assert.equal(saved.length, 0);
    assert.ok(tips.some((t) => t.includes('用户名和密码')));
    const good = await ui.save({ urls: 'stun:x.example.com:3478', username: '', credential: '' });
    assert.equal(good, true);
    assert.deepEqual(saved[0], { tgCustomIceUrl: 'stun:x.example.com:3478', tgCustomIceUser: '', tgCustomIceCred: '' });
  } finally {
    if (oldDoc === undefined) delete globalThis.document;
    else globalThis.document = oldDoc;
  }
});

test('设置存储归一化：自建穿透地址去重、过滤非法协议并截断凭据', () => {
  const def = normalizeSettings({}, DEFAULTS.settings);
  assert.equal(def.tgCustomIceUrl, '');
  assert.equal(def.tgCustomIceUser, '');
  assert.equal(def.tgCustomIceCred, '');
  const out = normalizeSettings({
    tgCustomIceUrl: ' stun:a.example.com:3478 ; http://bad ; turn:b.example.com:443?transport=tcp\nstun:a.example.com:3478 ',
    tgCustomIceUser: ` ${'u'.repeat(260)} `,
    tgCustomIceCred: ` ${'p'.repeat(260)} `,
  }, DEFAULTS.settings);
  assert.equal(out.tgCustomIceUrl, 'stun:a.example.com:3478\nturn:b.example.com:443?transport=tcp');
  assert.equal(out.tgCustomIceUser.length, 200);
  assert.equal(out.tgCustomIceCred.length, 200);
});
