/* 歌词解析（LRC）与滚动歌词视图（v4）
   - 当前行放大加亮，其余行按距离缩小、变暗并带景深模糊（参考 Apple Music / AMLL 的层次）
   - 当前行逐字点亮：按行时长均分到每个字，随播放进度从左到右逐个变亮
   - 滚动改用临界阻尼弹簧，换行时平滑滑到视图中线，不再是一脚急停的 CSS 过渡 */
(function () {
  'use strict';

  function parseOne(raw) {
    const out = [];
    if (!raw) return out;
    const lines = String(raw).split(/\r?\n/);
    for (const line of lines) {
      const times = [];
      const re = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
      let m;
      let lastIndex = 0;
      while ((m = re.exec(line))) {
        const frac = m[3] ? parseInt(m[3].padEnd(3, '0').slice(0, 3), 10) / 1000 : 0;
        times.push(parseInt(m[1], 10) * 60 + parseInt(m[2], 10) + frac);
        lastIndex = re.lastIndex;
      }
      if (!times.length) continue;
      const text = line.slice(lastIndex).trim();
      if (!text) continue;
      for (const t of times) out.push({ t, text });
    }
    out.sort((a, b) => a.t - b.t);
    return out;
  }

  /** 合并原文与翻译歌词，返回 [{ t, text, trans? }] */
  function parse(lrcRaw, tlyricRaw) {
    const main = parseOne(lrcRaw);
    const trans = parseOne(tlyricRaw);
    if (main.length && trans.length) {
      for (const line of main) {
        let hit = trans.find((x) => Math.abs(x.t - line.t) < 0.06);
        if (!hit) hit = trans.find((x) => Math.abs(x.t - line.t) < 0.5);
        if (hit && hit.text && hit.text !== line.text) line.trans = hit.text;
      }
    }
    return main;
  }

  class LyricView {
    /**
     * @param {HTMLElement} container 裁剪容器（overflow hidden）
     * @param {HTMLElement} inner 歌词内容容器
     * @param {{ onSeek?: (t:number)=>void }} opts
     */
    constructor(container, inner, opts = {}) {
      this.container = container;
      this.inner = inner;
      this.onSeek = opts.onSeek || null;
      this.lines = [];
      this.els = [];
      this.chars = [];       // 每行的逐字 span 列表
      this.textEls = [];     // 每行的 .lrc-text 节点
      this.expanded = [];    // 当前行附近才展开逐字 span，远行保持纯文本（降低 DOM 与切歌分配）
      this._winCenter = -1;
      this.active = -1;
      this.lit = 0;          // 当前行已点亮的字数
      this.pos = 0;          // 当前滚动位置（translateY）
      this.target = 0;
      this.vel = 0;
      this.raf = 0;
      this.lastTs = 0;
      this.reduced = false;
      this.single = opts.single !== false;
      // v5.36：one（一行）/ three（三行）/ multi（多段整屏滚动）
      this.mode = opts.mode === 'three' || opts.mode === 'multi' ? opts.mode : (this.single ? 'one' : 'three');
      this.single = this.mode === 'one';
      this.syncModeClass();
      try { this.reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { /* ignore */ }
    }

    syncModeClass() {
      this.container.classList.toggle('lyrics-single', this.mode === 'one');
      this.container.classList.toggle('lyrics-three', this.mode === 'three');
      this.container.classList.toggle('lyrics-multi', this.mode === 'multi');
    }

    /** v5.36：切换歌词显示行数 —— one 一行 / three 三行 / multi 多段（整屏滚动传统歌词） */
    setMode(mode) {
      const next = mode === 'three' || mode === 'multi' ? mode : 'one';
      if (next === this.mode) return;
      this.mode = next;
      this.single = next === 'one';
      this.syncModeClass();
      this.stopSpring();
      this.vel = 0;
      this.pos = 0;
      this.target = 0;
      this.inner.style.transform = 'translate3d(0,0,0)';
      if (this.mode === 'multi' && this.active >= 0) {
        // 切到多段后立刻对齐到当前行
        this.scrollTo(this.lineTarget(this.active), true);
      }
    }

    /** v5.32：切换歌词显示行数 —— 一段（只显示当前行）/ 三段（上一行、当前行、下一行） */
    setSingle(on) {
      this.setMode(on ? 'one' : (this.mode === 'multi' ? 'multi' : 'three'));
      if (!on && this.mode === 'one') {
        this.mode = 'three';
        this.syncModeClass();
      }
    }

    setMessage(title, desc) {
      this.stopSpring();
      this.lines = [];
      this.els = [];
      this.chars = [];
      this.textEls = [];
      this.expanded = [];
      this._winCenter = -1;
      this.active = -1;
      this.lit = 0;
      this.pos = 0;
      this.target = 0;
      this.inner.style.transform = 'translate3d(0,0,0)';
      this.inner.innerHTML = '';
      const box = document.createElement('div');
      box.className = 'lyrics-empty';
      const t = document.createElement('div');
      t.className = 'le-title';
      t.textContent = title || '';
      box.appendChild(t);
      if (desc) {
        const d = document.createElement('div');
        d.className = 'le-desc';
        d.textContent = desc;
        box.appendChild(d);
      }
      this.inner.appendChild(box);
      this.container.classList.add('is-empty');
    }

    /** 把一行文字拆成逐字 span，供当前行逐字点亮（无注音时） */
    buildChars(host, text) {
      const spans = [];
      const frag = document.createDocumentFragment();
      for (const ch of Array.from(text || '♪')) {
        const s = document.createElement('span');
        s.className = 'ch';
        s.textContent = ch;
        spans.push(s);
        frag.appendChild(s);
      }
      host.appendChild(frag);
      return spans;
    }

    /** 按注音分段构建：有读音的片段用 <ruby> 包起来，读音放 <rt>，汉字仍是逐字 span（可继续逐字点亮） */
    buildSegs(host, segs) {
      const spans = [];
      const frag = document.createDocumentFragment();
      let hasRuby = false;
      for (const seg of segs) {
        const text = seg.s || '';
        if (!text) continue;
        let base = frag;
        let ruby = null;
        if (seg.r) {
          ruby = document.createElement('ruby');
          ruby.className = 'rb';
          base = document.createDocumentFragment();
          hasRuby = true;
        }
        const made = [];
        for (const ch of Array.from(text)) {
          const s = document.createElement('span');
          s.className = 'ch';
          s.textContent = ch;
          spans.push(s);
          made.push(s);
        }
        for (const s of made) base.appendChild(s);
        if (ruby) {
          const rt = document.createElement('rt');
          rt.textContent = seg.r;
          ruby.appendChild(base);
          ruby.appendChild(rt);
          frag.appendChild(ruby);
        }
      }
      host.appendChild(frag);
      return { spans, hasRuby };
    }

    setLines(lines) {
      this.stopSpring();
      this.lines = lines || [];
      this.els = [];
      this.chars = [];
      this.textEls = [];
      this.expanded = [];
      this._winCenter = -1;
      this.active = -1;
      this.lit = 0;
      this.pos = 0;
      this.target = 0;
      this.inner.innerHTML = '';
      this.inner.style.transform = 'translate3d(0,0,0)';
      this.syncModeClass();
      this.container.classList.remove('is-empty');
      if (!this.lines.length) {
        this.setMessage('纯音乐，无歌词，享受旋律的优美吧', '');
        return;
      }
      // 只为每行建立轻量骨架（div + 纯文本 + 可选翻译）；逐字 span 仅在当前行附近按需展开，
      // 切歌时不再一次性创建上千个 span，既降低常驻 DOM/内存，也消除切歌主线程卡顿。
      const frag = document.createDocumentFragment();
      this.lines.forEach((line, i) => {
        const el = document.createElement('div');
        el.className = 'lyric-line';
        el.dataset.i = String(i);
        el.style.setProperty('--li', String(Math.min(i, 16)));
        const tx = document.createElement('span');
        tx.className = 'lrc-text';
        tx.textContent = line.text || '';
        el.appendChild(tx);
        if (line.trans) {
          const tr = document.createElement('span');
          tr.className = 'trans';
          tr.textContent = line.trans;
          el.appendChild(tr);
        }
        el.addEventListener('click', () => {
          if (this.onSeek) this.onSeek(line.t);
        });
        this.els.push(el);
        this.textEls.push(tx);
        this.chars.push([]);
        this.expanded.push(false);
        frag.appendChild(el);
      });
      this.inner.appendChild(frag);
      this.updateWindow(0, true);
    }

    /** 展开某一行的逐字 span（注音分段或普通逐字） */
    expandLine(i) {
      const line = this.lines[i];
      const tx = this.textEls[i];
      const el = this.els[i];
      if (!line || !tx || !el || this.expanded[i]) return;
      tx.textContent = '';
      if (line.segs && line.segs.length) {
        const built = this.buildSegs(tx, line.segs);
        this.chars[i] = built.spans;
        el.classList.toggle('has-ruby', !!built.hasRuby);
      } else {
        this.chars[i] = this.buildChars(tx, line.text);
      }
      this.expanded[i] = true;
    }

    /** 收回远行的逐字 span，恢复为单个文本节点 */
    collapseLine(i) {
      const line = this.lines[i];
      const tx = this.textEls[i];
      const el = this.els[i];
      if (!line || !tx || !el || !this.expanded[i]) return;
      tx.textContent = line.text || '';
      this.chars[i] = [];
      this.expanded[i] = false;
      el.classList.remove('has-ruby');
    }

    /** 以当前行为中心维护 ±EXPAND 行展开、±KEEP 行保留的滑动窗口 */
    updateWindow(center, force) {
      const n = this.lines.length;
      if (!n) return;
      const c = center < 0 ? 0 : Math.min(n - 1, Math.max(0, center));
      if (!force && c === this._winCenter) return;
      this._winCenter = c;
      const EXPAND = 6;
      const KEEP = 9;
      for (let i = 0; i < n; i++) {
        const d = Math.abs(i - c);
        if (d <= EXPAND && !this.expanded[i]) this.expandLine(i);
        else if (d > KEEP && this.expanded[i]) this.collapseLine(i);
      }
    }

    /** 注入读音注释分段（与 this.lines 等长；某项为 null 表示该行保持纯文本），重建 DOM 并保持当前激活行与点亮进度 */
    applySegs(segs) {
      const active = this.active;
      const prevP = this.lastP || 0;
      const lines = this.lines.map((l, i) => {
        const sg = segs && Array.isArray(segs[i]) ? segs[i] : null;
        return { t: l.t, text: l.text, trans: l.trans, segs: sg, charStartsRel: l.charStartsRel || null };
      });
      this.setLines(lines);
      if (active >= 0 && active < this.els.length) {
        this.setActive(active);
        this.scrollTo(this.lineTarget(active), true);
        this.setProgress(prevP);
      }
    }

    /** 更新每行与当前行的距离，CSS 依据 --d 决定字号、透明度与模糊 */
    paintDistance() {
      const n = this.els.length;
      const a = this.active;
      for (let i = 0; i < n; i++) {
        const el = this.els[i];
        const wasActive = el.classList.contains('active');
        const d = a < 0 ? 2 : Math.abs(i - a);
        // 性能优化：--d 按 5 截断，与截断值缓存比较；远距离行不再反复写 dataset 属性与 style，避免触发整树样式重算
        const cd = d > 5 ? 5 : d;
        if (el._sgCd !== cd) {
          el._sgCd = cd;
          el.style.setProperty('--d', String(cd));
        }
        el.classList.toggle('active', i === a);
        el.classList.toggle('is-past', a >= 0 && i < a);
        el.classList.toggle('is-near', d === 1);
        el.classList.toggle('is-far', d >= 4);
        if (wasActive && i !== a) {
          // 离开当前行后保持整行已唱完的亮度（远行可能已收回 span，只处理仍展开的行）
          const chars = this.chars[i] || [];
          for (const ch of chars) ch.classList.add('on');
        }
      }
    }

    setActive(index) {
      if (index === this.active) return;
      this.active = index;
      this.lit = 0;
      this.lastP = 0;
      this.updateWindow(index);
      this.paintDistance();
      if (index < 0 || !this.els[index]) return;
      // 新的一行从第一个字开始重新点亮
      this.lit = 0;
      const chars = this.chars[index] || [];
      for (const ch of chars) ch.classList.remove('on');
      this.scrollTo(this.lineTarget(index), false);
    }

    /** 当前行逐字点亮进度：progress ∈ [0, 1] */
    setProgress(progress, lineElapsedSec) {
      const idx = this.active;
      if (idx < 0) return;
      if (!this.expanded[idx]) { this.updateWindow(idx); }
      const chars = this.chars[idx];
      if (!chars || !chars.length) return;
      const p = Math.max(0, Math.min(1, Number(progress) || 0));
      this.lastP = p;
      const rel = this.lines && this.lines[idx] && this.lines[idx].charStartsRel;
      let k;
      if (Array.isArray(rel) && rel.length === chars.length && typeof lineElapsedSec === 'number' && Number.isFinite(lineElapsedSec)) {
        let count = 0;
        for (let i = 0; i < rel.length; i++) { if (rel[i] <= lineElapsedSec + 0.03) count++; else break; }
        k = count;
      } else {
        k = Math.round(p * chars.length);
      }
      if (k === this.lit) return;
      if (k > this.lit) {
        for (let i = this.lit; i < k; i++) chars[i].classList.add('on');
      } else {
        for (let i = k; i < this.lit; i++) chars[i].classList.remove('on');
      }
      this.lit = k;
    }

    /** 让第 index 行停在容器垂直中线附近 */
    lineTarget(index) {
      if (this.mode !== 'multi') return 0;
      const el = this.els[index];
      if (!el) return 0;
      const ch = this.container.clientHeight;
      if (!ch) return 0;
      return Math.max(0, el.offsetTop + el.offsetHeight / 2 - ch * 0.5);
    }

    /* ----- 临界阻尼弹簧滚动 ----- */
    stopSpring() {
      if (this.raf) cancelAnimationFrame(this.raf);
      this.raf = 0;
      this.lastTs = 0;
      this.vel = 0;
    }

    scrollTo(target, jump) {
      // 一行 / 三行都由 CSS 居中排版，不需要弹簧滚动位移；只有多段才滚动
      if (this.mode !== 'multi') {
        this.stopSpring();
        this.target = 0;
        this.pos = 0;
        this.vel = 0;
        this.inner.style.transform = 'translate3d(0,0,0)';
        return;
      }
      this.target = target;
      const animPaused = document.hidden || (document.documentElement && document.documentElement.classList.contains('win-anim-paused'));
      if (jump || this.reduced || animPaused) {
        this.stopSpring();
        this.pos = target;
        this.vel = 0;
        this.inner.style.transform = `translate3d(0,${-target}px,0)`;
        return;
      }
      if (!this.raf) {
        this.lastTs = 0;
        this.raf = requestAnimationFrame((ts) => this.step(ts));
      }
    }

    step(ts) {
      if (!this.raf) return;
      this.raf = 0;
      if (document.hidden || (document.documentElement && document.documentElement.classList.contains('win-anim-paused'))) {
        this.pos = this.target;
        this.vel = 0;
        this.lastTs = 0;
        this.inner.style.transform = `translate3d(0,${-this.pos}px,0)`;
        return;
      }
      const dt = this.lastTs ? Math.min(0.05, Math.max(0.001, (ts - this.lastTs) / 1000)) : 0.016;
      this.lastTs = ts;
      const STIFF = 150;
      const DAMP = 2 * Math.sqrt(STIFF); // 临界阻尼：不来回摆动，顺滑落位
      const diff = this.target - this.pos;
      this.vel += (STIFF * diff - DAMP * this.vel) * dt;
      this.pos += this.vel * dt;
      if (Math.abs(this.target - this.pos) < 0.35 && Math.abs(this.vel) < 1.2) {
        this.pos = this.target;
        this.vel = 0;
        this.lastTs = 0;
        this.inner.style.transform = `translate3d(0,${-this.pos}px,0)`;
        return;
      }
      this.inner.style.transform = `translate3d(0,${-this.pos.toFixed(2)}px,0)`;
      this.raf = requestAnimationFrame((t) => this.step(t));
    }

    /** 窗口尺寸变化 / 播放页展开后重新对齐（不带动画） */
    realign() {
      if (this.mode !== 'multi') {
        this.scrollTo(0, true);
        return;
      }
      if (this.active >= 0 && this.els[this.active]) {
        this.scrollTo(this.lineTarget(this.active), true);
      }
    }

    /** 设置页「歌词字号 / 翻译」等变更后无需重排，由 CSS 变量处理 */
    refresh() {
      if (this.mode !== 'multi') return;
      if (this.active >= 0) {
        this.lines = this.lines || [];
        this.scrollTo(this.lineTarget(this.active), true);
      }
    }
  }

  window.Lyrics = { parse, LyricView };
})();