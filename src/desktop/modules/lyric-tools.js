/* 歌词增强工具集（6.10.0）
 * 1) 歌词简繁转换：OpenCC 词典按需 vendor <script> 懒加载；跳过日文假名行保护假名；保留 LRC 时间字段（line.t）。
 * 2) 智能逐字歌词对齐：拉取音频流用 OfflineAudioContext.decodeAudioData 解码 → 人声能量包络 + 字重单调 DP 对齐
 *    → 写入行对象 charStartsRel（秒，相对行起点）；解码失败回退字重 DP 均摊。结果写回 live LyricView.lines 不重建 DOM。
 * 3) B站非音乐片段自动跳过：每首歌查一次社区标注片段（主进程缓存 + 隐私哈希查询），播放每 0.7s 轻量检查一次位置。
 */
import { alignAllLines } from '../../../shared/lyric-align.js';

const KANA_RE = /[぀-ゟ゠-ヿ]/;

export function createLyricTools({ api, getState, seekTo, currentPos, toast }) {
  const convCache = new Map();
  const alignCache = new Map();
  let openccPromise = null;
  let openccFn = null;
  let openccMode = '';
  let alignSeq = 0;
  let skipping = {
    key: '', segments: [], loading: false, checkedAt: 0,
  };

  function getConverter(mode) {
    if (openccFn && openccMode === mode) return Promise.resolve(openccFn);
    if (openccPromise && openccMode === mode) return openccPromise;
    const isS2T = mode === 't';
    const file = isS2T ? 'js/vendor/opencc-s2t.js' : 'js/vendor/opencc-t2s.js';
    const globalName = isS2T ? 'FairyOpenCCS2T' : 'FairyOpenCCT2S';
    openccMode = mode;
    openccPromise = new Promise((resolve, reject) => {
      const finish = () => {
        try {
          const apiObj = window[globalName];
          if (apiObj && typeof apiObj.Converter === 'function') {
            openccFn = apiObj.Converter({ from: isS2T ? 'cn' : 'tw', to: isS2T ? 'tw' : 'cn' });
            resolve(openccFn);
          } else reject(new Error('OpenCC 词库格式异常'));
        } catch (e) { reject(e); }
      };
      if (window[globalName] && window[globalName].Converter) { finish(); return; }
      const existed = document.querySelector(`script[data-opencc="${mode}"]`);
      if (existed) {
        existed.addEventListener('load', finish, { once: true });
        existed.addEventListener('error', reject, { once: true });
        if (window[globalName]) finish();
        return;
      }
      const s = document.createElement('script');
      s.src = file;
      s.async = true;
      s.dataset.opencc = mode;
      s.onload = finish;
      s.onerror = () => reject(new Error('简繁转换词库加载失败'));
      document.head.appendChild(s);
    }).catch((e) => { openccPromise = null; throw e; });
    return openccPromise;
  }

  function convStr(fn, str) {
    if (!str || !fn) return str;
    const key = openccMode + ':' + str;
    if (convCache.has(key)) return convCache.get(key);
    let out = str;
    try { if (!KANA_RE.test(str)) out = fn(str); } catch { out = str; }
    if (convCache.size > 4000) convCache.clear();
    convCache.set(key, out);
    return out;
  }

  async function transformLines(lines) {
    const mode = (getState().settings && getState().settings.lyricZhMode) || 'off';
    if (!mode || mode === 'off' || !Array.isArray(lines) || !lines.length) return lines;
    try {
      const fn = await getConverter(mode);
      return lines.map((l) => ({
        ...l,
        text: convStr(fn, l.text),
        trans: l.trans ? convStr(fn, l.trans) : l.trans,
      }));
    } catch (e) {
      return lines;
    }
  }

  /* ---- 智能逐字对齐 ---- */
  async function decodeEnvelope(url) {
    const ctrl = new AbortController();
    const to = setTimeout(() => ctrl.abort(), 18000);
    try {
      const res = await fetch(url, { signal: ctrl.signal });
      if (!res.ok) throw new Error('stream http ' + res.status);
      const cl = Number(res.headers.get('content-length') || 0);
      if (cl > 48 * 1024 * 1024) throw new Error('audio too large');
      const buf = await res.arrayBuffer();
      if (buf.byteLength > 48 * 1024 * 1024 || buf.byteLength < 2048) throw new Error('invalid audio size');
      const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
      if (!OAC) throw new Error('no OfflineAudioContext');
      const off = new OAC(1, 44100, 44100);
      const audioBuf = await off.decodeAudioData(buf);
      let pcm = audioBuf.getChannelData(0);
      if (audioBuf.numberOfChannels > 1) {
        const ch1 = audioBuf.getChannelData(1);
        const mono = new Float32Array(pcm.length);
        for (let i = 0; i < pcm.length; i++) mono[i] = (pcm[i] + ch1[i]) * 0.5;
        pcm = mono;
      }
      const sr = audioBuf.sampleRate;
      const hopSec = 0.02;
      const hop = Math.max(1, Math.round(sr * hopSec));
      const frames = Math.floor(pcm.length / hop);
      const rms = new Float32Array(frames);
      // 轻量能量包络（每 2ms hop 内用 8 点抽样 + 一阶高通能量突出人声咬字起音，CPU 开销极小）
      for (let f = 0; f < frames; f++) {
        const base = f * hop;
        let s = 0, prev = pcm[base] || 0;
        for (let k = 0; k < 24; k++) {
          const v = pcm[base + Math.floor((k * hop) / 24)] || 0;
          const d = v - prev * 0.65;
          prev = v;
          s += d * d;
        }
        rms[f] = Math.sqrt(s / 24);
      }
      // 滚动峰值归一到 0..1
      let maxR = 0.001;
      for (let i = 0; i < rms.length; i++) if (rms[i] > maxR) maxR = rms[i];
      for (let i = 0; i < rms.length; i++) rms[i] = Math.min(1, rms[i] / maxR);
      return { envelope: rms, hopSec };
    } finally { clearTimeout(to); }
  }

  async function runAlignment(lines, durationSec, streamUrl, cacheKey, onDone) {
    const mySeq = ++alignSeq;
    if (alignCache.has(cacheKey)) {
      applyStarts(lines, alignCache.get(cacheKey));
      onDone && onDone(false);
      return { ok: true, cached: true };
    }
    let envInfo = null;
    if (streamUrl) {
      try { envInfo = await decodeEnvelope(streamUrl); } catch { envInfo = null; }
    }
    if (mySeq !== alignSeq) return { ok: false, cancelled: true };
    const dur = Number(durationSec) > 0 ? Number(durationSec) : (lines.length ? lines[lines.length - 1].t + 6 : 0);
    const env = envInfo ? envInfo.envelope : null;
    const hopSec = envInfo ? envInfo.hopSec : 0.02;
    const indices = lines.map((l, idx) => ({ lineIndex: idx, startSec: l.t, endSec: (lines[idx + 1] ? lines[idx + 1].t : dur) - 0.04, chars: Array.from(l.text || '').length }));
    const aligned = alignAllLines(lines, env, hopSec, dur);
    const result = lines.map((l, i) => (aligned[i] && Array.isArray(aligned[i].starts)
      ? aligned[i].starts.map((s) => Math.max(0, s - l.t))
      : null));
    if (alignCache.size > 30) alignCache.delete(alignCache.keys().next().value);
    alignCache.set(cacheKey, result);
    applyStarts(lines, result);
    onDone && onDone(true, !!env);
    return { ok: true, realAudio: !!env };
  }

  function applyStarts(lines, result) {
    const st = getState();
    if (!st.lyricView || !st.lyricView.lines) return;
    result.forEach((rel, i) => {
      if (rel && st.lyricView.lines[i]) st.lyricView.lines[i].charStartsRel = rel;
      if (rel && lines[i]) lines[i].charStartsRel = rel;
    });
  }

  /* ---- B站非音乐片段跳过 ---- */
  async function refreshSkipSegments() {
    const st = getState();
    const song = st.current;
    const enabled = !!(st.settings && st.settings.biliSkipNonMusic && song && song.platform === 'bilibili');
    const includeSponsor = !!(enabled && st.settings.biliSkipSponsor);
    const bvidRaw = (song && (song.bvid || (song.extra && song.extra.bvid) || song.id || song.mid)) || '';
    const bv = String(bvidRaw).match(/BV[0-9A-Za-z]{10}/);
    const key = enabled && bv ? `${song.uid}|${bv[0]}|${includeSponsor ? 1 : 0}` : '';
    if (key === skipping.key) return;
    skipping = { key, segments: [], loading: !!key, checkedAt: Date.now() };
    if (!key) return;
    try {
      const r = await api.v610.biliSkipSegments(bv[0], { includeSponsor });
      if (skipping.key !== key) return;
      if (r && Array.isArray(r.segments)) {
        skipping.segments = r.segments
          .filter((s) => s && Number(s.end) - Number(s.start) >= 1.2)
          .map((s) => ({ start: Number(s.start), end: Number(s.end), skipped: false }))
          .sort((a, b) => a.start - b.start);
      }
    } catch { /* 静默失败 */ }
    skipping.loading = false;
  }

  function tickSkip() {
    const st = getState();
    if (!st.settings || !st.settings.biliSkipNonMusic || !st.isPlaying || !st.current || st.current.platform !== 'bilibili') return;
    const t = currentPos();
    for (const seg of skipping.segments) {
      if (!seg.skipped && t >= seg.start && t < seg.end - 0.3) {
        seg.skipped = true;
        seekTo(seg.end + 0.08);
        toast('已自动跳过非音乐片段', 'info', null, 2000);
        break;
      }
    }
  }

  let skipTimer = 0;
  return {
    transformLines,
    runAlignment,
    tickSkip,
    refreshSkipSegments,
    initSkipLoop() {
      if (skipTimer) clearInterval(skipTimer);
      skipTimer = setInterval(() => {
        const st = getState();
        if (!st.settings || !st.settings.biliSkipNonMusic) return;
        refreshSkipSegments();
        tickSkip();
      }, 700);
    },
  };
}
