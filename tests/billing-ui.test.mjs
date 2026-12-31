// Flow gate for the "aturan tagihan" UI: the room Tagihan list (late payment by bill id,
// undo, stored debt for a vacant room) and the buat-tagihan-terlewat preview/confirm.
import 'fake-indexeddb/auto';
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  clearAllData,
  getBill,
  getBillsForRoom,
  getRoom,
  putBill,
  putRoom,
} from '../js/db.js';
import { ensureSeeded } from '../js/seed.js';
import {
  backfillBills,
  completeMarkPaidBill,
  openMarkPaidBill,
  undoMarkPaidBill,
} from '../js/actions.js';
import { isRoomVacant, normalizeRoomOnSave } from '../js/room-model.js';
import { syncBillAfterRoomSave } from '../js/bill-sync.js';
import { renderDetail, renderOverlay } from '../js/render.js';
import {
  backfillDefaults,
  backfillMonthOptions,
  backfillOffer,
  backfillPreview,
  backfillToastMessage,
  markPaidPeriodLabel,
  tagihanRows,
  vacateConfirmMessage,
} from '../js/billing-view.js';
import { dueDateForPeriod, formatRupiah, monthLabel, parsePeriod, periodKey } from '../js/utils.js';

const NOW = new Date();
const RENT = 1250000;

function periodAt(offset) {
  const d = new Date(NOW.getFullYear(), NOW.getMonth() + offset, 1);
  return periodKey(d.getFullYear(), d.getMonth());
}

const CURRENT = periodAt(0);

function label(period) {
  const { year, monthIndex } = parsePeriod(period);
  return monthLabel(year, monthIndex);
}

async function saveRoom(code, fields) {
  const room = await getRoom(code);
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, String(v));
  const updated = normalizeRoomOnSave(room, fd);
  await putRoom(updated);
  await syncBillAfterRoomSave(code, updated);
  return updated;
}

function makeBill({
  code = 'K01',
  offset = 0,
  status = 'unpaid',
  tenantName = 'Bu Sri',
  amount = RENT,
  proof = false,
} = {}) {
  const period = periodAt(offset);
  const { year, monthIndex } = parsePeriod(period);
  return {
    id: `${code}_${period}`,
    roomCode: code,
    period,
    tenantName,
    amount,
    dueDate: dueDateForPeriod(year, monthIndex, 5).toISOString(),
    status,
    paidAt: status === 'paid' ? `${period}-05T03:00:00.000Z` : null,
    proofThumb: proof ? 'data:image/jpeg;base64,THUMB' : null,
    proofImage: proof ? 'data:image/jpeg;base64,IMAGE' : null,
    paymentMethod: status === 'paid' ? 'Transfer BCA' : null,
    paymentRef: status === 'paid' ? 'TRX-OLD' : null,
    paymentNote: status === 'paid' ? 'Transfer BCA • TRX-OLD' : null,
  };
}

/** Rows of the "Tagihan" section rendered by renderDetail. */
function tagihanRowsFromHtml(html) {
  const start = html.indexOf('aria-labelledby="tagihan-heading"');
  assert.ok(start >= 0, 'detail has no Tagihan section');
  const section = html.slice(start);
  const rows = [...section.matchAll(/<article[^>]*data-bill-id="([^"]+)"[^>]*>([\s\S]*?)<\/article>/g)].map(
    (m) => ({ id: m[1], body: m[2] }),
  );
  return { section, rows };
}

beforeEach(async () => {
  await clearAllData();
  await ensureSeeded();
  // K01 occupied since 3 months ago; syncBillAfterRoomSave creates the current bill.
  await saveRoom('K01', {
    tenantName: 'Bu Sri',
    phone: '081234567890',
    rent: RENT,
    dueDay: 5,
    moveInDate: `${periodAt(-3)}-01`,
  });
});

test('tagihan rows are newest first and carry the per-bill capabilities', () => {
  const bills = [makeBill({ offset: -2 }), makeBill({ offset: 0 }), makeBill({ offset: -1, status: 'paid' })];
  const rows = tagihanRows(bills, CURRENT);
  assert.deepEqual(
    rows.map((r) => r.period),
    [CURRENT, periodAt(-1), periodAt(-2)],
  );
  const [current, paidPast, unpaidPast] = rows;
  assert.equal(current.isCurrent, true);
  assert.equal(current.canMarkPaid, false, 'current bill is driven by the card above the list');
  assert.equal(current.canUndo, false);
  assert.equal(paidPast.canMarkPaid, false);
  assert.equal(paidPast.canUndo, true);
  assert.equal(paidPast.canView, true);
  assert.equal(unpaidPast.canMarkPaid, true);
  assert.equal(unpaidPast.canUndo, false);
  assert.equal(unpaidPast.label, label(periodAt(-2)));
});

