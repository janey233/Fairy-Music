'use strict';
// 平台适配器自测：node test/providers.test.cjs
const { providers } = require('../main/providers');

async function checkStream(label, stream) {
  const r = await fetch(stream.url, {
    headers: { ...(stream.headers || {}), Range: 'bytes=0-2047' },
    signal: AbortSignal.timeout(15000),
  });
  const buf = Buffer.from(await r.arrayBuffer());
  console.log(`   [${label}] ${r.status} ${r.headers.get('content-type')} len=${buf.length} range=${r.headers.get('content-range')} url=${stream.url.slice(0, 60)}…`);
  return r.status === 206 || r.status === 200;
}

(async () => {
  let allOk = true;
  for (const [id, p] of Object.entries(providers)) {
    console.log(`\n=== ${p.meta.name} (${id}) ===`);
    try {
      const list = await p.search('晴天', { limit: 10 });
      console.log(`搜索: ${list.length} 条 | 首条: ${list[0]?.title} - ${list[0]?.artist} | 时长 ${list[0]?.duration}s | VIP=${list[0]?.vip} | 封面 ${list[0]?.cover ? '有' : '无'}`);
      console.log(`  uid=${list[0]?.uid} | album=${list[0]?.album}`);

      // 尝试找到一首能播的
      let stream = null, used = null, lastErr = null;
      const candidates = id === 'qq' ? [...list.filter((s) => !s.vip), ...list].slice(0, 6) : list.slice(0, 3);
      for (const s of candidates) {
        try {
          stream = await p.resolveUrl(s);
          used = s;
          break;
        } catch (e) {
          lastErr = e;
          console.log(`  resolve 失败(${s.title}): [${e.code}] ${e.message}`);
        }
      }
      if (stream) {
        console.log(`播放地址: ${used.title} -> ext=${stream.ext} quality=${stream.quality}`);
        const ok = await checkStream('range', stream);
        if (!ok) allOk = false;
      } else {
        console.log('!! 没有解析出任何播放地址:', lastErr?.message);
        allOk = false;
      }

      if (p.lyric) {
        const l = await p.lyric(used || list[0]);
        console.log(`歌词: lrc ${l.lrc.length} 字符, tlyric ${l.tlyric.length} 字符 | 首行: ${(l.lrc.split('\n').find((x) => x.includes('[')) || '').slice(0, 60)}`);
      }
    } catch (e) {
      allOk = false;
      console.log(`!! 平台测试异常: ${e.message}`);
    }
  }
  console.log('\n结果:', allOk ? 'ALL OK' : 'HAS ISSUES');
})();