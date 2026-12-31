// Flow gate for advance payment ("bayar lanjut") — js/advance.js + the `advance-payment`
// action handler, over fake-indexeddb. No DOM.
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
  runTransaction,
} from '../js/db.js';
import { ensureSeeded } from '../js/seed.js';
import { ACTION_HANDLERS, advancePayment } from '../js/actions.js';
import { planAdvancePayment } from '../js/advance.js';
import { billId, dueDateForPeriod } from '../js/utils.js';

const P1 = '2026-03';
const P2 = '2026-04';
const P3 = '2026-05';
const PAID_AT = '2026-03-01T02:00:00.000Z';
const THUMB = 'data:image/jpeg;base64,THUMB';
const FULL = 'data:image/jpeg;base64,FULL';

async function occupy(code, { tenantName = 'Bu Sri', rent = 1250000, dueDay = 5 } = {}) {
  const room = await getRoom(code);
  await putRoom({ ...room, vacant: false, tenantName, rent, dueDay });
}

function unpaidBill(period, amount) {
  const [year, month] = period.split('-').map(Number);
  return {
    id: billId('K01', period),
    roomCode: 'K01',
    period,
    tenantName: 'Bu Sri',
    amount,
    dueDate: dueDateForPeriod(year, month - 1, 5).toISOString(),
    status: 'unpaid',
    paidAt: null,
    proofThumb: null,
    proofImage: null,
    paymentMethod: null,
    paymentRef: null,
    paymentNote: null,
  };
}

const sortById = (a, b) => a.id.localeCompare(b.id);

beforeEach(async () => {
  await clearAllData();
  await ensureSeeded();
});

test('advance payment creates paid bills for three months with rent, due date, paidAt, ref and proof', async () => {
  await occupy('K01', { tenantName: 'Bu Sri', rent: 1250000, dueDay: 5 });
  const room = await getRoom('K01');

  const res = await advancePayment({
    room,
    months: 3,
    startPeriod: P1,
    paidAt: PAID_AT,
    paymentMethod: 'Transfer BCA',
    paymentRef: 'TRX-ADV-01',
    paymentNote: 'Transfer BCA • TRX-ADV-01',
    proofThumb: THUMB,
    proofImage: FULL,
  });

  assert.equal(res.ok, true);
  assert.equal(res.error, null);
  assert.equal(res.created, 3);
  assert.equal(res.updated, 0);
  assert.equal(res.skipped, 0);
  assert.equal(res.total, 3 * 1250000);
  assert.deepEqual(res.periods, [P1, P2, P3]);

  const expected = [
    [P1, 2],
    [P2, 3],
    [P3, 4],
  ];
  for (const [period, monthIndex] of expected) {
    const bill = await getBill(billId('K01', period));
    assert.equal(bill.id, `K01_${period}`);
    assert.equal(bill.roomCode, 'K01');
    assert.equal(bill.period, period);
    assert.equal(bill.tenantName, 'Bu Sri');
    assert.equal(bill.amount, 1250000);
    assert.equal(bill.dueDate, dueDateForPeriod(2026, monthIndex, 5).toISOString());
    assert.equal(bill.status, 'paid');
    assert.equal(bill.paidAt, PAID_AT);
    assert.equal(bill.paymentMethod, 'Transfer BCA');
    assert.equal(bill.paymentRef, 'TRX-ADV-01');
    assert.equal(bill.paymentNote, 'Transfer BCA • TRX-ADV-01');
    assert.equal(bill.proofThumb, THUMB);
    assert.equal(bill.proofImage, FULL);
  }
});

