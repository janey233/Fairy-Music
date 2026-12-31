/**
 * 高潮点波浪路径生成（纯函数）：非高潮段保持直线圆弧，高潮段叠加平滑振幅包络的正弦波浪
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

  // 计算各点到起点的累计弧长比例（保证波浪沿弧长均匀分布）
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
      // 汉宁窗包络：两端平滑淡入淡出为 0，和直线无缝相接
      const env = 0.5 - 0.5 * Math.cos(2 * Math.PI * u);
      const wave = Math.sin(2 * Math.PI * cycles * u) * amp * Math.pow(env, 0.55);
      // 法线方向：取相邻点切线旋转 90 度
      const pPrev = pts[Math.max(0, i - 1)];
      const pNext = pts[Math.min(n - 1, i + 1)];
      const tx = pNext[0] - pPrev[0];
      const ty = pNext[1] - pPrev[1];
      const tl = Math.hypot(tx, ty) || 1;
      dx = (-ty / tl) * wave;
      dy = (tx / tl) * wave;
    }
    out.push(`${i === 0 ? 'M' : 'L'} ${(x + dx).toFixed(2)} ${(y + dy).toFixed(2)}`);
  }
  return out.join(' ');
}

/**
 * 多高潮区间单条连续路径（6.10.0）：一条曲线整体贯穿整个播放条，
 * 非高潮处保持贴合原圆弧的直线，高潮区间叠加平滑包络波浪，相位连续累加不跳变。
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
        const env = Math.pow(0.5 - 0.5 * Math.cos(2 * Math.PI * u), 0.55);
        return { on: true, u, env, span: b - a };
      }
    }
    return null;
  };
  let phase = 0;
  let prevT = 0;
  const out = [];
  for (let i = 0; i < n; i++) {
    const x = Number(pts[i][0]);
    const y = Number(pts[i][1]);
    const t = cum[i] / total;
    const dt = Math.max(0, t - prevT);
    const cur = activeAt(t);
    const prev = activeAt(prevT);
    const active = cur || prev;
    if (active) {
      const cyc = freqCycles * (active.span || 0.1);
      phase += dt * cyc * 2 * Math.PI;
    }
    prevT = t;
    let dx = 0, dy = 0;
    if (cur) {
      const wave = Math.sin(phase) * amp * cur.env;
      const pPrev = pts[Math.max(0, i - 1)];
      const pNext = pts[Math.min(n - 1, i + 1)];
      const tx = pNext[0] - pPrev[0];
      const ty = pNext[1] - pPrev[1];
      const tl = Math.hypot(tx, ty) || 1;
      dx = (-ty / tl) * wave;
      dy = (tx / tl) * wave;
    }
    out.push(`${i === 0 ? 'M' : 'L'} ${(x + dx).toFixed(2)} ${(y + dy).toFixed(2)}`);
  }
  return out.join(' ');
}
