// Flow gate for the "bayar lanjut" (advance payment) UI: js/advance-ui.js, the sheet
// markup in js/render.js and the `advance-payment` dispatch it drives, over
// fake-indexeddb. No DOM: render functions return HTML strings.
import 'fake-indexeddb/auto';
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  clearAllData,
  getBill,
  getBillsForPeriod,
  getBillsForRoom,
  getRoom,
  putBill,
  putRoom,
} from '../js/db.js';
import { completeSetupWizard, ensureSeeded } from '../js/seed.js';
import { ACTION_HANDLERS, PAYMENT_METHODS } from '../js/actions.js';
import { renderDashboard, renderDetail, renderHistory, renderOverlay } from '../js/render.js';
import {
  ADVANCE_DEFAULT_METHOD,
  ADVANCE_DEFAULT_MONTHS,
  advancePayload,
  advanceSuccessMessage,
  advanceSummary,
  applyAdvanceChange,
  createAdvanceForm,
  createAdvanceSheet,
  isoDateLocal,
  paidAtFromDate,
  submitAdvance,
} from '../js/advance-ui.js';
import { normalizeRoomOnSave } from '../js/room-model.js';
import { billId, dueDateForPeriod, periodKey, parsePeriod } from '../js/utils.js';

const P1 = '2026-03';
const P2 = '2026-04';
const P3 = '2026-05';
const FIXED_NOW = new Date('2026-02-20T03:00:00.000Z');
const THUMB = 'data:image/jpeg;base64,THUMB';
const FULL = 'data:image/jpeg;base64,FULL';

async function occupy(code, { tenantName = 'Bu Sri', rent = 1250000, dueDay = 5 } = {}) {
  const room = await getRoom(code);
  const fd = new FormData();
  fd.set('tenantName', tenantName);
  fd.set('rent', String(rent));
  fd.set('dueDay', String(dueDay));
  await putRoom(normalizeRoomOnSave(room, fd));
  return getRoom(code);
}

function unpaidBill(period, amount, { code = 'K01', dueDay = 5 } = {}) {
  const { year, monthIndex } = parsePeriod(period);
  return {
    id: billId(code, period),
    roomCode: code,
    period,
    tenantName: 'Bu Sri',
    amount,
    dueDate: dueDateForPeriod(year, monthIndex, dueDay).toISOString(),
    status: 'unpaid',
    paidAt: null,
    proofThumb: null,
    proofImage: null,
    paymentMethod: null,
    paymentRef: null,
    paymentNote: null,
  };
}

function shiftPeriod(period, delta) {
  const { year, monthIndex } = parsePeriod(period);
  const d = new Date(year, monthIndex + delta, 1);
  return periodKey(d.getFullYear(), d.getMonth());
}

/** A fixed-date advance sheet for K01: 3 months from P1, paid 2026-03-01. */
async function fixedSheet(room) {
  const bills = await getBillsForRoom(room.code);
  const sheet = createAdvanceSheet({ room, bills, now: FIXED_NOW });
  sheet.form.startPeriod = P1;
  sheet.form.months = 3;
  sheet.form.paidDate = '2026-03-01';
  return sheet;
}

beforeEach(async () => {
  await clearAllData();
  await ensureSeeded();
});

test('createAdvanceForm defaults to 3 months from the current month, paid today, first method', () => {
  const now = new Date(2026, 11, 31, 9, 30);
  const form = createAdvanceForm(now);
  assert.equal(ADVANCE_DEFAULT_MONTHS, 3);
  assert.equal(form.months, 3);
  assert.equal(form.startPeriod, '2026-12');
  assert.equal(form.paidDate, '2026-12-31');
  assert.equal(form.paidDate, isoDateLocal(now));
  assert.equal(form.method, ADVANCE_DEFAULT_METHOD);
  assert.equal(form.method, PAYMENT_METHODS[0]);
  assert.equal(form.paymentRef, '');
  // No note field: docs/contract.md § Advance payment — the stored note is derived by
  // paymentLabel() (`method • ref`, else method), so a typed note would never be saved.
  assert.equal('paymentNote' in form, false);
  assert.equal(form.proofThumb, null);
  assert.equal(form.proofImage, null);
  assert.match(paidAtFromDate('2026-12-31', now), /^2026-12-31T/);
  assert.equal(paidAtFromDate('2026-02-30', now), null);
  assert.equal(paidAtFromDate('', now), null);
});

