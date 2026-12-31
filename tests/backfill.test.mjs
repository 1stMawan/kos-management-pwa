// Flow gate for the missing-bill backfill ("buat tagihan terlewat", js/backfill.js):
// plan + apply over a range of periods, skip existing bills, reject invalid input
// without writing anything, and stay idempotent on rerun.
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
import { ACTION_HANDLERS, backfillBills } from '../js/actions.js';
import { applyBackfill, MAX_BACKFILL_MONTHS, planBackfill } from '../js/backfill.js';
import { normalizeRoomOnSave } from '../js/room-model.js';
import { ensureSeeded } from '../js/seed.js';
import { billId, dueDateForPeriod, parsePeriod, periodKey } from '../js/utils.js';

const NOW = new Date();
const RENT = 1250000;
const DUE_DAY = 5;

/** Period key for the month `offset` months from the current one (0 = this month). */
function periodFromNow(offset) {
  const d = new Date(NOW.getFullYear(), NOW.getMonth() + offset, 1);
  return periodKey(d.getFullYear(), d.getMonth());
}

async function occupy(code, fields) {
  const room = await getRoom(code);
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, String(v));
  const updated = normalizeRoomOnSave(room, fd);
  await putRoom(updated);
  return updated;
}

function expectedBill(period, room) {
  const { year, monthIndex } = parsePeriod(period);
  return {
    id: billId(room.code, period),
    roomCode: room.code,
    period,
    tenantName: room.tenantName,
    amount: room.rent,
    dueDate: dueDateForPeriod(year, monthIndex, room.dueDay).toISOString(),
    status: 'unpaid',
    paidAt: null,
    proofThumb: null,
    proofImage: null,
    paymentMethod: null,
    paymentRef: null,
    paymentNote: null,
  };
}

function storedBill(period, room, status) {
  const bill = expectedBill(period, room);
  if (status !== 'paid') return bill;
  return {
    ...bill,
    status: 'paid',
    paidAt: `${period}-05T03:00:00.000Z`,
    paymentMethod: 'Transfer BCA',
    paymentRef: 'TRX-OLD',
    paymentNote: 'Transfer BCA • TRX-OLD',
  };
}

beforeEach(async () => {
  await clearAllData();
  await ensureSeeded();
  await occupy('K01', { tenantName: 'Bu Sri', rent: RENT, dueDay: DUE_DAY });
});

test('backfill creates the 3 missing months as unpaid bills with room rent and due dates', async () => {
  const room = await getRoom('K01');
  const startPeriod = periodFromNow(-3);
  const endPeriod = periodFromNow(-1);

  const result = await applyBackfill({ roomCode: 'K01', startPeriod, endPeriod });

  assert.equal(result.ok, true);
  assert.equal(result.error, null);
  assert.equal(result.created, 3);
  assert.equal(result.skipped, 0);
  assert.equal(result.total, 3 * RENT);
  assert.deepEqual(result.months, [periodFromNow(-3), periodFromNow(-2), periodFromNow(-1)]);

  const bills = await getBillsForRoom('K01');
  assert.equal(bills.length, 3);
  for (const period of result.months) {
    assert.deepEqual(await getBill(billId('K01', period)), expectedBill(period, room));
  }
});

test('backfill only creates the missing months and leaves existing paid/unpaid bills untouched', async () => {
  const room = await getRoom('K01');
  const paid = storedBill(periodFromNow(-4), room, 'paid');
  const unpaid = storedBill(periodFromNow(-2), room, 'unpaid');
  unpaid.amount = 999000; // an older tariff the owner already billed: must not be rewritten
  await putBill(paid);
  await putBill(unpaid);
  const paidBefore = structuredClone(paid);
  const unpaidBefore = structuredClone(unpaid);

  const result = await applyBackfill({
    roomCode: 'K01',
    startPeriod: periodFromNow(-4),
    endPeriod: periodFromNow(-1),
  });

  // Months -4 (paid) and -2 (unpaid) exist -> skipped; -3 and -1 are created.
  assert.equal(result.ok, true);
  assert.equal(result.created, 2);
  assert.equal(result.skipped, 2);
  assert.equal(result.total, 2 * RENT);
  assert.deepEqual(result.months, [
    periodFromNow(-4),
    periodFromNow(-3),
    periodFromNow(-2),
    periodFromNow(-1),
  ]);

  assert.deepEqual(await getBill(paid.id), paidBefore);
  assert.deepEqual(await getBill(unpaid.id), unpaidBefore);
  assert.deepEqual(await getBill(billId('K01', periodFromNow(-3))), expectedBill(periodFromNow(-3), room));
  assert.deepEqual(await getBill(billId('K01', periodFromNow(-1))), expectedBill(periodFromNow(-1), room));
  assert.equal((await getBillsForRoom('K01')).length, 4);
});

test('re-running the same backfill range is a no-op (idempotent)', async () => {
  const startPeriod = periodFromNow(-3);
  const endPeriod = periodFromNow(-1);
  const first = await applyBackfill({ roomCode: 'K01', startPeriod, endPeriod });
  assert.equal(first.created, 3);
  const snapshot = (await getBillsForRoom('K01')).map((bill) => structuredClone(bill));

  const second = await applyBackfill({ roomCode: 'K01', startPeriod, endPeriod });

  assert.equal(second.ok, true);
  assert.equal(second.created, 0);
  assert.equal(second.skipped, 3);
  assert.equal(second.total, 0);
  assert.deepEqual(second.months, first.months);
  assert.deepEqual(await getBillsForRoom('K01'), snapshot);
});

