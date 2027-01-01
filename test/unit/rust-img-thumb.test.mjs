'use strict';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { NativeImgCore, getSharedImgCore, resetSharedImgCoreForTest } = require('../../main/img-native');
const { StreamServer, setNativeImageLoaderForTest } = require('../../main/stream-server');

// 纯 Node 生成合法 RGB PNG（不依赖 canvas/nativeImage）
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td), 0);
  return Buffer.concat([len, td, crc]);
}
function makePng(w, h) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 2; // 8-bit RGB
  const row = Buffer.alloc(1 + w * 3);
  for (let x = 0; x < w; x++) { row[1 + x * 3] = x % 256; row[2 + x * 3] = 120; row[3 + x * 3] = 200; }
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}
function jpegDims(buf) {
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) { i++; continue; }
    const marker = buf[i + 1];
    if (marker === 0xd8 || marker === 0x01) { i += 2; continue; }
    const len = buf.readUInt16BE(i + 2);
    if ((marker >= 0xc0 && marker <= 0xcf) && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
    }
    i += 2 + len;
  }
  return null;
}

test('Rust 缩略图引擎：真实生成精确尺寸 JPEG，且遵守 1.15 倍不放大跳过规则', async (t) => {
  const core = new NativeImgCore({ enabled: true });
  t.after(() => core.dispose());
  assert.equal(core.isAvailable(), true, 'FairyImgCore.exe 应已就位');
  const bigPng = makePng(600, 600);
  const jpg = await core.resizeJpeg(bigPng, 112);
  assert.ok(jpg && jpg[0] === 0xff && jpg[1] === 0xd8, '返回有效 JPEG');
  assert.deepEqual(jpegDims(jpg), { w: 112, h: 112 });
  // 96px 原图请求 112px 桶：96 <= 112*1.15 → 返回 null 让上层回退原图，与 nativeImage 分支一致
  const smallJpg = await core.resizeJpeg(makePng(96, 96), 112);
  assert.equal(smallJpg, null);
  // 无效字节安全返回 null
  assert.equal(await core.resizeJpeg(Buffer.alloc(200, 1), 112), null);
  core.dispose();
  assert.equal(core.child, null);
});

test('Rust 图像边车：封面取色返回主色/辅色/点缀色，坏数据安全回退', async (t) => {
  const core = new NativeImgCore({ enabled: false });
  t.after(() => core.dispose());
  assert.equal(core.isPaletteAvailable(), true, 'FairyImgCore.exe 应已就位');
  const pal = await core.palette(makePng(600, 600));
  assert.ok(pal && pal.c1 && pal.c2 && pal.c3, '返回完整三色');
  for (const key of ['c1', 'c2', 'c3']) {
    const c = pal[key];
    assert.ok(Number.isFinite(c.h) && c.h >= 0 && c.h <= 360, `${key}.h 合法`);
    assert.ok(Number.isFinite(c.s) && c.s >= 0 && c.s <= 100, `${key}.s 合法`);
    assert.ok(Number.isFinite(c.l) && c.l >= 0 && c.l <= 100, `${key}.l 合法`);
  }
  assert.ok(pal.c1.s >= 46 && pal.c1.s <= 90 && pal.c1.l >= 44 && pal.c1.l <= 58, '主色饱和度/明度落在设计范围');
  assert.equal(await core.palette(Buffer.alloc(200, 1)), null, '坏图返回 null 供上层回退');
  assert.equal(core.stats.paletteOk, 1);
  assert.equal(core.stats.paletteFailed, 1);
});

