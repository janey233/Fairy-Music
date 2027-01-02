/* ==========================================================================
   Fairy Music — 一起听 Bento 弹窗渲染与歌曲列表卡片
   - 横置长方形弹窗，内部按功能拆成方块卡片平铺
   - 歌曲列表卡片只显示当前附近一部分，可折叠/展开
   - 列表内拖动排序委托给宿主的 onQueueMove（房主/听众各自同步）
   - 仅负责 DOM 渲染与列表拖动/折叠，不直接访问 IPC
   ========================================================================== */

export function createTogetherBento(hooks = {}) {
  let expanded = false;
  let lastCtx = null;
  let dragState = null;

  const call = (name, ...args) => {
    try {
      if (typeof hooks[name] === 'function') return hooks[name](...args);
    } catch { /* ignore */ }
    return undefined;
  };

  function clearDragClass(list) {
    if (!list) return;
    for (const el of list.querySelectorAll('.qp-item.dragging, .qp-item.drop-before, .qp-item.drop-after')) {
      el.classList.remove('dragging', 'drop-before', 'drop-after');
    }
  }

  function bindOnce() {
    if (typeof document === 'undefined' || bindOnce.done) return;
    bindOnce.done = true;

    document.addEventListener('click', (e) => {
      const btn = e.target && e.target.closest ? e.target.closest('[data-tg-queue-toggle]') : null;
      if (!btn) return;
      e.preventDefault();
      expanded = !expanded;
      call('rerender');
    });

    document.addEventListener('dragstart', (e) => {
      const item = e.target && e.target.closest ? e.target.closest('#tgQueueList .qp-item') : null;
      if (!item) return;
      const list = item.closest('#tgQueueList');
      const ctx = lastCtx;
      if (!ctx || !ctx.view || !ctx.view.canReorder) { try { e.preventDefault(); } catch { /* ignore */ } return; }
      const from = Number(item.dataset.index);
      const song = ctx.view.songs && ctx.view.songs[from];
      if (!song) { try { e.preventDefault(); } catch { /* ignore */ } return; }
      dragState = { list, from };
      item.classList.add('dragging');
      try {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', String(from));
      } catch { /* ignore */ }
    });

    document.addEventListener('dragover', (e) => {
      if (!dragState || !dragState.list) return;
      const item = e.target && e.target.closest ? e.target.closest('#tgQueueList .qp-item') : null;
      if (!item || !dragState.list.contains(item) || item.classList.contains('dragging')) return;
      e.preventDefault();
      try { e.dataTransfer.dropEffect = 'move'; } catch { /* ignore */ }
      const rect = item.getBoundingClientRect();
      const after = e.clientY > rect.top + rect.height / 2;
      for (const el of dragState.list.querySelectorAll('.qp-item.drop-before, .qp-item.drop-after')) el.classList.remove('drop-before', 'drop-after');
      item.classList.add(after ? 'drop-after' : 'drop-before');
    });

    document.addEventListener('drop', (e) => {
      if (!dragState || !dragState.list) return;
      const list = dragState.list;
      const item = e.target && e.target.closest ? e.target.closest('#tgQueueList .qp-item') : null;
      if (!item || !list.contains(item)) return;
      e.preventDefault();
      const from = dragState.from;
      dragState = null;
      clearDragClass(list);
      const j = Number(item.dataset.index);
      if (!Number.isInteger(from) || !Number.isInteger(j) || from === j) return;
      const rect = item.getBoundingClientRect();
      const after = e.clientY > rect.top + rect.height / 2;
      let insertAt = j + (after ? 1 : 0);
      if (from < insertAt) insertAt--;
      if (insertAt === from) return;
      call('onQueueMove', from, insertAt);
    });

    document.addEventListener('dragend', () => {
      if (dragState && dragState.list) clearDragClass(dragState.list);
      dragState = null;
    });
  }

  function queueCardHTML(ctx) {
    const T = ctx.T;
    const icon = ctx.icon;
    const esc = ctx.esc;
    const view = ctx.view || { songs: [], total: 0, indexLocal: 0, canReorder: false };
    const songs = Array.isArray(view.songs) ? view.songs : [];
    const total = Number(view.total) || songs.length;
    const shareOff = T.role === 'guest' && !T.selfDj && T.settings && T.settings.shareQueue === false;
    let rows = '';
    let start = 0;
    let end = 0;
    let focusRow = '';
    const focusUid = String(view.focusUid || '');
    const focusIdx = focusUid ? songs.findIndex((s) => s && String(s.uid || '') === focusUid) : -1;
    if (!shareOff && songs.length) {
      const limit = expanded ? songs.length : Math.min(5, songs.length);
      const cur = Math.max(0, Number(view.indexLocal) || 0);
      start = expanded ? 0 : Math.max(0, Math.min(songs.length - limit, cur - 2));
      end = Math.min(songs.length, start + limit);
      for (let i = start; i < end; i++) {
        try { rows += ctx.queueRow(songs[i], i); } catch { /* ignore */ }
      }
      if (!expanded && focusIdx >= 0 && (focusIdx < start || focusIdx >= end)) {
        try { focusRow = `<div class="tg-q-sep" aria-hidden="true">···</div>${ctx.queueRow(songs[focusIdx], focusIdx)}`; } catch { /* ignore */ }
      }
    } else if (!shareOff) {
      rows = `<div class="tg-q-empty">${icon('queue')}<span>还没有歌曲</span><small>左键点歌立即播放 · 右键下一首</small></div>`;
    }
    let hint = '';
    if (shareOff) hint = '房主未开启共享歌曲列表';
    else if (!songs.length) hint = '拖动可排序 · 右键下一首';
    else if (expanded) hint = `已展开 ${songs.length} 首 · 拖动排序`;
    else if (focusRow) hint = `已定位到刚添加的歌曲 · 显示附近 ${end - start} / ${songs.length} 首`;
    else if (songs.length > 5) hint = `显示附近 ${end - start} / ${songs.length} 首 · 拖动排序`;
    else hint = '拖动排序 · 右键下一首';
    const toggle = songs.length > 5
      ? `<button class="tg-q-toggle" type="button" data-tg-queue-toggle aria-expanded="${expanded ? 'true' : 'false'}">${expanded ? '收起' : `展开全部 ${songs.length} 首`}</button>`
      : '';
    return `<section class="tg-block tg-bento-card tg-qcard tg-span-7${songs.length ? '' : ' is-empty'}${expanded ? ' is-expanded' : ''}" id="tgQueueCard">
      <div class="tg-block-title">${icon('queue')}<span>歌曲列表</span><small class="tg-count">${esc(String(total || songs.length))} 首</small>${toggle}</div>
      <div class="tg-qlist" id="tgQueueList">${rows}${focusRow}</div>
      <div class="tg-qhint">${esc(hint)}</div>
    </section>`;
  }

  function card(inner, cls) {
    return `<section class="tg-block tg-bento-card ${cls || ''}">${inner}</section>`;
  }

  // 房客自主选择线路方式：自动 / P2P 直连 / 中继；局域网模式固定直连
  function lineSwitchHTML(ctx) {
    if (!ctx || !ctx.T || ctx.T.role !== 'guest') return '';
    const esc = ctx.esc || ((x) => String(x == null ? '' : x));
    if ((ctx.netMode || 'cloud') === 'lan') {
      return `<div class="tg-line-switch is-lan" id="tgLineSwitch">
        <div class="tg-line-switch-head"><span>线路方式</span><b>局域网直连</b></div>
        <div class="tg-line-switch-note">同一局域网内固定 P2P 直连，不走中继</div>
      </div>`;
    }
    const cur = ctx.guestLine === 'direct' || ctx.guestLine === 'relay' ? ctx.guestLine : 'auto';
    const names = { auto: '自动', direct: 'P2P 直连', relay: '中继' };
    const opt = (val, label, tip) => `<button class="tg-line-opt${cur === val ? ' is-active' : ''}" type="button" data-tg-guest-line="${val}" aria-pressed="${cur === val ? 'true' : 'false'}" title="${esc(tip)}">${label}</button>`;
    return `<div class="tg-line-switch" id="tgLineSwitch" role="group" aria-label="线路方式">
      <div class="tg-line-switch-head"><span>线路方式</span><b>${names[cur]}</b></div>
      <div class="tg-line-seg">
        ${opt('auto', '自动', '优先 P2P 直连，打洞失败时自动改用 TURN 中继')}
        ${opt('direct', 'P2P 直连', '只用本机网络直连，不经 TURN 中继转发')}
        ${opt('relay', '中继', '强制经过 TURN 服务器转发，适合直连失败或延迟异常')}
      </div>
    </div>`;
  }

  function render(body, dlg, ctx) {
    if (!body || !dlg || !ctx) return;
    bindOnce();
    lastCtx = ctx;
    const T = ctx.T;
    const icon = ctx.icon;
    const esc = ctx.esc;
    const html = ctx.html || {};
    const view = ctx.view || { songs: [], total: 0, indexLocal: 0, canReorder: false };
    const qsig = `${(view.songs || []).map((s) => (s && s.uid) || '').join(',')}|${view.total || 0}|${view.indexLocal || 0}|${view.canReorder ? 1 : 0}|${view.focusUid || ''}|${expanded ? 1 : 0}`;
    const oldChat = ctx.oldChat || { draft: '', focus: false };
    const prevIdentity = body.querySelector('#tgIdentityBlock');
    dlg.classList.add('tg-bento-dialog');
    body.classList.add('tg-bento-body');
    let sig = '';
    let out = '';

    if (!T.role) {
      const inv = ctx.inviteMeta || '';
      sig = `idle|${ctx.netMode || 'cloud'}|${T.status || ''}|${T.statusType || ''}|${T.busy ? 1 : 0}|${ctx.meSig || ''}|${ctx.friendsSig || ''}|${inv}`;
      if (dlg.dataset.sig === sig) return;
      dlg.dataset.sig = sig;
      const oldInp = body.querySelector('#tgJoinCode');
      const keepVal = oldInp ? oldInp.value : '';
      const keepFocus = !!(oldInp && document.activeElement === oldInp);
      const invBlock = html.invite ? `<div class="tg-hero-invite">${html.invite}</div>` : '';
      out = `<div class="tg-bento tg-bento-idle">
        <div class="tg-bento-top">${html.me}${html.netSwitch || ''}</div>
        <div class="tg-bento-grid">
          <section class="tg-block tg-bento-card tg-span-7 tg-hero-card">
            <div class="tg-block-title">${icon('cupPhone')}<span>开启一起听</span><small class="tg-count">纸杯电话</small></div>
            <p class="tg-lead">一方创建房间，另一方输入房间码即可同步听歌。普通歌曲各自本机极高音质解析，VIP 歌曲由房主兜底传输。</p>
            ${invBlock}
            <div class="tg-status${html.statusCls || ''}" id="tgStatus">${esc(T.status || '')}</div>
          </section>
          <section class="tg-block tg-bento-card tg-span-5 tg-create-card">
            <div class="tg-block-title">${icon('wave')}<span>我是房主 · 创建房间</span></div>
            <p class="tg-hint tg-card-desc">好友同步听你播放的歌，共享队列、成员控制与断线重连；开启后自动切换共享音频输出。</p>
            <button class="tg-btn tg-btn-primary tg-card-cta" id="tgCreate" type="button" ${T.busy ? 'disabled' : ''}>${T.busy ? '正在准备…' : '创建一起听房间'}</button>
          </section>
          <section class="tg-block tg-bento-card tg-span-7 tg-join-card">
            <div class="tg-block-title">${icon('cupPhone')}<span>我是听众 · 输入房间码加入</span></div>
            <div class="tg-input-row">
              <input class="tg-code-input" id="tgJoinCode" type="text" maxlength="220" spellcheck="false" autocomplete="off" placeholder="6 位房间码 / 邀请链接" aria-label="房间码或邀请链接" style="letter-spacing:normal">
              <button class="tg-btn tg-btn-primary" id="tgJoin" type="button">加入</button>
            </div>
            <div class="tg-input-row" style="margin-top:8px;gap:8px">
              <input class="tg-code-input" id="tgJoinPass" type="password" maxlength="32" placeholder="房间密码（可选）" style="flex:1;letter-spacing:normal">
              <button class="tg-btn" id="tgPasteInvite" type="button">粘贴链接加入</button>
            </div>
          </section>
          <section class="tg-block tg-bento-card tg-span-5 tg-feature-card">
            <div class="tg-block-title">${icon('sliders')}<span>一起听功能</span></div>
            <div class="tg-feature-grid">
              <span>${icon('wave')}<b>极高音质</b><small>本机优先解析</small></span>
              <span>${icon('queue')}<b>点歌即播</b><small>左键点歌立即播放</small></span>
              <span>${icon('list')}<b>列表排序</b><small>拖动排序 · 右键下一首</small></span>
              <span>${icon('sliders')}<b>成员控制</b><small>切歌进度全同步</small></span>
            </div>
          </section>
          <section class="tg-block tg-bento-card tg-span-12 tg-friends-card">${html.friends || ''}</section>
        </div>
      </div>`;
      body.innerHTML = out;
      if (prevIdentity) body.appendChild(prevIdentity);
      const newInp = body.querySelector('#tgJoinCode');
      if (newInp && keepVal) newInp.value = keepVal;
      if (newInp && keepFocus) { try { newInp.focus(); newInp.setSelectionRange(newInp.value.length, newInp.value.length); } catch { /* ignore */ } }
      call('hydrateIcons', body);
      call('bindJoin');
      call('mountIdentity', body);
      return;
    }

    if (T.role === 'host') {
      const guests = ctx.guests || [];
      const guestSig = guests.map((g) => `${g.id || g.peerId}:${g.name || ''}`).join(',');
      const djSig = T.guestDj ? `dj:${T.guestDj.peerId}:${T.guestDj.song && T.guestDj.song.uid}:${T.guestDj.playing ? 1 : 0}` : '';
      sig = `host|${ctx.netMode || 'cloud'}|${T.room}|${guests.length}|${guestSig}|${ctx.curSig || ''}|${T.status || ''}|${T.statusType || ''}|${T.busy ? 1 : 0}|${ctx.settingsSig || ''}|${ctx.meSig || ''}|${ctx.friendsSig || ''}|${djSig}|${qsig}`;
      if (dlg.dataset.sig === sig) return;
      dlg.dataset.sig = sig;
      const guestText = guests.length ? `${guests.length} 位好友共听${guests.length === 1 ? ` · ${esc(guests[0].name || '听众')}` : ''}` : '';
      const statusHtml = guests.length
        ? `<div class="tg-status ok" id="tgStatus">${guestText ? guestText + ' · ' : ''}实时同步</div>`
        : `<div class="tg-waiting"><span class="tg-pulse-dot"><i></i><i></i><i></i></span><span>等待好友输入房间码或接收邀请…</span></div>`;
      const roomCard = `<section class="tg-block tg-bento-card tg-room-card tg-span-4">
        <div class="tg-block-title">${icon('cupPhone')}<span>房间与连接</span></div>
        <div class="tg-code-row"><span class="tg-code" id="tgRoomCode">${esc(T.room)}</span><button class="tg-copy" id="tgCopy" type="button" title="复制房间码">${icon('copy')}</button></div>
        <div class="tg-input-row tg-room-actions">
          <button class="tg-btn" id="tgCopyInvite" type="button" style="flex:1">复制邀请</button>
          <button class="tg-btn" id="tgToggleInviteQr" type="button" style="flex:1">二维码</button>
        </div>
        <div id="tgInviteQrWrap" style="display:none;margin-top:10px;text-align:center">
          <img id="tgInviteQr" width="168" height="168" alt="房间邀请二维码" style="border-radius:12px;background:#fff;padding:8px">
          <div class="tg-hint" style="margin-top:4px">${T.roomKey ? '邀请链接已内嵌加密密钥，扫码或点链接加入' : '扫码或点链接加入本房间'}</div>
        </div>
        <div class="tg-room-status-slot">${statusHtml}</div>
      </section>`;
      out = `<div class="tg-bento tg-bento-host">
        <div class="tg-bento-top">${html.me}${html.netSwitch || ''}</div>
        <div class="tg-bento-grid">
          ${roomCard}
          ${card(html.now || '', 'tg-span-4 tg-now-card-wrap')}
          ${card(html.members || '', 'tg-span-4 tg-members-card')}
          ${queueCardHTML(ctx)}
          ${card(html.hostSettings || '', 'tg-span-5 tg-settings-card')}
          ${card(html.chat || '', 'tg-span-7 tg-chat-card')}
          ${card(html.friends || '', 'tg-span-5 tg-friends-card')}
        </div>
        <div class="tg-foot tg-bento-foot">
          <span class="tg-hint">播放、进度实时同步；听众左键点歌立即播放，右键下一首。</span>
          <button class="tg-btn tg-btn-danger" id="tgLeave" type="button">关闭房间</button>
        </div>
      </div>`;
      const prevCodeEl = body.querySelector('#tgRoomCode');
      const prevRoomCard = prevCodeEl ? prevCodeEl.closest('.tg-bento-card') : null;
      body.innerHTML = out;
      if (prevIdentity) body.appendChild(prevIdentity);
      if (prevRoomCard) {
        const newCodeEl = body.querySelector('#tgRoomCode');
        const sameRoom = newCodeEl && String(newCodeEl.textContent || '').trim() === String(prevCodeEl.textContent || '').trim();
        if (sameRoom) {
          const newRoomCard = newCodeEl.closest('.tg-bento-card');
          if (newRoomCard) {
            const oldSlot = prevRoomCard.querySelector('.tg-room-status-slot');
            const newSlot = newRoomCard.querySelector('.tg-room-status-slot');
            newRoomCard.replaceWith(prevRoomCard);
            if (oldSlot && newSlot && oldSlot.parentNode) oldSlot.parentNode.replaceChild(newSlot, oldSlot);
          }
        }
      }
      call('hydrateIcons', body);
      call('afterChat', oldChat.draft, oldChat.focus);
      call('hydrateQr');
      call('mountIdentity', body);
      return;
    }

    if (!T.connected) {
      const isReconnect = !!T.everConnected;
      sig = `gwait|${isReconnect ? 1 : 0}|${T.room}|${T.status || ''}|${T.statusType || ''}|${T.peerName || ''}|${T.reconnectAttempt || 0}|${ctx.netMode || 'cloud'}|${ctx.guestLine || 'auto'}|${ctx.curSig || ''}|${ctx.meSig || ''}|${ctx.friendsSig || ''}|${qsig}`;
      if (dlg.dataset.sig === sig) return;
      dlg.dataset.sig = sig;
      out = `<div class="tg-bento tg-bento-guest tg-bento-wait">
        <div class="tg-bento-top">${html.me}${html.netSwitch || ''}</div>
        <div class="tg-bento-grid">
          <section class="tg-block tg-bento-card tg-span-7">
            <div class="tg-block-title">${icon('cupPhone')}<span>房间 ${esc(T.room)}</span></div>
            <div class="tg-waiting">${icon('loader', 'spin')}<span>${isReconnect ? '正在恢复与房主的连接…' : '正在连接房主…'}</span></div>
            <div class="tg-status${html.statusCls || ''}" id="tgStatus">${esc(T.status || (isReconnect ? '正在重新连接房主…' : '正在连接房主…'))}</div>
            ${lineSwitchHTML(ctx)}
            ${isReconnect ? `<div class="tg-reconnect-note">${T.reconnectAttempt ? `第 ${T.reconnectAttempt} 次重连 · ` : ''}短暂波动保持播放，恢复后按房主进度同步。</div>` : ''}
          </section>
          ${card(html.now || '', 'tg-span-5 tg-now-card-wrap')}
          <section class="tg-block tg-bento-card tg-span-12 tg-friends-card">${html.friends || ''}</section>
        </div>
        <div class="tg-foot tg-bento-foot">
          <span class="tg-hint">${isReconnect ? '可直接退出，回到本机播放。' : '请确认房主已开房且房间码正确。'}</span>
          <button class="tg-btn tg-btn-danger" id="tgLeave" type="button">${isReconnect ? '退出一起听' : '取消连接'}</button>
        </div>
      </div>`;
      body.innerHTML = out;
      if (prevIdentity) body.appendChild(prevIdentity);
      call('hydrateIcons', body);
      call('mountIdentity', body);
      return;
    }

    const s = ctx.settings || {};
    const hostName = ctx.hostName || '';
    const lq = ctx.lq || { cls: '', label: '', ms: 0, transport: '' };
    const djStateSig = T.selfDj ? 'self' : (T.state && T.state.dj ? `dj:${T.state.dj.name || ''}` : '');
    sig = `guest|${T.room}|${T.connected ? 1 : 0}|${T.hostOffline ? 1 : 0}|${hostName}|${ctx.curSig || ''}|${T.state ? (T.state.playing ? 1 : 0) : -1}|${T.status || ''}|${T.statusType || ''}|${ctx.settingsSig || ''}|${(T.members || []).length}|${ctx.meSig || ''}|${ctx.friendsSig || ''}|${djStateSig}|${lq.label}|${lq.ms}|${lq.transport}|${qsig}|${ctx.guestStatusText || ''}|${ctx.netMode || 'cloud'}|${ctx.guestLine || 'auto'}`;
    if (dlg.dataset.sig === sig) return;
    dlg.dataset.sig = sig;
    const statusText = T.hostOffline ? (T.status || '已暂停等待房主恢复…') : (T.status || (T.state && !T.state.playing ? '已连接房主 · 已暂停' : '已连接房主 · 同步播放'));
    const roomCard = `<section class="tg-block tg-bento-card tg-room-card tg-span-4">
      <div class="tg-block-title">${icon('cupPhone')}<span>房间与连接</span><small class="tg-count">${esc(T.room)}</small></div>
      <div class="tg-status${T.hostOffline ? '' : ' ok'}" id="tgStatus">${esc(statusText)}</div>
      <div class="tg-link-row ${lq.cls || ''}" id="tgLinkRow">
        <span class="tg-link-bars" aria-hidden="true"><i></i><i></i><i></i><i></i></span>
        <span class="tg-link-label">线路 ${esc(lq.label || '')}${lq.ms ? ` · ${lq.ms} ms` : ''} · ${esc(lq.transport || '')}</span>
        <button class="tg-link-sync" id="tgSyncNow" type="button" title="请房主补发当前歌曲与进度">重新同步</button>
      </div>
      ${lineSwitchHTML(ctx)}
      ${html.guestSettings || ''}
    </section>`;
    out = `<div class="tg-bento tg-bento-guest tg-bento-room">
      <div class="tg-bento-top">${html.me}${html.netSwitch || ''}</div>
      <div class="tg-bento-grid">
        ${roomCard}
        ${card(html.now || '', 'tg-span-4 tg-now-card-wrap')}
        ${card(html.members || '', 'tg-span-4 tg-members-card')}
        ${queueCardHTML(ctx)}
        ${card(html.chat || '', 'tg-span-5 tg-chat-card')}
        <section class="tg-block tg-bento-card tg-span-12 tg-friends-card">${html.friends || ''}</section>
      </div>
      <div class="tg-foot tg-bento-foot">
        <div class="tg-foot-lines">
          <span class="tg-hint" id="tgFootHint">${esc(html.footHint || '普通歌曲本机极高音质解析，VIP 歌曲由房主兜底传输；断线自动重连。')}</span>
          <span class="tg-guest-src" id="tgSrcStatus">${esc(html.guestStatusText || '')}</span>
        </div>
        <button class="tg-btn tg-btn-danger" id="tgLeave" type="button">退出一起听</button>
      </div>
    </div>`;
    body.innerHTML = out;
    if (prevIdentity) body.appendChild(prevIdentity);
    call('hydrateIcons', body);
    call('afterChat', oldChat.draft, oldChat.focus);
    call('mountIdentity', body);
  }

  return { render, isExpanded: () => expanded };
}
