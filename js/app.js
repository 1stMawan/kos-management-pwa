import {
  ensureSeeded,
  ensureBillsForCurrentPeriod,
  completeSetupWizard,
} from './seed.js';
import {
  getMeta,
  setMeta,
  getRoom,
  getBill,
  getBillsForRoom,
  putRoom,
  exportSnapshot,
  importSnapshot,
  clearAllData,
} from './db.js';
import {
  periodKey,
  escapeHtml,
  formatPaidDateTime,
  paymentLabel,
  parsePeriod,
} from './utils.js';
import {
  openMarkPaidSheet,
  completeMarkPaid,
  undoMarkPaid,
  buildWaReminder,
  openAttachProofSheet,
  saveAttachedProof,
} from './actions.js';
import { prepareProofImages } from './media.js';
import { applyAdvanceChange, createAdvanceSheet, submitAdvance } from './advance-ui.js';
import { normalizeRoomOnSave, isRoomVacant, roomDisplayName } from './room-model.js';
import { syncBillAfterRoomSave } from './bill-sync.js';
import { saveRoomEdit } from './room-save.js';
import { guardWrite } from './write-guard.js';
import {
  createUpdateFlow,
  UPDATE_AVAILABLE_TEXT,
  UPDATE_RELOAD_LABEL,
} from './update-flow.js';
import { MAX_BACKUP_BYTES } from './backup.js';
import {
  checkBackupSize,
  planImport,
  importSuccessMessage,
  exportedAtLabel,
  formatBytes,
} from './import-flow.js';
import {
  backupFileName,
  compactSnapshot,
  finishExport,
} from './export-flow.js';
import { readStorageInfo, requestPersistentStorage } from './storage-info.js';
import {
  renderDashboard,
  renderHistory,
  renderDetail,
  renderEdit,
  renderKelola,
  renderOverlay,
} from './render.js';
import { renderSetup } from './render-setup.js';
import { readShellStatus, shellStatusLabel } from './sw-status.js';

const appEl = document.getElementById('app');
const overlayEl = document.getElementById('overlay');

const state = {
  filter: 'all',
  historyPeriod: null,
  wa: null,
  markPaid: null,
  advance: null,
  attachProof: null,
  proof: null,
  importConfirm: null,
  toast: null,
};

function parseRoute() {
  const parts = location.hash.replace(/^#/, '').split('/').filter(Boolean);
  if (!parts.length) return { name: 'dashboard' };
  if (parts[0] === 'setup') return { name: 'setup' };
  if (parts[0] === 'riwayat') return { name: 'riwayat' };
  if (parts[0] === 'kelola') return { name: 'kelola' };
  if (parts[0] === 'kamar' && parts[2] === 'edit') return { name: 'edit', code: parts[1] };
  if (parts[0] === 'kamar' && parts[1]) return { name: 'detail', code: parts[1] };
  return { name: 'dashboard' };
}

function navigate(hash) {
  location.hash = hash;
}

let toastTimer = null;

/** Show a toast and auto-dismiss it. Uses its own element so open sheets are never re-rendered. */
function showToast(message, duration = 2400) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = message;
  el.classList.remove('hidden');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastTimer = null;
    el.classList.add('hidden');
    el.textContent = '';
  }, duration);
}

let updateFlow = null;

/**
 * Non-blocking "new version" banner with an explicit reload button.
 * Built outside #app and #overlay with element.style rules so it never re-renders an
 * open sheet or edit form (their state stays exactly as the user left it) and needs
 * no CSS build step. The reload only ever starts from the button below.
 */
function showUpdateBanner() {
  let banner = document.getElementById('update-banner');
  if (!banner) {
    banner = document.createElement('div');
    banner.id = 'update-banner';
    banner.setAttribute('role', 'status');
    banner.style.cssText =
      'position:fixed;left:0;right:0;top:0;z-index:45;display:flex;align-items:center;' +
      'justify-content:space-between;gap:12px;padding:10px 16px;' +
      'padding-top:calc(10px + env(safe-area-inset-top));background:#232C27;' +
      'border-bottom:1px solid #5AF0B3;color:#DBE5DD;font-size:14px;';
    const text = document.createElement('span');
    text.textContent = UPDATE_AVAILABLE_TEXT;
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = UPDATE_RELOAD_LABEL;
    button.style.cssText =
      'flex-shrink:0;min-height:44px;padding:8px 16px;border-radius:8px;' +
      'background:#5AF0B3;color:#003825;font-weight:600;font-size:14px;';
    button.addEventListener('click', () => {
      if (updateFlow?.confirmReload()) showToast(UPDATE_RELOAD_LABEL + '…');
    });
    banner.append(text, button);
    document.body.appendChild(banner);
  }
}