test('缩略图内存/磁盘缓存命中零原图下载，Rust 输出与磁盘字节完全一致', async (t) => {
  resetSharedImgCoreForTest();
  process.env.SONA_ENABLE_RUST_THUMB = '1';
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'fairy-thumb-test-'));
  t.after(async () => { delete process.env.SONA_ENABLE_RUST_THUMB; resetSharedImgCoreForTest(); await fsp.rm(tmp, { recursive: true, force: true }); });
  const bigPng = makePng(600, 600);
  let fetchCalls = 0;
  const s1 = new StreamServer();
  s1.setThumbDiskDir(tmp);
  s1.fetchImage = async () => { fetchCalls++; return { buf: bigPng, type: 'image/png' }; };
  t.after(() => s1.dispose && s1.dispose());

  const first = await s1.fetchScaledImage('coverA', 'https://example.com/a.jpg', '', 112);
  assert.equal(fetchCalls, 1);
  assert.equal(first.type, 'image/jpeg');
  assert.deepEqual(jpegDims(first.buf), { w: 112, h: 112 });

  // 内存 thumbCache 命中：即使 imageCache 为空也绝不调 fetchImage（消除原图驻留）
  const sMem = new StreamServer();
  sMem.thumbCache.set('coverA|s112', first);
  sMem.fetchImage = async () => { throw new Error('不应下载原图'); };
  const memHit = await sMem.fetchScaledImage('coverA', 'https://example.com/a.jpg', '', 112);
  assert.equal(memHit.buf, first.buf);
  await s1.thumbCache.get(`${'coverA'}|s112`); // 保持引用
  // 等磁盘原子写入完成
  let jpgFiles = [];
  for (let i = 0; i < 50; i++) {
    jpgFiles = (await fsp.readdir(tmp)).filter((n) => n.endsWith('.jpg'));
    if (jpgFiles.length >= 1) break;
    await new Promise((r) => setTimeout(r, 40));
  }
  assert.ok(jpgFiles.length >= 1, '磁盘缩略图已落盘');

  // 新实例 + 同一磁盘目录：不下载原图直接命中相同字节
  const s2 = new StreamServer();
  s2.setThumbDiskDir(tmp);
  let s2Fetch = 0;
  s2.fetchImage = async () => { s2Fetch++; throw new Error('磁盘命中不应联网拉原图'); };
  const second = await s2.fetchScaledImage('coverA', 'https://example.com/a.jpg', '', 112);
  assert.equal(s2Fetch, 0);
  assert.equal(Buffer.compare(second.buf, first.buf), 0);
});

test('回退链：关闭 Rust 或 exe 异常时回退 nativeImage 再回退原图，行为与原版一致', async (t) => {
  resetSharedImgCoreForTest();
  process.env.SONA_DISABLE_RUST_THUMB = '1';
  const fakeNI = {
    createFromBuffer() {
      return {
        isEmpty: () => false,
        getSize: () => ({ width: 600, height: 600 }),
        resize: () => ({ toJPEG: (q) => Buffer.alloc(120, q) }),
      };
    },
  };
  t.after(() => {
    delete process.env.SONA_DISABLE_RUST_THUMB;
    setNativeImageLoaderForTest(null);
    resetSharedImgCoreForTest();
  });
  const bigPng = makePng(600, 600);
  setNativeImageLoaderForTest(() => fakeNI);
  try {
    const s = new StreamServer();
    s.fetchImage = async () => ({ buf: bigPng, type: 'image/png' });
    const out = await s.fetchScaledImage('coverB', 'https://example.com/b.jpg', '', 112);
    assert.equal(out.type, 'image/jpeg');
    assert.equal(out.buf.length, 120);
    assert.equal(out.buf[0], 86); // fake nativeImage toJPEG(86)

    setNativeImageLoaderForTest(null); // nativeImage 也不可用 → 原图兜底
    const s2 = new StreamServer();
    s2.fetchImage = async () => ({ buf: bigPng, type: 'image/png' });
    const out2 = await s2.fetchScaledImage('coverC', 'https://example.com/c.jpg', '', 112);
    assert.equal(out2.buf, bigPng);
    assert.equal(out2.type, 'image/png');
  } finally {
    delete process.env.SONA_DISABLE_RUST_THUMB;
    setNativeImageLoaderForTest(null);
  }
});