test('applyAdvanceChange edits the form fields, keeps months in 1..12 and clears a backend error', () => {
  const sheet = createAdvanceSheet({
    room: { code: 'K01', tenantName: 'Bu Sri', vacant: false, rent: 1250000, dueDay: 5 },
    now: FIXED_NOW,
  });
  assert.equal(sheet.form.startPeriod, '2026-02');
  sheet.error = 'Kamar kosong';

  applyAdvanceChange(sheet, 'months', '5');
  assert.equal(sheet.form.months, 5);
  assert.equal(sheet.error, null);
  applyAdvanceChange(sheet, 'months', '99');
  assert.equal(sheet.form.months, 12);
  applyAdvanceChange(sheet, 'months', '0');
  assert.equal(sheet.form.months, 1);
  applyAdvanceChange(sheet, 'months', 'abc');
  assert.equal(sheet.form.months, 1);

  applyAdvanceChange(sheet, 'startMonth', '12');
  assert.equal(sheet.form.startPeriod, '2026-12');
  applyAdvanceChange(sheet, 'startYear', '2027');
  assert.equal(sheet.form.startPeriod, '2027-12');
  applyAdvanceChange(sheet, 'startMonth', '13');
  assert.equal(sheet.form.startPeriod, '2027-12');

  applyAdvanceChange(sheet, 'method', 'QRIS');
  assert.equal(sheet.form.method, 'QRIS');
  applyAdvanceChange(sheet, 'paymentRef', 'TRX-9');
  applyAdvanceChange(sheet, 'paymentNote', 'catatan');
  assert.equal(sheet.form.paymentRef, 'TRX-9');
  assert.equal('paymentNote' in sheet.form, false, 'paymentNote is not part of the sheet form');
  applyAdvanceChange(sheet, 'paidDate', '');
  assert.equal(sheet.form.paidDate, '');
  applyAdvanceChange(sheet, 'unknownField', 'x');
  assert.equal(sheet.form.paymentRef, 'TRX-9');
});

test('advanceSummary previews covered periods, total and warnings for pre-paid, unpaid and missing months', async () => {
  await occupy('K01');
  const room = await getRoom('K01');
  // P1 already paid (older, cheaper), P2 unpaid (stored amount), P3 missing entirely.
  await putBill({
    ...unpaidBill(P1, 1000000),
    status: 'paid',
    paidAt: '2026-01-05T02:00:00.000Z',
    paymentMethod: 'Tunai',
    paymentNote: 'Tunai',
  });
  await putBill(unpaidBill(P2, 1150000));
  const bills = await getBillsForRoom('K01');
  const sheet = createAdvanceSheet({ room, bills, now: FIXED_NOW });
  sheet.form.startPeriod = P1;
  sheet.form.paidDate = '2026-03-01';

  const summary = advanceSummary({ room, bills, form: sheet.form, now: FIXED_NOW });
  assert.equal(summary.ok, true);
  assert.equal(summary.error, null);
  assert.equal(summary.notice, null);
  assert.deepEqual(summary.periods, [P1, P2, P3]);
  assert.equal(summary.periodLabel, 'Maret 2026 – Mei 2026');
  assert.equal(summary.created, 1);
  assert.equal(summary.updated, 1);
  assert.equal(summary.skipped, 1);
  // The skipped paid bill adds nothing; P2 keeps its stored 1.150.000, P3 uses rent.
  assert.equal(summary.total, 1150000 + 1250000);
  assert.equal(summary.allPaid, false);
  assert.equal(summary.canSubmit, true);
  assert.deepEqual(summary.warnings, [
    '1 bulan sudah lunas — akan dilewati',
    '1 bulan belum bayar — akan ditandai lunas',
    '1 bulan baru — akan dibuat lunas',
  ]);
  assert.deepEqual(summary.rows.map((r) => [r.label, r.action]), [
    ['Maret 2026', 'skip'],
    ['April 2026', 'mark-paid'],
    ['Mei 2026', 'create'],
  ]);
});

