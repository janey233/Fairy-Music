/**
 * AI / 本地音频能量逐字强制对齐（纯函数，ESM）
 * 思路（参考 SPlayer/AMLL 逐字渲染）：以行级 LRC 时间窗为硬边界，行内用单调动态规划把 N 个字映射到帧序列，
 * 切分代价 = 切分点能量惩罚（优先切在能量低谷/停顿）+ 字持续时长偏离目标时长惩罚（长音给高能段更多时间）。
 */

/** 从单声道 Float32Array 提取人声频段强调包络（hop=20ms），返回 Float32Array 归一化能量 */
export function computeEnergyEnvelope(samples, sampleRate, hopSec = 0.02) {
  const sr = sampleRate || 44100;
  const hop = Math.max(1, Math.round(sr * hopSec));
  const nFrames = Math.max(1, Math.floor((samples.length - 1) / hop));
  // 一阶带通（约 350Hz 高通去鼓底 + 3400Hz 低通去齿音尖刺）近似人声频段
  const hpAlpha = 1 - Math.exp((-2 * Math.PI * 350) / sr);
  const lpAlpha = 1 - Math.exp((-2 * Math.PI * 3400) / sr);
  let hpPrev = 0;
  let lpPrev = 0;
  const rms = new Float32Array(nFrames);
  for (let f = 0; f < nFrames; f++) {
    const s0 = f * hop;
    let sq = 0;
    let prevSample = s0 > 0 ? samples[s0 - 1] : 0;
    for (let i = s0; i < s0 + hop && i < samples.length; i++) {
      const x = samples[i] || 0;
      hpPrev += hpAlpha * (x - hpPrev);
      const hp = x - hpPrev;
      lpPrev += lpAlpha * (hp - lpPrev);
      const d = lpPrev - prevSample;
      sq += lpPrev * lpPrev * 0.65 + d * d * sr * 0.35;
      prevSample = x;
    }
    rms[f] = Math.sqrt(sq / hop);
  }
  // 滑动中位平滑抑制极端尖峰（3 帧窗口均值平滑即可，稳定且 O(n)）
  const smooth = new Float32Array(nFrames);
  let maxE = 1e-8;
  for (let i = 0; i < nFrames; i++) {
    const a = rms[Math.max(0, i - 1)];
    const b = rms[i];
    const c = rms[Math.min(nFrames - 1, i + 1)];
    const v = (a + b * 2 + c) * 0.25;
    smooth[i] = v;
    if (v > maxE) maxE = v;
  }
  const out = new Float32Array(nFrames);
  for (let i = 0; i < nFrames; i++) out[i] = Math.min(1.5, smooth[i] / maxE);
  return out;
}