test('advance payment mixes skip, mark-paid and create, keeping the existing amount of an unpaid bill', async () => {
  await occupy('K01', { tenantName: 'Bu Sri', rent: 1250000, dueDay: 5 });
  const paidBill = {
    ...unpaidBill(P1, 1200000),
    status: 'paid',
    paidAt: '2026-02-20T01:00:00.000Z',
    proofThumb: 'data:image/jpeg;base64,OLD',
    paymentMethod: 'Tunai',
    paymentNote: 'Tunai',
  };
  const openBill = unpaidBill(P2, 1150000);
  await putBill(paidBill);
  await putBill(openBill);

  const res = await advancePayment({
    room: 'K01',
    months: 3,
    startPeriod: P1,
    paidAt: PAID_AT,
    paymentMethod: 'Transfer BCA',
    paymentRef: 'TRX-MIX-01',
  });

  assert.equal(res.ok, true);
  assert.equal(res.created, 1);
  assert.equal(res.updated, 1);
  assert.equal(res.skipped, 1);
  assert.equal(res.total, 1150000 + 1250000);
  assert.deepEqual(res.periods, [P1, P2, P3]);

  // Already paid: untouched, proof and amount kept.
  assert.deepEqual(await getBill(paidBill.id), paidBill);

  // Unpaid: marked paid, charged amount and due date kept.
  const updated = await getBill(openBill.id);
  assert.equal(updated.status, 'paid');
  assert.equal(updated.amount, 1150000);
  assert.equal(updated.dueDate, openBill.dueDate);
  assert.equal(updated.tenantName, 'Bu Sri');
  assert.equal(updated.paidAt, PAID_AT);
  assert.equal(updated.paymentMethod, 'Transfer BCA');
  assert.equal(updated.paymentRef, 'TRX-MIX-01');
  assert.equal(updated.paymentNote, 'Transfer BCA • TRX-MIX-01');
  assert.equal(updated.proofThumb, null);
  assert.equal(updated.proofImage, null);

  // Missing: created paid from the room's current rent and dueDay.
  const created = await getBill(billId('K01', P3));
  assert.equal(created.status, 'paid');
  assert.equal(created.amount, 1250000);
  assert.equal(created.dueDate, dueDateForPeriod(2026, 4, 5).toISOString());
  assert.equal(created.tenantName, 'Bu Sri');
  assert.equal(created.paymentRef, 'TRX-MIX-01');
  assert.equal((await getBillsForRoom('K01')).length, 3);
});

test('advance payment is idempotent: rerunning the same inputs skips every period', async () => {
  await occupy('K01', { tenantName: 'Bu Sri', rent: 1250000, dueDay: 5 });
  const payload = {
    room: 'K01',
    months: 3,
    startPeriod: P1,
    paidAt: PAID_AT,
    paymentMethod: 'Transfer BCA',
    paymentRef: 'TRX-IDEM-01',
  };
  const first = await advancePayment(payload);
  assert.equal(first.ok, true);
  assert.equal(first.created, 3);
  const before = (await getBillsForRoom('K01')).sort(sortById);

  const second = await advancePayment(payload);
  assert.equal(second.ok, true);
  assert.equal(second.created, 0);
  assert.equal(second.updated, 0);
  assert.equal(second.skipped, 3);
  assert.equal(second.total, 0);
  assert.deepEqual(second.periods, [P1, P2, P3]);
  const after = (await getBillsForRoom('K01')).sort(sortById);
  assert.equal(after.length, 3);
  assert.deepEqual(after, before);

  // Different payment details on a rerun still change nothing.
  const third = await advancePayment({ ...payload, paidAt: '2026-06-01T00:00:00.000Z', paymentRef: 'TRX-NEW' });
  assert.equal(third.skipped, 3);
  assert.equal(third.total, 0);
  assert.deepEqual((await getBillsForRoom('K01')).sort(sortById), before);
});

test('advance payment on a vacant or unknown room fails with Kamar kosong and writes no bills', async () => {
  const res = await advancePayment({
    room: 'K02',
    months: 3,
    startPeriod: P1,
    paidAt: PAID_AT,
    paymentMethod: 'Transfer BCA',
  });
  assert.equal(res.ok, false);
  assert.equal(res.error, 'Kamar kosong');
  assert.equal(res.created, 0);
  assert.equal(res.updated, 0);
  assert.equal(res.skipped, 0);
  assert.equal(res.total, 0);
  assert.deepEqual(res.periods, []);
  for (const period of [P1, P2, P3]) {
    assert.equal((await getBillsForPeriod(period)).length, 0);
  }
  assert.equal((await getBillsForRoom('K02')).length, 0);

  // A room object payload cannot bypass the stored room's vacancy either.
  const room = await getRoom('K02');
  const viaObject = await advancePayment({ room: { ...room, vacant: false, tenantName: 'Palsu' }, months: 2, startPeriod: P1 });
  assert.equal(viaObject.ok, false);
  assert.equal(viaObject.error, 'Kamar kosong');
  assert.equal((await getBillsForRoom('K02')).length, 0);

  const unknown = await advancePayment({ room: 'K99', months: 3, startPeriod: P1 });
  assert.equal(unknown.ok, false);
  assert.match(unknown.error, /tidak ditemukan/i);
  assert.equal(unknown.total, 0);
  assert.equal((await getBillsForPeriod(P1)).length, 0);
});