test('backfill preview lists only missing months at the current rent and rejects a reversed range', async () => {
  await putBill(makeBill({ offset: -1 }));
  const room = await getRoom('K01');
  const bills = await getBillsForRoom('K01');
  const preview = backfillPreview({
    room,
    bills,
    startPeriod: periodAt(-2),
    endPeriod: CURRENT,
    today: NOW,
  });
  assert.equal(preview.ok, true);
  assert.equal(preview.error, null);
  assert.deepEqual(
    preview.missing.map((r) => r.period),
    [periodAt(-2)],
  );
  assert.equal(preview.missing[0].label, label(periodAt(-2)));
  assert.equal(preview.missing[0].amountLabel, formatRupiah(RENT));
  assert.equal(preview.total, RENT);
  assert.equal(preview.totalLabel, formatRupiah(RENT));
  assert.equal(preview.skippedCount, 2); // the -1 bill and the current bill are skipped

  const reversed = backfillPreview({
    room,
    bills,
    startPeriod: CURRENT,
    endPeriod: periodAt(-2),
    today: NOW,
  });
  assert.equal(reversed.ok, false);
  assert.match(reversed.error, /tidak boleh setelah/i);
  assert.equal(reversed.missing.length, 0);
});

test('backfill defaults start at the move-in month and move past months that have a bill', async () => {
  const room = await getRoom('K01');
  let bills = await getBillsForRoom('K01');
  const { months } = backfillMonthOptions({ room, bills, today: NOW });
  assert.deepEqual(months, [periodAt(-3), periodAt(-2), periodAt(-1), CURRENT]);
  assert.deepEqual(backfillDefaults({ room, bills, today: NOW }), {
    startPeriod: periodAt(-3),
    endPeriod: CURRENT,
  });
  const offer = backfillOffer({ room, bills, today: NOW });
  assert.equal(offer.offer, true);
  assert.equal(offer.missingCount, 3);

  await putBill(makeBill({ offset: -3 }));
  await putBill(makeBill({ offset: -2 }));
  bills = await getBillsForRoom('K01');
  assert.deepEqual(backfillDefaults({ room, bills, today: NOW }), {
    startPeriod: periodAt(-1),
    endPeriod: CURRENT,
  });
});

test('backfill flow: preview -> confirm creates the missing bills once; a second confirm is a no-op', async () => {
  const room = await getRoom('K01');
  const bills = await getBillsForRoom('K01');
  const { startPeriod, endPeriod } = backfillDefaults({ room, bills, today: NOW });
  const preview = backfillPreview({ room, bills, startPeriod, endPeriod, today: NOW });
  assert.equal(preview.missing.length, 3);

  const first = await backfillBills({ roomCode: 'K01', startPeriod, endPeriod });
  assert.equal(first.ok, true);
  assert.equal(first.created, 3);
  assert.equal(first.skipped, 1);
  assert.equal(first.total, RENT * 3);
  assert.equal(backfillToastMessage(first), `Dibuat: 3 tagihan • ${formatRupiah(RENT * 3)}`);

  const stored = await getBillsForRoom('K01');
  assert.equal(stored.length, 4);
  assert.equal(new Set(stored.map((b) => b.id)).size, 4, 'no duplicate bill ids');
  for (const row of preview.missing) {
    const bill = await getBill(row.id);
    assert.equal(bill.status, 'unpaid');
    assert.equal(bill.amount, RENT);
    assert.equal(bill.tenantName, 'Bu Sri');
  }

  // Preview no longer lists the months that were just created.
  const after = backfillPreview({ room, bills: stored, startPeriod, endPeriod, today: NOW });
  assert.equal(after.ok, true);
  assert.equal(after.missing.length, 0);

  // Double confirm: the action is idempotent and creates nothing.
  const second = await backfillBills({ roomCode: 'K01', startPeriod, endPeriod });
  assert.equal(second.ok, true);
  assert.equal(second.created, 0);
  assert.equal(second.skipped, 4);
  assert.equal(second.total, 0);
  assert.equal(backfillToastMessage(second), 'Tidak ada tagihan baru — semua bulan sudah ada');
  assert.equal((await getBillsForRoom('K01')).length, 4);
});

