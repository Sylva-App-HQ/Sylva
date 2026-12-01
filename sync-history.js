/* ============================================================================
   SYLVA OFFLINE SHARE FOREST & RESTORE OVERWRITTEN BACKUPS
   ============================================================================ */
(function initSylvaSyncAndHistory() {
  'use strict';

  const core = window.__SYLVA_CORE__;
  if (!core) {
    console.error('[Sylva Sync] Core bridge missing.');
    return;
  }

  const esc = core.escapeHTML;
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

  async function saveOverwriteSnapshot(trigger = 'auto') {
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

  function hookBackupTriggers() {
    const ids = [
      'btn-harvest-main',
      'btn-action-prune',
      'btn-delete-forest',
      'btn-delete-tree',
      'btn-load-forest',
      'btn-load-tree'
    ];
    ids.forEach((id) => {
      const el = document.getElementById(id);
      if (el) {
        el.addEventListener('click', () => { saveOverwriteSnapshot('auto'); }, { capture: true });
      }
    });
  }

  /* --------------------------------------------------------------------------
     2. NATIVE SHARE FOREST (FILE ATTACHMENT COMPATIBLE WITH LOAD FOREST)
     -------------------------------------------------------------------------- */
  function downloadForestFallback(jsonText, safeBaseName) {
    const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${safeBaseName}_Forest.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  async function shareActiveForest() {
    const forest = core.getForest();
    if (!forest) {
      core.showAppAlert('No active forest found to share.');
      return;
    }

    const safeBaseName =
      (forest.title || 'My_Forest').replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') ||
      'My_Forest';
    const jsonText = JSON.stringify(forest, null, 2);

    // Use text/plain (.txt) for the OS Share Sheet so Android Chrome & Windows allow the file attachment.
    // Sylva's Load Forest reads the JSON content directly regardless of extension.
    if (typeof File === 'function' && navigator.share && navigator.canShare) {
      const shareFile = new File([jsonText], `${safeBaseName}_Forest.txt`, {
        type: 'text/plain'
      });

      if (navigator.canShare({ files: [shareFile] })) {
        try {
          closeShareModal();
          await navigator.share({
            files: [shareFile],
            title: `${forest.title || 'Sylva'} Forest`
          });
          return;
        } catch (err) {
          if (err && err.name === 'AbortError') return;
        }
      }
    }

    // Fallback for desktop browsers that do not support native file sharing
    downloadForestFallback(jsonText, safeBaseName);
    closeShareModal();
    core.showAppAlert(
      `Your browser does not support direct app sharing, so "${safeBaseName}_Forest.json" was downloaded instead.\n\nAttach that file in any messaging or email app — the recipient can open it with Load Forest.`,
      'Forest File Saved'
    );
  }

  /* --------------------------------------------------------------------------
     3. SHARE FOREST POPOUT & RESTORE OVERWRITTEN POPUP UI
     -------------------------------------------------------------------------- */
  function closeShareModal() {
    const m = document.getElementById('modal-sync-org');
    if (m) m.classList.remove('open');
  }

  function closeRestoreModal() {
    const m = document.getElementById('modal-restore-overwritten');
    if (m) m.classList.remove('open');
  }

  async function openRestoreOverwritten() {
    closeShareModal();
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

  function injectUI() {
    const statusWrap = document.getElementById('sync-status');
    if (statusWrap) statusWrap.style.display = 'none';

    // 1. Clean Share Forest Popout (#modal-sync-org) — 2 buttons only
    const syncModal = document.getElementById('modal-sync-org');
    if (syncModal) {
      syncModal.style.zIndex = '10004';
      syncModal.innerHTML = `
        <div class="modal-card" style="width: 360px; max-width: 92vw; max-height: 90vh;">
          <div class="modal-header">
            <h3 style="color:#38BDF8;">Share Forest</h3>
            <button class="btn btn-small" id="btn-close-sync-popout">×</button>
          </div>
          <div class="modal-body" style="gap: 10px;">
            <button class="btn btn-accent" id="btn-share-forest-now" style="width:100%;">Share Forest</button>
            <button class="btn" id="btn-open-restore-overwritten" style="width:100%; border-color:#F59E0B; color:#F59E0B;">Restore Overwritten</button>
          </div>
        </div>`;

      document.getElementById('btn-close-sync-popout').onclick = closeShareModal;
      document.getElementById('btn-share-forest-now').onclick = shareActiveForest;
      document.getElementById('btn-open-restore-overwritten').onclick = openRestoreOverwritten;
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

    // 3. Wire Nursery's "Share Forest" button
    const syncBtn = document.getElementById('btn-sync-org');
    if (syncBtn) {
      syncBtn.textContent = 'Share Forest';
      syncBtn.addEventListener('click', () => {
        document.getElementById('drawer-right').classList.remove('open');
        document.getElementById('modal-sync-org').classList.add('open');
      });
    }
  }

  /* --------------------------------------------------------------------------
     4. PUBLIC HOOK FOR CORE saveData()
     -------------------------------------------------------------------------- */
  window.__SYLVA_SYNC__ = {
    onLocalSave: () => {}
  };

  injectUI();
  hookBackupTriggers();
})();