test('advance payment rejects invalid months, startPeriod and paidAt without writing', async () => {
  await occupy('K01', { tenantName: 'Bu Sri', rent: 1250000, dueDay: 5 });
  const base = { room: 'K01', months: 3, startPeriod: P1, paidAt: PAID_AT };
  const badCases = [
    [{ ...base, months: 0 }, 'Jumlah bulan'],
    [{ ...base, months: 13 }, 'Jumlah bulan'],
    [{ ...base, months: 1.5 }, 'Jumlah bulan'],
    [{ ...base, months: '3' }, 'Jumlah bulan'],
    [{ ...base, startPeriod: '2026-13' }, 'Periode mulai'],
    [{ ...base, startPeriod: '2026-3' }, 'Periode mulai'],
    [{ ...base, startPeriod: 'maret-2026' }, 'Periode mulai'],
    [{ ...base, startPeriod: '' }, 'Periode mulai'],
    [{ ...base, paidAt: 'kemarin' }, 'Tanggal pembayaran'],
  ];

  for (const [payload, expected] of badCases) {
    const label = JSON.stringify(payload);
    const res = await advancePayment(payload);
    assert.equal(res.ok, false, label);
    assert.match(res.error, new RegExp(expected), label);
    assert.equal(res.created, 0, label);
    assert.equal(res.updated, 0, label);
    assert.equal(res.skipped, 0, label);
    assert.equal(res.total, 0, label);
    assert.deepEqual(res.periods, [], label);
    assert.equal((await getBillsForRoom('K01')).length, 0, label);
  }

  // The pure planner rejects the same inputs.
  const room = await getRoom('K01');
  for (const [payload] of badCases) {
    const plan = planAdvancePayment({
      room,
      months: payload.months,
      startPeriod: payload.startPeriod,
      today: new Date(PAID_AT),
      existingBills: [],
      payment: { paidAt: payload.paidAt },
    });
    assert.equal(plan.ok, false);
    assert.ok(plan.error);
    assert.equal(plan.total, 0);
    assert.deepEqual(plan.actions, []);
  }
  assert.equal((await getBillsForPeriod(P1)).length, 0);
});

test('advance payment attaches the proof to every bill it writes, created and updated', async () => {
  await occupy('K01', { tenantName: 'Bu Sri', rent: 1250000, dueDay: 5 });
  await putBill(unpaidBill(P2, 1100000));

  const res = await advancePayment({
    room: 'K01',
    months: 3,
    startPeriod: P1,
    paidAt: PAID_AT,
    paymentMethod: 'QRIS',
    paymentRef: 'QR-77',
    proofThumb: THUMB,
    proofImage: FULL,
  });
  assert.equal(res.ok, true);
  assert.equal(res.created, 2);
  assert.equal(res.updated, 1);
  assert.equal(res.total, 1100000 + 1250000 + 1250000);
  for (const period of [P1, P2, P3]) {
    const bill = await getBill(billId('K01', period));
    assert.equal(bill.proofThumb, THUMB, period);
    assert.equal(bill.proofImage, FULL, period);
    assert.equal(bill.paymentMethod, 'QRIS', period);
    assert.equal(bill.paymentNote, 'QRIS • QR-77', period);
  }

  // Thumb only: proofImage stays null and a missing ref yields the method-only note.
  await occupy('K02', { tenantName: 'Bu Tini', rent: 900000, dueDay: 10 });
  const res2 = await advancePayment({
    room: 'K02',
    months: 2,
    startPeriod: P1,
    paidAt: PAID_AT,
    paymentMethod: 'Tunai',
    proofThumb: THUMB,
  });
  assert.equal(res2.ok, true);
  assert.equal(res2.created, 2);
  assert.equal(res2.total, 2 * 900000);
  for (const period of [P1, P2]) {
    const bill = await getBill(billId('K02', period));
    assert.equal(bill.proofThumb, THUMB);
    assert.equal(bill.proofImage, null);
    assert.equal(bill.paymentMethod, 'Tunai');
    assert.equal(bill.paymentRef, null);
    assert.equal(bill.paymentNote, 'Tunai');
  }
});