async function render() {
  const setup = await getMeta('setupComplete');
  const route = parseRoute();

  if (setup?.value !== true && route.name !== 'setup') {
    if (location.hash !== '#/setup') navigate('#/setup');
    await renderSetup(appEl);
    renderOverlay(overlayEl, state);
    return;
  }

  await ensureBillsForCurrentPeriod();

  if (route.name === 'setup') await renderSetup(appEl);
  else if (route.name === 'dashboard') await renderDashboard(appEl, state);
  else if (route.name === 'riwayat') await renderHistory(appEl, state);
  else if (route.name === 'detail') {
    const ok = await renderDetail(appEl, route.code);
    if (!ok) navigate('#/');
  } else if (route.name === 'edit') {
    const ok = await renderEdit(appEl, route.code);
    if (!ok) navigate('#/');
  } else if (route.name === 'kelola') {
    await renderKelola(appEl, await readShellStatus(), await readStorageInfo());
  }

  renderOverlay(overlayEl, state);
}

async function handleClick(event) {
  const el = event.target.closest('[data-action]');
  if (!el) return;
  const action = el.dataset.action;
  const code = el.dataset.code;
  // Backdrop closes only when the tap is on the backdrop itself; taps on the sheet
  // (including its close button, whose icon is a child element) must still work.
  if (action.startsWith('close-') && el.dataset.backdrop === '1' && event.target !== el) return;

  if (action === 'set-filter') {
    state.filter = el.dataset.filter;
    await renderDashboard(appEl, state);
    renderOverlay(overlayEl, state);
    return;
  }
  if (action === 'set-history-period') {
    state.historyPeriod = el.dataset.period;
    await renderHistory(appEl, state);
    renderOverlay(overlayEl, state);
    return;
  }
  if (action === 'history-prev' || action === 'history-next') {
    const { year, monthIndex } = parsePeriod(state.historyPeriod || periodKey(new Date().getFullYear(), new Date().getMonth()));
    const delta = action === 'history-prev' ? -1 : 1;
    const d = new Date(year, monthIndex + delta, 1);
    state.historyPeriod = periodKey(d.getFullYear(), d.getMonth());
    await renderHistory(appEl, state);
    renderOverlay(overlayEl, state);
    return;
  }
  if (action === 'complete-setup') {
    await completeSetupWizard();
    showToast('Setup selesai — silakan isi data kamar');
    navigate('#/');
    return;
  }
  if (action === 'reset-empty-rooms') {
    if (
      !window.confirm(
        'Hapus semua data kos di HP ini dan mulai dari 10 kamar kosong? Backup dulu jika perlu.',
      )
    ) {
      return;
    }
    await clearAllData();
    await ensureSeeded();
    state.filter = 'all';
    showToast('Data direset — mulai setup lagi');
    navigate('#/setup');
    return;
  }
  if (action === 'go-kamar') return navigate('#/');
  if (action === 'go-riwayat') return navigate('#/riwayat');
  if (action === 'open-kelola') return navigate('#/kelola');
  if (action === 'open-detail' && code) return navigate(`#/kamar/${code}`);
  if (action === 'open-edit' && code) return navigate(`#/kamar/${code}/edit`);
  if (action === 'mark-paid' && code) {
    const sheet = await openMarkPaidSheet(code);
    if (!sheet) {
      showToast('Kamar kosong — isi penghuni dulu');
      return;
    }
    state.markPaid = sheet;
    renderOverlay(overlayEl, state);
    return;
  }
  if (action === 'attach-proof') {
    const sheet = await openAttachProofSheet(el.dataset.id);
    if (!sheet) return;
    state.attachProof = sheet;
    renderOverlay(overlayEl, state);
    return;
  }
  if (action === 'close-attach-proof') {

    state.attachProof = null;
    renderOverlay(overlayEl, state);
    return;
  }
  if (action === 'confirm-attach-proof') {
    if (!state.attachProof?.billId) return;
    const form = overlayEl.querySelector('#attach-proof-form');
    const method = form?.querySelector('[name=paymentMethod]')?.value || 'Transfer';
    const paymentRef = form?.querySelector('[name=paymentRef]')?.value || '';
    const result = await guardWrite(() =>
      saveAttachedProof(
        {
          billId: state.attachProof.billId,
          method,
          paymentRef,
          proofThumb: state.attachProof.proofThumb,
          proofImage: state.attachProof.proofImage,
        },
        state,
      ),
    );
    if (!result.ok) {
      // Keep the sheet open with the typed reference and attached photo.
      showToast(result.message, 4000);
      return;
    }
    await render();
    if (result.value) showToast(result.value);
    return;
  }
  if (action === 'undo-paid' && code) {
    if (!window.confirm('Batalkan status lunas kamar ini? Bukti yang tersimpan ikut dihapus.')) return;
    const result = await guardWrite(() => undoMarkPaid(code, state));
    if (!result.ok) {
      showToast(result.message, 4000);
      return;
    }
    await render();
    if (result.value) showToast(result.value);
    return;
  }
  if (action === 'close-mark-paid') {

    state.markPaid = null;
    renderOverlay(overlayEl, state);
    return;
  }
  if (action === 'confirm-mark-paid') {
    if (!state.markPaid?.code) return;
    const form = overlayEl.querySelector('#mark-paid-form');
    const method = form?.querySelector('[name=paymentMethod]')?.value || 'Transfer';
    const paymentRef = form?.querySelector('[name=paymentRef]')?.value || '';
    const result = await guardWrite(() =>
      completeMarkPaid(
        state.markPaid.code,
        {
          method,
          paymentRef,
          proofThumb: state.markPaid.proofThumb,
          proofImage: state.markPaid.proofImage,
        },
        state,
      ),
    );
    if (!result.ok) {
      // Keep the sheet open with the typed reference and attached photo.
      showToast(result.message, 4000);
      return;
    }
    await render();
    if (result.value) showToast(result.value);
    return;
  }
  if (action === 'open-advance' && code) {
    const room = await getRoom(code);
    if (!room || isRoomVacant(room)) {
      showToast('Kamar kosong — isi penghuni dulu');
      return;
    }
    const bills = await getBillsForRoom(code);
    state.advance = createAdvanceSheet({ room, bills });
    renderOverlay(overlayEl, state);
    return;
  }
  if (action === 'close-advance') {
    if (state.advance?.busy) return; // never close the sheet while the save is running
    state.advance = null;
    renderOverlay(overlayEl, state);
    return;
  }
  if (action === 'confirm-advance') {
    const sheet = state.advance;
    if (!sheet || sheet.busy) return; // no double submit
    sheet.busy = true;
    sheet.error = null;
    renderOverlay(overlayEl, state);
    let outcome;
    try {
      outcome = await submitAdvance(sheet);
    } catch (err) {
      outcome = { ok: false, error: err?.message || 'Gagal menyimpan pembayaran lanjut' };
    }
    if (outcome.ok) {
      state.advance = null;
      showToast(outcome.message);
      // Re-render the current view (room detail) from IndexedDB: the covered months are
      // now paid for the dashboard, history and reminders alike.
      await render();
    } else {
      // Keep the sheet open with every value intact and show the Indonesian error.
      sheet.busy = false;
      sheet.error = outcome.error || 'Gagal menyimpan pembayaran lanjut';
      renderOverlay(overlayEl, state);
      showToast(sheet.error, 4000);
    }
    return;
  }
  if (action === 'wa-reminder' && code) {
    const wa = await buildWaReminder(code);
    if (!wa) {
      showToast('Tidak bisa WA — isi nomor penghuni dulu');
      return;
    }
    state.wa = wa;
    renderOverlay(overlayEl, state);
    return;
  }
  if (action === 'close-wa') {

    state.wa = null;
    renderOverlay(overlayEl, state);
    return;
  }
  if (action === 'close-proof') {

    state.proof = null;
    renderOverlay(overlayEl, state);
    return;
  }
  if (action === 'view-proof') {
    const bill = await getBill(el.dataset.id);
    const room = bill ? await getRoom(bill.roomCode) : null;
    if (bill && room) {
      state.proof = {
        roomCode: bill.roomCode,
        tenantName: bill.tenantName || roomDisplayName(room),
        amount: bill.amount,
        proofThumb: bill.proofThumb,
        proofImage: bill.proofImage,
        paidAtLabel: formatPaidDateTime(bill.paidAt),
        paymentLine: paymentLabel(bill),
      };
      renderOverlay(overlayEl, state);
    }
    return;
  }
  if (action === 'close-import-confirm') {
    state.importConfirm = null;
    renderOverlay(overlayEl, state);
    return;
  }
  if (action === 'confirm-import') {
    // Only a plan that already passed validation is ever stored in state.importConfirm.
    const pending = state.importConfirm;
    state.importConfirm = null;
    if (!pending?.data) {
      renderOverlay(overlayEl, state);
      return;
    }
    try {
      await importSnapshot(pending.data);
      showToast(importSuccessMessage(pending.summary));
      navigate('#/');
      await render();
    } catch (err) {
      console.error('import failed', err);
      showToast(`Gagal menyimpan backup: ${err?.message || 'error'}`, 5000);
    }
    return;
  }
  if (action === 'export-data') {
    const mode = el.dataset.mode === 'full' ? 'full' : 'compact';
    try {
      const snapshot = await exportSnapshot();
      // Compact (default) drops the full-size proof photo, keeps every proofThumb.
      const data = mode === 'full' ? snapshot : compactSnapshot(snapshot);
      const json = JSON.stringify(data, null, 2);
      const size = new Blob([json], { type: 'application/json' }).size;
      const name = backupFileName(mode, new Date());
      const file = new File([json], name, { type: 'application/json' });
      const duration = size > MAX_BACKUP_BYTES ? 6000 : 3500;

      // iOS/standalone PWA: prefer the share sheet so the backup lands in Files/iCloud.
      if (navigator.canShare?.({ files: [file] })) {
        try {
          await navigator.share({ files: [file], title: 'Dahlia Kost backup' });
          // Store lastExportAt, re-render so Settings shows the fresh backup state, then toast.
          await finishExport({
            size,
            mode,
            shared: true,
            remember: rememberExport,
            rerender: render,
            notify: (msg) => showToast(msg, duration),
          });
          return;
        } catch (err) {
          if (err?.name === 'AbortError') return; // user cancelled — not an error
          // otherwise fall through to the download below
        }
      }

      const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      // Store lastExportAt, re-render so Settings shows the fresh backup state, then toast.
      await finishExport({
        size,
        mode,
        remember: rememberExport,
        rerender: render,
        notify: (msg) => showToast(msg, duration),
      });
    } catch (err) {
      console.error('export failed', err);
      showToast(`Gagal mengekspor: ${err?.message || 'unknown'}`);
    }
  }
}