test('every covered month already paid shows "Semua bulan sudah tercatat" and refuses to submit', async () => {
  await occupy('K01');
  const room = await getRoom('K01');
  for (const period of [P1, P2, P3]) {
    await putBill({
      ...unpaidBill(period, 1250000),
      status: 'paid',
      paidAt: '2026-01-05T02:00:00.000Z',
      paymentMethod: 'Tunai',
      paymentNote: 'Tunai',
    });
  }
  const sheet = await fixedSheet(room);
  const summary = advanceSummary({ room, bills: sheet.bills, form: sheet.form, now: FIXED_NOW });
  assert.equal(summary.ok, true);
  assert.equal(summary.allPaid, true);
  assert.equal(summary.canSubmit, false);
  assert.equal(summary.notice, 'Semua bulan sudah tercatat');
  assert.equal(summary.total, 0);
  assert.equal(summary.skipped, 3);

  let dispatched = 0;
  const outcome = await submitAdvance(sheet, {
    now: FIXED_NOW,
    dispatch: async () => {
      dispatched += 1;
      return { ok: true, created: 0, updated: 0, skipped: 3, total: 0, periods: [P1, P2, P3], error: null };
    },
  });
  assert.equal(outcome.ok, false);
  assert.equal(outcome.error, 'Semua bulan sudah tercatat');
  assert.equal(dispatched, 0, 'an all-paid sheet must never dispatch');
});

test('advance summary and submit refuse a vacant room, an invalid date and surface dispatch errors', async () => {
  const vacantRoom = await getRoom('K02');
  const vacantSheet = createAdvanceSheet({ room: vacantRoom, bills: [], now: FIXED_NOW });
  vacantSheet.form.startPeriod = P1;
  const vacantSummary = advanceSummary({
    room: vacantRoom,
    bills: [],
    form: vacantSheet.form,
    now: FIXED_NOW,
  });
  assert.equal(vacantSummary.ok, false);
  assert.equal(vacantSummary.error, 'Kamar kosong');
  assert.equal(vacantSummary.canSubmit, false);
  let calls = 0;
  const vacantOutcome = await submitAdvance(vacantSheet, {
    now: FIXED_NOW,
    dispatch: async () => {
      calls += 1;
      return { ok: true };
    },
  });
  assert.equal(vacantOutcome.ok, false);
  assert.match(vacantOutcome.error, /Kamar kosong/);
  assert.equal(calls, 0, 'a vacant room must never reach the action');
  assert.equal((await getBillsForRoom('K02')).length, 0);

  await occupy('K01');
  const room = await getRoom('K01');
  const sheet = createAdvanceSheet({ room, bills: [], now: FIXED_NOW });
  sheet.form.startPeriod = P1;
  sheet.form.paidDate = '';
  const badDate = advanceSummary({ room, bills: [], form: sheet.form, now: FIXED_NOW });
  assert.equal(badDate.ok, false);
  assert.equal(badDate.error, 'Tanggal pembayaran tidak valid');
  const badOutcome = await submitAdvance(sheet, {
    now: FIXED_NOW,
    dispatch: async () => {
      calls += 1;
      return { ok: true };
    },
  });
  assert.equal(badOutcome.ok, false);
  assert.equal(badOutcome.error, 'Tanggal pembayaran tidak valid');
  assert.equal(calls, 0);

  sheet.form.paidDate = '2026-03-01';
  const refused = await submitAdvance(sheet, {
    now: FIXED_NOW,
    dispatch: async () => ({ ok: false, error: 'Kamar kosong' }),
  });
  assert.equal(refused.ok, false);
  assert.equal(refused.error, 'Kamar kosong');
  assert.equal(refused.result.ok, false);

  const thrown = await submitAdvance(sheet, {
    now: FIXED_NOW,
    dispatch: async () => {
      throw new Error('Penyimpanan penuh');
    },
  });
  assert.equal(thrown.ok, false);
  assert.equal(thrown.error, 'Penyimpanan penuh');
  assert.equal((await getBillsForRoom('K01')).length, 0);
});

