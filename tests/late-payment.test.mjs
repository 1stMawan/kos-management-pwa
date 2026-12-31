// Flow gate for late payments (aturan tagihan rule 3): mark-paid/undo work by bill id for
// any stored bill, not only the current period.
import 'fake-indexeddb/auto';
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  clearAllData,
  exportSnapshot,
  getBill,
  getBillsForRoom,
  getRoom,
  putBill,
  putRoom,
} from '../js/db.js';
import {
  completeMarkPaid,
  completeMarkPaidBill,
  openMarkPaidBill,
  undoMarkPaid,
  undoMarkPaidBill,
} from '../js/actions.js';
import { normalizeRoomOnSave } from '../js/room-model.js';
import { renderHistory } from '../js/render.js';
import { syncBillAfterRoomSave } from '../js/bill-sync.js';
import { ensureSeeded } from '../js/seed.js';
import { billId, dueDateForPeriod, periodKey } from '../js/utils.js';

const NOW = new Date();
const RENT = 1250000;

function periodFromNow(offset) {
  const d = new Date(NOW.getFullYear(), NOW.getMonth() + offset, 1);
  return periodKey(d.getFullYear(), d.getMonth());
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

async function pastBill({ code = 'K01', monthsBack = 2, status = 'unpaid', tenantName = 'Bu Sri' } = {}) {
  const d = new Date(NOW.getFullYear(), NOW.getMonth() - monthsBack, 1);
  const period = periodKey(d.getFullYear(), d.getMonth());
  return {
    id: billId(code, period),
    roomCode: code,
    period,
    tenantName,
    amount: RENT,
    dueDate: dueDateForPeriod(d.getFullYear(), d.getMonth(), 5).toISOString(),
    status,
    paidAt: status === 'paid' ? `${period}-05T03:00:00.000Z` : null,
    proofThumb: null,
    proofImage: null,
    paymentMethod: status === 'paid' ? 'Transfer BCA' : null,
    paymentRef: status === 'paid' ? 'TRX-OLD' : null,
    paymentNote: status === 'paid' ? 'Transfer BCA • TRX-OLD' : null,
  };
}

beforeEach(async () => {
  await clearAllData();
  await ensureSeeded();
  await saveRoom('K01', { tenantName: 'Bu Sri', rent: RENT, dueDay: 5 });
});

test('a past unpaid bill can be marked paid by bill id and shows up in history', async () => {
  const old = await pastBill({ monthsBack: 2 });
  await putBill(old);

  const sheet = await openMarkPaidBill(old.id);
  assert.equal(sheet.billId, old.id);
  assert.equal(sheet.code, 'K01');
  assert.equal(sheet.period, old.period);
  assert.equal(sheet.tenantName, 'Bu Sri');
  assert.equal(sheet.amount, RENT);
  assert.equal(sheet.method, 'Transfer BCA');

  const state = { markPaid: sheet };
  const result = await completeMarkPaidBill(
    old.id,
    {
      method: 'Transfer BRI',
      paymentRef: ' TRX-LATE ',
      proofThumb: 'data:image/jpeg;base64,THUMB',
      proofImage: 'data:image/jpeg;base64,IMAGE',
    },
    state,
  );

  assert.equal(result.ok, true);
  assert.equal(result.error, null);
  assert.equal(result.message, 'K01 lunas — bukti tersimpan');
  assert.equal(state.markPaid, null);

  const paid = await getBill(old.id);
  assert.equal(paid.status, 'paid');
  assert.match(paid.paidAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(paid.paymentMethod, 'Transfer BRI');
  assert.equal(paid.paymentRef, 'TRX-LATE');
  assert.equal(paid.paymentNote, 'Transfer BRI • TRX-LATE');
  assert.equal(paid.proofThumb, 'data:image/jpeg;base64,THUMB');
  assert.equal(paid.proofImage, 'data:image/jpeg;base64,IMAGE');
  // Amount, period, due date and tenant snapshot are untouched by a late payment.
  assert.equal(paid.amount, RENT);
  assert.equal(paid.period, old.period);
  assert.equal(paid.dueDate, old.dueDate);
  assert.equal(paid.tenantName, 'Bu Sri');
  assert.deepEqual(result.bill, paid);

  // The paid bill is part of the room's history and of the exported backup.
  const history = await getBillsForRoom('K01');
  assert.ok(history.some((bill) => bill.id === old.id));
  const snapshot = await exportSnapshot();
  assert.ok(snapshot.bills.some((bill) => bill.id === old.id && bill.status === 'paid'));

  // ...and the history screen renders it for its own period.
  const appEl = { innerHTML: '' };
  await renderHistory(appEl, { historyPeriod: old.period });
  assert.match(appEl.innerHTML, /K01/);
  assert.match(appEl.innerHTML, /Transfer BRI • TRX-LATE/);
});

test('undo by bill id clears the six payment fields back to unpaid/null', async () => {
  const old = await pastBill({ monthsBack: 3 });
  await putBill(old);
  const paid = await completeMarkPaidBill(old.id, {
    method: 'QRIS',
    paymentRef: 'QR-9',
    proofThumb: 'data:image/jpeg;base64,THUMB',
    proofImage: 'data:image/jpeg;base64,IMAGE',
  });
  assert.equal(paid.ok, true);

  const result = await undoMarkPaidBill(old.id);

  assert.equal(result.ok, true);
  assert.equal(result.error, null);
  assert.equal(result.message, 'K01 dikembalikan ke belum bayar');
  const bill = await getBill(old.id);
  assert.equal(bill.status, 'unpaid');
  assert.equal(bill.paidAt, null);
  assert.equal(bill.proofThumb, null);
  assert.equal(bill.proofImage, null);
  assert.equal(bill.paymentMethod, null);
  assert.equal(bill.paymentRef, null);
  assert.equal(bill.paymentNote, null);
  // Nothing else moved.
  assert.equal(bill.amount, RENT);
  assert.equal(bill.period, old.period);
  assert.equal(bill.dueDate, old.dueDate);
  assert.deepEqual(bill, old);
});

test('marking an already paid bill paid again is a no-op', async () => {
  const old = await pastBill({ monthsBack: 2 });
  await putBill(old);
  const first = await completeMarkPaidBill(old.id, { method: 'Tunai', paymentRef: 'CASH-1' });
  assert.equal(first.ok, true);
  const before = await getBill(old.id);
  assert.equal(await openMarkPaidBill(old.id), null);

  const second = await completeMarkPaidBill(old.id, {
    method: 'Transfer BCA',
    paymentRef: 'TRX-DOUBLE',
    proofThumb: 'data:image/jpeg;base64,OTHER',
  });

  assert.equal(second.ok, false);
  assert.match(second.error, /sudah lunas/i);
  assert.deepEqual(await getBill(old.id), before);
  assert.equal(before.paymentRef, 'CASH-1');
});

test('missing bill ids and undoing an unpaid bill are refused without writes', async () => {
  const old = await pastBill({ monthsBack: 2 });
  await putBill(old);
  const before = await getBill(old.id);
  const missingId = billId('K01', '1999-01');

  assert.equal(await openMarkPaidBill(missingId), null);
  const missingPaid = await completeMarkPaidBill(missingId, { method: 'Tunai' });
  assert.equal(missingPaid.ok, false);
  assert.match(missingPaid.error, /tidak ditemukan/i);
  const missingUndo = await undoMarkPaidBill(missingId);
  assert.equal(missingUndo.ok, false);
  assert.match(missingUndo.error, /tidak ditemukan/i);

  const unpaidUndo = await undoMarkPaidBill(old.id);
  assert.equal(unpaidUndo.ok, false);
  assert.match(unpaidUndo.error, /belum lunas/i);
  assert.deepEqual(await getBill(old.id), before);
  const bills = await getBillsForRoom('K01');
  assert.deepEqual(bills.find((bill) => bill.id === old.id), before);
});

test('a late payment without a new proof keeps the proof already on the bill', async () => {
  const old = await pastBill({ monthsBack: 2 });
  old.proofThumb = 'data:image/jpeg;base64,EXISTING-THUMB';
  old.proofImage = 'data:image/jpeg;base64,EXISTING-IMAGE';
  await putBill(old);

  const result = await completeMarkPaidBill(old.id, { method: 'Tunai' });

  assert.equal(result.ok, true);
  const bill = await getBill(old.id);
  assert.equal(bill.status, 'paid');
  assert.equal(bill.proofThumb, 'data:image/jpeg;base64,EXISTING-THUMB');
  assert.equal(bill.proofImage, 'data:image/jpeg;base64,EXISTING-IMAGE');
  assert.equal(bill.paymentNote, 'Tunai');
});

test('a past unpaid bill can still be marked paid after the room is vacated', async () => {
  const old = await pastBill({ monthsBack: 2 });
  await putBill(old);
  await saveRoom('K01', { tenantName: '', rent: RENT, dueDay: 5, vacant: 'on' });
  assert.equal((await getRoom('K01')).vacant, true);

  // The past period with no bill is not backfilled for a vacant room,
  // but the stored debt can still be settled late.
  const result = await completeMarkPaidBill(old.id, { method: 'Transfer BCA', paymentRef: 'TRX-LATE' });

  assert.equal(result.ok, true);
  const bill = await getBill(old.id);
  assert.equal(bill.status, 'paid');
  assert.equal(bill.paymentRef, 'TRX-LATE');
  assert.equal(bill.tenantName, 'Bu Sri');
});

test('the current-period path still works through completeMarkPaid and undoMarkPaid', async () => {
  const id = billId('K01', periodFromNow(0));
  const msg = await completeMarkPaid('K01', { method: 'Transfer BCA', paymentRef: 'TRX-CUR' }, { markPaid: null });
  assert.equal(msg, 'K01 ditandai lunas');
  assert.equal((await getBill(id)).status, 'paid');
  // Second attempt on the same bill is a silent no-op.
  assert.equal(await completeMarkPaid('K01', { method: 'Tunai' }, { markPaid: null }), undefined);
  assert.equal((await getBill(id)).paymentRef, 'TRX-CUR');
  // Leaving the period is allowed from the current-period path too.
  const undoMsg = await undoMarkPaid('K01', { markPaid: null });
  assert.match(undoMsg, /belum bayar/);
  const bill = await getBill(id);
  assert.equal(bill.status, 'unpaid');
  assert.equal(bill.paymentRef, null);
  assert.equal(bill.paidAt, null);
});
