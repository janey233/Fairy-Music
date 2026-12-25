import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { LoudnessCache } = require('../../main/loudness-cache.js');

function tempFile(name = 'loudness-cache.json') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sona-loudness-'));
  return { dir, file: path.join(dir, name) };
}

test('loudness-cache：按 uid|tier 读写，LRU 命中刷新顺序，超限淘汰最旧', () => {
  const { dir, file } = tempFile();
  try {
    const cache = new LoudnessCache(file, { limit: 16, writeDelay: 0 });
    cache.set('u1', 'lossless', { lufs: -20, gainDb: 6 });
    cache.set('u2', 'hires', { lufs: -18, gainDb: 4 });
    const hit = cache.get('u1', 'lossless');
    assert.equal(hit.lufs, -20);
    assert.equal(hit.gainDb, 6);
    assert.equal(cache.get('u1', 'standard'), null, '音质档位不同不串用');
    // 访问 u1 后 u1 变为最新，再插入 15 条应淘汰 u2
    cache.set('u3', 'std', { lufs: -15, gainDb: 1 });
    for (let i = 0; i < 14; i++) cache.set(`x${i}`, 'std', { lufs: -18, gainDb: 4 });
    assert.equal(cache.size, 16);
    assert.ok(cache.get('u1', 'lossless'), '最近访问的 u1 应保留');
    assert.equal(cache.get('u2', 'hires'), null, '最久未用的 u2 应被淘汰');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 });
  }
});

test('loudness-cache：原子写入后可恢复，.tmp 不残留', () => {
  const { dir, file } = tempFile();
  try {
    const cache = new LoudnessCache(file, { writeDelay: 0 });
    cache.set('netease:100', 'lossless', { lufs: -11.5, gainDb: -2.5, at: 123 });
    cache.set('qq:200', 'standard', { gainDb: 3.25 });
    assert.equal(cache.flush(), true);
    assert.ok(fs.existsSync(file));
    assert.equal(fs.readdirSync(dir).filter((n) => n.endsWith('.tmp')).length, 0);

    const reloaded = new LoudnessCache(file, { writeDelay: 0 });
    assert.equal(reloaded.get('netease:100', 'lossless').lufs, -11.5);
    assert.equal(reloaded.get('netease:100', 'lossless').gainDb, -2.5);
    assert.equal(reloaded.get('qq:200', 'standard').gainDb, 3.25);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 });
  }
});

test('loudness-cache：损坏文件 / 非法条目被忽略，不抛错', () => {
  const { dir, file } = tempFile();
  try {
    fs.writeFileSync(file, '{ not valid json', 'utf8');
    const c1 = new LoudnessCache(file, { writeDelay: 0 });
    assert.equal(c1.size, 0);
    assert.equal(c1.set('u', 't', { lufs: null, gainDb: NaN }), false);
    assert.equal(c1.set('', 't', { lufs: -18 }), false);
    assert.equal(c1.set('u', 't', null), false);

    fs.writeFileSync(file, JSON.stringify({ entries: [['bad'], ['k', { lufs: null, gainDb: null }], ['ok|std', { gainDb: 2 }]] }), 'utf8');
    const c2 = new LoudnessCache(file, { writeDelay: 0 });
    assert.equal(c2.size, 1);
    assert.equal(c2.get('ok', 'std').gainDb, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 });
  }
});

test('loudness-cache：batchSet / delete / 空文件路径安全', () => {
  const { dir, file } = tempFile();
  try {
    const cache = new LoudnessCache(file, { writeDelay: 0 });
    const n = cache.batchSet([
      ['a', 'hi', { lufs: -16, gainDb: 2 }],
      ['b', 'hi', { lufs: -18, gainDb: 4 }],
      ['bad', 'hi', { lufs: null, gainDb: null }],
    ]);
    assert.equal(n, 2);
    assert.equal(cache.delete('a', 'hi'), true);
    assert.equal(cache.delete('a', 'hi'), false);
    assert.equal(cache.get('a', 'hi'), null);
    assert.equal(cache.flush(), true);

    const memoryOnly = new LoudnessCache('', { writeDelay: 0 });
    memoryOnly.set('m', 't', { gainDb: 1 });
    assert.equal(memoryOnly.get('m', 't').gainDb, 1);
    assert.equal(memoryOnly.flush(), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 });
  }
});