test('backfill is never offered or performed for a vacant room', async () => {
  const past = makeBill({ offset: -2 });
  await putBill(past);
  const vacant = await saveRoom('K01', { tenantName: '', rent: RENT, dueDay: 5, vacant: 'on' });
  assert.equal(isRoomVacant(vacant), true);
  const room = await getRoom('K01');
  const bills = await getBillsForRoom('K01');

  const offer = backfillOffer({ room, bills, today: NOW });
  assert.equal(offer.offer, false);
  assert.equal(offer.reason, 'vacant');

  const preview = backfillPreview({
    room,
    bills,
    startPeriod: periodAt(-3),
    endPeriod: CURRENT,
    today: NOW,
  });
  assert.equal(preview.ok, false);

  const result = await backfillBills({ roomCode: 'K01', startPeriod: periodAt(-3), endPeriod: CURRENT });
  assert.equal(result.ok, false);
  assert.match(result.error, /kosong/i);
  assert.equal((await getBillsForRoom('K01')).length, 1, 'only the stored debt remains');
});

test('renderDetail lists every bill newest first with late-payment actions only on past unpaid bills', async () => {
  await putBill(makeBill({ offset: -2 })); // past unpaid
  await putBill(makeBill({ offset: -1, status: 'paid', proof: true })); // past paid
  const el = { innerHTML: '' };
  await renderDetail(el, 'K01');
  const html = el.innerHTML;
  const { section, rows } = tagihanRowsFromHtml(html);

  assert.deepEqual(
    rows.map((r) => r.id),
    [`K01_${CURRENT}`, `K01_${periodAt(-1)}`, `K01_${periodAt(-2)}`],
  );
  const [currentRow, paidRow, unpaidRow] = rows;
  assert.match(currentRow.body, /Bulan ini/);
  assert.match(currentRow.body, /Belum lunas/);
  assert.equal(currentRow.body.includes('<button'), false, 'current bill actions stay on the card above');

  assert.match(paidRow.body, /Lunas/);
  assert.match(paidRow.body, new RegExp(`data-action="view-proof" data-id="K01_${periodAt(-1)}"`));
  assert.match(paidRow.body, /Lihat bukti/);
  assert.match(paidRow.body, new RegExp(`data-action="undo-paid-bill" data-id="K01_${periodAt(-1)}"`));
  assert.equal(paidRow.body.includes('mark-paid-bill'), false);

  assert.match(unpaidRow.body, /Belum lunas/);
  assert.match(unpaidRow.body, new RegExp(`data-action="mark-paid-bill" data-id="K01_${periodAt(-2)}"`));
  assert.equal(unpaidRow.body.includes('undo-paid-bill'), false);

  // Current bill keeps working through the existing card (one mark-paid action, no duplicate).
  assert.match(html, /data-action="mark-paid" data-code="K01"/);
  assert.match(html, /Tandai Lunas Sekarang/);
  const markPaidBills = [...html.matchAll(/data-action="mark-paid-bill" data-id="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(markPaidBills, [`K01_${periodAt(-2)}`]);

  // Backfill action is offered with the number of missing months (only now-3 is missing).
  assert.match(section, /data-action="open-backfill" data-code="K01"/);
  assert.match(section, /Buat tagihan terlewat \(1 bulan\)/);

  // Every button in the section is a 44px target.
  for (const btn of section.matchAll(/<button\b[^>]*>/g)) {
    assert.match(btn[0], /min-h-\[44px\]/, `button under 44px: ${btn[0]}`);
  }
});

test('renderDetail hides the backfill action when every billable month has a bill', async () => {
  await saveRoom('K01', {
    tenantName: 'Bu Sri',
    phone: '081234567890',
    rent: RENT,
    dueDay: 5,
    moveInDate: `${periodAt(-1)}-01`,
  });
  await putBill(makeBill({ offset: -1 }));
  const room = await getRoom('K01');
  const bills = await getBillsForRoom('K01');
  const offer = backfillOffer({ room, bills, today: NOW });
  assert.equal(offer.offer, false);
  assert.equal(offer.reason, 'complete');

  const el = { innerHTML: '' };
  await renderDetail(el, 'K01');
  assert.equal(el.innerHTML.includes('open-backfill'), false);
  assert.equal(el.innerHTML.includes('Buat tagihan terlewat'), false);
});

test('mark-paid sheet names the past bill month, and marking it twice is refused without a write', async () => {
  const past = makeBill({ offset: -2 });
  await putBill(past);

  const sheet = await openMarkPaidBill(past.id);
  assert.equal(sheet.billId, past.id);
  const overlay = { innerHTML: '' };
  const state = { markPaid: { ...sheet, mode: 'bill' } };
  renderOverlay(overlay, state);
  assert.match(overlay.innerHTML, new RegExp(`Tagihan ${label(past.period)}`));
  assert.ok(overlay.innerHTML.includes(formatRupiah(RENT)));
  assert.equal(overlay.innerHTML.includes('Tagihan bulan ini'), false);
  assert.equal(markPaidPeriodLabel(sheet), `Tagihan ${label(past.period)}`);

  const first = await completeMarkPaidBill(
    past.id,
    { method: 'Transfer BRI', paymentRef: 'TRX-LATE', proofThumb: 'data:image/jpeg;base64,THUMB' },
    state,
  );
  assert.equal(first.ok, true);
  assert.equal(first.message, 'K01 lunas — bukti tersimpan');
  assert.equal(state.markPaid, null);

  const paid = await getBill(past.id);
  assert.equal(paid.status, 'paid');
  assert.match(paid.paidAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(paid.paymentMethod, 'Transfer BRI');
  assert.equal(paid.paymentRef, 'TRX-LATE');
  assert.equal(paid.amount, RENT, 'a late payment never changes the bill amount');

  // Second confirm on the same bill: refused, bill byte-identical.
  const before = await getBill(past.id);
  const second = await completeMarkPaidBill(past.id, { method: 'Tunai', paymentRef: 'TRX-DOUBLE' });
  assert.equal(second.ok, false);
  assert.match(second.error, /sudah lunas/i);
  assert.deepEqual(await getBill(past.id), before);
  assert.equal(before.paymentRef, 'TRX-LATE');

  // The list now shows this bill as paid (view + undo), never as mark-paid again.
  const el = { innerHTML: '' };
  await renderDetail(el, 'K01');
  const { rows } = tagihanRowsFromHtml(el.innerHTML);
  const row = rows.find((r) => r.id === past.id);
  assert.ok(row);
  assert.match(row.body, /Lunas/);
  assert.match(row.body, /data-action="view-proof"/);
  assert.match(row.body, /data-action="undo-paid-bill"/);
  assert.equal(row.body.includes('mark-paid-bill'), false);
});

test('undo by bill id on a past bill brings back the Tandai lunas action', async () => {
  const past = makeBill({ offset: -2 });
  await putBill(past);
  const paid = await completeMarkPaidBill(past.id, { method: 'QRIS', paymentRef: 'QR-7' });
  assert.equal(paid.ok, true);

  const result = await undoMarkPaidBill(past.id);
  assert.equal(result.ok, true);
  const bill = await getBill(past.id);
  assert.equal(bill.status, 'unpaid');
  assert.equal(bill.paidAt, null);
  assert.equal(bill.paymentMethod, null);
  assert.equal(bill.paymentRef, null);

  const el = { innerHTML: '' };
  await renderDetail(el, 'K01');
  const { rows } = tagihanRowsFromHtml(el.innerHTML);
  const row = rows.find((r) => r.id === past.id);
  assert.ok(row);
  assert.match(row.body, new RegExp(`data-action="mark-paid-bill" data-id="${past.id}"`));
  assert.equal(row.body.includes('undo-paid-bill'), false);
});

test('vacant detail lists stored debt without backfill, and the vacate prompt guards the unpaid current bill', async () => {
  const past = makeBill({ offset: -2 });
  await putBill(past);
  const currentId = `K01_${CURRENT}`;
  const currentBill = await getBill(currentId);
  assert.equal(currentBill.status, 'unpaid');

  assert.equal(
    vacateConfirmMessage(currentBill),
    `Tagihan bulan ini belum lunas, ${formatRupiah(RENT)} — hapus?`,
  );
  assert.equal(vacateConfirmMessage({ ...currentBill, status: 'paid' }), null);
  assert.equal(vacateConfirmMessage(null), null);

  // Confirmed vacate: only the current unpaid bill is deleted, past debt stays.
  await saveRoom('K01', { tenantName: '', rent: RENT, dueDay: 5, vacant: 'on' });
  assert.equal(await getBill(currentId), undefined);
  assert.ok(await getBill(past.id));

  const el = { innerHTML: '' };
  await renderDetail(el, 'K01');
  assert.equal(el.innerHTML.includes('open-backfill'), false);
  assert.equal(el.innerHTML.includes('Buat tagihan terlewat'), false);
  const { rows } = tagihanRowsFromHtml(el.innerHTML);
  assert.deepEqual(
    rows.map((r) => r.id),
    [past.id],
  );
  assert.match(rows[0].body, new RegExp(`data-action="mark-paid-bill" data-id="${past.id}"`));

  // Stored debt can still be settled after the room is vacant.
  const result = await completeMarkPaidBill(past.id, { method: 'Tunai' });
  assert.equal(result.ok, true);
  const settled = await getBill(past.id);
  assert.equal(settled.status, 'paid');
  assert.equal(settled.tenantName, 'Bu Sri');
});

test('backfill sheet renders the live preview, keeps values on error and disables when nothing is missing', async () => {
  const room = await getRoom('K01');
  const bills = await getBillsForRoom('K01');
  const { months } = backfillMonthOptions({ room, bills, today: NOW });
  const { startPeriod, endPeriod } = backfillDefaults({ room, bills, today: NOW });
  const preview = backfillPreview({ room, bills, startPeriod, endPeriod, today: NOW });
  assert.equal(preview.missing.length, 3);

  const base = {
    code: 'K01',
    tenantName: 'Bu Sri',
    startPeriod,
    endPeriod,
    options: months,
    preview,
    running: false,
    error: null,
  };
  const overlay = { innerHTML: '' };
  renderOverlay(overlay, { backfill: base });
  const html = overlay.innerHTML;
  assert.match(html, /Buat tagihan terlewat/);
  assert.match(html, /Bulan yang sudah punya tagihan akan dilewati\./);
  assert.match(html, /Tagihan yang akan dibuat \(3\)/);
  for (const row of preview.missing) assert.ok(html.includes(row.label), `missing month ${row.label}`);
  assert.ok(html.includes(preview.totalLabel));
  assert.match(html, new RegExp(`<option value="${startPeriod}" selected>`));
  assert.match(html, new RegExp(`<option value="${endPeriod}" selected>`));
  assert.match(html, /data-action="confirm-backfill"\s+class="[^"]*bg-primary/);
  assert.equal(/data-action="confirm-backfill"[^>]*disabled/.test(html), false);
  assert.match(html, /data-action="confirm-backfill"[^>]*>Buat 3 tagihan</);
  assert.match(
    html,
    /data-action="close-backfill" aria-label="Tutup" class="-mr-sm inline-flex w-11 h-11/,
  );

  // Error keeps the sheet and the chosen range on screen with the message.
  renderOverlay(overlay, {
    backfill: { ...base, error: 'Kamar kosong — tagihan tidak bisa dibuat' },
  });
  assert.match(overlay.innerHTML, /role="alert">Kamar kosong — tagihan tidak bisa dibuat</);
  assert.match(overlay.innerHTML, new RegExp(`<option value="${startPeriod}" selected>`));

  // All months already have bills: say so and disable confirm.
  const completePreview = backfillPreview({
    room,
    bills,
    startPeriod: CURRENT,
    endPeriod: CURRENT,
    today: NOW,
  });
  assert.equal(completePreview.missing.length, 0);
  renderOverlay(overlay, {
    backfill: { ...base, startPeriod: CURRENT, endPeriod: CURRENT, preview: completePreview },
  });
  assert.match(overlay.innerHTML, /Semua bulan di rentang ini sudah punya tagihan\./);
  assert.match(overlay.innerHTML, /data-action="confirm-backfill" disabled/);

  // While the write runs the confirm button is disabled and says so.
  renderOverlay(overlay, { backfill: { ...base, running: true } });
  assert.match(overlay.innerHTML, /data-action="confirm-backfill" disabled/);
  assert.match(overlay.innerHTML, /Menyimpan…/);
});
