// Flow gate for the save-room-form -> bill sync path (js/bill-sync.js), no DOM.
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
import { completeMarkPaid } from '../js/actions.js';
import { normalizeRoomOnSave } from '../js/room-model.js';
import { billId, dueDateForPeriod, periodKey } from '../js/utils.js';
import { syncBillAfterRoomSave } from '../js/bill-sync.js';
import { ensureSeeded } from '../js/seed.js';

const NOW = new Date();
const PERIOD = periodKey(NOW.getFullYear(), NOW.getMonth());

function monthsAgo(n) {
  const d = new Date(NOW.getFullYear(), NOW.getMonth() - n, 1);
  return d;
}

function pastBill({ code, monthsBack, status, tenantName = 'Bu Sri' }) {
  const d = monthsAgo(monthsBack);
  const period = periodKey(d.getFullYear(), d.getMonth());
  return {
    id: billId(code, period),
    roomCode: code,
    period,
    tenantName,
    amount: 1250000,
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

async function saveRoom(code, fields) {
  const room = await getRoom(code);
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, String(v));
  const updated = normalizeRoomOnSave(room, fd);
  await putRoom(updated);
  await syncBillAfterRoomSave(code, updated);
  return updated;
}

beforeEach(async () => {
  await clearAllData();
  await ensureSeeded();
});

test('saving an occupied room creates an unpaid bill for the current period', async () => {
  await saveRoom('K01', { tenantName: 'Bu Sri', rent: 1250000, dueDay: 5 });

  const bills = await getBillsForPeriod(PERIOD);
  assert.equal(bills.length, 1);
  const bill = bills[0];
  assert.equal(bill.id, billId('K01', PERIOD));
  assert.equal(bill.roomCode, 'K01');
  assert.equal(bill.period, PERIOD);
  assert.equal(bill.tenantName, 'Bu Sri');
  assert.equal(bill.amount, 1250000);
  assert.equal(bill.dueDate, dueDateForPeriod(NOW.getFullYear(), NOW.getMonth(), 5).toISOString());
  assert.equal(bill.status, 'unpaid');
  assert.equal(bill.paidAt, null);
  assert.equal(bill.proofThumb, null);
  assert.equal(bill.proofImage, null);
  assert.equal(bill.paymentMethod, null);
  assert.equal(bill.paymentRef, null);
  assert.equal(bill.paymentNote, null);
});

test('changing rent and dueDay of an occupied room updates its unpaid bill', async () => {
  await saveRoom('K01', { tenantName: 'Bu Sri', rent: 1250000, dueDay: 5 });
  await saveRoom('K01', { tenantName: 'Bu Sri', rent: 1400000, dueDay: 12 });

  const bills = await getBillsForPeriod(PERIOD);
  assert.equal(bills.length, 1);
  assert.equal(bills[0].amount, 1400000);
  assert.equal(bills[0].dueDate, dueDateForPeriod(NOW.getFullYear(), NOW.getMonth(), 12).toISOString());
  assert.equal(bills[0].status, 'unpaid');
});

test('a paid bill is left untouched when the room is saved again', async () => {
  await saveRoom('K01', { tenantName: 'Bu Sri', rent: 1250000, dueDay: 5 });
  await completeMarkPaid('K01', { method: 'Transfer BCA', paymentRef: 'TRX-010' }, { markPaid: null });
  const before = await getBill(billId('K01', PERIOD));

  await saveRoom('K01', { tenantName: 'Bu Sri', rent: 1400000, dueDay: 12 });

  const after = await getBill(billId('K01', PERIOD));
  assert.deepEqual(after, before);
  assert.equal(after.status, 'paid');
  assert.equal(after.amount, 1250000);
  assert.equal(after.paymentRef, 'TRX-010');
});

test('clearing the tenant removes the room bills', async () => {
  await saveRoom('K01', { tenantName: 'Bu Sri', rent: 1250000, dueDay: 5 });
  assert.equal((await getBillsForPeriod(PERIOD)).length, 1);

  const vacated = await saveRoom('K01', { tenantName: '', rent: 1250000, dueDay: 5, vacant: 'on' });

  assert.equal(vacated.vacant, true);
  assert.equal((await getBillsForPeriod(PERIOD)).length, 0);
  assert.equal(await getBill(billId('K01', PERIOD)), undefined);
});

test('vacating a room keeps paid history and past periods, deleting only the current unpaid bill', async () => {
  await saveRoom('K01', { tenantName: 'Bu Sri', rent: 1250000, dueDay: 5 });
  const paidHistory = pastBill({ code: 'K01', monthsBack: 1, status: 'paid' });
  const oldUnpaid = pastBill({ code: 'K01', monthsBack: 2, status: 'unpaid', tenantName: 'Penghuni Lama' });
  await putBill(paidHistory);
  await putBill(oldUnpaid);
  assert.ok(await getBill(billId('K01', PERIOD)));

  const vacated = await saveRoom('K01', { tenantName: '', rent: 1250000, dueDay: 5, vacant: 'on' });

  assert.equal(vacated.vacant, true);
  // The current unpaid bill is gone...
  assert.equal(await getBill(billId('K01', PERIOD)), undefined);
  // ...but paid and past-period bills are history and must still be there.
  assert.deepEqual(await getBill(paidHistory.id), paidHistory);
  assert.deepEqual(await getBill(oldUnpaid.id), oldUnpaid);
  const remaining = await getBillsForRoom('K01');
  assert.deepEqual(remaining.map((b) => b.id).sort(), [oldUnpaid.id, paidHistory.id].sort());
});

test('vacating a room whose current bill is already paid deletes nothing', async () => {
  await saveRoom('K01', { tenantName: 'Bu Sri', rent: 1250000, dueDay: 5 });
  await completeMarkPaid('K01', { method: 'Transfer BCA', paymentRef: 'TRX-099' }, { markPaid: null });
  const before = await getBill(billId('K01', PERIOD));

  const vacated = await saveRoom('K01', { tenantName: '', rent: 1250000, dueDay: 5, vacant: 'on' });

  assert.equal(vacated.vacant, true);
  const after = await getBill(billId('K01', PERIOD));
  assert.deepEqual(after, before);
  assert.equal(after.status, 'paid');
  assert.equal(after.paymentRef, 'TRX-099');
  assert.equal((await getBillsForRoom('K01')).length, 1);
});