function charWeight(ch) {
  if (/\s/.test(ch)) return 0.35;
  if (/[，。、！？!?,.…—~～·"'“”‘’（）()【】\[\]]/.test(ch)) return 0.45;
  if (/[A-Za-z]/.test(ch)) return 0.55; // 拉丁字母按拼音/音节流分组略短
  return 1;
}

/**
 * 对齐单行：
 * chars: 该行字符数组（与渲染层 span 一一对应）；startSec/endSec: 行起止（秒）
 * 返回 { starts: number[], ends: number[] } 每字绝对起止时间（秒，长度与 chars 相同）
 */
export function alignLineChars(chars, startSec, endSec, envelope, hopSec = 0.02) {
  const list = Array.from(chars || '');
  const n = list.length;
  const dur = Math.max(0.12, endSec - startSec);
  if (!n) return { starts: [], ends: [] };
  if (n === 1) return { starts: [startSec], ends: [endSec] };

  const totalF = Math.max(n, Math.min(900, Math.round(dur / hopSec)));
  const fDur = dur / totalF;
  const fCount = envelope ? envelope.length : 0;
  const eAt = (f) => {
    if (!envelope || !fCount) return 0.25;
    const idx = Math.max(0, Math.min(fCount - 1, Math.round((startSec / hopSec) + f)));
    return envelope[idx];
  };
  // 边界代价：落在低能量处代价低；边界处高能量惩罚
  const bCost = new Float32Array(totalF + 1);
  for (let f = 1; f < totalF; f++) {
    const e0 = eAt(f - 1);
    const e1 = eAt(f);
    bCost[f] = (e0 + e1) * 0.5;
  }
  const weights = list.map(charWeight);
  let wSum = weights.reduce((a, b) => a + b, 0) || n;
  const meanFrames = totalF / n;
  const minD = Math.max(1, Math.floor(meanFrames * 0.28));
  const maxD = Math.max(minD + 1, Math.min(totalF - (n - 1), Math.ceil(meanFrames * 3.4 + 3)));

  const NEG = 1e12;
  let prev = new Float64Array(totalF + 1).fill(NEG);
  let prevD = new Int16Array(totalF + 1);
  prev[0] = 0;
  const back = [];
  for (let i = 1; i <= n; i++) {
    const cur = new Float64Array(totalF + 1).fill(NEG);
    const bArr = new Int16Array(totalF + 1);
    const target = (weights[i - 1] / wSum) * totalF;
    const fMin = i * minD;
    const fMax = Math.min(totalF - (n - i) * minD, i * maxD + (n - i) * minD);
    for (let f = fMin; f <= Math.min(totalF, fMax); f++) {
      let best = NEG;
      let bestD = minD;
      const dLo = Math.max(minD, f - (i - 1) * maxD);
      const dHi = Math.min(maxD, f - (i - 1) * minD);
      for (let d = dLo; d <= dHi; d++) {
        const pv = prev[f - d];
        if (pv >= NEG / 2) continue;
        const ratio = d / (target || 1);
        // 偏离目标字长的惩罚（对数比例惩罚更平滑）+ 切点能量惩罚 + 空格/标点放松
        const lenPen = Math.abs(Math.log(Math.max(0.25, ratio))) * 1.15;
        const bp = (bCost[f] || 0) * (weights[i - 1] > 0.4 ? 0.85 : 0.25);
        const val = pv + lenPen + bp;
        if (val < best) { best = val; bestD = d; }
      }
      cur[f] = best;
      bArr[f] = bestD;
    }
    back.push(bArr);
    prev = cur;
  }

  // 回溯每字边界帧（若 DP 未命中退化为等分）
  const cuts = new Array(n + 1);
  cuts[0] = 0;
  cuts[n] = totalF;
  let fCur = totalF;
  for (let i = n; i >= 1; i--) {
    const d = back[i - 1] ? back[i - 1][fCur] : Math.max(1, Math.round(meanFrames));
    const step = d > 0 ? d : Math.max(1, Math.round(fCur / i));
    fCur = Math.max(i - 1, fCur - step);
    cuts[i - 1] = fCur;
  }
  // 单调修正
  for (let i = 1; i <= n; i++) cuts[i] = Math.max(cuts[i], cuts[i - 1]);

  const starts = new Array(n);
  const ends = new Array(n);
  for (let i = 0; i < n; i++) {
    starts[i] = startSec + cuts[i] * fDur;
    ends[i] = i === n - 1 ? endSec : startSec + cuts[i + 1] * fDur;
  }
  return { starts, ends };
}

/**
 * 对齐整首歌词：lines [{ t (秒), text, nextT (秒或可选) }] → Map<lineIndex, { starts, ends }>
 * 空白字符不参与切点（绑定到前一个字），保证与 buildChars 的逐 span 一一对应。
 */
export function alignAllLines(lines, envelope, hopSec = 0.02, durationSec = 0) {
  const result = {};
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const chars = Array.from(String(l.text || '♪'));
    if (!chars.length) continue;
    const start = Math.max(0, Number(l.t) || 0);
    let end = Number(l.endT);
    if (!Number.isFinite(end) || end <= start + 0.05) {
      const nextT = i + 1 < lines.length ? Number(lines[i + 1].t) : NaN;
      end = Number.isFinite(nextT) && nextT > start + 0.3 ? nextT - 0.08 : start + Math.min(8, 0.42 * chars.length + 0.8);
    }
    if (durationSec > 0) end = Math.min(Math.max(start + 0.12, end), durationSec);
    end = Math.max(start + 0.12, end);
    result[i] = alignLineChars(chars, start, end, envelope, hopSec);
  }
  return result;
}