test('flow: 3 months with one pre-paid and one missing month save as paid, show in history and clear the dashboard', async () => {
  const now = new Date();
  const PERIOD = periodKey(now.getFullYear(), now.getMonth());
  const NEXT = shiftPeriod(PERIOD, 1);
  const NEXT2 = shiftPeriod(PERIOD, 2);

  await occupy('K01', { tenantName: 'Bu Sri', rent: 1250000, dueDay: 5 });
  await completeSetupWizard(); // creates the current-period unpaid bill
  const prepaid = {
    ...unpaidBill(NEXT, 1200000),
    status: 'paid',
    paidAt: '2026-01-10T02:00:00.000Z',
    paymentMethod: 'Tunai',
    paymentNote: 'Tunai',
    proofThumb: 'data:image/jpeg;base64,OLD',
  };
  await putBill(prepaid);
  assert.equal((await getBillsForRoom('K01')).length, 2);
  assert.equal(await getBill(billId('K01', NEXT2)), undefined);

  const room = await getRoom('K01');
  const sheet = createAdvanceSheet({ room, bills: await getBillsForRoom('K01'), now });
  sheet.form.paymentRef = 'TRX-ADV-UI';
  sheet.form.proofThumb = THUMB;
  sheet.form.proofImage = FULL;
  assert.equal('paymentNote' in advancePayload({ room, form: sheet.form }, now), false);

  // Sheet defaults: 3 months starting this month, so the pre-paid + missing months mix.
  assert.equal(sheet.form.months, 3);
  assert.equal(sheet.form.startPeriod, PERIOD);
  const summary = advanceSummary({ room, bills: sheet.bills, form: sheet.form, now });
  assert.equal(summary.ok, true);
  assert.deepEqual(summary.periods, [PERIOD, NEXT, NEXT2]);
  assert.equal(summary.created, 1);
  assert.equal(summary.updated, 1);
  assert.equal(summary.skipped, 1);
  assert.equal(summary.total, 1250000 + 1250000);
  assert.equal(summary.canSubmit, true);

  const before = Date.now();
  const outcome = await submitAdvance(sheet);
  const after = Date.now();
  assert.equal(outcome.ok, true);
  assert.equal(outcome.message, 'Dicatat: 3 bulan • Rp 2.500.000 (1 baru, 1 diperbarui, 1 dilewati)');

  // Current month: marked paid with the payment details + proof.
  const currentBill = await getBill(billId('K01', PERIOD));
  assert.equal(currentBill.status, 'paid');
  assert.equal(currentBill.amount, 1250000);
  assert.equal(currentBill.paymentMethod, ADVANCE_DEFAULT_METHOD);
  assert.equal(currentBill.paymentRef, 'TRX-ADV-UI');
  assert.equal(currentBill.paymentNote, 'Transfer BCA • TRX-ADV-UI');
  assert.equal(currentBill.proofThumb, THUMB);
  assert.equal(currentBill.proofImage, FULL);
  const paidAtMs = Date.parse(currentBill.paidAt);
  assert.ok(paidAtMs >= before - 1000 && paidAtMs <= after + 1000, `paidAt ${currentBill.paidAt}`);

  // Pre-paid month: untouched (stored amount, proof and paidAt kept).
  assert.deepEqual(await getBill(billId('K01', NEXT)), prepaid);

  // Missing month: created paid with the room's rent and due day.
  const created = await getBill(billId('K01', NEXT2));
  assert.equal(created.status, 'paid');
  assert.equal(created.amount, 1250000);
  const next2 = parsePeriod(NEXT2);
  assert.equal(created.dueDate, dueDateForPeriod(next2.year, next2.monthIndex, 5).toISOString());
  assert.equal(created.tenantName, 'Bu Sri');
  assert.equal(created.paymentRef, 'TRX-ADV-UI');
  assert.equal(created.proofThumb, THUMB);
  assert.equal((await getBillsForRoom('K01')).length, 3);

  // History: the future month appears as paid.
  const hist = { innerHTML: '' };
  await renderHistory(hist, { historyPeriod: NEXT2 });
  assert.match(hist.innerHTML, /Bu Sri/);
  assert.match(hist.innerHTML, /K01/);
  assert.match(hist.innerHTML, /Rp\s1\.250\.000/);
  assert.match(hist.innerHTML, /1 transaksi lunas/);

  // Dashboard: current month is paid, no unpaid month left for reminders.
  const dash = { innerHTML: '' };
  await renderDashboard(dash, { filter: 'all' });
  assert.match(dash.innerHTML, /1\/1 Lunas/);
  assert.match(dash.innerHTML, /Belum Bayar \(0\)/);
  const currentBills = await getBillsForPeriod(PERIOD);
  assert.equal(currentBills.length, 1);
  assert.equal(currentBills.every((b) => b.status === 'paid'), true);
  for (const period of [NEXT, NEXT2]) {
    const bills = await getBillsForPeriod(period);
    assert.equal(bills.every((b) => b.status !== 'unpaid'), true, `${period} must have no unpaid bill`);
  }
});

