import {
  ensureSeeded,
  ensureBillsForCurrentPeriod,
  completeSetupWizard,
} from './seed.js';
import {
  getMeta,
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
  billId,
} from './utils.js';
import {
  openMarkPaidSheet,
  openMarkPaidBill,
  completeMarkPaid,
  completeMarkPaidBill,
  undoMarkPaid,
  undoMarkPaidBill,
  backfillBills,
  buildWaReminder,
  openAttachProofSheet,
  saveAttachedProof,
} from './actions.js';
import {
  backfillDefaults,
  backfillMonthOptions,
  backfillPreview,
  backfillToastMessage,
  vacateConfirmMessage,
} from './billing-view.js';
import { prepareProofImages } from './media.js';
import { normalizeRoomOnSave, isRoomVacant, roomDisplayName } from './room-model.js';
import { syncBillAfterRoomSave } from './bill-sync.js';
import { MAX_BACKUP_BYTES } from './backup.js';
import {
  checkBackupSize,
  planImport,
  importSuccessMessage,
  exportToastMessage,
  exportedAtLabel,
  formatBytes,
} from './import-flow.js';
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
  attachProof: null,
  backfill: null,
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
  } else if (route.name === 'kelola') await renderKelola(appEl, await readShellStatus());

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
    state.markPaid = { ...sheet, mode: 'current' };
    renderOverlay(overlayEl, state);
    return;
  }
  if (action === 'mark-paid-bill') {
    const sheet = await openMarkPaidBill(el.dataset.id);
    if (!sheet) {
      showToast('Tagihan sudah lunas atau tidak ditemukan');
      return;
    }
    state.markPaid = { ...sheet, mode: 'bill' };
    renderOverlay(overlayEl, state);
    return;
  }
  if (action === 'undo-paid-bill') {
    if (!window.confirm('Batalkan status lunas tagihan ini? Bukti yang tersimpan ikut dihapus.')) return;
    const result = await undoMarkPaidBill(el.dataset.id);
    await render();
    showToast(result.ok ? result.message : result.error || 'Gagal membatalkan status lunas');
    return;
  }
  if (action === 'open-backfill' && code) {
    const today = new Date();
    const room = await getRoom(code);
    if (!room || isRoomVacant(room)) {
      showToast('Kamar kosong — tagihan tidak bisa dibuat');
      return;
    }
    const bills = await getBillsForRoom(code);
    const { months } = backfillMonthOptions({ room, bills, today });
    if (!months.length) {
      showToast('Belum ada bulan yang bisa ditagih');
      return;
    }
    const { startPeriod, endPeriod } = backfillDefaults({ room, bills, today });
    state.backfill = {
      code,
      tenantName: room.tenantName,
      startPeriod,
      endPeriod,
      options: months,
      preview: backfillPreview({ room, bills, startPeriod, endPeriod, today }),
      running: false,
      error: null,
    };
    renderOverlay(overlayEl, state);
    return;
  }
  if (action === 'close-backfill') {
    if (state.backfill?.running) return;
    state.backfill = null;
    renderOverlay(overlayEl, state);
    return;
  }
  if (action === 'confirm-backfill') {
    const bf = state.backfill;
    if (!bf || bf.running) return;
    bf.running = true;
    bf.error = null;
    renderOverlay(overlayEl, state);
    let result;
    try {
      result = await backfillBills({
        roomCode: bf.code,
        startPeriod: bf.startPeriod,
        endPeriod: bf.endPeriod,
      });
    } catch (err) {
      result = { ok: false, error: err?.message || 'Gagal membuat tagihan terlewat' };
    }
    if (!result.ok) {
      // Keep the sheet open with the chosen range intact so the owner can retry.
      bf.running = false;
      bf.error = result.error || 'Gagal membuat tagihan terlewat';
      renderOverlay(overlayEl, state);
      return;
    }
    state.backfill = null;
    showToast(backfillToastMessage(result));
    await render();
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
    const msg = await saveAttachedProof(
      {
        billId: state.attachProof.billId,
        method,
        paymentRef,
        proofThumb: state.attachProof.proofThumb,
        proofImage: state.attachProof.proofImage,
      },
      state,
    );
    await render();
    if (msg) showToast(msg);
    return;
  }
  if (action === 'undo-paid' && code) {
    if (!window.confirm('Batalkan status lunas kamar ini? Bukti yang tersimpan ikut dihapus.')) return;
    const msg = await undoMarkPaid(code, state);
    await render();
    if (msg) showToast(msg);
    return;
  }
  if (action === 'close-mark-paid') {

    state.markPaid = null;
    renderOverlay(overlayEl, state);
    return;
  }
  if (action === 'confirm-mark-paid') {
    const sheet = state.markPaid;
    if (!sheet?.code || sheet.running) return;
    const form = overlayEl.querySelector('#mark-paid-form');
    const method = form?.querySelector('[name=paymentMethod]')?.value || 'Transfer';
    const paymentRef = form?.querySelector('[name=paymentRef]')?.value || '';
    const payload = {
      method,
      paymentRef,
      proofThumb: sheet.proofThumb,
      proofImage: sheet.proofImage,
    };
    sheet.running = true;
    if (sheet.mode === 'bill' && sheet.billId) {
      // Late payment: settles that specific stored bill, never the current one.
      const result = await completeMarkPaidBill(sheet.billId, payload, state);
      if (!result.ok) state.markPaid = null;
      await render();
      if (result.ok) showToast(result.message);
      else showToast(result.error || 'Gagal menandai lunas', 3500);
      return;
    }
    const msg = await completeMarkPaid(sheet.code, payload, state);
    await render();
    if (msg) showToast(msg);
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
    try {
      const data = await exportSnapshot();
      const json = JSON.stringify(data, null, 2);
      const size = new Blob([json], { type: 'application/json' }).size;
      const name = `dahlia-kost-backup-${new Date().toISOString().slice(0, 10)}.json`;
      const file = new File([json], name, { type: 'application/json' });

      // iOS/standalone PWA: prefer the share sheet so the backup lands in Files/iCloud.
      if (navigator.canShare?.({ files: [file] })) {
        try {
          await navigator.share({ files: [file], title: 'Dahlia Kost backup' });
          showToast(exportToastMessage(size, { shared: true }));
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
      showToast(exportToastMessage(size), size > MAX_BACKUP_BYTES ? 6000 : undefined);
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
  const room = await getRoom(code);
  if (!room) return;
  let updated;
  try {
    updated = normalizeRoomOnSave(room, fd);
  } catch (err) {
    // Invalid tariff / due date: tell the user and do not save the room.
    showToast(err.message || 'Data kamar tidak valid', 3500);
    return;
  }
  // Saving a room as vacant deletes its current unpaid bill: confirm first so the bill
  // is never lost by an accidental toggle. Paid bills and past periods stay.
  if (isRoomVacant(updated)) {
    const now = new Date();
    const currentBill = await getBill(billId(code, periodKey(now.getFullYear(), now.getMonth())));
    const prompt = vacateConfirmMessage(currentBill);
    if (prompt && !window.confirm(prompt)) return;
  }
  await putRoom(updated);
  await syncBillAfterRoomSave(code, updated);
  showToast(isRoomVacant(updated) ? `${code} disimpan (kosong)` : `Data ${code} disimpan`);
  const setup = await getMeta('setupComplete');
  if (setup?.value !== true) navigate('#/setup');
  else navigate(`#/kamar/${code}`);
}

function bindEvents() {
  appEl.addEventListener('click', handleClick);
  // Capture phase: modal inner containers call event.stopPropagation() to block backdrop close.
  overlayEl.addEventListener('click', handleClick, true);
  document.addEventListener('submit', handleSubmit);
  document.addEventListener('change', async (e) => {
    const backfillRange = e.target.closest('[data-action="backfill-range"]');
    if (backfillRange && state.backfill) {
      if (state.backfill.running) return;
      if (backfillRange.name === 'startPeriod') state.backfill.startPeriod = backfillRange.value;
      else if (backfillRange.name === 'endPeriod') state.backfill.endPeriod = backfillRange.value;
      const room = await getRoom(state.backfill.code);
      const bills = room ? await getBillsForRoom(state.backfill.code) : [];
      state.backfill.preview = backfillPreview({
        room,
        bills,
        startPeriod: state.backfill.startPeriod,
        endPeriod: state.backfill.endPeriod,
        today: new Date(),
      });
      state.backfill.error = null;
      renderOverlay(overlayEl, state);
      return;
    }
    const proofInput = e.target.closest('[data-action="proof-file"]');
    if (proofInput?.files?.[0]) {
      const target = state.attachProof || state.markPaid;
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
  await ensureSeeded();
  bindEvents();
  const setup = await getMeta('setupComplete');
  if (setup?.value !== true) location.hash = '#/setup';
  else if (!location.hash) location.hash = '#/';
  await render();
  if ('serviceWorker' in navigator) {
    const hadController = !!navigator.serviceWorker.controller;
    // A new service worker version activated: reload once so the fresh code shows.
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (hadController && !window.__koskuReloading) {
        window.__koskuReloading = true;
        location.reload();
      }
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
