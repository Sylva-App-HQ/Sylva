/* ============================================================================
   SYLVA HYBRID SYNC (1C: P2P WEBRTC + ENTERPRISE WS), DUAL AUTH (P2),
   SMART MERGE (M1) & INDEXEDDB STATE LOGGER / VERSION RESTORE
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
  const MAX_AUTO_SNAPSHOTS = 40;

  /* --------------------------------------------------------------------------
     1. INDEXEDDB STATE LOGGER & VERSION RESTORE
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

  function countWorkspaceStats(st) {
    const forests = Array.isArray(st?.forests) ? st.forests : [];
    let trees = 0, nodes = 0;
    forests.forEach(f => {
      const fTrees = Array.isArray(f.trees) ? f.trees : [];
      trees += fTrees.length;
      fTrees.forEach(t => {
        nodes += Array.isArray(t.nodes) ? t.nodes.filter(n => !n.harvested).length : 0;
      });
    });
    return { forests: forests.length, trees, nodes };
  }

  async function saveSnapshot(label, trigger = 'auto', pinned = false) {
    try {
      const st = core.getState();
      const db = await openHistoryDB();
      const stats = countWorkspaceStats(st);
      const record = {
        id: 'snap_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
        timestamp: Date.now(),
        label: String(label || 'Automatic Checkpoint').trim(),
        trigger,
        pinned: !!pinned,
        stats,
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
    const unpinned = all.filter(s => !s.pinned);
    if (unpinned.length <= MAX_AUTO_SNAPSHOTS) return;
    const toDrop = unpinned.slice(MAX_AUTO_SNAPSHOTS);
    for (const s of toDrop) await deleteSnapshot(s.id);
  }

  async function restoreFullWorkspace(snap) {
    if (!snap || !snap.state || !Array.isArray(snap.state.forests)) return;
    await saveSnapshot('Safety backup before Full Restore', 'safety');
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
    closeHistoryModal();
    core.showAppAlert(`Workspace restored to "${snap.label}" (${new Date(snap.timestamp).toLocaleString()}).\n\nYour previous state was automatically saved as a safety snapshot.`, 'Restored');
  }

  async function restoreSingleForest(snap, forestId) {
    const srcForest = (snap?.state?.forests || []).find(f => f.id === forestId);
    if (!srcForest) return;
    await saveSnapshot(`Safety backup before restoring Forest "${srcForest.title}"`, 'safety');
    const st = core.getState();
    const copy = cloneState(srcForest);
    copy.updatedAt = Date.now();
    const idx = st.forests.findIndex(f => f.id === copy.id);
    if (idx >= 0) st.forests[idx] = copy;
    else st.forests.push(copy);
    st.activeForestId = copy.id;
    st.activeTreeId = null;
    st.viewMode = 'forest';
    core.commitLocalOnly();
    core.render();
    if (copy.trees && copy.trees.length > 0) core.centerOn(copy.trees[0].x || 5000, copy.trees[0].y || 5000);
    else core.centerOn(5000, 5000);
    closeHistoryModal();
    core.showAppAlert(`Forest "${copy.title}" restored from ${new Date(snap.timestamp).toLocaleString()}.`, 'Forest Restored');
  }

  async function restoreSingleTree(snap, forestId, treeId) {
    const srcForest = (snap?.state?.forests || []).find(f => f.id === forestId);
    const srcTree = (srcForest?.trees || []).find(t => t.id === treeId);
    if (!srcTree) return;
    await saveSnapshot(`Safety backup before restoring Tree "${srcTree.title}"`, 'safety');
    const st = core.getState();
    let targetForest = st.forests.find(f => f.id === forestId) || core.getForest();
    if (!targetForest) {
      targetForest = { id: forestId, title: srcForest.title || 'Restored Forest', pinned: false, trees: [] };
      st.forests.push(targetForest);
    }
    const copy = cloneState(srcTree);
    copy.updatedAt = Date.now();
    const idx = (targetForest.trees || []).findIndex(t => t.id === copy.id);
    if (idx >= 0) targetForest.trees[idx] = copy;
    else targetForest.trees.push(copy);

    st.activeForestId = targetForest.id;
    st.activeTreeId = copy.id;
    st.viewMode = 'tree';
    core.commitLocalOnly();
    core.render();
    const root = (copy.nodes || []).find(n => n.type === 'trunk') || (copy.nodes || [])[0];
    if (root) core.centerOn(root.x || 5000, root.y || 5000);
    closeHistoryModal();
    core.showAppAlert(`Tree "${copy.title}" restored into "${targetForest.title}" from ${new Date(snap.timestamp).toLocaleString()}.`, 'Tree Restored');
  }

  // Periodic background checkpoint (every 5 min if dirty) + destructive action hooks
  let dirtySinceLastAutoSnap = false;
  let lastRemoteAutoSnapAt = 0;

  setInterval(() => {
    if (dirtySinceLastAutoSnap) {
      dirtySinceLastAutoSnap = false;
      saveSnapshot('Auto-Save Checkpoint', 'auto');
    }
  }, 5 * 60 * 1000);

  function hookDestructiveSnapshots() {
    const hooks = [
      ['btn-harvest-main', 'Before Harvest'],
      ['btn-action-prune', 'Before Prune Tree'],
      ['btn-delete-forest', 'Before Delete Forest'],
      ['btn-delete-tree', 'Before Delete Tree'],
      ['btn-load-forest', 'Before Load Forest'],
      ['btn-load-tree', 'Before Load Tree']
    ];
    hooks.forEach(([id, label]) => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('click', () => { saveSnapshot(label, 'auto'); }, { capture: true });
    });
  }

  /* --------------------------------------------------------------------------
     2. M1 SMART MERGE ENGINE (TIMESTAMP-SAFE, NEVER WIPES WITH BLANK WORKSPACE)
     -------------------------------------------------------------------------- */
  function isBlankDefaultForest(f) {
    return f && f.id === 'forest-1' && (!f.trees || f.trees.length === 0) && (f.title === 'My Workspace' || !f.title);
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

      // Merge forest metadata by newest timestamp
      if (rTime > lTime) {
        lf.title = rf.title || lf.title;
        lf.hr = rf.hr ?? lf.hr;
        lf.budget = rf.budget ?? lf.budget;
        lf.cost = rf.cost ?? lf.cost;
        lf.deadline = rf.deadline ?? lf.deadline;
        lf.daysSpent = rf.daysSpent ?? lf.daysSpent;
        lf.updatedAt = rTime;
      }

      // Merge trees by id, selecting the newer updatedAt (tie-break by node count)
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
     3. SYNC SESSION STATE & CHUNKED TRANSPORT (P2P WEBRTC + ENTERPRISE WS)
     -------------------------------------------------------------------------- */
  const session = {
    active: false,
    mode: null,          // 'p2p' | 'server'
    isHost: false,
    role: 'admin',       // 'admin' | 'viewer' (P2)
    label: '',
    orgCode: '',
    serverUrl: '',
    joinHash: '',
    adminHash: '',
    expectedJoinHash: '',
    expectedAdminHash: '',
    scope: 'all',        // 'all' | 'active_forest'
    initialSyncDone: false,
    viewerNoticeShown: false,
    pc: null,
    dc: null,
    ws: null,
    chunkBuffers: {},
    applyingRemote: false
  };

  async function hashRoomSecret(scopeKey, rawPass) {
    if (!rawPass) return '';
    return await core.sha256Hex(`SYLVA_SYNC_V1:${scopeKey}:${rawPass}`);
  }

  function buildOutgoingState() {
    const st = cloneState(core.getState());
    if (session.mode === 'p2p' && session.scope === 'active_forest') {
      const active = (st.forests || []).find(f => f.id === st.activeForestId) || st.forests[0];
      return {
        ...st,
        forests: active ? [active] : [],
        activeForestId: active ? active.id : null
      };
    }
    return st;
  }

  function updateSyncStatusUI() {
    const statusWrap = document.getElementById('sync-status');
    const nameSpan = document.getElementById('sync-org-name');
    const unlockBtn = document.getElementById('btn-sync-unlock-inline');
    const discBtn = document.getElementById('btn-sync-disc-inline');
    if (!statusWrap || !nameSpan) return;

    if (!session.active) {
      statusWrap.style.display = 'none';
      return;
    }

    statusWrap.style.display = 'flex';
    const modeIcon = session.mode === 'p2p' ? '📡 P2P' : '🏢 Server';
    const roleTag = session.role === 'admin' ? '✏️ Edit' : '👁️ Read-Only';
    nameSpan.innerText = `${modeIcon}: ${session.label} (${roleTag})`;
    nameSpan.style.color = session.role === 'admin' ? '#10B981' : '#F59E0B';
    if (unlockBtn) unlockBtn.style.display = session.role === 'viewer' ? 'inline-flex' : 'none';
    if (discBtn) discBtn.style.display = 'inline-flex';
  }

  function disconnectSync(silent = false) {
    if (session.dc) { try { session.dc.close(); } catch (e) {} }
    if (session.pc) { try { session.pc.close(); } catch (e) {} }
    if (session.ws) { try { session.ws.close(); } catch (e) {} }
    session.active = false;
    session.mode = null;
    session.isHost = false;
    session.role = 'admin';
    session.label = '';
    session.pc = null;
    session.dc = null;
    session.ws = null;
    session.chunkBuffers = {};
    session.initialSyncDone = false;
    session.viewerNoticeShown = false;
    updateSyncStatusUI();
    if (!silent) core.showAppAlert('Disconnected from Group Sync. Your workspace remains safely saved locally.', 'Sync Disconnected');
  }

  // Real backpressure-aware WebRTC DataChannel chunk transmitter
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

  function handleIncomingP2PText(text) {
    let msg;
    try { msg = JSON.parse(text); } catch (e) { return; }

    if (msg.type === 'chunk') {
      const buf = session.chunkBuffers[msg.transferId] || (session.chunkBuffers[msg.transferId] = { parts: new Array(msg.total), count: 0 });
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

    // Host receives Peer auth request
    if (msg.type === 'auth_req' && session.isHost) {
      if (session.expectedJoinHash && msg.joinHash !== session.expectedJoinHash) {
        sendP2PMessage({ type: 'auth_res', ok: false, reason: 'Incorrect Join Password.' });
        setTimeout(() => disconnectSync(true), 250);
        return;
      }
      const peerRole = (!session.expectedAdminHash || msg.adminHash === session.expectedAdminHash) ? 'admin' : 'viewer';
      session.peerRole = peerRole;
      sendP2PMessage({ type: 'auth_res', ok: true, role: peerRole, roomLabel: session.label });
      sendP2PMessage({ type: 'sync_init', state: buildOutgoingState(), senderId: CLIENT_ID, updatedAt: Date.now() });
      session.active = true;
      session.initialSyncDone = true;
      updateSyncStatusUI();
      document.getElementById('modal-sync-org').classList.remove('open');
      core.showAppAlert(`Peer paired successfully (${peerRole === 'admin' ? 'Edit Access' : 'Read-Only Viewer'}). Initial snapshot sent!`, 'P2P Connected');
      return;
    }

    // Peer receives Host auth result
    if (msg.type === 'auth_res' && !session.isHost) {
      if (!msg.ok) {
        disconnectSync(true);
        core.showAppAlert(msg.reason || 'Authentication rejected by Host.', 'Access Denied');
        return;
      }
      session.active = true;
      session.role = msg.role || 'viewer';
      session.label = msg.roomLabel || 'Direct Peer';
      updateSyncStatusUI();
      document.getElementById('modal-sync-org').classList.remove('open');
      return;
    }

    // Host receives Admin Password elevation request from Read-Only Peer
    if (msg.type === 'elevate_req' && session.isHost) {
      const ok = !session.expectedAdminHash || msg.adminHash === session.expectedAdminHash;
      if (ok) session.peerRole = 'admin';
      sendP2PMessage({ type: 'elevate_res', ok, role: ok ? 'admin' : 'viewer', reason: ok ? '' : 'Incorrect Admin Password.' });
      return;
    }

    // Peer receives elevation result
    if (msg.type === 'elevate_res' && !session.isHost) {
      document.getElementById('modal-sync-auth').classList.remove('open');
      if (msg.ok) {
        session.role = 'admin';
        updateSyncStatusUI();
        core.showAppAlert('Admin edit access unlocked for this session! Push your current local changes to the group now?', 'Edit Unlocked', true, () => {
          broadcastLocalState();
        });
      } else {
        core.showAppAlert(msg.reason || 'Incorrect Admin Password.', 'Authorization Failed');
      }
      return;
    }

    if (msg.type === 'pull_req') {
      sendP2PMessage({ type: 'sync_update', state: buildOutgoingState(), senderId: CLIENT_ID, updatedAt: Date.now() });
      return;
    }

    if (msg.type === 'sync_init' && msg.state) {
      openSyncMergeModal(msg.state, 'Direct P2P Host');
      return;
    }

    if (msg.type === 'sync_update' && msg.state) {
      if (session.isHost && session.peerRole !== 'admin') return; // Enforce P2 read-only on Host
      applyLiveIncomingState(msg.state);
    }
  }

  async function applyLiveIncomingState(remoteState) {
    const now = Date.now();
    if (now - lastRemoteAutoSnapAt > 60000) {
      lastRemoteAutoSnapAt = now;
      await saveSnapshot(`Before live sync update (${session.label})`, 'sync');
    }
    session.applyingRemote = true;
    const merged = mergeWorkspaces(core.getState(), remoteState);
    core.setState(merged);
    core.commitLocalOnly();
    core.render();
    session.applyingRemote = false;
  }

  async function broadcastLocalState() {
    if (!session.active || session.applyingRemote) return;
    if (session.role !== 'admin') {
      if (!session.viewerNoticeShown) {
        session.viewerNoticeShown = true;
        core.showAppAlert('You are connected in Read-Only mode. Your edits are saved locally on this device but not broadcast to the group.\n\nClick "Unlock Edit" in Nursery to authorize with the Admin Password.', 'Read-Only Session');
      }
      return;
    }
    const payloadState = buildOutgoingState();
    if (session.mode === 'p2p') {
      await sendP2PMessage({ type: 'sync_update', state: payloadState, senderId: CLIENT_ID, updatedAt: Date.now() });
    } else if (session.mode === 'server' && session.ws && session.ws.readyState === 1) {
      session.ws.send(JSON.stringify({
        type: 'broadcast_state',
        orgCode: session.orgCode,
        adminHash: session.adminHash,
        senderId: CLIENT_ID,
        updatedAt: Date.now(),
        state: payloadState
      }));
    }
  }

  /* --------------------------------------------------------------------------
     4. M1 INITIAL JOIN MERGE MODAL (PULL / SMART MERGE / PUSH AS HOST)
     -------------------------------------------------------------------------- */
  function openSyncMergeModal(remoteState, sourceName) {
    const modal = document.getElementById('modal-sync-merge');
    const localStats = countWorkspaceStats(core.getState());
    const remoteStats = countWorkspaceStats(remoteState);

    document.getElementById('merge-summary-text').innerHTML = `
      <div style="margin-bottom:8px;">Connected to <strong>${esc(sourceName)}</strong>. Choose how to synchronize:</div>
      <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px; font-size:11.5px; text-align:left;">
        <div style="background:var(--bg-canvas); border:1px solid var(--border-subtle); border-radius:6px; padding:8px;">
          <div style="color:var(--accent); font-weight:700; margin-bottom:4px;">📱 This Device</div>
          <div>${localStats.forests} Forest(s) • ${localStats.trees} Tree(s) • ${localStats.nodes} Node(s)</div>
        </div>
        <div style="background:var(--bg-canvas); border:1px solid var(--border-subtle); border-radius:6px; padding:8px;">
          <div style="color:#38BDF8; font-weight:700; margin-bottom:4px;">🌐 Group Snapshot</div>
          <div>${remoteStats.forests} Forest(s) • ${remoteStats.trees} Tree(s) • ${remoteStats.nodes} Node(s)</div>
        </div>
      </div>
      <div style="font-size:11px; color:var(--text-muted); margin-top:8px;">An automatic restore snapshot of your current workspace will be logged in Version History before applying changes.</div>`;

    const btnPush = document.getElementById('btn-merge-push');
    btnPush.style.display = session.role === 'admin' ? 'inline-flex' : 'none';

    document.getElementById('btn-merge-pull').onclick = async () => {
      await saveSnapshot(`Before Pull from ${sourceName}`, 'sync');
      session.applyingRemote = true;
      core.setState(cloneState(remoteState));
      core.commitLocalOnly();
      core.render();
      const af = core.getForest();
      if (af && af.trees && af.trees.length > 0) core.centerOn(af.trees[0].x || 5000, af.trees[0].y || 5000);
      session.applyingRemote = false;
      session.initialSyncDone = true;
      modal.classList.remove('open');
    };

    document.getElementById('btn-merge-smart').onclick = async () => {
      await saveSnapshot(`Before Smart Merge with ${sourceName}`, 'sync');
      session.applyingRemote = true;
      const merged = mergeWorkspaces(core.getState(), remoteState);
      core.setState(merged);
      core.commitLocalOnly();
      core.render();
      const af = core.getForest();
      if (af && af.trees && af.trees.length > 0) core.centerOn(af.trees[0].x || 5000, af.trees[0].y || 5000);
      session.applyingRemote = false;
      session.initialSyncDone = true;
      modal.classList.remove('open');
      if (session.role === 'admin') await broadcastLocalState();
    };

    btnPush.onclick = async () => {
      await saveSnapshot(`Host Push to ${sourceName}`, 'sync');
      session.initialSyncDone = true;
      modal.classList.remove('open');
      await broadcastLocalState();
      core.showAppAlert('Your local workspace was pushed to the group.', 'Pushed');
    };

    modal.classList.add('open');
  }

  /* --------------------------------------------------------------------------
     5. WEBRTC HANDSHAKE HELPERS (TAB 1: DIRECT P2P)
     -------------------------------------------------------------------------- */
  function waitForIceGathering(pc, timeoutMs = 2500) {
    return new Promise((resolve) => {
      if (pc.iceGatheringState === 'complete') return resolve();
      const timer = setTimeout(resolve, timeoutMs);
      pc.onicegatheringstatechange = () => {
        if (pc.iceGatheringState === 'complete') { clearTimeout(timer); resolve(); }
      };
    });
  }

  function encodeSignal(prefix, obj) {
    const json = JSON.stringify(obj);
    const bytes = new TextEncoder().encode(json);
    let bin = '';
    bytes.forEach(b => bin += String.fromCharCode(b));
    return prefix + btoa(bin);
  }

  function decodeSignal(rawText, expectedPrefix) {
    const cleaned = String(rawText || '').trim();
    if (!cleaned.startsWith(expectedPrefix)) throw new Error(`Code must start with ${expectedPrefix}`);
    const bin = atob(cleaned.slice(expectedPrefix.length));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return JSON.parse(new TextDecoder().decode(bytes));
  }

  function createPeerConnection(allowInternetStun) {
    const iceServers = allowInternetStun ? [{ urls: 'stun:stun.l.google.com:19302' }] : [];
    const pc = new RTCPeerConnection({ iceServers });
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'disconnected' || pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        if (session.active && session.mode === 'p2p') disconnectSync(false);
      }
    };
    return pc;
  }

  /* --------------------------------------------------------------------------
     6. ENTERPRISE WEBSOCKET CLIENT (TAB 2: TEAM / ENTERPRISE SERVER)
     -------------------------------------------------------------------------- */
  function normalizeWsUrl(rawUrl) {
    const u = String(rawUrl || '').trim();
    if (!u) return '';
    if (u.startsWith('http://')) return 'ws://' + u.slice(7);
    if (u.startsWith('https://')) return 'wss://' + u.slice(8);
    if (!u.startsWith('ws://') && !u.startsWith('wss://')) {
      const proto = location.protocol === 'https:' ? 'wss://' : 'ws://';
      return proto + u;
    }
    return u;
  }

  function detectDefaultServerUrl() {
    const saved = localStorage.getItem('sylva_last_server_url');
    if (saved) return saved;
    const h = location.hostname;
    if (h && h !== 'sylvatree.com' && !h.endsWith('.github.io') && location.protocol !== 'file:') {
      return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`;
    }
    return '';
  }

  async function connectEnterpriseServer(rawUrl, rawOrgCode, joinPass, adminPass, createMode) {
    const wsUrl = normalizeWsUrl(rawUrl);
    const orgCode = String(rawOrgCode || '').trim().toUpperCase();
    if (!wsUrl) return core.showAppAlert('Please enter your Enterprise Server URL (e.g., ws://192.168.1.50:8080 or wss://sylva.yourdomain.com).', 'Server URL Required');
    if (!orgCode) return core.showAppAlert('Please enter a Group Code.', 'Group Code Required');

    disconnectSync(true);
    localStorage.setItem('sylva_last_server_url', wsUrl);
    localStorage.setItem('sylva_last_org_code', orgCode);

    const joinHash = await hashRoomSecret(orgCode, joinPass);
    const adminHash = await hashRoomSecret(orgCode + ':ADMIN', adminPass);

    let ws;
    try {
      ws = new WebSocket(wsUrl);
    } catch (err) {
      return core.showAppAlert(`Invalid WebSocket URL: ${wsUrl}`, 'Connection Error');
    }

    session.mode = 'server';
    session.ws = ws;
    session.orgCode = orgCode;
    session.serverUrl = wsUrl;
    session.label = orgCode;
    session.joinHash = joinHash;
    session.adminHash = adminHash;
    session.initialSyncDone = false;

    const statusLine = document.getElementById('ws-connect-status');
    if (statusLine) { statusLine.style.display = 'block'; statusLine.innerText = `Connecting to ${wsUrl}...`; }

    ws.onopen = () => {
      ws.send(JSON.stringify({
        type: 'join',
        orgCode,
        joinHash,
        adminHash,
        createIfMissing: !!createMode,
        clientId: CLIENT_ID
      }));
      session.active = true;
      session.role = 'admin';
      updateSyncStatusUI();
      if (statusLine) statusLine.innerText = `Connected to ${orgCode}. Checking room state...`;
      document.getElementById('modal-sync-org').classList.remove('open');

      // If server sends no existing state within 800ms (e.g. brand-new room or current v1 relay), mark ready
      setTimeout(() => {
        if (session.active && session.mode === 'server' && !session.initialSyncDone) {
          session.initialSyncDone = true;
          if (createMode) {
            broadcastLocalState();
            core.showAppAlert(`Group "${orgCode}" created and synced on ${wsUrl}.`, 'Enterprise Group Ready');
          } else {
            core.showAppAlert(`Joined Group "${orgCode}" on ${wsUrl}. Waiting for peer updates or push your workspace when ready.`, 'Connected');
          }
        }
      }, 800);
    };

    ws.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch (e) { return; }

      if (msg.type === 'auth_error') {
        disconnectSync(true);
        core.showAppAlert(msg.message || 'Authentication failed.', 'Access Denied');
        return;
      }
      if (msg.type === 'joined') {
        session.active = true;
        session.role = msg.role || 'admin';
        updateSyncStatusUI();
        if (msg.state) {
          openSyncMergeModal(msg.state, `Group ${orgCode}`);
        } else {
          session.initialSyncDone = true;
          if (session.role === 'admin' && createMode) broadcastLocalState();
          core.showAppAlert(`Connected to Group "${orgCode}" (${session.role === 'admin' ? 'Edit Access' : 'Read-Only'}).`, 'Connected');
        }
        return;
      }
      if (msg.type === 'elevated') {
        document.getElementById('modal-sync-auth').classList.remove('open');
        if (msg.ok) {
          session.role = 'admin';
          updateSyncStatusUI();
          core.showAppAlert('Admin edit access unlocked! Push your local changes now?', 'Edit Unlocked', true, () => broadcastLocalState());
        } else {
          core.showAppAlert(msg.message || 'Incorrect Admin Password.', 'Authorization Failed');
        }
        return;
      }
      if (msg.type === 'sync_state' && msg.state) {
        if (msg.senderId && msg.senderId === CLIENT_ID) return;
        if (!session.initialSyncDone) {
          openSyncMergeModal(msg.state, `Group ${orgCode}`);
        } else {
          applyLiveIncomingState(msg.state);
        }
      }
    };

    ws.onerror = () => {
      if (statusLine) statusLine.innerText = `Could not reach ${wsUrl}.`;
      if (!session.initialSyncDone) {
        disconnectSync(true);
        core.showAppAlert(`Could not connect to Enterprise Server at:\n${wsUrl}\n\nVerify the server is running and reachable on your network.`, 'Connection Failed');
      }
    };

    ws.onclose = () => {
      if (session.active && session.mode === 'server') {
        disconnectSync(false);
      }
    };
  }

  /* --------------------------------------------------------------------------
     7. BUILD HYBRID SYNC MODAL, MERGE MODAL & VERSION HISTORY UI
     -------------------------------------------------------------------------- */
  function closeHistoryModal() {
    const m = document.getElementById('modal-history');
    if (m) m.classList.remove('open');
  }

  async function renderHistoryList() {
    const listEl = document.getElementById('list-history-snapshots');
    if (!listEl) return;
    const snaps = await listSnapshots();
    listEl.innerHTML = '';

    if (snaps.length === 0) {
      listEl.innerHTML = '<li style="padding:14px; text-align:center; color:var(--text-muted); font-size:12px;">No snapshots recorded yet. Click "Save Snapshot Now" or perform a sync to log your first restore point.</li>';
      return;
    }

    snaps.forEach(snap => {
      const li = document.createElement('li');
      li.style.cssText = 'background:var(--bg-surface-elevated); border:1px solid var(--border-subtle); border-radius:8px; padding:10px; display:flex; flex-direction:column; gap:8px;';
      const badgeColor = snap.trigger === 'manual' ? '#10B981' : (snap.trigger === 'sync' ? '#38BDF8' : (snap.trigger === 'safety' ? '#F59E0B' : '#94A3B8'));
      const statsTxt = snap.stats ? `${snap.stats.forests}F • ${snap.stats.trees}T • ${snap.stats.nodes}N` : '';

      li.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px;">
          <div style="min-width:0; flex:1;">
            <div style="font-weight:700; font-size:12.5px; color:var(--text-main);">${esc(snap.label)}</div>
            <div style="font-size:10.5px; color:var(--text-muted); margin-top:2px;">
              ${esc(new Date(snap.timestamp).toLocaleString())} • <span style="color:${badgeColor}; text-transform:uppercase; font-weight:700;">${esc(snap.trigger)}</span>${statsTxt ? ` • ${esc(statsTxt)}` : ''}
            </div>
          </div>
          <button class="btn btn-small btn-del-snap" style="height:22px; padding:0 6px; border-color:#7F1D1D; color:#FCA5A5;" title="Delete Snapshot">×</button>
        </div>
        <div style="display:flex; gap:6px; flex-wrap:wrap;">
          <button class="btn btn-small btn-accent btn-restore-full" style="flex:1;">↩ Restore Workspace</button>
          <button class="btn btn-small btn-browse-snap" style="flex:1;">🌲 Pick Forest / Tree ▾</button>
        </div>
        <div class="snap-detail-drawer" style="display:none; border-top:1px solid var(--border-subtle); padding-top:8px; flex-direction:column; gap:6px;"></div>`;

      li.querySelector('.btn-del-snap').onclick = async () => {
        await deleteSnapshot(snap.id);
        renderHistoryList();
      };
      li.querySelector('.btn-restore-full').onclick = () => {
        core.showAppAlert(`Restore entire workspace to "${snap.label}"?\n\nA safety snapshot of your current workspace will be saved first.`, 'Confirm Restore', true, () => restoreFullWorkspace(snap));
      };

      const detailEl = li.querySelector('.snap-detail-drawer');
      li.querySelector('.btn-browse-snap').onclick = () => {
        const isOpen = detailEl.style.display === 'flex';
        detailEl.style.display = isOpen ? 'none' : 'flex';
        if (isOpen) return;
        detailEl.innerHTML = '';
        (snap.state?.forests || []).forEach(f => {
          const fRow = document.createElement('div');
          fRow.style.cssText = 'background:var(--bg-canvas); border:1px solid var(--border-subtle); border-radius:6px; padding:7px 8px; display:flex; flex-direction:column; gap:5px;';
          fRow.innerHTML = `
            <div style="display:flex; justify-content:space-between; align-items:center; gap:6px;">
              <strong style="font-size:11.5px; color:var(--accent);">🌲 ${esc(f.title || 'Untitled Forest')}</strong>
              <button class="btn btn-small btn-res-forest" style="height:22px; padding:0 8px;">Restore Forest</button>
            </div>`;
          fRow.querySelector('.btn-res-forest').onclick = () => restoreSingleForest(snap, f.id);

          (f.trees || []).forEach(tr => {
            const tRow = document.createElement('div');
            tRow.style.cssText = 'display:flex; justify-content:space-between; align-items:center; gap:6px; padding-left:10px; font-size:11px; color:var(--text-muted);';
            const nCount = (tr.nodes || []).filter(n => !n.harvested).length;
            tRow.innerHTML = `<span>• ${esc(tr.title || 'Untitled Tree')} (${nCount} nodes)</span><button class="btn btn-small btn-res-tree" style="height:20px; padding:0 6px; font-size:10px;">Restore Tree</button>`;
            tRow.querySelector('.btn-res-tree').onclick = () => restoreSingleTree(snap, f.id, tr.id);
            fRow.appendChild(tRow);
          });
          detailEl.appendChild(fRow);
        });
      };

      listEl.appendChild(li);
    });
  }

  function injectSyncAndHistoryUI() {
    // 1. Enhance Nursery sync status + add Version History button
    const syncStatusEl = document.getElementById('sync-status');
    if (syncStatusEl) {
      syncStatusEl.style.cssText = 'display:none; flex-direction:column; gap:6px; background:var(--bg-surface-elevated); border:1px solid var(--border-subtle); border-radius:8px; padding:8px; font-size:11px; text-align:center;';
      syncStatusEl.innerHTML = `
        <span id="sync-org-name" style="font-weight:700;"></span>
        <div style="display:flex; gap:6px; justify-content:center;">
          <button class="btn btn-small" id="btn-sync-unlock-inline" style="display:none; border-color:#F59E0B; color:#F59E0B; height:24px;">🔑 Unlock Edit</button>
          <button class="btn btn-small" id="btn-sync-disc-inline" style="border-color:#7F1D1D; color:#FCA5A5; height:24px;">Disconnect</button>
        </div>`;

      const histBtn = document.createElement('button');
      histBtn.className = 'btn';
      histBtn.id = 'btn-open-history';
      histBtn.style.cssText = 'border-color:#F59E0B; color:#F59E0B;';
      histBtn.innerText = '🕒 Version History & Restore';
      syncStatusEl.parentElement.appendChild(histBtn);

      histBtn.addEventListener('click', () => {
        document.getElementById('drawer-right').classList.remove('open');
        document.getElementById('modal-history').classList.add('open');
        renderHistoryList();
      });
      document.getElementById('btn-sync-disc-inline').addEventListener('click', () => disconnectSync(false));
      document.getElementById('btn-sync-unlock-inline').addEventListener('click', () => {
        document.getElementById('input-org-pass').value = '';
        document.getElementById('modal-sync-auth').classList.add('open');
      });
    }

    // 2. Replace #modal-sync-org with 1C Hybrid Dual-Tab Modal
    const syncModal = document.getElementById('modal-sync-org');
    if (syncModal) {
      syncModal.style.zIndex = '10004';
      syncModal.innerHTML = `
        <div class="modal-card" style="max-width:520px; max-height:88vh;">
          <div class="modal-header">
            <h3 style="color:#38BDF8;">🤝 Group Sync & Device Pairing</h3>
            <button class="btn btn-small" id="btn-close-sync-new">×</button>
          </div>
          <div class="modal-body" style="gap:12px;">
            <div style="display:flex; gap:8px; border-bottom:1px solid var(--border-subtle); padding-bottom:10px;">
              <button class="btn btn-small btn-accent" id="tab-sync-p2p" style="flex:1;">📡 Direct P2P (No Server)</button>
              <button class="btn btn-small" id="tab-sync-server" style="flex:1;">🏢 Team / Enterprise Server</button>
            </div>

            <!-- TAB 1: SERVERLESS DIRECT P2P WEBRTC -->
            <div id="panel-sync-p2p" style="display:flex; flex-direction:column; gap:10px;">
              <div style="font-size:11.5px; color:var(--text-muted); line-height:1.4;">
                Pair two devices directly (e.g., Phone ↔ PC) via encrypted WebRTC with zero servers. Works on local Wi-Fi by default.
              </div>
              <div style="display:flex; gap:6px;">
                <button class="btn btn-small btn-accent" id="btn-p2p-mode-host" style="flex:1;">1. Host Device (Start)</button>
                <button class="btn btn-small" id="btn-p2p-mode-join" style="flex:1;">2. Joining Device</button>
              </div>
              <label style="display:flex; align-items:center; gap:8px; font-size:11px; color:var(--text-muted); cursor:pointer;">
                <input type="checkbox" id="chk-p2p-stun" style="width:14px; height:14px;">
                <span>Allow STUN for different internet networks (leave unchecked for 100% offline LAN Wi-Fi)</span>
              </label>

              <!-- P2P Host Panel -->
              <div id="p2p-host-box" style="display:flex; flex-direction:column; gap:8px; background:var(--bg-surface-elevated); border:1px solid var(--border-subtle); border-radius:8px; padding:10px;">
                <div style="display:flex; gap:8px;">
                  <div class="field-group" style="flex:1;">
                    <label>Share Scope</label>
                    <select id="p2p-host-scope" style="background:var(--bg-canvas); border:1px solid var(--border-subtle); color:var(--text-main); border-radius:6px; padding:8px; font-size:12px;">
                      <option value="all">Entire Workspace (All Forests)</option>
                      <option value="active_forest">Active Forest Only</option>
                    </select>
                  </div>
                  <div class="field-group" style="flex:1;">
                    <label>Session Label</label>
                    <input type="text" id="p2p-host-label" placeholder="e.g., Phone-PC Sync" style="padding:8px; font-size:12px;">
                  </div>
                </div>
                <div style="display:flex; gap:8px;">
                  <div class="field-group" style="flex:1;">
                    <label>Join Password (Optional)</label>
                    <input type="password" id="p2p-host-join-pass" placeholder="Required to connect" style="padding:8px; font-size:12px;">
                  </div>
                  <div class="field-group" style="flex:1;">
                    <label>Admin Edit Pass (Optional)</label>
                    <input type="password" id="p2p-host-admin-pass" placeholder="Leave blank = all edit" style="padding:8px; font-size:12px;">
                  </div>
                </div>
                <button class="btn btn-accent" id="btn-p2p-create-offer" style="width:100%;">Step 1: Generate P2P Offer Code</button>
                <div id="p2p-offer-wrap" style="display:none; flex-direction:column; gap:6px;">
                  <div class="field-group">
                    <label style="display:flex; justify-content:space-between;"><span>Send this Offer Code to your other device:</span><button type="button" class="btn btn-small" id="btn-copy-offer" style="height:20px;">📋 Copy</button></label>
                    <textarea id="txt-p2p-offer-out" rows="3" readonly style="font-family:monospace; font-size:10px;"></textarea>
                  </div>
                  <div class="field-group">
                    <label>Step 2: Paste Answer Code returned from other device:</label>
                    <textarea id="txt-p2p-answer-in" rows="3" placeholder="SYLVA-ANSWER-..." style="font-family:monospace; font-size:10px;"></textarea>
                  </div>
                  <button class="btn btn-accent" id="btn-p2p-accept-answer" style="width:100%;">Complete Pairing</button>
                </div>
              </div>

              <!-- P2P Join Panel -->
              <div id="p2p-join-box" style="display:none; flex-direction:column; gap:8px; background:var(--bg-surface-elevated); border:1px solid var(--border-subtle); border-radius:8px; padding:10px;">
                <div class="field-group">
                  <label>Step 1: Paste Host Offer Code:</label>
                  <textarea id="txt-p2p-offer-in" rows="3" placeholder="SYLVA-OFFER-..." style="font-family:monospace; font-size:10px;"></textarea>
                </div>
                <div style="display:flex; gap:8px;">
                  <div class="field-group" style="flex:1;">
                    <label>Join Password (if set)</label>
                    <input type="password" id="p2p-join-pass" placeholder="Host join password" style="padding:8px; font-size:12px;">
                  </div>
                  <div class="field-group" style="flex:1;">
                    <label>Admin Edit Pass (Optional)</label>
                    <input type="password" id="p2p-join-admin-pass" placeholder="Blank = Read-Only if locked" style="padding:8px; font-size:12px;">
                  </div>
                </div>
                <button class="btn btn-accent" id="btn-p2p-create-answer" style="width:100%;">Step 2: Generate Answer Code</button>
                <div id="p2p-answer-wrap" style="display:none; flex-direction:column; gap:6px;">
                  <div class="field-group">
                    <label style="display:flex; justify-content:space-between;"><span>Send this Answer Code back to the Host device:</span><button type="button" class="btn btn-small" id="btn-copy-answer" style="height:20px;">📋 Copy</button></label>
                    <textarea id="txt-p2p-answer-out" rows="3" readonly style="font-family:monospace; font-size:10px;"></textarea>
                  </div>
                  <div style="font-size:11px; color:var(--accent); text-align:center;">⏳ Waiting for Host to paste your Answer Code...</div>
                </div>
              </div>
            </div>

            <!-- TAB 2: TEAM / ENTERPRISE SERVER (WEBSOCKET) -->
            <div id="panel-sync-server" style="display:none; flex-direction:column; gap:10px;">
              <div style="font-size:11.5px; color:var(--text-muted); line-height:1.4;">
                Connect to a self-hosted Sylva Enterprise Server using persistent Group Codes and dual-tier permissions (Join + Admin Edit passwords).
              </div>
              <div class="field-group">
                <label>Enterprise Server URL</label>
                <input type="text" id="input-ws-url" placeholder="e.g., ws://192.168.1.50:8080 or wss://sylva.company.com">
              </div>
              <div class="field-group">
                <label style="display:flex; justify-content:space-between; align-items:center;">
                  <span>Group Code</span>
                  <button type="button" class="btn btn-small" id="btn-gen-group-code" style="height:20px;">🎲 Generate Code</button>
                </label>
                <input type="text" id="input-ws-org-code" placeholder="e.g., OPS-TEAM-42">
              </div>
              <div style="display:flex; gap:8px;">
                <div class="field-group" style="flex:1;">
                  <label>Join Password (Required to Pull)</label>
                  <input type="password" id="input-ws-join-pass" placeholder="Room join password">
                </div>
                <div class="field-group" style="flex:1;">
                  <label>Admin Password (Optional Edit Lock)</label>
                  <input type="password" id="input-ws-admin-pass" placeholder="Blank = Viewer if locked">
                </div>
              </div>
              <div id="ws-connect-status" style="display:none; font-size:11px; color:#38BDF8; text-align:center;"></div>
              <div style="display:flex; gap:8px;">
                <button class="btn" id="btn-ws-create-room" style="flex:1;">Create Group</button>
                <button class="btn btn-accent" id="btn-ws-join-room" style="flex:1;">Join Group</button>
              </div>
            </div>
          </div>
        </div>`;
    }

    // 3. Inject M1 Merge Choice Modal
    const mergeModal = document.createElement('div');
    mergeModal.className = 'modal-overlay';
    mergeModal.id = 'modal-sync-merge';
    mergeModal.style.zIndex = '10007';
    mergeModal.innerHTML = `
      <div class="modal-card" style="max-width:460px; text-align:center;">
        <div class="modal-header"><h3 style="color:#38BDF8;">🔀 Initial Group Sync</h3></div>
        <div class="modal-body" id="merge-summary-text" style="font-size:12.5px; line-height:1.45;"></div>
        <div class="modal-footer" style="flex-direction:column; gap:8px;">
          <button class="btn btn-accent" id="btn-merge-smart" style="width:100%;">🔀 Smart Merge (Keep Newest Trees)</button>
          <button class="btn" id="btn-merge-pull" style="width:100%;">📥 Pull from Group (Replace Local)</button>
          <button class="btn" id="btn-merge-push" style="width:100%; border-color:#38BDF8; color:#38BDF8;">📤 Push My Workspace as Host</button>
        </div>
      </div>`;
    document.body.appendChild(mergeModal);

    // 4. Inject Version History / State Logger Modal
    const histModal = document.createElement('div');
    histModal.className = 'modal-overlay';
    histModal.id = 'modal-history';
    histModal.style.zIndex = '10005';
    histModal.innerHTML = `
      <div class="modal-card" style="max-width:520px; max-height:86vh;">
        <div class="modal-header">
          <h3 style="color:#F59E0B;">🕒 State Logger & Version Restore</h3>
          <button class="btn btn-small" id="btn-close-history">×</button>
        </div>
        <div class="modal-body" style="gap:10px;">
          <div style="display:flex; gap:8px;">
            <input type="text" id="input-manual-snap-label" placeholder="Optional label (e.g., Before Q4 edits)" style="flex:1; background:var(--bg-canvas); border:1px solid var(--border-subtle); color:var(--text-main); border-radius:6px; padding:8px; font-size:12px;">
            <button class="btn btn-accent" id="btn-manual-snapshot">📸 Save Snapshot</button>
          </div>
          <div style="font-size:11px; color:var(--text-muted);">Stored offline in IndexedDB (separate from localStorage). Restore a whole workspace or pick an individual Forest or Tree.</div>
          <ul class="directory-list" id="list-history-snapshots" style="max-height:52vh; overflow-y:auto; gap:8px;"></ul>
        </div>
      </div>`;
    document.body.appendChild(histModal);

    /* --- Wire UI Events --- */
    document.getElementById('btn-close-history').onclick = closeHistoryModal;
    document.getElementById('btn-manual-snapshot').onclick = async () => {
      const inp = document.getElementById('input-manual-snap-label');
      const lbl = inp.value.trim() || 'Manual Checkpoint';
      await saveSnapshot(lbl, 'manual', true);
      inp.value = '';
      renderHistoryList();
    };

    const tabP2P = document.getElementById('tab-sync-p2p');
    const tabSrv = document.getElementById('tab-sync-server');
    const panP2P = document.getElementById('panel-sync-p2p');
    const panSrv = document.getElementById('panel-sync-server');

    const switchSyncTab = (tab) => {
      if (tab === 'server') {
        tabSrv.classList.add('btn-accent'); tabP2P.classList.remove('btn-accent');
        panSrv.style.display = 'flex'; panP2P.style.display = 'none';
      } else {
        tabP2P.classList.add('btn-accent'); tabSrv.classList.remove('btn-accent');
        panP2P.style.display = 'flex'; panSrv.style.display = 'none';
      }
    };
    tabP2P.onclick = () => switchSyncTab('p2p');
    tabSrv.onclick = () => switchSyncTab('server');

    document.getElementById('btn-sync-org').addEventListener('click', () => {
      document.getElementById('drawer-right').classList.remove('open');
      const wsInp = document.getElementById('input-ws-url');
      if (wsInp && !wsInp.value) wsInp.value = detectDefaultServerUrl();
      const orgInp = document.getElementById('input-ws-org-code');
      if (orgInp && !orgInp.value) orgInp.value = localStorage.getItem('sylva_last_org_code') || '';
      // Auto-select Server tab when served from a self-hosted Enterprise host
      if (detectDefaultServerUrl() && location.hostname !== 'sylvatree.com' && !location.hostname.endsWith('.github.io')) {
        switchSyncTab('server');
      } else {
        switchSyncTab('p2p');
      }
      document.getElementById('modal-sync-org').classList.add('open');
    });
    document.getElementById('btn-close-sync-new').onclick = () => document.getElementById('modal-sync-org').classList.remove('open');

    // P2P Host / Join Toggle
    const btnHostMode = document.getElementById('btn-p2p-mode-host');
    const btnJoinMode = document.getElementById('btn-p2p-mode-join');
    const hostBox = document.getElementById('p2p-host-box');
    const joinBox = document.getElementById('p2p-join-box');
    btnHostMode.onclick = () => { btnHostMode.classList.add('btn-accent'); btnJoinMode.classList.remove('btn-accent'); hostBox.style.display = 'flex'; joinBox.style.display = 'none'; };
    btnJoinMode.onclick = () => { btnJoinMode.classList.add('btn-accent'); btnHostMode.classList.remove('btn-accent'); joinBox.style.display = 'flex'; hostBox.style.display = 'none'; };

    // P2P Host Step 1: Create Offer
    document.getElementById('btn-p2p-create-offer').onclick = async () => {
      disconnectSync(true);
      const allowStun = document.getElementById('chk-p2p-stun').checked;
      const scope = document.getElementById('p2p-host-scope').value;
      const label = document.getElementById('p2p-host-label').value.trim() || 'Direct P2P';
      const joinPass = document.getElementById('p2p-host-join-pass').value;
      const adminPass = document.getElementById('p2p-host-admin-pass').value;

      const btn = document.getElementById('btn-p2p-create-offer');
      btn.disabled = true; btn.innerText = 'Gathering network info...';

      try {
        const pc = createPeerConnection(allowStun);
        const dc = pc.createDataChannel('sylva-sync', { ordered: true });
        dc.onmessage = (e) => handleIncomingP2PText(e.data);
        dc.onclose = () => { if (session.active && session.mode === 'p2p') disconnectSync(false); };

        session.mode = 'p2p';
        session.isHost = true;
        session.role = 'admin';
        session.scope = scope;
        session.label = label;
        session.pc = pc;
        session.dc = dc;
        session.expectedJoinHash = await hashRoomSecret('P2P_JOIN', joinPass);
        session.expectedAdminHash = await hashRoomSecret('P2P_ADMIN', adminPass);

        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        await waitForIceGathering(pc, 2500);

        const code = encodeSignal('SYLVA-OFFER-', {
          sdp: pc.localDescription.sdp,
          type: pc.localDescription.type,
          label,
          needJoin: !!joinPass,
          hasAdmin: !!adminPass
        });
        document.getElementById('txt-p2p-offer-out').value = code;
        document.getElementById('p2p-offer-wrap').style.display = 'flex';
      } catch (err) {
        core.showAppAlert('Could not initialize WebRTC offer on this browser.', 'P2P Error');
      } finally {
        btn.disabled = false; btn.innerText = 'Step 1: Generate P2P Offer Code';
      }
    };

    // P2P Host Step 2: Accept Answer
    document.getElementById('btn-p2p-accept-answer').onclick = async () => {
      if (!session.pc) return core.showAppAlert('Generate an Offer Code first.');
      try {
        const ans = decodeSignal(document.getElementById('txt-p2p-answer-in').value, 'SYLVA-ANSWER-');
        await session.pc.setRemoteDescription({ type: ans.type || 'answer', sdp: ans.sdp });
      } catch (err) {
        core.showAppAlert('Invalid Answer Code. Make sure you copied the entire SYLVA-ANSWER-... text.', 'Invalid Code');
      }
    };

    // P2P Join: Accept Offer & Create Answer
    document.getElementById('btn-p2p-create-answer').onclick = async () => {
      disconnectSync(true);
      const allowStun = document.getElementById('chk-p2p-stun').checked;
      const joinPass = document.getElementById('p2p-join-pass').value;
      const adminPass = document.getElementById('p2p-join-admin-pass').value;
      const btn = document.getElementById('btn-p2p-create-answer');
      btn.disabled = true; btn.innerText = 'Generating Answer...';

      try {
        const offerObj = decodeSignal(document.getElementById('txt-p2p-offer-in').value, 'SYLVA-OFFER-');
        const pc = createPeerConnection(allowStun);
        session.mode = 'p2p';
        session.isHost = false;
        session.label = offerObj.label || 'Direct P2P';
        session.pc = pc;
        session.joinHash = await hashRoomSecret('P2P_JOIN', joinPass);
        session.adminHash = await hashRoomSecret('P2P_ADMIN', adminPass);

        pc.ondatachannel = (ev) => {
          session.dc = ev.channel;
          session.dc.onopen = () => {
            sendP2PMessage({ type: 'auth_req', joinHash: session.joinHash, adminHash: session.adminHash, peerId: CLIENT_ID });
          };
          session.dc.onmessage = (e) => handleIncomingP2PText(e.data);
          session.dc.onclose = () => { if (session.active && session.mode === 'p2p') disconnectSync(false); };
        };

        await pc.setRemoteDescription({ type: offerObj.type || 'offer', sdp: offerObj.sdp });
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        await waitForIceGathering(pc, 2500);

        const ansCode = encodeSignal('SYLVA-ANSWER-', { sdp: pc.localDescription.sdp, type: pc.localDescription.type });
        document.getElementById('txt-p2p-answer-out').value = ansCode;
        document.getElementById('p2p-answer-wrap').style.display = 'flex';
      } catch (err) {
        core.showAppAlert('Invalid Offer Code. Make sure you copied the full SYLVA-OFFER-... text.', 'Invalid Code');
      } finally {
        btn.disabled = false; btn.innerText = 'Step 2: Generate Answer Code';
      }
    };

    const copyField = (textareaId, btnEl) => {
      const el = document.getElementById(textareaId);
      if (!el || !el.value) return;
      navigator.clipboard?.writeText(el.value).then(() => {
        const orig = btnEl.innerText; btnEl.innerText = '✅ Copied';
        setTimeout(() => btnEl.innerText = orig, 1500);
      }).catch(() => { el.select(); document.execCommand('copy'); });
    };
    document.getElementById('btn-copy-offer').onclick = (e) => copyField('txt-p2p-offer-out', e.currentTarget);
    document.getElementById('btn-copy-answer').onclick = (e) => copyField('txt-p2p-answer-out', e.currentTarget);

    // Tab 2: Enterprise Server Buttons
    document.getElementById('btn-gen-group-code').onclick = () => {
      document.getElementById('input-ws-org-code').value = 'GROUP-' + Math.floor(1000 + Math.random() * 9000);
    };
    document.getElementById('btn-ws-create-room').onclick = () => {
      connectEnterpriseServer(
        document.getElementById('input-ws-url').value,
        document.getElementById('input-ws-org-code').value,
        document.getElementById('input-ws-join-pass').value,
        document.getElementById('input-ws-admin-pass').value,
        true
      );
    };
    document.getElementById('btn-ws-join-room').onclick = () => {
      connectEnterpriseServer(
        document.getElementById('input-ws-url').value,
        document.getElementById('input-ws-org-code').value,
        document.getElementById('input-ws-join-pass').value,
        document.getElementById('input-ws-admin-pass').value,
        false
      );
    };

    // P2 Admin Unlock Modal (#modal-sync-auth)
    document.getElementById('btn-close-auth').onclick = () => document.getElementById('modal-sync-auth').classList.remove('open');
    document.getElementById('btn-cancel-auth').onclick = () => document.getElementById('modal-sync-auth').classList.remove('open');
    document.getElementById('btn-auth-org').onclick = async () => {
      const pass = document.getElementById('input-org-pass').value;
      if (!pass) return core.showAppAlert('Enter the Admin Password to unlock editing.');
      if (session.mode === 'p2p') {
        const hash = await hashRoomSecret('P2P_ADMIN', pass);
        session.adminHash = hash;
        await sendP2PMessage({ type: 'elevate_req', adminHash: hash });
      } else if (session.mode === 'server' && session.ws && session.ws.readyState === 1) {
        const hash = await hashRoomSecret(session.orgCode + ':ADMIN', pass);
        session.adminHash = hash;
        session.ws.send(JSON.stringify({ type: 'elevate', orgCode: session.orgCode, adminHash: hash }));
      }
    };
  }

  /* --------------------------------------------------------------------------
     8. PUBLIC HOOK FOR CORE saveData()
     -------------------------------------------------------------------------- */
  let broadcastDebounce = null;

  window.__SYLVA_SYNC__ = {
    onLocalSave: () => {
      dirtySinceLastAutoSnap = true;
      if (!session.active || session.applyingRemote) return;
      clearTimeout(broadcastDebounce);
      broadcastDebounce = setTimeout(() => broadcastLocalState(), 250);
    },
    saveSnapshot,
    disconnectSync
  };

  injectSyncAndHistoryUI();
  hookDestructiveSnapshots();
  saveSnapshot('Session Start Backup', 'auto');
})();