test('confirming twice or re-running the advance leaves no duplicates', async () => {
  await occupy('K01');
  const room = await getRoom('K01');
  const sheet = await fixedSheet(room);

  // Two submits racing on the same sheet (the UI busy flag blocks this; the data must
  // still hold if a tap slips through).
  const [first, second] = await Promise.all([
    submitAdvance(sheet, { now: FIXED_NOW }),
    submitAdvance(sheet, { now: FIXED_NOW }),
  ]);
  assert.ok(first.ok || second.ok, 'at least one submit must succeed');
  for (const result of [first, second]) {
    if (!result.ok) assert.equal(result.error, 'Semua bulan sudah tercatat');
  }
  const afterDouble = (await getBillsForRoom('K01')).sort((a, b) => a.id.localeCompare(b.id));
  assert.equal(afterDouble.length, 3);
  assert.deepEqual(afterDouble.map((b) => b.id), [`K01_${P1}`, `K01_${P2}`, `K01_${P3}`]);
  assert.equal(afterDouble.every((b) => b.status === 'paid'), true);
  assert.equal(new Set(afterDouble.map((b) => b.id)).size, 3);

  // Re-open the sheet: every month is already recorded, so the confirm is refused.
  const reopened = await fixedSheet(room);
  const summary = advanceSummary({ room, bills: reopened.bills, form: reopened.form, now: FIXED_NOW });
  assert.equal(summary.allPaid, true);
  assert.equal(summary.notice, 'Semua bulan sudah tercatat');
  const refused = await submitAdvance(reopened, { now: FIXED_NOW });
  assert.equal(refused.ok, false);
  assert.equal(refused.error, 'Semua bulan sudah tercatat');
  assert.deepEqual((await getBillsForRoom('K01')).sort((a, b) => a.id.localeCompare(b.id)), afterDouble);

  // Even calling the action directly again changes nothing.
  const again = await ACTION_HANDLERS['advance-payment'](
    advancePayload({ room, form: reopened.form }, FIXED_NOW),
  );
  assert.equal(again.ok, true);
  assert.equal(again.created, 0);
  assert.equal(again.updated, 0);
  assert.equal(again.skipped, 3);
  assert.equal(again.total, 0);
  assert.deepEqual((await getBillsForRoom('K01')).sort((a, b) => a.id.localeCompare(b.id)), afterDouble);
  assert.equal(advanceSuccessMessage(again), 'Semua bulan sudah tercatat');
});

