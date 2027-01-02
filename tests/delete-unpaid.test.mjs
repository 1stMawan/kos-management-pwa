// Flow gate for deleting a mistakenly created past unpaid bill (js/actions.js
// deleteUnpaidBill + the `delete-unpaid-bill` action handler).
import 'fake-indexeddb/auto';
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  clearAllData,
  getAllBills,
  getBill,
  getBillsForRoom,
  putBill,
  putRoom,
} from '../js/db.js';
import { ACTION_HANDLERS, deleteUnpaidBill, deleteUnpaidBillAction } from '../js/actions.js';
import { billId, dueDateForPeriod, periodKey } from '../js/utils.js';

const NOW = new Date();
const MONTHS_ID = [
  'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember',
];

function periodFromNow(offset) {
  const d = new Date(NOW.getFullYear(), NOW.getMonth() + offset, 1);
  return { year: d.getFullYear(), monthIndex: d.getMonth(), period: periodKey(d.getFullYear(), d.getMonth()) };
}

function monthLabelOf(period) {
  const [year, month] = period.split('-').map(Number);
  return `${MONTHS_ID[month - 1]} ${year}`;
}

function room(code, extra = {}) {
  return {
    code,
    vacant: false,
    tenantName: `Penghuni ${code}`,
    phone: '081234567890',
    rent: 1000000,
    dueDay: 5,
    amenities: '',
    occupation: '',
    area: '',
    moveInDate: null,
    emergencyName: null,
    emergencyPhone: null,
    ...extra,
  };
}

function bill(code, period, extra = {}) {
  const [year, month] = period.split('-').map(Number);
  return {
    id: billId(code, period),
    roomCode: code,
    period,
    tenantName: `Penghuni ${code}`,
    amount: 1000000,
    dueDate: dueDateForPeriod(year, month - 1, 5).toISOString(),
    status: 'unpaid',
    paidAt: null,
    proofThumb: null,
    proofImage: null,
    paymentMethod: null,
    paymentRef: null,
    paymentNote: null,
    ...extra,
  };
}

beforeEach(async () => {
  await clearAllData();
  await putRoom(room('K01'));
  await putRoom(room('K02'));
});

test('a past unpaid bill is deleted and reports its Indonesian month label', async () => {
  const old = periodFromNow(-2);
  const stored = bill('K01', old.period);
  await putBill(stored);
  await putBill(bill('K01', periodFromNow(0).period)); // current period stays

  const res = await deleteUnpaidBill(stored.id);

  assert.equal(res.ok, true);
  assert.equal(res.error, null);
  assert.equal(res.message, `Tagihan ${monthLabelOf(old.period)} dihapus`);
  assert.deepEqual(res.bill, stored);
  assert.equal(await getBill(stored.id), undefined);
  // Only the targeted bill went away.
  assert.deepEqual((await getAllBills()).map((b) => b.id), [billId('K01', periodFromNow(0).period)]);
});

test('a paid bill is refused with the undo hint and zero writes', async () => {
  const oldPeriod = periodFromNow(-3).period;
  const paid = bill('K01', oldPeriod, {
    status: 'paid',
    paidAt: `${oldPeriod}-05T03:00:00.000Z`,
    paymentMethod: 'Transfer BCA',
    paymentRef: 'TRX-1',
    paymentNote: 'Transfer BCA • TRX-1',
  });
  await putBill(paid);
  const before = JSON.stringify(await getAllBills());

  const res = await deleteUnpaidBill(paid.id);

  assert.equal(res.ok, false);
  assert.equal(res.message, null);
  assert.equal(res.error, 'Tagihan sudah lunas — batalkan status lunas dulu');
  assert.deepEqual(res.bill, paid);
  assert.equal(await getBill(paid.id) !== undefined, true);
  assert.equal(JSON.stringify(await getAllBills()), before);
});

