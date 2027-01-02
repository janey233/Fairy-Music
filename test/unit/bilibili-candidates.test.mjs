import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const bili = require('../../main/providers/bilibili.js');
const { orderAudioUrls, candidateUrlsFor } = bili.__test;

test('B 站音频候选：正式 CDN 排在 mcdn/szbdyd P2P 节点之前，去重并过滤非法地址', () => {
  const out = orderAudioUrls([
    'https://upos-sz-mirrorcos.bilivideo.com/main.m4s',
    'https://upos.mcdn.bilivideo.com/p2p1.m4s',
    'https://foo.szbdyd.com/p2p2.m4s',
    'ftp://bad.example.com/a.m4s',
    '',
    'https://upos-sz-mirrorcos.bilivideo.com/main.m4s',
    'https://upos-hz-mirrorakam.akamaized.net/cdn2.m4s',
  ]);
  assert.deepEqual(out, [
    'https://upos-sz-mirrorcos.bilivideo.com/main.m4s',
    'https://upos-hz-mirrorakam.akamaized.net/cdn2.m4s',
    'https://upos.mcdn.bilivideo.com/p2p1.m4s',
    'https://foo.szbdyd.com/p2p2.m4s',
  ]);
});

test('B 站音频候选：合并 baseUrl 与 backupUrl（字符串/数组）供直链兜底', () => {
  const obj = {
    baseUrl: 'https://a.mcdn.bilivideo.com/a.m4s',
    base_url: 'https://b.mcdn.bilivideo.com/b.m4s',
    backupUrl: ['https://cdn.example.com/c1.m4s', 'https://a.mcdn.bilivideo.com/a.m4s'],
    backup_url: 'https://cdn2.example.com/c2.m4s',
  };
  assert.deepEqual(candidateUrlsFor(obj), [
    'https://cdn.example.com/c1.m4s',
    'https://cdn2.example.com/c2.m4s',
    'https://a.mcdn.bilivideo.com/a.m4s',
    'https://b.mcdn.bilivideo.com/b.m4s',
  ]);
  assert.deepEqual(candidateUrlsFor(null), []);
});
