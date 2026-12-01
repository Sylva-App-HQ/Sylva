/* ============================================================================
   SYLVA OFFLINE LOCAL P2P SYNC (WEBRTC), M1 SMART MERGE
   & OVERWRITE RESTORE SNAPSHOTS
   ============================================================================ */
(function initSylvaSyncAndHistory() {
  'use strict';

  const core = window.__SYLVA_CORE__;
  if (!core) {
    console.error('[Sylva Sync] Core bridge missing.');
    return;
  }

  const esc = core.escapeHTML;
  const CLIENT_ID = 'dev_' + Math.random().toString(36).slice(2, 10);
  const CHUNK_SIZE = 14000;
  const MAX_SNAPSHOTS = 30;

  /* --------------------------------------------------------------------------
     1. INDEXEDDB OVERWRITE BACKUP STORAGE
     -------------------------------------------------------------------------- */
  const HIST_DB_NAME = 'SylvaHistoryDB';
  const HIST_STORE = 'snapshots';

  function openHistoryDB() {
    return new Promise((resolve, reject) => {
      if (!window.indexedDB) return reject(new Error('IndexedDB unavailable'));
      const req = indexedDB.open(HIST_DB_NAME, 1);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(HIST_STORE)) {
          db.createObjectStore(HIST_STORE, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  function cloneState(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  async function saveOverwriteSnapshot(trigger = 'sync') {
    try {
      const st = core.getState();
      const db = await openHistoryDB();
      const record = {
        id: 'snap_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
        timestamp: Date.now(),
        trigger,
        state: cloneState(st)
      };
      await new Promise((resolve, reject) => {
        const tx = db.transaction(HIST_STORE, 'readwrite');
        tx.objectStore(HIST_STORE).put(record);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      await pruneOldSnapshots();
      return record;
    } catch (e) {
      return null;
    }
  }

  async function listSnapshots() {
    try {
      const db = await openHistoryDB();
      return await new Promise((resolve) => {
        const tx = db.transaction(HIST_STORE, 'readonly');
        const req = tx.objectStore(HIST_STORE).getAll();
        req.onsuccess = () => {
          const all = Array.isArray(req.result) ? req.result : [];
          all.sort((a, b) => b.timestamp - a.timestamp);
          resolve(all);
        };
        req.onerror = () => resolve([]);
      });
    } catch (e) {
      return [];
    }
  }

  async function deleteSnapshot(id) {
    try {
      const db = await openHistoryDB();
      await new Promise((resolve) => {
        const tx = db.transaction(HIST_STORE, 'readwrite');
        tx.objectStore(HIST_STORE).delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    } catch (e) {}
  }

  async function pruneOldSnapshots() {
    const all = await listSnapshots();
    if (all.length <= MAX_SNAPSHOTS) return;
    const toDrop = all.slice(MAX_SNAPSHOTS);
    for (const s of toDrop) await deleteSnapshot(s.id);
  }

  async function restoreFullWorkspace(snap) {
    if (!snap || !snap.state || !Array.isArray(snap.state.forests)) return;
    await saveOverwriteSnapshot('safety');
    const restored = cloneState(snap.state);
    core.setState(restored);
    core.commitLocalOnly();
    core.render();
    const activeF = core.getForest();
    if (activeF && activeF.trees && activeF.trees.length > 0) {
      core.centerOn(activeF.trees[0].x || 5000, activeF.trees[0].y || 5000);
    } else {
      core.centerOn(5000, 5000);
    }
    closeRestoreModal();
    core.showAppAlert(
      `Workspace restored to ${new Date(snap.timestamp).toLocaleString()}.`,
      'Workspace Restored'
    );
  }

  /* --------------------------------------------------------------------------
     2. M1 SMART MERGE ENGINE (TIMESTAMP-SAFE)
     -------------------------------------------------------------------------- */
  function isBlankDefaultForest(f) {
    return (
      f &&
      f.id === 'forest-1' &&
      (!f.trees || f.trees.length === 0) &&
      (f.title === 'My Workspace' || !f.title)
    );
  }

  function mergeWorkspaces(localSt, remoteSt) {
    const local = cloneState(localSt);
    const remote = cloneState(remoteSt);
    const localForests = Array.isArray(local.forests) ? local.forests : [];
    const remoteForests = Array.isArray(remote.forests) ? remote.forests : [];

    const hasRealRemote = remoteForests.some(f => !isBlankDefaultForest(f));
    const hasRealLocal = localForests.some(f => !isBlankDefaultForest(f));

    const mergedMap = new Map();
    localForests.forEach(f => {
      if (isBlankDefaultForest(f) && hasRealRemote && !hasRealLocal) return;
      mergedMap.set(f.id, f);
    });

    remoteForests.forEach(rf => {
      if (isBlankDefaultForest(rf) && hasRealLocal && !hasRealRemote) return;
      if (!mergedMap.has(rf.id)) {
        mergedMap.set(rf.id, rf);
        return;
      }

      const lf = mergedMap.get(rf.id);
      const rTime = rf.updatedAt || 0;
      const lTime = lf.updatedAt || 0;

      if (rTime > lTime) {
        lf.title = rf.title || lf.title;
        lf.hr = rf.hr ?? lf.hr;
        lf.budget = rf.budget ?? lf.budget;
        lf.cost = rf.cost ?? lf.cost;
        lf.deadline = rf.deadline ?? lf.deadline;
        lf.daysSpent = rf.daysSpent ?? lf.daysSpent;
        lf.updatedAt = rTime;
      }

      const treeMap = new Map((lf.trees || []).map(t => [t.id, t]));
      (rf.trees || []).forEach(rt => {
        if (!treeMap.has(rt.id)) {
          treeMap.set(rt.id, rt);
        } else {
          const lt = treeMap.get(rt.id);
          const rtTime = rt.updatedAt || 0;
          const ltTime = lt.updatedAt || 0;
          const rtNodes = (rt.nodes || []).length;
          const ltNodes = (lt.nodes || []).length;
          if (rtTime > ltTime || (rtTime === ltTime && rtNodes > ltNodes)) {
            treeMap.set(rt.id, rt);
          }
        }
      });
      lf.trees = Array.from(treeMap.values());
    });

    const mergedForests = Array.from(mergedMap.values());
    if (mergedForests.length === 0) {
      mergedForests.push({ id: 'forest-1', title: 'My Workspace', pinned: false, trees: [] });
    }

    local.forests = mergedForests;
    if (!local.forests.some(f => f.id === local.activeForestId)) {
      local.activeForestId = local.forests[0].id;
      local.activeTreeId = null;
      local.viewMode = 'forest';
    } else if (local.viewMode === 'tree') {
      const af = local.forests.find(f => f.id === local.activeForestId);
      if (!af || !(af.trees || []).some(t => t.id === local.activeTreeId)) {
        local.activeTreeId = null;
        local.viewMode = 'forest';
      }
    }
    return local;
  }

  /* --------------------------------------------------------------------------
     3. COMPACT OFFLINE SIGNAL ENCODING (NATIVE DEFLATE-RAW + BASE64URL)
     -------------------------------------------------------------------------- */
  function bytesToBase64Url(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function base64UrlToBytes(str) {
    let b64 = str.replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4) b64 += '=';
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }

  async function compressBytes(inputBytes) {
    const cs = new CompressionStream('deflate-raw');
    const writer = cs.writable.getWriter();
    writer.write(inputBytes);
    writer.close();
    const out = await new Response(cs.readable).arrayBuffer();
    return new Uint8Array(out);
  }

  async function decompressBytes(inputBytes) {
    const ds = new DecompressionStream('deflate-raw');
    const writer = ds.writable.getWriter();
    writer.write(inputBytes);
    writer.close();
    const out = await new Response(ds.readable).arrayBuffer();
    return new Uint8Array(out);
  }

  async function encodeSignal(roleChar, desc, groupName = '') {
    const payload = { t: desc.type, s: desc.sdp };
    if (groupName) payload.n = groupName;
    const rawBytes = new TextEncoder().encode(JSON.stringify(payload));
    if (typeof CompressionStream === 'function') {
      try {
        const zipped = await compressBytes(rawBytes);
        return `SYLVA-${roleChar}1-${bytesToBase64Url(zipped)}`;
      } catch (e) {}
    }
    return `SYLVA-${roleChar}0-${bytesToBase64Url(rawBytes)}`;
  }

  async function decodeSignal(rawText, expectedRoleChar) {
    const cleaned = String(rawText || '').replace(/\s+/g, '');
    const pCompressed = `SYLVA-${expectedRoleChar}1-`;
    const pPlain = `SYLVA-${expectedRoleChar}0-`;

    let jsonBytes;
    if (cleaned.startsWith(pCompressed)) {
      if (typeof DecompressionStream !== 'function') {
        throw new Error('This browser cannot decode compressed codes.');
      }
      jsonBytes = await decompressBytes(base64UrlToBytes(cleaned.slice(pCompressed.length)));
    } else if (cleaned.startsWith(pPlain)) {
      jsonBytes = base64UrlToBytes(cleaned.slice(pPlain.length));
    } else {
      throw new Error(
        expectedRoleChar === 'H'
          ? 'Expected a Host Code starting with SYLVA-H1- or SYLVA-H0-.'
          : 'Expected a Reply Code starting with SYLVA-R1- or SYLVA-R0-.'
      );
    }

    const parsed = JSON.parse(new TextDecoder().decode(jsonBytes));
    if (!parsed || !parsed.s) throw new Error('Malformed pairing code.');
    return {
      desc: {
        type: parsed.t || (expectedRoleChar === 'H' ? 'offer' : 'answer'),
        sdp: parsed.s
      },
      groupName: typeof parsed.n === 'string' ? parsed.n.trim() : ''
    };
  }

  /* --------------------------------------------------------------------------
     4. OFFLINE WEBRTC P2P SESSION & CHUNKED DATACHANNEL TRANSPORT
     -------------------------------------------------------------------------- */
  const session = {
    active: false,
    isHost: false,
    groupName: '',
    pc: null,
    dc: null,
    chunkBuffers: {},
    applyingRemote: false,
    lastRemoteSnapAt: 0
  };

  function cleanupPendingConnection() {
    if (session.dc) {
      session.dc.onopen = null;
      session.dc.onmessage = null;
      session.dc.onclose = null;
      try { session.dc.close(); } catch (e) {}
    }
    if (session.pc) {
      session.pc.onconnectionstatechange = null;
      session.pc.oniceconnectionstatechange = null;
      session.pc.ondatachannel = null;
      try { session.pc.close(); } catch (e) {}
    }
    session.pc = null;
    session.dc = null;
    session.chunkBuffers = {};
  }

  function disconnectSync(silent = false) {
    const wasActive = session.active;
    cleanupPendingConnection();
    session.active = false;
    session.isHost = false;
    session.groupName = '';
    updateSyncStatusUI();
    renderSyncPopout('menu');
    if (!silent && wasActive) {
      core.showAppAlert(
        'Disconnected from Group Sync. Your workspace remains safely saved locally.',
        'Disconnected'
      );
    }
  }

  function updateSyncStatusUI() {
    const statusWrap = document.getElementById('sync-status');
    if (!statusWrap) return;
    if (!session.active) {
      statusWrap.style.display = 'none';
      return;
    }
    statusWrap.style.display = 'block';
    statusWrap.innerHTML =
      `Connected to: <span id="sync-org-name" style="color:#38BDF8; font-weight:bold;">${esc(session.groupName || 'Group')}</span>`;
  }

  function waitForIceGathering(pc, timeoutMs = 2500) {
    return new Promise((resolve) => {
      if (pc.iceGatheringState === 'complete') return resolve();
      const timer = setTimeout(resolve, timeoutMs);
      pc.onicegatheringstatechange = () => {
        if (pc.iceGatheringState === 'complete') {
          clearTimeout(timer);
          resolve();
        }
      };
    });
  }

  function createLocalPeerConnection() {
    // Strictly 100% offline: zero STUN/TURN or external servers
    const pc = new RTCPeerConnection({ iceServers: [] });
    const handleDrop = () => {
      const st = pc.connectionState || pc.iceConnectionState;
      if (st === 'disconnected' || st === 'failed' || st === 'closed') {
        if (session.active) disconnectSync(false);
      }
    };
    pc.onconnectionstatechange = handleDrop;
    pc.oniceconnectionstatechange = handleDrop;
    return pc;
  }

  async function sendP2PMessage(obj) {
    if (!session.dc || session.dc.readyState !== 'open') return false;
    const raw = JSON.stringify(obj);
    if (raw.length <= CHUNK_SIZE) {
      session.dc.send(raw);
      return true;
    }
    const total = Math.ceil(raw.length / CHUNK_SIZE);
    const tid = 'tx_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    for (let i = 0; i < total; i++) {
      if (!session.dc || session.dc.readyState !== 'open') return false;
      while (session.dc.bufferedAmount > 262144) {
        await new Promise(r => setTimeout(r, 25));
      }
      session.dc.send(JSON.stringify({
        type: 'chunk',
        transferId: tid,
        index: i,
        total,
        payload: raw.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE)
      }));
    }
    return true;
  }

  async function applyIncomingState(remoteState, forceSnapshot = false) {
    const now = Date.now();
    if (forceSnapshot || now - session.lastRemoteSnapAt > 30000) {
      session.lastRemoteSnapAt = now;
      await saveOverwriteSnapshot('sync');
    }
    session.applyingRemote = true;
    const merged = mergeWorkspaces(core.getState(), remoteState);
    core.setState(merged);
    core.commitLocalOnly();
    core.render();
    session.applyingRemote = false;
    return merged;
  }

  async function handleIncomingP2PText(text) {
    let msg;
    try { msg = JSON.parse(text); } catch (e) { return; }

    if (msg.type === 'chunk') {
      const buf =
        session.chunkBuffers[msg.transferId] ||
        (session.chunkBuffers[msg.transferId] = { parts: new Array(msg.total), count: 0 });
      if (buf.parts[msg.index] === undefined) {
        buf.parts[msg.index] = msg.payload;
        buf.count++;
      }
      if (buf.count === msg.total) {
        const joined = buf.parts.join('');
        delete session.chunkBuffers[msg.transferId];
        handleIncomingP2PText(joined);
      }
      return;
    }

    if (msg.senderId === CLIENT_ID) return;

    // Initial handshake from Joining device -> Host merges & sends unified state back
    if (msg.type === 'sync_hello' && msg.state) {
      const merged = await applyIncomingState(msg.state, true);
      await sendP2PMessage({
        type: 'sync_merged',
        senderId: CLIENT_ID,
        groupName: session.groupName,
        state: cloneState(merged)
      });
      return;
    }

    // Joining device receives merged state from Host
    if (msg.type === 'sync_merged' && msg.state) {
      if (msg.groupName) {
        session.groupName = msg.groupName;
        updateSyncStatusUI();
      }
      await applyIncomingState(msg.state, true);
      return;
    }

    // Live edits after connection
    if (msg.type === 'sync_update' && msg.state) {
      await applyIncomingState(msg.state, false);
    }
  }

  function wireDataChannel(dc, isHost) {
    session.dc = dc;
    dc.onopen = async () => {
      session.active = true;
      session.isHost = isHost;
      updateSyncStatusUI();
      closeSyncModal();
      if (!isHost) {
        await sendP2PMessage({
          type: 'sync_hello',
          senderId: CLIENT_ID,
          state: cloneState(core.getState())
        });
      }
      core.showAppAlert(
        `Connected to: ${session.groupName || 'Group'}. Workspaces are now syncing automatically.`,
        'Group Connected'
      );
    };
    dc.onmessage = (e) => handleIncomingP2PText(e.data);
    dc.onclose = () => {
      if (session.active) disconnectSync(false);
    };
  }

  async function broadcastLocalState() {
    if (!session.active || session.applyingRemote) return;
    await sendP2PMessage({
      type: 'sync_update',
      senderId: CLIENT_ID,
      state: cloneState(core.getState())
    });
  }

  /* --------------------------------------------------------------------------
     5. GROUP SYNC POPOUT & RESTORE OVERWRITTEN POPUP UI
     -------------------------------------------------------------------------- */
  function closeSyncModal() {
    const m = document.getElementById('modal-sync-org');
    if (m) m.classList.remove('open');
  }

  function closeRestoreModal() {
    const m = document.getElementById('modal-restore-overwritten');
    if (m) m.classList.remove('open');
  }

  function copyToClipboard(textareaEl, btnEl) {
    if (!textareaEl || !textareaEl.value) return;
    const flash = () => {
      const orig = btnEl.innerText;
      btnEl.innerText = 'Copied';
      setTimeout(() => { btnEl.innerText = orig; }, 1400);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(textareaEl.value).then(flash).catch(() => {
        textareaEl.select();
        document.execCommand('copy');
        flash();
      });
    } else {
      textareaEl.select();
      document.execCommand('copy');
      flash();
    }
  }

  async function openRestoreOverwritten() {
    closeSyncModal();
    const modal = document.getElementById('modal-restore-overwritten');
    const listEl = document.getElementById('list-restore-overwritten');
    if (!modal || !listEl) return;

    const snaps = await listSnapshots();
    listEl.innerHTML = '';

    if (snaps.length === 0) {
      listEl.innerHTML =
        '<li style="padding:14px; text-align:center; color:var(--text-muted); font-size:12px;">No overwritten backups recorded yet.</li>';
    } else {
      snaps.forEach((snap) => {
        const li = document.createElement('li');
        li.className = 'directory-item';
        const stamp = new Date(snap.timestamp).toLocaleString();
        li.innerHTML = `
          <span style="font-weight:600; font-size:12.5px; color:var(--text-main);">${esc(stamp)}</span>
          <button class="btn btn-small btn-accent">Restore</button>`;
        li.onclick = () => {
          core.showAppAlert(
            `Restore your entire workspace to ${stamp}?\n\nYour current workspace will be saved as a backup first.`,
            'Confirm Restore',
            true,
            () => restoreFullWorkspace(snap)
          );
        };
        listEl.appendChild(li);
      });
    }

    modal.classList.add('open');
  }

  function renderSyncPopout(view = 'menu') {
    const body = document.getElementById('sync-popout-body');
    const title = document.getElementById('sync-popout-title');
    if (!body || !title) return;

    if (view === 'menu') {
      title.innerText = '🤝 Group Sync';
      if (session.active) {
        body.innerHTML = `
          <div style="text-align:center; font-size:12px; color:#38BDF8; font-weight:600; padding:4px 0;">
            Connected to: ${esc(session.groupName || 'Group')}
          </div>
          <button class="btn" id="btn-pop-disconnect" style="width:100%; border-color:#7F1D1D; color:#FCA5A5;">Disconnect</button>
          <button class="btn" id="btn-pop-restore" style="width:100%; border-color:#F59E0B; color:#F59E0B;">Restore Overwritten</button>`;

        document.getElementById('btn-pop-disconnect').onclick = () => disconnectSync(false);
        document.getElementById('btn-pop-restore').onclick = () => openRestoreOverwritten();
      } else {
        body.innerHTML = `
          <button class="btn btn-accent" id="btn-pop-host" style="width:100%;">Host Group</button>
          <button class="btn" id="btn-pop-join" style="width:100%; border-color:#38BDF8; color:#38BDF8;">Join Group</button>
          <button class="btn" id="btn-pop-restore" style="width:100%; border-color:#F59E0B; color:#F59E0B;">Restore Overwritten</button>`;

        document.getElementById('btn-pop-host').onclick = () => renderSyncPopout('host-name');
        document.getElementById('btn-pop-join').onclick = () => renderSyncPopout('join');
        document.getElementById('btn-pop-restore').onclick = () => openRestoreOverwritten();
      }
      return;
    }

    if (view === 'host-name') {
      title.innerText = 'Host Group';
      body.innerHTML = `
        <div class="field-group">
          <label>Group Name</label>
          <input type="text" id="inp-host-group-name" placeholder="e.g., Project Alpha" maxlength="60">
        </div>
        <div style="display:flex; gap:8px;">
          <button class="btn" id="btn-host-name-back" style="flex:1;">Back</button>
          <button class="btn btn-accent" id="btn-host-start" style="flex:2;">Generate Host Code</button>
        </div>`;

      const nameInput = document.getElementById('inp-host-group-name');
      const startBtn = document.getElementById('btn-host-start');

      const proceed = () => {
        const name = nameInput.value.trim();
        if (!name) {
          core.showAppAlert('Please enter a name for your group.', 'Group Name Required');
          return;
        }
        startHostFlow(name);
      };

      document.getElementById('btn-host-name-back').onclick = () => renderSyncPopout('menu');
      startBtn.onclick = proceed;
      nameInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          proceed();
        }
      });
      setTimeout(() => nameInput.focus(), 50);
      return;
    }

    if (view === 'host-pair') {
      title.innerText = `Host: ${session.groupName}`;
      body.innerHTML = `
        <div class="field-group">
          <label style="display:flex; justify-content:space-between; align-items:center;">
            <span>1. Send Host Code to other device</span>
            <button type="button" class="btn btn-small" id="btn-copy-host-code" style="height:22px;">Copy</button>
          </label>
          <textarea id="txt-host-code-out" rows="3" readonly placeholder="Generating code..." style="font-family:monospace; font-size:10.5px;"></textarea>
        </div>
        <div class="field-group">
          <label>2. Paste Reply Code from other device</label>
          <textarea id="txt-reply-code-in" rows="3" placeholder="SYLVA-R1-..." style="font-family:monospace; font-size:10.5px;"></textarea>
        </div>
        <div style="display:flex; gap:8px;">
          <button class="btn" id="btn-host-back" style="flex:1;">Back</button>
          <button class="btn btn-accent" id="btn-host-connect" style="flex:2;">Connect</button>
        </div>`;

      document.getElementById('btn-copy-host-code').onclick = (e) => {
        copyToClipboard(document.getElementById('txt-host-code-out'), e.currentTarget);
      };
      document.getElementById('btn-host-back').onclick = () => {
        if (!session.active) cleanupPendingConnection();
        renderSyncPopout('menu');
      };
      document.getElementById('btn-host-connect').onclick = async () => {
        if (!session.pc) return core.showAppAlert('Wait for the Host Code to finish generating.');
        const btn = document.getElementById('btn-host-connect');
        btn.disabled = true;
        btn.innerText = 'Connecting...';
        try {
          const decoded = await decodeSignal(document.getElementById('txt-reply-code-in').value, 'R');
          await session.pc.setRemoteDescription(decoded.desc);
        } catch (err) {
          btn.disabled = false;
          btn.innerText = 'Connect';
          core.showAppAlert(
            err.message || 'Invalid Reply Code. Make sure you pasted the full code.',
            'Invalid Code'
          );
        }
      };
      return;
    }

    if (view === 'join') {
      title.innerText = 'Join Group';
      body.innerHTML = `
        <div class="field-group">
          <label>1. Paste Host Code</label>
          <textarea id="txt-host-code-in" rows="3" placeholder="SYLVA-H1-..." style="font-family:monospace; font-size:10.5px;"></textarea>
        </div>
        <div style="display:flex; gap:8px;">
          <button class="btn" id="btn-join-back" style="flex:1;">Back</button>
          <button class="btn btn-accent" id="btn-gen-reply" style="flex:2;">Generate Reply Code</button>
        </div>
        <div id="join-reply-wrap" style="display:none; flex-direction:column; gap:8px;">
          <div class="field-group">
            <label style="display:flex; justify-content:space-between; align-items:center;">
              <span>2. Send Reply Code back to Host</span>
              <button type="button" class="btn btn-small" id="btn-copy-reply-code" style="height:22px;">Copy</button>
            </label>
            <textarea id="txt-reply-code-out" rows="3" readonly style="font-family:monospace; font-size:10.5px;"></textarea>
          </div>
          <div style="font-size:11px; color:var(--accent); text-align:center;">Waiting for Host to connect...</div>
        </div>`;

      document.getElementById('btn-join-back').onclick = () => {
        if (!session.active) cleanupPendingConnection();
        renderSyncPopout('menu');
      };
      document.getElementById('btn-copy-reply-code').onclick = (e) => {
        copyToClipboard(document.getElementById('txt-reply-code-out'), e.currentTarget);
      };
      document.getElementById('btn-gen-reply').onclick = async () => {
        const rawOffer = document.getElementById('txt-host-code-in').value;
        const btn = document.getElementById('btn-gen-reply');
        btn.disabled = true;
        btn.innerText = 'Generating...';

        try {
          cleanupPendingConnection();
          const decoded = await decodeSignal(rawOffer, 'H');
          const pc = createLocalPeerConnection();
          session.pc = pc;
          session.isHost = false;
          session.groupName = decoded.groupName || 'Group';

          pc.ondatachannel = (ev) => wireDataChannel(ev.channel, false);

          await pc.setRemoteDescription(decoded.desc);
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          await waitForIceGathering(pc, 2500);

          const replyCode = await encodeSignal('R', pc.localDescription);
          document.getElementById('txt-reply-code-out').value = replyCode;
          document.getElementById('join-reply-wrap').style.display = 'flex';
        } catch (err) {
          core.showAppAlert(
            err.message || 'Invalid Host Code. Make sure you pasted the full code.',
            'Invalid Code'
          );
        } finally {
          btn.disabled = false;
          btn.innerText = 'Generate Reply Code';
        }
      };
    }
  }

  async function startHostFlow(groupName) {
    session.groupName = groupName;
    renderSyncPopout('host-pair');
    const outBox = document.getElementById('txt-host-code-out');
    try {
      cleanupPendingConnection();
      const pc = createLocalPeerConnection();
      const dc = pc.createDataChannel('sylva-sync', { ordered: true });
      session.pc = pc;
      session.isHost = true;
      wireDataChannel(dc, true);

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await waitForIceGathering(pc, 2500);

      const hostCode = await encodeSignal('H', pc.localDescription, groupName);
      if (outBox) outBox.value = hostCode;
    } catch (err) {
      cleanupPendingConnection();
      session.groupName = '';
      renderSyncPopout('menu');
      core.showAppAlert('Could not start local P2P session on this browser.', 'P2P Error');
    }
  }

  function injectUI() {
    // 1. Clean Group Sync Popout (#modal-sync-org)
    const syncModal = document.getElementById('modal-sync-org');
    if (syncModal) {
      syncModal.style.zIndex = '10004';
      syncModal.innerHTML = `
        <div class="modal-card" style="width: 380px; max-width: 92vw; max-height: 90vh;">
          <div class="modal-header">
            <h3 id="sync-popout-title" style="color:#38BDF8;">🤝 Group Sync</h3>
            <button class="btn btn-small" id="btn-close-sync-popout">×</button>
          </div>
          <div class="modal-body" id="sync-popout-body" style="gap: 10px;"></div>
        </div>`;

      document.getElementById('btn-close-sync-popout').onclick = () => {
        if (!session.active) cleanupPendingConnection();
        closeSyncModal();
      };
    }

    // 2. Clean Restore Overwritten Popup
    const restoreModal = document.createElement('div');
    restoreModal.className = 'modal-overlay';
    restoreModal.id = 'modal-restore-overwritten';
    restoreModal.style.zIndex = '10005';
    restoreModal.innerHTML = `
      <div class="modal-card" style="width: 400px; max-width: 92vw; max-height: 85vh;">
        <div class="modal-header">
          <h3 style="color:#F59E0B;">Restore Overwritten</h3>
          <button class="btn btn-small" id="btn-close-restore-overwritten">×</button>
        </div>
        <div class="modal-body" style="gap: 8px;">
          <ul class="directory-list" id="list-restore-overwritten" style="max-height: 55vh; overflow-y: auto; gap: 6px;"></ul>
        </div>
      </div>`;
    document.body.appendChild(restoreModal);

    document.getElementById('btn-close-restore-overwritten').onclick = closeRestoreModal;

    // 3. Wire Nursery's existing "Sync w/ or Create Group" button
    const syncBtn = document.getElementById('btn-sync-org');
    if (syncBtn) {
      syncBtn.addEventListener('click', () => {
        document.getElementById('drawer-right').classList.remove('open');
        renderSyncPopout('menu');
        document.getElementById('modal-sync-org').classList.add('open');
      });
    }
  }

  /* --------------------------------------------------------------------------
     6. PUBLIC HOOK FOR CORE saveData()
     -------------------------------------------------------------------------- */
  let broadcastDebounce = null;

  window.__SYLVA_SYNC__ = {
    onLocalSave: () => {
      if (!session.active || session.applyingRemote) return;
      clearTimeout(broadcastDebounce);
      broadcastDebounce = setTimeout(() => broadcastLocalState(), 250);
    },
    disconnectSync
  };

  injectUI();
  updateSyncStatusUI();
})();