async function handleSubmit(event) {
  const form = event.target.closest('#edit-form');
  if (!form) return;
  event.preventDefault();
  const code = form.dataset.code;
  const fd = new FormData(form);
  const result = await saveRoomEdit(code, fd);
  if (!result.ok) {
    // Stay on the edit form with the typed values; nothing is replaced.
    if (result.message) showToast(result.message, result.invalid ? 3500 : 4000);
    return;
  }
  const updated = result.room;
  showToast(isRoomVacant(updated) ? `${code} disimpan (kosong)` : `Data ${code} disimpan`);
  const setup = await getMeta('setupComplete');
  if (setup?.value !== true) navigate('#/setup');
  else navigate(`#/kamar/${code}`);
}

/** Remember a successful export for the backup nudge (best effort, never throws). */
async function rememberExport() {
  try {
    await setMeta('lastExportAt', new Date().toISOString());
  } catch (err) {
    console.error('lastExportAt meta write failed', err);
  }
}

function bindEvents() {
  appEl.addEventListener('click', handleClick);
  // Capture phase: modal inner containers call event.stopPropagation() to block backdrop close.
  overlayEl.addEventListener('click', handleClick, true);
  document.addEventListener('submit', handleSubmit);
  document.addEventListener('change', async (e) => {
    const advanceField = e.target.closest('[data-advance-field]');
    if (advanceField && state.advance) {
      applyAdvanceChange(state.advance, advanceField.dataset.advanceField, advanceField.value);
      // Selects/date inputs redraw the live summary; text fields are synced on `input`.
      if (advanceField.dataset.advanceRerender === '1') renderOverlay(overlayEl, state);
      return;
    }
    const proofInput = e.target.closest('[data-action="proof-file"]');
    if (proofInput?.files?.[0]) {
      const target = state.attachProof || state.markPaid || state.advance?.form;
      if (!target) return;
      try {
        const images = await prepareProofImages(proofInput.files[0]);
        target.preview = images.full;
        target.proofThumb = images.thumb;
        target.proofImage = images.full;
        renderOverlay(overlayEl, state);
      } catch (err) {
        showToast(err.message || 'Gagal memproses foto');
      }
      proofInput.value = '';
      return;
    }
    const input = e.target.closest('[data-action="import-file"]');
    if (!input?.files?.[0]) return;
    const file = input.files[0];
    // Clear the picker first so choosing the same file again still fires `change`.
    input.value = '';

    // 1. Reject oversized files before reading or parsing anything.
    const sizeCheck = checkBackupSize(file.size);
    if (!sizeCheck.ok) {
      console.error('import rejected', sizeCheck.code);
      showToast(sizeCheck.message, 5000);
      return;
    }

    // 2. Read the raw text, then parse + validate. Failures never reach importSnapshot().
    let text;
    try {
      text = await file.text();
    } catch (err) {
      console.error('import read failed', err);
      showToast('File backup tidak bisa dibaca dari perangkat ini.', 5000);
      return;
    }
    const plan = planImport({ text, size: file.size });
    if (!plan.ok) {
      console.error('import rejected', plan.code);
      showToast(plan.message, 5000);
      return;
    }

    // 3. Valid backup: show the summary and wait for an explicit confirm.
    const summary = plan.summary || {};
    state.importConfirm = {
      fileName: file.name,
      sizeLabel: formatBytes(file.size),
      exportedAtLabel: exportedAtLabel(summary.exportedAt),
      roomCount: summary.roomCount ?? 0,
      billCount: summary.billCount ?? 0,
      summary,
      data: plan.data,
    };
    renderOverlay(overlayEl, state);
  });
  // Advance sheet text fields (ref/note): keep them in state on every keystroke without
  // re-rendering the sheet, so the focused input (and the iOS keyboard) stay put.
  document.addEventListener('input', (e) => {
    const advanceField = e.target.closest('[data-advance-field]');
    if (!advanceField || !state.advance) return;
    if (advanceField.dataset.advanceRerender === '1') return;
    applyAdvanceChange(state.advance, advanceField.dataset.advanceField, advanceField.value);
  });
  window.addEventListener('hashchange', () => render());
}