test('advance sheet markup shows the live summary, warnings, busy and error states', async () => {
  await occupy('K01');
  const room = await getRoom('K01');
  await putBill({
    ...unpaidBill(P2, 1150000),
    status: 'paid',
    paidAt: '2026-01-05T02:00:00.000Z',
    paymentMethod: 'Tunai',
    paymentNote: 'Tunai',
  });
  const sheet = await fixedSheet(room);
  // P1 is missing (create), P2 pre-paid (skip), P3 missing (create).
  sheet.form.paymentRef = 'TRX-9';
  sheet.form.proofThumb = THUMB;
  sheet.form.preview = FULL;

  const el = { innerHTML: '' };
  renderOverlay(el, { advance: sheet });
  const html = el.innerHTML;
  assert.match(html, /Bayar lanjut/);
  assert.match(html, /role="dialog"/);
  assert.match(html, /data-action="close-advance" aria-label="Tutup"/);
  for (const field of ['months', 'startMonth', 'startYear', 'paidDate', 'method', 'paymentRef']) {
    assert.match(html, new RegExp(`name="${field}"`), `missing field ${field}`);
  }
  // No editable Catatan input: docs/contract.md § Advance payment derives the stored note
  // from `method • ref`, so the field would silently drop whatever the owner typed.
  assert.doesNotMatch(html, /name="paymentNote"/);
  assert.doesNotMatch(html, /Catatan \(opsional\)/);
  assert.match(html, /<option value="3" selected>3 bulan<\/option>/);
  assert.match(html, /<option value="3" selected>Maret<\/option>/);
  assert.match(html, /<option value="2026" selected>2026<\/option>/);
  assert.match(html, /Maret 2026 – Mei 2026/);
  assert.match(html, /Rp\s2\.500\.000/);
  assert.match(html, /2 bulan baru — akan dibuat lunas/);
  assert.match(html, /1 bulan sudah lunas — akan dilewati/);
  assert.match(html, /value="TRX-9"/);
  assert.match(html, /alt="Pratinjau bukti"/);
  assert.match(html, /data-action="confirm-advance"[^>]*>Catat bayar lanjut<\/button>/);
  assert.match(html, /data-action="proof-file"/);
  assert.doesNotMatch(html, /data-action="confirm-advance" disabled/);

  // Busy: confirm disabled, label changes, close ignored by the handler.
  sheet.busy = true;
  renderOverlay(el, { advance: sheet });
  assert.match(el.innerHTML, /data-action="confirm-advance" disabled aria-busy="true"/);
  assert.match(el.innerHTML, /Menyimpan…/);
  assert.doesNotMatch(el.innerHTML, /Catat bayar lanjut/);

  // Backend error: stays on the sheet, values intact, alert role.
  sheet.busy = false;
  sheet.error = 'Kamar kosong';
  renderOverlay(el, { advance: sheet });
  assert.match(el.innerHTML, /role="alert">Kamar kosong</);
  assert.match(el.innerHTML, /value="TRX-9"/);
  assert.match(el.innerHTML, /data-action="confirm-advance"[^>]*>Catat bayar lanjut<\/button>/);

  // Every covered month already paid: notice shown, confirm disabled.
  sheet.error = null;
  sheet.form.months = 1;
  sheet.form.startPeriod = P2;
  renderOverlay(el, { advance: sheet });
  assert.match(el.innerHTML, /Semua bulan sudah tercatat/);
  assert.match(el.innerHTML, /data-action="confirm-advance" disabled/);
  assert.doesNotMatch(el.innerHTML, /Total dicatat/);
});

test('room detail offers "Bayar lanjut" only for a room with a tenant', async () => {
  await occupy('K01');
  await completeSetupWizard();

  const occupied = { innerHTML: '' };
  await renderDetail(occupied, 'K01');
  assert.match(occupied.innerHTML, /data-action="open-advance" data-code="K01"/);
  assert.match(occupied.innerHTML, /Bayar lanjut/);

  const vacant = { innerHTML: '' };
  await renderDetail(vacant, 'K02');
  assert.doesNotMatch(vacant.innerHTML, /open-advance/);
  assert.doesNotMatch(vacant.innerHTML, /Bayar lanjut/);
});
