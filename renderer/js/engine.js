/* ==========================================================================
   Fairy Music — 音效引擎（v5.54，参考 Poweramp 的分层音效链）
   信号路径：
     MediaElementSource
       → 前级增益（Preamp）
       → 十段均衡器（31Hz–16kHz）
       → 超低音增强（Low Shelf 45Hz）
       → 低音增强（Low Shelf 90Hz）
       → 清晰度（Peaking 3.2kHz）
       → 高音 / 清晰度（High Shelf 7.5kHz）
       → 空气感（High Shelf 12kHz）
       → 立体声扩展（Mid/Side 矩阵，0 = 原声，越大声场越宽）
       → 左右平衡（StereoPanner）
       → 干声 → 输出限幅（Limiter，防削波）→ 主音量
       → 空间混响（卷积混响支路，湿声并入主音量）
       → 频谱分析 → 输出（可指定声卡）
   独占直通（SonaAudio.exe）不经过本引擎，音效在独占模式下由声卡原声输出。
   ========================================================================== */
(function () {
  'use strict';

  const BANDS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
  // v6.0：Peace / Equalizer APO 参数均衡链最大段数（覆盖常见 AutoEQ 与 19 段测试配置）
  const PEQ_MAX = 20;
  const PEQ_TYPES = {
    peaking: 'peaking',
    lowshelf: 'lowshelf',
    highshelf: 'highshelf',
    lowpass: 'lowpass',
    highpass: 'highpass',
    bandpass: 'bandpass',
    notch: 'notch',
    allpass: 'allpass',
  };

  const PRESETS = {
    flat: { name: '平直', bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
    pop: { name: '流行', bands: [-1, 2, 4, 4, 1, -1, -1, 1, 2, 2] },
    rock: { name: '摇滚', bands: [5, 3, -1, -2, -1, 2, 4, 5, 5, 4] },
    jazz: { name: '爵士', bands: [3, 2, 1, 2, -1, -1, 0, 1, 3, 4] },
    classical: { name: '古典', bands: [4, 3, 2, 0, -1, -1, 0, 2, 3, 4] },
    vocal: { name: '人声', bands: [-3, -2, 0, 3, 5, 5, 3, 2, 0, -1] },
    bass: { name: '低音增强', bands: [8, 6, 4, 1, 0, 0, 0, 0, 0, 0] },
    treble: { name: '高音增强', bands: [0, 0, 0, 0, 0, 1, 3, 5, 6, 7] },
  };

  function dbToLin(db) {
    return Math.pow(10, (Number(db) || 0) / 20);
  }

  function clamp(v, lo, hi) {
    const n = Number(v);
    if (!Number.isFinite(n)) return lo;
    return Math.max(lo, Math.min(hi, n));
  }

  /** 生成一小段指数衰减的立体声脉冲响应，用作空间混响 */
  function makeImpulse(ctx, seconds = 1.7, decay = 2.6) {
    const rate = ctx.sampleRate || 44100;
    const len = Math.max(1, Math.floor(rate * seconds));
    const buf = ctx.createBuffer(2, len, rate);
    for (let ch = 0; ch < 2; ch++) {
      const data = buf.getChannelData(ch);
      let smooth = 0;
      for (let i = 0; i < len; i++) {
        const t = i / len;
        const white = Math.random() * 2 - 1;
        // 一阶低通让尾音更暗、更自然
        smooth = smooth * 0.72 + white * 0.28;
        const env = Math.pow(1 - t, decay) * (1 - Math.exp(-i / (rate * 0.012)));
        data[i] = smooth * env * (ch === 0 ? 0.92 : 0.88);
      }
    }
    return buf;
  }

  const Engine = {
    ctx: null,
    src: null,
    preGain: null,
    filters: [],
    subShelf: null,
    bassShelf: null,
    clarityPeak: null,
    trebleShelf: null,
    airShelf: null,
    paramFilters: [],
    PEQ_MAX,
    stereoIn: null,
    stereoMid: null,
    stereoSide: null,
    stereoSideNeg: null,
    balance: null,
    // v2 第二阶段：智能响度均衡增益（位于平衡之后、干湿分路之前；正增益由后级限幅器兜底）
    loudnessGain: null,
    loudnessAnalyser: null,
    loudnessTap: null,
    loudnessDb: 0,
    dryGain: null,
    limiter: null,
    convolver: null,
    wetGain: null,
    master: null,
    analyser: null,
    // v5.51：一起听 —— 限幅后的干声（不受本机音量影响）分流到 WebRTC 音频流
    streamDest: null,
    freq: null,
    failed: false,
    gain: 0.85,
    muted: false,
    eq: null,
    sinkId: '',
    BANDS,
    PRESETS,

    /** 首次播放前调用：建立音频图（同一 <audio> 只能绑定一次 MediaElementSource） */
    ensure(el) {
      if (Engine.ctx) { if (el) Engine.ensureDeck(el); return true; }
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) {
        Engine.failed = true;
        return false;
      }
      let ctx = null;
      let src = null;
      try {
        // v5.76：固定 48000Hz（WebRTC Opus 原生采样率）。
        // 部分高采样率声卡（如 USB DAC 共享模式 192k/384k）会让 AudioContext 以 384000Hz 建立，
        // 此时 WebAudio 捕获轨道无法被 WebRTC 音频发送管线编码（0 个 RTP 包），导致一起听听众完全无声。
        // 固定 48k 后本机播放由系统音频服务重采样到声卡共享格式，不影响音质与输出设备切换。
        try {
          ctx = new AC({ latencyHint: 'interactive', sampleRate: 48000 });
        } catch {
          ctx = new AC({ latencyHint: 'interactive' });
        }
        src = ctx.createMediaElementSource(el);
        // v6.6.1：每个 <audio> deck 先经过自己的 voice 增益（交叉淡化用），再汇入同一音效链
        const voice = ctx.createGain();
        voice.gain.value = 1;
        const pre = ctx.createGain();

        const filters = BANDS.map((freq, i) => {
          const b = ctx.createBiquadFilter();
          b.type = i === 0 ? 'lowshelf' : i === BANDS.length - 1 ? 'highshelf' : 'peaking';
          b.frequency.value = freq;
          if (b.type === 'peaking') b.Q.value = 1.1;
          b.gain.value = 0;
          return b;
        });

        // 低音增强 / 高音清晰度
        const bassShelf = ctx.createBiquadFilter();
        bassShelf.type = 'lowshelf';
        bassShelf.frequency.value = 90;
        bassShelf.gain.value = 0;
        // v5.54：超低音（45Hz）、清晰度（3.2kHz）、空气感（12kHz）
        const subShelf = ctx.createBiquadFilter();
        subShelf.type = 'lowshelf';
        subShelf.frequency.value = 45;
        subShelf.gain.value = 0;
        const clarityPeak = ctx.createBiquadFilter();
        clarityPeak.type = 'peaking';
        clarityPeak.frequency.value = 3200;
        clarityPeak.Q.value = 1.15;
        clarityPeak.gain.value = 0;
        const trebleShelf = ctx.createBiquadFilter();
        trebleShelf.type = 'highshelf';
        trebleShelf.frequency.value = 7500;
        trebleShelf.gain.value = 0;
        const airShelf = ctx.createBiquadFilter();
        airShelf.type = 'highshelf';
        airShelf.frequency.value = 12000;
        airShelf.gain.value = 0;
        // 参数均衡链（Peace / Equalizer APO 设备调音）：未启用时全部保持 0dB 直通
        const paramFilters = Array.from({ length: PEQ_MAX }, () => {
          const b = ctx.createBiquadFilter();
          b.type = 'peaking';
          b.frequency.value = 1000;
          b.Q.value = 0.7;
          b.gain.value = 0;
          return b;
        });

        // 立体声扩展：Mid/Side 矩阵
        const split = ctx.createChannelSplitter(2);
        const mL = ctx.createGain(); mL.gain.value = 0.5;
        const mR = ctx.createGain(); mR.gain.value = 0.5;
        const sL = ctx.createGain(); sL.gain.value = 0.5;
        const sR = ctx.createGain(); sR.gain.value = -0.5;
        const mid = ctx.createGain(); mid.gain.value = 1;
        const side = ctx.createGain(); side.gain.value = 1;
        const sideNeg = ctx.createGain(); sideNeg.gain.value = -1;
        const merge = ctx.createChannelMerger(2);
        split.connect(mL, 0); split.connect(mR, 1);
        split.connect(sL, 0); split.connect(sR, 1);
        // M/S 解码：Mid = (L+R)/2，Side = (L-R)/2（sL 增益 +0.5、sR 增益 -0.5 汇入同一 side 节点）
        mL.connect(mid); mR.connect(mid);
        sL.connect(side); sR.connect(side);
        // 卡拉OK 人声(Mid)/伴奏(Side) 独立总线 + 立体声宽度 k（stereoSide.gain）：
        // L = vm*Mid + bm*k*Side，R = vm*Mid - bm*k*Side（sideNeg 为 -1 增益）。
        // 注意：不得对尚未建立的连接调用 disconnect(dest)，Chromium 会抛 InvalidAccessError 中断整个音频图建图。
        const karaokeMidBus = ctx.createGain(); karaokeMidBus.gain.value = 1;
        const karaokeSideBus = ctx.createGain(); karaokeSideBus.gain.value = 1;
        mid.connect(karaokeMidBus);
        karaokeMidBus.connect(merge, 0, 0);
        karaokeMidBus.connect(merge, 0, 1);
        side.connect(karaokeSideBus);
        karaokeSideBus.connect(merge, 0, 0);
        karaokeSideBus.connect(sideNeg);
        sideNeg.connect(merge, 0, 1);
        // v6.10.17 卡拉OK增强：消除中置人声时单独补回 170Hz 以下低频，避免把鼓点与贝斯一起抽空；
        // 人声突出时再叠加 180Hz–8kHz 中置人声频段，让滑块产生清晰可辨的人声/伴奏变化。
        // 原声（vm=1,bm=1）两条补偿支路增益均为 0，输出与未开启完全一致。
        const karaokeBassLp = ctx.createBiquadFilter();
        karaokeBassLp.type = 'lowpass'; karaokeBassLp.frequency.value = 170; karaokeBassLp.Q.value = 0.707;
        const karaokeBassKeep = ctx.createGain(); karaokeBassKeep.gain.value = 0;
        mid.connect(karaokeBassLp); karaokeBassLp.connect(karaokeBassKeep);
        karaokeBassKeep.connect(merge, 0, 0); karaokeBassKeep.connect(merge, 0, 1);
        const karaokeVocalHp = ctx.createBiquadFilter();
        karaokeVocalHp.type = 'highpass'; karaokeVocalHp.frequency.value = 180; karaokeVocalHp.Q.value = 0.707;
        const karaokeVocalLp = ctx.createBiquadFilter();
        karaokeVocalLp.type = 'lowpass'; karaokeVocalLp.frequency.value = 8000; karaokeVocalLp.Q.value = 0.707;
        const karaokeVocalFocus = ctx.createGain(); karaokeVocalFocus.gain.value = 0;
        mid.connect(karaokeVocalHp); karaokeVocalHp.connect(karaokeVocalLp); karaokeVocalLp.connect(karaokeVocalFocus);
        karaokeVocalFocus.connect(merge, 0, 0); karaokeVocalFocus.connect(merge, 0, 1);

        const balance = ctx.createStereoPanner ? ctx.createStereoPanner() : ctx.createGain();
        // v2 第二阶段：智能响度均衡节点（在平衡之后、干湿分路与限幅之前，+6dB 封顶由限幅器兜底）
        const loudnessGain = ctx.createGain();
        loudnessGain.gain.value = dbToLin(clamp(Engine.loudnessDb, -18, 6));
        const loudnessAnalyser = ctx.createAnalyser();
        loudnessAnalyser.fftSize = 4096;
        loudnessAnalyser.smoothingTimeConstant = 0;
        const loudnessTap = ctx.createGain();
        loudnessTap.gain.value = 0;
        const dryGain = ctx.createGain(); dryGain.gain.value = 1;

        // 限幅器（DynamicsCompressor 近阈值高压缩比）
        const limiter = ctx.createDynamicsCompressor();
        limiter.threshold.value = -1.5;
        limiter.knee.value = 0;
        limiter.ratio.value = 20;
        limiter.attack.value = 0.002;
        limiter.release.value = 0.16;

        const convolver = ctx.createConvolver();
        try { convolver.buffer = makeImpulse(ctx); } catch { /* 混响不可用时仅关闭混响支路 */ }
        const wetGain = ctx.createGain(); wetGain.gain.value = 0;

        const master = ctx.createGain(); master.gain.value = 0;
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 2048;
        analyser.smoothingTimeConstant = 0.82;

        // 串联主链路
        src.connect(voice);
        voice.connect(pre);
        let node = pre;
        for (const f of filters) { node.connect(f); node = f; }
        node.connect(subShelf);
        subShelf.connect(bassShelf);
        bassShelf.connect(clarityPeak);
        clarityPeak.connect(trebleShelf);
        trebleShelf.connect(airShelf);
        node = airShelf;
        for (const f of paramFilters) { node.connect(f); node = f; }
        node.connect(split);
        merge.connect(balance);
        balance.connect(loudnessGain);
        // 采样支路接零增益到 destination，保证 AnalyserNode 持续被音频线程拉动且不产生额外声音
        loudnessGain.connect(loudnessAnalyser);
        loudnessAnalyser.connect(loudnessTap);
        loudnessTap.connect(ctx.destination);
        loudnessGain.connect(dryGain);
        dryGain.connect(limiter);
        limiter.connect(master);
        // 混响支路（并联）
        loudnessGain.connect(convolver);
        convolver.connect(wetGain);
        wetGain.connect(master);
        // 输出
        master.connect(analyser);
        analyser.connect(ctx.destination);
        // v5.76：一起听音频分流改接在音效链之前（原始解码输出）。
        // 音效只影响本机听感，不会串到听众端；本机音量同样不进入音频流。
        // 平时禁用轨道避免额外编码开销。
        let streamDest = null;
        Engine.el = el;
        Engine.deckSrcs = [src];
        try {
          streamDest = ctx.createMediaStreamDestination();
          src.connect(streamDest);
          const track = streamDest.stream.getAudioTracks()[0];
          if (track) track.enabled = false;
        } catch { streamDest = null; }

        Engine.ctx = ctx;
        Engine.src = src;
        Engine.decks = new Map();
        Engine.decks.set(el, voice);
        Engine.preGain = pre;
        Engine.filters = filters;
        Engine.subShelf = subShelf;
        Engine.bassShelf = bassShelf;
        Engine.clarityPeak = clarityPeak;
        Engine.trebleShelf = trebleShelf;
        Engine.airShelf = airShelf;
        Engine.paramFilters = paramFilters;
        Engine.stereoIn = split;
        Engine.stereoMid = mid;
        Engine.stereoSide = side;
        Engine.stereoMidIn = [mL, mR];
        Engine.stereoSideIn = [sL, sR];
        Engine.stereoSideNeg = sideNeg;
        Engine.balance = balance;
        Engine.loudnessGain = loudnessGain;
        Engine.loudnessAnalyser = loudnessAnalyser;
        Engine.loudnessTap = loudnessTap;
        Engine.dryGain = dryGain;
        Engine.limiter = limiter;
        Engine.convolver = convolver;
        Engine.wetGain = wetGain;
        Engine.master = master;
        Engine.analyser = analyser;
        Engine.streamDest = streamDest;
        Engine.freq = new Uint8Array(analyser.frequencyBinCount);
        Engine.karaokeMidBus = karaokeMidBus;
        Engine.karaokeSideBus = karaokeSideBus;
        Engine.karaokeBassKeep = karaokeBassKeep;
        Engine.karaokeVocalFocus = karaokeVocalFocus;
        Engine.applyKaraoke();
        Engine.applyEq();
        Engine.applyGain();
        if (Engine.sinkId) Engine.applySink();
        // v5.78：自动恢复被系统/自动播放策略挂起的音频上下文，避免“界面在播但无声”
        try {
          ctx.onstatechange = () => {
            if (Engine.ctx === ctx && ctx.state === 'suspended' && !el.paused) ctx.resume().catch(() => {});
          };
          el.addEventListener('play', () => {
            if (Engine.ctx === ctx && ctx.state === 'suspended') ctx.resume().catch(() => {});
          });
        } catch { /* ignore */ }
        return true;
      } catch (err) {
        console.warn('[engine] init failed', err);
        Engine.lastError = (err && err.message) || String(err || '');
        // <audio> 一旦 createMediaElementSource 绑定到 ctx 就不能再换绑别的 AudioContext。
        // 保留 ctx 并直连 destination 兜底，同时补齐 streamDest，绝不永久标记 failed 让一起听拿不到捕获流。
        try {
          if (ctx && src) {
            src.connect(ctx.destination);
            if (ctx.state === 'suspended') ctx.resume().catch(() => {});
          }
        } catch { /* ignore */ }
        if (ctx) {
          Engine.ctx = ctx;
          Engine.el = el;
          if (src) Engine.src = src;
          if (!Engine.decks) Engine.decks = new Map();
          if (el && src) Engine.decks.set(el, src);
          Engine.deckSrcs = src ? [src] : [];
          Engine.failed = false;
          Engine.ensureStreamDest();
          return true;
        }
        Engine.failed = true;
        return false;
      }
    },

    /** v6.6.1：把第二个 <audio> 接入同一音效链（无缝切歌用）；live=false 时以 0 增益静默预载 */
    ensureDeck(el, live = false) {
      if (!Engine.ctx || !el) return false;
      if (!Engine.decks) Engine.decks = new Map();
      if (Engine.decks.has(el)) return true;
      try {
        const src = Engine.ctx.createMediaElementSource(el);
        const g = Engine.ctx.createGain();
        g.gain.value = live ? 1 : 0;
        src.connect(g);
        g.connect(Engine.preGain);
        if (!Engine.deckSrcs) Engine.deckSrcs = [];
        if (Engine.deckSrcs.indexOf(src) < 0) Engine.deckSrcs.push(src);
        Engine.ensureStreamDest();
        if (Engine.streamDest) { try { src.connect(Engine.streamDest); } catch { /* ignore */ } }
        Engine.decks.set(el, g);
        try {
          el.addEventListener('play', () => {
            if (Engine.ctx && Engine.ctx.state === 'suspended') Engine.ctx.resume().catch(() => {});
          });
        } catch { /* ignore */ }
        return true;
      } catch {
        return false;
      }
    },

    /** v6.6.1：等功率交叉淡化（Apple Music 风格）—— 旧曲 cos 淡出、新曲 sin 淡入，响度全程不塌陷 */
    crossfade(fromEl, toEl, dur) {
      if (!Engine.ctx || !Engine.decks || !fromEl || !toEl || fromEl === toEl) return false;
      const gFrom = Engine.decks.get(fromEl), gTo = Engine.decks.get(toEl);
      if (!gFrom || !gTo) return false;
      const d = Math.max(0.08, Number(dur) || 0);
      const t = Engine.ctx.currentTime;
      const N = 64;
      const up = new Float32Array(N), down = new Float32Array(N);
      for (let i = 0; i < N; i++) {
        const p = i / (N - 1);
        up[i] = Math.sin(p * Math.PI / 2);
        down[i] = Math.cos(p * Math.PI / 2);
      }
      const schedule = (param, curve, target) => {
        try {
          param.cancelScheduledValues(t);
          param.setValueCurveAtTime(curve, t, d);
        } catch {
          try { param.cancelScheduledValues(t); param.linearRampToValueAtTime(target, t + d); } catch { /* ignore */ }
        }
      };
      schedule(gTo.gain, up, 1);
      schedule(gFrom.gain, down, 0);
      return true;
    },

    /** 立即把某个 deck 的 voice 增益归位（取消淡化 / 收尾 / 停止播放时调用） */
    setDeckGain(el, v) {
      if (!Engine.ctx || !Engine.decks) return;
      const g = Engine.decks.get(el);
      if (!g) return;
      const val = Math.max(0, Math.min(1, Number(v) || 0));
      try {
        const t = Engine.ctx.currentTime;
        g.gain.cancelScheduledValues(t);
        g.gain.setValueAtTime(val, t);
      } catch {
        try { g.gain.value = val; } catch { /* ignore */ }
      }
    },

    resume() {
      if (Engine.ctx && Engine.ctx.state === 'suspended') {
        return Engine.ctx.resume().catch(() => {});
      }
      return Promise.resolve();
    },

    /** 等待音频上下文进入 running（最多 waitMs），用于点击播放后确认真的在输出 */
    async ensureRunning(waitMs = 600) {
      if (!Engine.ctx) return false;
      if (Engine.ctx.state === 'running') return true;
      try {
        await Promise.race([
          Engine.ctx.resume().catch(() => {}),
          new Promise((resolve) => setTimeout(resolve, waitMs)),
        ]);
      } catch { /* ignore */ }
      return Engine.ctx.state === 'running';
    },

    /** 确保一起听分流捕获节点存在（异常恢复或迟到建图后也能补齐） */
    ensureStreamDest() {
      if (!Engine.ctx) return null;
      if (Engine.streamDest) return Engine.streamDest;
      try {
        const dest = Engine.ctx.createMediaStreamDestination();
        const list = Engine.deckSrcs && Engine.deckSrcs.length ? Engine.deckSrcs : (Engine.src ? [Engine.src] : []);
        for (const s of list) { try { s.connect(dest); } catch { /* ignore */ } }
        Engine.streamDest = dest;
        const track = dest.stream.getAudioTracks()[0];
        if (track) track.enabled = false;
      } catch { return null; }
      return Engine.streamDest;
    },

    /** 一起听：开启 / 关闭音频流捕获；返回 MediaStream（已开启时） */
    captureStream(enabled) {
      if (!Engine.ctx) { try { Engine.ensure(Engine.el || new Audio()); } catch { /* ignore */ } }
      const dest = Engine.ensureStreamDest();
      if (!dest) return null;
      // 上下文被系统挂起时 WebRTC 会发 0 个 RTP 包，开启捕获时主动恢复运行
      if (enabled && Engine.ctx && Engine.ctx.state === 'suspended') {
        try { Engine.ctx.resume().catch(() => {}); } catch { /* ignore */ }
      }
      const track = dest.stream.getAudioTracks()[0];
      if (track) {
        track.enabled = !!enabled;
        try { track.contentHint = 'music'; } catch { /* ignore */ }
      }
      return enabled ? dest.stream : null;
    },

    /** 读取实时频谱（无音频图 / 独占输出时返回 null，由可视化层改用律动模拟） */
    spectrum() {
      if (!Engine.analyser || !Engine.freq) return null;
      if (Engine.ctx && Engine.ctx.state !== 'running') return null;
      try {
        Engine.analyser.getByteFrequencyData(Engine.freq);
        return Engine.freq;
      } catch {
        return null;
      }
    },

    applyGain() {
      if (!Engine.ctx) return;
      const v = Engine.muted ? 0 : Engine.gain;
      const t = Engine.ctx.currentTime;
      try { Engine.master.gain.setTargetAtTime(v, t, 0.015); } catch { Engine.master.gain.value = v; }
    },

    setVolume(v) {
      Engine.gain = Math.max(0, Math.min(1, Number(v) || 0));
      Engine.applyGain();
    },

    setMuted(m) {
      Engine.muted = !!m;
      Engine.applyGain();
    },

    /**
     * v2 第二阶段：智能响度均衡增益。
     * 默认用 250~400ms 线性 Ramp 平滑过渡，切歌或增益更新时不会瞬时跳变爆音。
     */
    setLoudnessDb(db, rampMs = 320, immediate = false) {
      const targetDb = clamp(db, -18, 6);
      Engine.loudnessDb = targetDb;
      if (!Engine.ctx || !Engine.loudnessGain) return;
      const target = dbToLin(targetDb);
      const t = Engine.ctx.currentTime;
      const dur = Math.max(0.25, Math.min(0.4, (Number(rampMs) || 320) / 1000));
      const param = Engine.loudnessGain.gain;
      try {
        param.cancelScheduledValues(t);
        if (immediate) {
          param.setValueAtTime(target, t);
          return;
        }
        let current = target;
        try {
          if (typeof param.cancelAndHoldAtTime === 'function') {
            param.cancelAndHoldAtTime(t);
            current = param.value;
          } else {
            current = param.value;
            param.setValueAtTime(current, t);
          }
        } catch {
          current = param.value;
          try { param.setValueAtTime(current, t); } catch { /* ignore */ }
        }
        param.linearRampToValueAtTime(target, t + dur);
      } catch {
        try { param.value = target; } catch { /* ignore */ }
      }
    },

    /** 读取响度采样支路最近的时域波形（用于在线流前 15~20 秒估算积分响度） */
    sampleLoudness() {
      if (!Engine.ctx || !Engine.loudnessAnalyser) return null;
      try {
        if (!Engine._loudnessBuf || Engine._loudnessBuf.length !== Engine.loudnessAnalyser.fftSize) {
          Engine._loudnessBuf = new Float32Array(Engine.loudnessAnalyser.fftSize);
        }
        Engine.loudnessAnalyser.getFloatTimeDomainData(Engine._loudnessBuf);
        return Engine._loudnessBuf;
      } catch {
        return null;
      }
    },

    /** 应用整套音效配置（enabled 关闭时全部归零，相当于直通） */
    applyEq() {
      if (!Engine.ctx) return;
      const cfg = Engine.eq || { enabled: false, bands: [] };
      const on = !!cfg.enabled;
      // Peace 参数均衡：启用且存在有效滤波段时，接管前级与音色 EQ（十段 + 音调增强让位，避免叠加失真）
      const peq = on && cfg.peq && cfg.peq.enabled && Array.isArray(cfg.peq.filters) && cfg.peq.filters.length ? cfg.peq : null;
      const legacy = on && !peq;
      const t = Engine.ctx.currentTime;
      const set = (param, value, tau = 0.025) => {
        if (!param) return;
        try { param.setTargetAtTime(value, t, tau); } catch { try { param.value = value; } catch { /* ignore */ } }
      };

      // 十段均衡器（-12 ~ +12 dB；Peace 参数均衡启用时归零）
      for (let i = 0; i < Engine.filters.length; i++) {
        const raw = Number(cfg.bands && cfg.bands[i]) || 0;
        set(Engine.filters[i].gain, legacy ? clamp(raw, -12, 12) : 0);
      }
      // 前级增益：Peace 方案使用自身 PreAmp（常见 -12 ~ -2 dB，允许 -24）
      set(Engine.preGain.gain, dbToLin(on ? (peq ? clamp(peq.preamp, -24, 6) : clamp(cfg.preamp, -12, 12)) : 0));

      // 超低音：0–100 → 0 ~ +10 dB（45Hz 低架）
      const sub = legacy ? clamp(cfg.sub, 0, 100) : 0;
      set(Engine.subShelf.gain, (sub / 100) * 10);
      // 低音增强：0–100 → 0 ~ +10 dB（90Hz 低架）
      const bass = legacy ? clamp(cfg.bass, 0, 100) : 0;
      set(Engine.bassShelf.gain, (bass / 100) * 10);
      // 清晰度：0–100 → 0 ~ +8 dB（3.2kHz 峰值）
      const clarity = legacy ? clamp(cfg.clarity, 0, 100) : 0;
      set(Engine.clarityPeak.gain, (clarity / 100) * 8);
      // 高音 / 清晰度：0–100 → 0 ~ +8.5 dB（7.5kHz 高架）
      const treble = legacy ? clamp(cfg.treble, 0, 100) : 0;
      set(Engine.trebleShelf.gain, (treble / 100) * 8.5);
      // 空气感：0–100 → 0 ~ +6 dB（12kHz 高架）
      const air = legacy ? clamp(cfg.air, 0, 100) : 0;
      set(Engine.airShelf.gain, (air / 100) * 6);

      // 参数均衡链：按 Peace / Equalizer APO 的 Fc / Gain / Q 设置每段 Biquad
      for (let i = 0; i < Engine.paramFilters.length; i++) {
        const node = Engine.paramFilters[i];
        const f = peq && peq.filters[i];
        if (!f) {
          try { if (node.type !== 'peaking') node.type = 'peaking'; } catch { /* ignore */ }
          set(node.gain, 0, 0.01);
          continue;
        }
        const type = PEQ_TYPES[f.type] || 'peaking';
        try { if (node.type !== type) node.type = type; } catch { /* ignore */ }
        set(node.frequency, clamp(f.freq, 10, 22000), 0.015);
        const q = clamp(f.q, 0.05, 30);
        set(node.Q, q, 0.015);
        const g = type === 'peaking' || type === 'lowshelf' || type === 'highshelf' ? clamp(f.gain, -24, 24) : 0;
        set(node.gain, g, 0.02);
      }

      // 立体声扩展：0 → 原声（k=1），100 → 声场宽度 2.2 倍
      const stereo = on ? clamp(cfg.stereo, 0, 100) : 0;
      const k = 1 + (stereo / 100) * 1.2;
      set(Engine.stereoSide.gain, k, 0.03);
      set(Engine.stereoSideNeg.gain, -1, 0.03);
      // Mid 保持 1 不变，保证人声居中不漂移

      // 左右平衡：-100（全左）~ 100（全右）
      const bal = on && Engine.balance && 'pan' in Engine.balance ? clamp(cfg.balance, -100, 100) / 100 : 0;
      if (Engine.balance && 'pan' in Engine.balance) set(Engine.balance.pan, bal, 0.03);

      // 空间混响：0–100 → 湿声 0 ~ 0.55
      const rev = on ? clamp(cfg.reverb, 0, 100) : 0;
      set(Engine.wetGain.gain, (rev / 100) * 0.55, 0.05);

      // 输出限幅：关闭时限幅器置为透明（threshold 0 / ratio 1）
      if (Engine.limiter) {
        const lim = on && cfg.limiter !== false;
        set(Engine.limiter.threshold, lim ? -1.5 : 0, 0.01);
        set(Engine.limiter.ratio, lim ? 20 : 1, 0.01);
        set(Engine.limiter.knee, lim ? 0 : 30, 0.01);
      }
    },

    setEq(cfg) {
      Engine.eq = cfg;
      Engine.applyEq();
    },

    /** 设置共享输出设备（Chromium 的设备 Id，空字符串代表系统默认） */
    async setSink(sinkId) {
      Engine.sinkId = sinkId || '';
      if (!Engine.ctx) return { ok: true, pending: true };
      return Engine.applySink();
    },

    async applySink() {
      if (!Engine.ctx) return { ok: false };
      if (typeof Engine.ctx.setSinkId !== 'function') {
        return { ok: false, unsupported: true, message: '当前内核不支持切换音频输出设备' };
      }
      try {
        await Engine.ctx.setSinkId(Engine.sinkId || '');
        if (Engine.ctx.state === 'suspended') { try { await Engine.ctx.resume(); } catch { /* ignore */ } }
        return { ok: true };
      } catch (err) {
        const msg = (err && err.message) || '切换输出设备失败';
        // v5.78：指定设备切换失败时回退系统默认输出，避免停留在无效/静默的 sink 上
        if (Engine.sinkId) {
          try {
            Engine.sinkId = '';
            await Engine.ctx.setSinkId('');
            if (Engine.ctx.state === 'suspended') { try { await Engine.ctx.resume(); } catch { /* ignore */ } }
            return { ok: false, fallback: true, message: `${msg}，已回退到系统默认输出` };
          } catch { /* ignore */ }
        }
        return { ok: false, message: msg };
      }
    },
  };

  Engine.karaokeState = { mode: 'off', vocalPct: 100, bgPct: 100 };
Engine.applyKaraoke = function () {
  const ks = Engine.karaokeState || { vocalPct: 100, bgPct: 100 };
  const vm = Math.max(0, Math.min(150, Number(ks.vocalPct) || 0)) / 100;
  const bm = Math.max(0, Math.min(150, Number(ks.bgPct) || 0)) / 100;
  if (Engine.ctx) {
    const t = Engine.ctx.currentTime;
    if (Engine.karaokeMidBus && Engine.karaokeMidBus.gain) {
      const g = Engine.karaokeMidBus.gain;
      g.cancelScheduledValues(t); g.setTargetAtTime(vm, t, 0.045);
    }
    if (Engine.karaokeSideBus && Engine.karaokeSideBus.gain) {
      const g = Engine.karaokeSideBus.gain;
      g.cancelScheduledValues(t); g.setTargetAtTime(bm, t, 0.045);
    }
    // 低切人声时保留低频节奏（170Hz 以下）；拉高人声时补足中置人声频段
    const bassKeep = vm < 0.995 ? Math.min(1.0, Math.pow(1 - vm, 1.15) * Math.max(0.55, Math.min(1.15, bm)) * 0.95) : 0;
    const vocalFocus = vm > 1.005 ? Math.min(0.95, (vm - 1) * 1.25 * Math.max(0.35, Math.min(1, bm))) : 0;
    if (Engine.karaokeBassKeep && Engine.karaokeBassKeep.gain) {
      const g = Engine.karaokeBassKeep.gain;
      g.cancelScheduledValues(t); g.setTargetAtTime(bassKeep, t, 0.045);
    }
    if (Engine.karaokeVocalFocus && Engine.karaokeVocalFocus.gain) {
      const g = Engine.karaokeVocalFocus.gain;
      g.cancelScheduledValues(t); g.setTargetAtTime(vocalFocus, t, 0.045);
    }
    if (Engine.stereoSideNeg && Engine.stereoSideNeg.gain) {
      Engine.stereoSideNeg.gain.setTargetAtTime(-1, t, 0.02);
    }
  }
};
Engine.setKaraoke = function (cfg) {
  cfg = cfg || {};
  const mode = String(cfg.mode || 'off');
  const wasOff = !Engine.karaokeState || !Engine.karaokeState.mode || Engine.karaokeState.mode === 'off';
  Engine.karaokeState = {
    mode,
    vocalPct: cfg.vocalPct !== undefined ? Number(cfg.vocalPct) : (mode === 'instrumental' ? 0 : 100),
    bgPct: cfg.bgPct !== undefined ? Number(cfg.bgPct) : (mode === 'instrumental' ? 115 : 100),
  };
  Engine.applyKaraoke();
  // 开启卡拉OK时通知主界面退出独占直通，改用共享 WebAudio 音频图，确保人声/伴奏调节真正生效
  if (mode !== 'off' && wasOff) {
    try { window.dispatchEvent(new CustomEvent('sona-karaoke-on')); } catch (e) { /* ignore */ }
  }
  return Engine.karaokeState;
};
Engine.fadeInDeck = function (el, sec) {
  const s = Number(sec);
  if (!Engine.ctx || !el || !(s > 0)) return false;
  const g = Engine.decks && Engine.decks.get(el);
  if (!g || !g.gain) return false;
  try {
    const t = Engine.ctx.currentTime;
    g.gain.cancelScheduledValues(t);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(1, t + Math.min(6, Math.max(0.5, s)));
    return true;
  } catch { return false; }
};
window.FairyKaraoke = {
  set: (cfg) => Engine.setKaraoke(cfg),
  get: () => Engine.karaokeState,
  apply: () => Engine.applyKaraoke(),
};
// 插件沙箱 windowProxy 白名单不含 FairyKaraoke，通过自定义事件桥下发人声/伴奏配比
window.addEventListener('fairy-karaoke-cmd', (e) => {
  if (e && e.detail && typeof Engine.setKaraoke === 'function') {
    try { Engine.setKaraoke(e.detail); } catch { /* ignore */ }
  }
});
window.SonaEngine = Engine;
})();