test('planAdvancePayment is pure, rolls over the year and reports per-period actions', async () => {
  const room = { code: 'K01', tenantName: 'Bu Sri', vacant: false, rent: 1250000, dueDay: 28 };
  const existingBills = [
    {
      ...unpaidBill('2026-11', 1000000),
      status: 'paid',
      paidAt: '2026-11-01T00:00:00.000Z',
      paymentMethod: 'Tunai',
      paymentNote: 'Tunai',
    },
    unpaidBill('2026-12', 1100000),
  ];

  const plan = planAdvancePayment({
    room,
    months: 3,
    startPeriod: '2026-11',
    today: new Date('2026-10-15T00:00:00.000Z'),
    existingBills,
    payment: { paymentMethod: 'Transfer BRI', paymentRef: 'TRX-PLAN' },
  });

  assert.equal(plan.ok, true);
  assert.deepEqual(plan.periods, ['2026-11', '2026-12', '2027-01']);
  assert.deepEqual(
    plan.actions.map((entry) => entry.action),
    ['skip', 'mark-paid', 'create'],
  );
  assert.equal(plan.created, 1);
  assert.equal(plan.updated, 1);
  assert.equal(plan.skipped, 1);
  assert.equal(plan.total, 1100000 + 1250000);

  const [skip, markPaid, create] = plan.actions;
  assert.equal(skip.bill, existingBills[0]);
  assert.equal(markPaid.bill.status, 'paid');
  assert.equal(markPaid.bill.amount, 1100000);
  assert.equal(markPaid.bill.paymentNote, 'Transfer BRI • TRX-PLAN');
  assert.equal(create.id, 'K01_2027-01');
  assert.equal(create.bill.dueDate, dueDateForPeriod(2027, 0, 28).toISOString());
  assert.equal(create.bill.paidAt, '2026-10-15T00:00:00.000Z');
  assert.equal(create.bill.amount, 1250000);

  // Pure: planning wrote nothing to IndexedDB.
  assert.equal((await getBillsForPeriod('2026-12')).length, 0);
  assert.equal((await getBillsForPeriod('2027-01')).length, 0);
});

test('an error inside the advance transaction aborts every write, no partial bills', async () => {
  await assert.rejects(
    runTransaction(['bills'], 'readwrite', async ({ store, request }) => {
      await request(store('bills').put(unpaidBill(P1, 1250000)));
      throw new Error('boom');
    }),
    /boom/,
  );
  assert.equal(await getBill(billId('K01', P1)), undefined);

  // A clean run commits all of its writes together.
  await runTransaction(['bills'], 'readwrite', async ({ store, request }) => {
    await Promise.all([
      request(store('bills').put(unpaidBill(P1, 1250000))),
      request(store('bills').put(unpaidBill(P2, 1250000))),
    ]);
  });
  assert.equal((await getBill(billId('K01', P1))).amount, 1250000);
  assert.equal((await getBill(billId('K01', P2))).amount, 1250000);
});

test("ACTION_HANDLERS['advance-payment'] dispatches to the handler and defaults paidAt to now", async () => {
  await occupy('K01', { tenantName: 'Bu Sri', rent: 1250000, dueDay: 5 });
  assert.equal(typeof ACTION_HANDLERS['advance-payment'], 'function');

  const before = Date.now();
  const res = await ACTION_HANDLERS['advance-payment']({
    room: 'K01',
    months: 1,
    startPeriod: P1,
    paymentMethod: 'Tunai',
  });
  const after = Date.now();

  assert.equal(res.ok, true);
  assert.equal(res.created, 1);
  assert.equal(res.total, 1250000);
  const bill = await getBill(billId('K01', P1));
  assert.equal(bill.status, 'paid');
  assert.equal(bill.paymentMethod, 'Tunai');
  assert.equal(bill.paymentRef, null);
  assert.equal(bill.paymentNote, 'Tunai');
  const paidAtMs = Date.parse(bill.paidAt);
  assert.ok(paidAtMs >= before - 1000 && paidAtMs <= after + 1000, `paidAt ${bill.paidAt}`);
});