test('the current-period unpaid bill is refused and nothing is written', async () => {
  const current = periodFromNow(0);
  const stored = bill('K01', current.period);
  await putBill(stored);
  const before = JSON.stringify(await getAllBills());

  const res = await deleteUnpaidBill(stored.id);

  assert.equal(res.ok, false);
  assert.equal(res.message, null);
  assert.equal(res.error, 'Tagihan bulan ini tidak bisa dihapus');
  assert.deepEqual(res.bill, stored);
  assert.deepEqual(await getBill(stored.id), stored);
  assert.equal(JSON.stringify(await getAllBills()), before);
});

test('a missing or empty bill id is refused without writes', async () => {
  const old = periodFromNow(-2).period;
  const stored = bill('K01', old);
  await putBill(stored);
  const before = JSON.stringify(await getAllBills());
  const missing = billId('K01', periodFromNow(-9).period);

  for (const id of [missing, '', null, undefined]) {
    const res = await deleteUnpaidBill(id);
    assert.equal(res.ok, false);
    assert.equal(res.bill, null);
    assert.equal(res.message, null);
    assert.equal(res.error, 'Tagihan tidak ditemukan');
  }
  assert.equal(JSON.stringify(await getAllBills()), before);
});

test("a vacated room's past debt can be deleted while its paid bills stay", async () => {
  await putRoom(room('K02', { vacant: true, tenantName: '' }));
  const debtPeriod = periodFromNow(-2).period;
  const paidPeriod = periodFromNow(-4).period;
  const debt = bill('K02', debtPeriod, { tenantName: 'Bu Sri (lama)' });
  const paid = bill('K02', paidPeriod, {
    tenantName: 'Bu Sri (lama)',
    status: 'paid',
    paidAt: `${paidPeriod}-05T03:00:00.000Z`,
    paymentMethod: 'Tunai',
    paymentNote: 'Tunai',
  });
  await putBill(debt);
  await putBill(paid);

  const res = await deleteUnpaidBill(debt.id);

  assert.equal(res.ok, true);
  assert.equal(res.message, `Tagihan ${monthLabelOf(debtPeriod)} dihapus`);
  assert.equal(await getBill(debt.id), undefined);
  assert.deepEqual(await getBill(paid.id), paid);
  assert.deepEqual((await getBillsForRoom('K02')).map((b) => b.id), [paid.id]);
});

test('deleting the same bill twice reports not found the second time', async () => {
  const oldPeriod = periodFromNow(-2).period;
  const stored = bill('K01', oldPeriod);
  await putBill(stored);

  const first = await deleteUnpaidBill(stored.id);
  assert.equal(first.ok, true);
  assert.equal(await getBill(stored.id), undefined);

  const second = await deleteUnpaidBill(stored.id);
  assert.deepEqual(second, {
    ok: false,
    bill: null,
    message: null,
    error: 'Tagihan tidak ditemukan',
  });
});

test('ACTION_HANDLERS["delete-unpaid-bill"] deletes by { billId } payload', async () => {
  const oldPeriod = periodFromNow(-3).period;
  const stored = bill('K01', oldPeriod);
  await putBill(stored);
  const handler = ACTION_HANDLERS['delete-unpaid-bill'];
  assert.equal(typeof handler, 'function');

  const res = await handler({ billId: stored.id });

  assert.equal(res.ok, true);
  assert.equal(res.error, null);
  assert.equal(res.message, `Tagihan ${monthLabelOf(oldPeriod)} dihapus`);
  assert.deepEqual(res.bill, stored);
  assert.equal(await getBill(stored.id), undefined);
});

test('a bare string payload is accepted by the action handler', async () => {
  const oldPeriod = periodFromNow(-2).period;
  const stored = bill('K01', oldPeriod);
  await putBill(stored);

  const res = await deleteUnpaidBillAction(stored.id);

  assert.equal(res.ok, true);
  assert.equal(await getBill(stored.id), undefined);
  // Empty payload is the not-found refusal, not a crash.
  const empty = await deleteUnpaidBillAction();
  assert.deepEqual(empty, {
    ok: false,
    bill: null,
    message: null,
    error: 'Tagihan tidak ditemukan',
  });
});