/**
 * iOS standalone web apps can report env(safe-area-inset-top) = 0 in some
 * browser/OS combinations while the status bar still overlaps the page.
 * If we are standalone and the inset measures near zero, fall back to a
 * safe top padding (48px) so header buttons stay clickable.
 */
function applySafeAreaFallback() {
  const standalone =
    window.navigator.standalone === true ||
    window.matchMedia('(display-mode: standalone)').matches;
  if (!standalone) return;
  const probe = document.createElement('div');
  probe.style.cssText =
    'position:fixed;top:0;left:0;width:0;height:env(safe-area-inset-top);visibility:hidden;pointer-events:none';
  document.body.appendChild(probe);
  const inset = probe.getBoundingClientRect().height;
  probe.remove();
  if (inset < 20) {
    document.documentElement.style.setProperty('--safe-top-fallback', '48px');
  }
}

async function boot() {
  applySafeAreaFallback();
  // Best effort: ask the browser to keep IndexedDB even when the phone is full.
  // Unsupported browsers resolve false without throwing.
  void requestPersistentStorage();
  await ensureSeeded();
  bindEvents();
  const setup = await getMeta('setupComplete');
  if (setup?.value !== true) location.hash = '#/setup';
  else if (!location.hash) location.hash = '#/';
  await render();
  if ('serviceWorker' in navigator) {
    const hadController = !!navigator.serviceWorker.controller;
    updateFlow = createUpdateFlow({
      hadController,
      reload: () => location.reload(),
    });
    // A new service worker never reloads the page on its own: an open sheet or a
    // half-typed form would lose the user's input. Offer the banner instead; the
    // reload only runs when the user taps "Muat ulang".
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (updateFlow.offerOnControllerChange()) showUpdateBanner();
    });
    try {
      await navigator.serviceWorker.register('./sw.js');
    } catch (err) {
      console.warn('[sw] registration failed', err);
    }
    // The shell precache is deterministic: a failed run leaves the previous cache in place
    // and writes why into the status cache. Surface it instead of failing silently.
    await Promise.race([
      navigator.serviceWorker.ready.catch(() => null),
      new Promise((resolve) => setTimeout(resolve, 4000)),
    ]);
    const shell = await readShellStatus();
    if (shell && !shell.ok) {
      console.warn('[sw] offline shell precache failed', shell);
      showToast(`Pembaruan offline gagal — ${shell.failed.length} berkas`, 5000);
    } else if (shell) {
      console.info(`[sw] ${shellStatusLabel(shell)}`);
    }
  }
}

boot().catch((err) => {
  appEl.innerHTML = `<p class="p-lg text-error font-body">Gagal memuat: ${escapeHtml(err.message)}</p>`;
});