test('backfill refuses a vacant room and writes nothing', async () => {
  // K02 is vacant after seeding.
  const result = await applyBackfill({
    roomCode: 'K02',
    startPeriod: periodFromNow(-3),
    endPeriod: periodFromNow(-1),
  });

  assert.equal(result.ok, false);
  assert.match(result.error, /kosong/i);
  assert.equal(result.created, 0);
  assert.equal(result.skipped, 0);
  assert.equal(result.total, 0);
  assert.deepEqual(result.months, []);
  assert.deepEqual(await getBillsForRoom('K02'), []);
  assert.equal((await getBillsForRoom('K01')).length, 0);
});

test('backfill rejects invalid ranges and unwritten periods without writing anything', async () => {
  const cases = [
    // start after end
    { startPeriod: periodFromNow(-1), endPeriod: periodFromNow(-3), error: /Periode awal/ },
    // more than 24 months
    { startPeriod: periodFromNow(-25), endPeriod: periodFromNow(-1), error: /24/ },
    // malformed periods
    { startPeriod: '2026-13', endPeriod: periodFromNow(-1), error: /YYYY-MM/ },
    { startPeriod: periodFromNow(-2), endPeriod: '2026-1', error: /YYYY-MM/ },
    { startPeriod: 'nope', endPeriod: periodFromNow(-1), error: /YYYY-MM/ },
    // future month
    { startPeriod: periodFromNow(-1), endPeriod: periodFromNow(1), error: /belum berjalan/ },
  ];

  for (const { startPeriod, endPeriod, error } of cases) {
    const result = await applyBackfill({ roomCode: 'K01', startPeriod, endPeriod });
    assert.equal(result.ok, false, `${startPeriod}..${endPeriod} should be rejected`);
    assert.match(result.error, error);
    assert.equal(result.created, 0);
    assert.equal(result.skipped, 0);
    assert.equal(result.total, 0);
    assert.deepEqual(result.months, []);
  }
  assert.deepEqual(await getBillsForRoom('K01'), []);
  assert.equal((await getBillsForPeriod(periodFromNow(-1))).length, 0);
});

test('backfill accepts a range of exactly MAX_BACKFILL_MONTHS months', async () => {
  const startPeriod = periodFromNow(-MAX_BACKFILL_MONTHS);
  const endPeriod = periodFromNow(-1);

  const result = await applyBackfill({ roomCode: 'K01', startPeriod, endPeriod });

  assert.equal(result.ok, true);
  assert.equal(result.created, MAX_BACKFILL_MONTHS);
  assert.equal(result.skipped, 0);
  assert.equal(result.total, MAX_BACKFILL_MONTHS * RENT);
  assert.equal((await getBillsForRoom('K01')).length, MAX_BACKFILL_MONTHS);
});

test('backfill rejects an unknown room and a non-object payload', async () => {
  const missing = await applyBackfill({
    roomCode: 'K99',
    startPeriod: periodFromNow(-2),
    endPeriod: periodFromNow(-1),
  });
  assert.equal(missing.ok, false);
  assert.match(missing.error, /tidak ditemukan/i);
  assert.equal(missing.created, 0);

  const badPayload = await applyBackfill(null);
  assert.equal(badPayload.ok, false);
  assert.equal(badPayload.created, 0);
  assert.equal((await getBillsForPeriod(periodFromNow(-1))).length, 0);
});

test('planBackfill is pure: it previews months and candidate bills without touching the store', async () => {
  const room = await getRoom('K01');
  const plan = planBackfill({
    room,
    startPeriod: periodFromNow(-2),
    endPeriod: periodFromNow(-1),
    today: NOW,
  });

  assert.equal(plan.ok, true);
  assert.equal(plan.roomCode, 'K01');
  assert.deepEqual(plan.months, [periodFromNow(-2), periodFromNow(-1)]);
  assert.deepEqual(plan.bills, [
    expectedBill(periodFromNow(-2), room),
    expectedBill(periodFromNow(-1), room),
  ]);
  assert.equal(plan.total, 2 * RENT);
  // Nothing was written by planning.
  assert.deepEqual(await getBillsForRoom('K01'), []);

  // The planner never consults stored bills: an existing paid bill is still in `bills`.
  const paid = storedBill(periodFromNow(-2), room, 'paid');
  await putBill(paid);
  const again = planBackfill({
    room,
    startPeriod: periodFromNow(-2),
    endPeriod: periodFromNow(-1),
    today: NOW,
  });
  assert.equal(again.ok, true);
  assert.equal(again.bills.length, 2);

  const vacant = planBackfill({
    room: { ...room, vacant: true, tenantName: '' },
    startPeriod: periodFromNow(-2),
    endPeriod: periodFromNow(-1),
    today: NOW,
  });
  assert.equal(vacant.ok, false);
  assert.match(vacant.error, /kosong/i);
  assert.deepEqual(vacant.bills, []);
});

test('backfill-bills action dispatches to applyBackfill with the documented payload/response', async () => {
  assert.equal(ACTION_HANDLERS['backfill-bills'], backfillBills);

  const payload = {
    roomCode: 'K01',
    startPeriod: periodFromNow(-2),
    endPeriod: periodFromNow(-1),
  };
  const result = await ACTION_HANDLERS['backfill-bills'](payload);

  assert.deepEqual(Object.keys(result).sort(), ['created', 'error', 'months', 'ok', 'skipped', 'total']);
  assert.equal(result.ok, true);
  assert.equal(result.created, 2);
  assert.equal(result.skipped, 0);
  assert.equal(result.total, 2 * RENT);
  assert.deepEqual(result.months, [periodFromNow(-2), periodFromNow(-1)]);
  assert.equal(result.error, null);
});
