/**
 * 高潮点波浪路径生成（纯函数）：非高潮段保持直线圆弧；高潮段从线条中间平滑鼓起一段波浪（单侧鼓起，不再上下穿越直线），
 * 两端用 sin² 包络收拢，位移与斜率都在端点归零，与直线圆滑过渡。
 * points: 预采样的路径点 [[x,y], ...]（至少 2 点）；ratioStart/ratioEnd: 0–1 高潮区间
 */
export function buildChorusWavePath(points, ratioStart, ratioEnd, opts = {}) {
  const pts = Array.isArray(points) ? points : [];
  if (pts.length < 2) return '';
  const amp = Number.isFinite(opts.amplitude) ? Math.max(0.5, opts.amplitude) : 4.2;
  const cycles = Number.isFinite(opts.cycles) ? Math.max(1, opts.cycles) : 12;
  const n = pts.length;
  const rs = Math.max(0, Math.min(1, Number(ratioStart) || 0));
  const re = Math.max(rs + 0.001, Math.min(1, Number(ratioEnd) || 0));
  const ripples = Math.max(1, Math.round(cycles / 4));

  // 计算各点到起点的累计弧长比例（保证鼓起沿弧长均匀分布）
  const cum = new Array(n).fill(0);
  let total = 0;
  for (let i = 1; i < n; i++) {
    const dx = pts[i][0] - pts[i - 1][0];
    const dy = pts[i][1] - pts[i - 1][1];
    total += Math.hypot(dx, dy);
    cum[i] = total;
  }
  const out = [];
  for (let i = 0; i < n; i++) {
    const x = Number(pts[i][0]);
    const y = Number(pts[i][1]);
    const t = total > 0 ? cum[i] / total : i / (n - 1);
    let dx = 0;
    let dy = 0;
    if (t >= rs && t <= re) {
      const u = (t - rs) / (re - rs); // 0..1 高潮段内位置
      // sin² 包络：两端位移与斜率都为 0，和直线圆滑相接，峰值在区间中点
      const env = 0.5 - 0.5 * Math.cos(2 * Math.PI * u);
      // 鼓起轮廓：主鼓包叠加轻微起伏，始终 >= 0.6 倍振幅，不会回落成凹槽
      const crest = 0.8 + 0.2 * Math.cos(2 * Math.PI * ripples * u);
      const bulge = amp * env * crest;
      // 法线方向：线条从左往右走时指向下方（播放栏内部），只在单侧鼓起，不上下抖动
      const pPrev = pts[Math.max(0, i - 1)];
      const pNext = pts[Math.min(n - 1, i + 1)];
      const tx = pNext[0] - pPrev[0];
      const ty = pNext[1] - pPrev[1];
      const tl = Math.hypot(tx, ty) || 1;
      dx = (-ty / tl) * bulge;
      dy = (tx / tl) * bulge;
    }
    out.push(`${i === 0 ? 'M' : 'L'} ${(x + dx).toFixed(2)} ${(y + dy).toFixed(2)}`);
  }
  return out.join(' ');
}

/**
 * 多高潮区间单条连续路径：一条曲线整体贯穿整个播放条，
 * 非高潮处保持贴合原圆弧的直线；每个高潮区间从线条中间平滑鼓起（sin² 包络，两端圆滑收拢），
 * 鼓起高度只向单侧增加（朝卡片内侧鼓起，在播放条内清晰可见），不穿越直线、不产生上下抖动。
 * points: [[x,y], ...]；intervals: [{ r0, r1 }] 或 [[r0, r1], ...]（0–1 比例区间）
 */
export function buildChorusWavePathMulti(points, intervals, opts = {}) {
  const pts = Array.isArray(points) ? points : [];
  if (pts.length < 2) return '';
  const amp = Number.isFinite(opts.amplitude) ? Math.max(0.5, opts.amplitude) : 4.2;
  const freqCycles = Number.isFinite(opts.cyclesPerSpan) ? Math.max(4, opts.cyclesPerSpan) : 28;
  const wins = (Array.isArray(intervals) ? intervals : [])
    .map((w) => (Array.isArray(w) ? [Number(w[0]) || 0, Number(w[1]) || 0] : [Number(w && w.r0) || 0, Number(w && w.r1) || 0]))
    .filter(([a, b]) => b > a + 0.002)
    .map(([a, b]) => [Math.max(0, Math.min(1, a)), Math.max(0, Math.min(1, b))])
    .sort((x, y) => x[0] - y[0]);
  const n = pts.length;
  const cum = new Array(n).fill(0);
  let total = 0;
  for (let i = 1; i < n; i++) {
    total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    cum[i] = total;
  }
  if (!wins.length || !total) return pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p[0].toFixed(2)} ${p[1].toFixed(2)}`).join(' ');
  const activeAt = (t) => {
    for (const [a, b] of wins) {
      if (t >= a && t <= b) {
        const u = (t - a) / (b - a);
        const span = b - a;
        // sin² 包络：中点鼓起最高，两端位移与斜率都为 0，和直线圆滑过渡
        const env = 0.5 - 0.5 * Math.cos(2 * Math.PI * u);
        const ripples = Math.max(1, Math.round((freqCycles * span) / 8));
        const crest = 0.8 + 0.2 * Math.cos(2 * Math.PI * ripples * u);
        return { on: true, u, env, crest, span };
      }
    }
    return null;
  };
  const out = [];
  for (let i = 0; i < n; i++) {
    const x = Number(pts[i][0]);
    const y = Number(pts[i][1]);
    const t = cum[i] / total;
    const cur = activeAt(t);
    let dx = 0, dy = 0;
    if (cur) {
      const bulge = amp * cur.env * cur.crest;
      const pPrev = pts[Math.max(0, i - 1)];
      const pNext = pts[Math.min(n - 1, i + 1)];
      const tx = pNext[0] - pPrev[0];
      const ty = pNext[1] - pPrev[1];
      const tl = Math.hypot(tx, ty) || 1;
      // 向外法线（线条从左往右走时为上方），只向线条外侧单侧鼓起
      dx = (-ty / tl) * bulge;
      dy = (tx / tl) * bulge;
    }
    out.push(`${i === 0 ? 'M' : 'L'} ${(x + dx).toFixed(2)} ${(y + dy).toFixed(2)}`);
  }
  return out.join(' ');
}
