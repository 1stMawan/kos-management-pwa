// Flow gate for the "Tunggakan" ledger (js/arrears.js + getAllBills in js/db.js):
// every past-period unpaid bill grouped by room, vacant rooms' stored debt included.
import 'fake-indexeddb/auto';
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  clearAllData,
  getAllBills,
  getAllRooms,
  getRoom,
  putBill,
  putRoom,
} from '../js/db.js';
import { completeMarkPaid } from '../js/actions.js';
import { normalizeRoomOnSave } from '../js/room-model.js';
import { buildArrears, arrearsLine } from '../js/arrears.js';
import { ensureSeeded, ensureBillsForCurrentPeriod } from '../js/seed.js';
import { billId, dueDateForPeriod, periodKey } from '../js/utils.js';

const TODAY = new Date(2026, 11, 20, 10, 0, 0, 0); // 20 Dec 2026
const CURRENT = '2026-12';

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

function bill(roomCode, period, extra = {}) {
  const [year, month] = period.split('-').map(Number);
  return {
    id: billId(roomCode, period),
    roomCode,
    period,
    tenantName: `Penghuni ${roomCode}`,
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
});

test('counts only past-period unpaid bills; current, future and paid bills are left out', () => {
  const rooms = [room('K01'), room('K02'), room('K03'), room('K04')];
  const bills = [
    bill('K01', '2026-10'),
    bill('K01', '2026-12'), // current period -> excluded
    bill('K02', '2027-01'), // future period -> excluded
    bill('K03', '2026-11', { status: 'paid', paidAt: '2026-11-05T03:00:00.000Z' }),
    bill('K04', '2026-09'),
  ];
  const res = buildArrears({ rooms, bills, currentPeriod: CURRENT, today: TODAY });

  assert.equal(res.ok, true);
  assert.equal(res.error, null);
  assert.equal(res.count, 2);
  assert.equal(res.total, 2000000);
  assert.deepEqual(res.rooms.map((r) => r.code), ['K01', 'K04']);
});

test('vacant rooms keep their stored debt and name snapshot; legacy and orphan bills fall back', () => {
  const rooms = [
    room('K01', { vacant: true, tenantName: '', rent: 900000 }),
    room('K02', { tenantName: 'Pak Andi' }),
    room('K03', { vacant: true, tenantName: '', rent: 900000 }),
  ];
  const bills = [
    bill('K01', '2026-11', { tenantName: 'Bu Sri (lama)', amount: 1500000 }),
    bill('K02', '2026-10', { tenantName: '', amount: 1000000 }),
    bill('K03', '2026-10', { tenantName: '', amount: 1250000 }),
    bill('K09', '2026-10', { tenantName: 'Hantu', amount: 500000 }), // orphan: no K09 room
  ];
  const res = buildArrears({ rooms, bills, currentPeriod: CURRENT, today: TODAY });

  assert.deepEqual(res.rooms.map((r) => r.code), ['K01', 'K03', 'K02']);
  const byCode = Object.fromEntries(res.rooms.map((r) => [r.code, r]));
  assert.equal(byCode.K01.vacant, true);
  assert.equal(byCode.K01.tenantName, 'Bu Sri (lama)');
  assert.equal(byCode.K03.vacant, true);
  assert.equal(byCode.K03.tenantName, 'Kamar kosong');
  assert.equal(byCode.K02.vacant, false);
  assert.equal(byCode.K02.tenantName, 'Pak Andi');
  assert.equal(res.count, 3);
  assert.equal(res.total, 3750000);
});

test('per-room totals, count, oldestPeriod and newest-first items with daysLate', () => {
  const rooms = [room('K01')];
  const bills = [
    bill('K01', '2026-08', { amount: 400000, dueDate: 'not-a-date' }),
    bill('K01', '2026-09', { amount: 300000, dueDate: '2027-01-10T00:00:00.000Z' }),
    bill('K01', '2026-10', { amount: 1000000, dueDate: '2026-10-05T00:00:00.000Z' }),
    bill('K01', '2026-11', { amount: 1000000, dueDate: '2026-11-05T00:00:00.000Z' }),
  ];
  const res = buildArrears({ rooms, bills, currentPeriod: CURRENT, today: TODAY });

  assert.equal(res.rooms.length, 1);
  const k01 = res.rooms[0];
  assert.equal(k01.code, 'K01');
  assert.equal(k01.total, 2700000);
  assert.equal(k01.count, 4);
  assert.equal(k01.oldestPeriod, '2026-08');
  assert.deepEqual(k01.items.map((i) => i.period), ['2026-11', '2026-10', '2026-09', '2026-08']);
  assert.deepEqual(k01.items.map((i) => i.periodLabel), [
    'November 2026',
    'Oktober 2026',
    'September 2026',
    'Agustus 2026',
  ]);
  assert.deepEqual(k01.items.map((i) => i.daysLate), [45, 76, 0, 0]);
  assert.deepEqual(k01.items[0], {
    id: 'K01_2026-11',
    period: '2026-11',
    periodLabel: 'November 2026',
    amount: 1000000,
    dueDate: '2026-11-05T00:00:00.000Z',
    daysLate: 45,
  });
  assert.equal(res.total, 2700000);
  assert.equal(res.count, 4);
});

test('rooms sort by total desc then code, items newest first and inputs are never mutated', () => {
  const rooms = [room('K04'), room('K03'), room('K02'), room('K01')];
  const bills = [
    bill('K04', '2026-11', { amount: 500000 }),
    bill('K03', '2026-10', { amount: 1000000 }),
    bill('K03', '2026-11', { amount: 1000000 }),
    bill('K02', '2026-09', { amount: 2000000 }),
    bill('K01', '2026-11', { amount: 2000000 }),
    bill('K02', '2026-12', { amount: 2000000 }), // current period, ignored
  ];
  const roomsBefore = JSON.stringify(rooms);
  const billsBefore = JSON.stringify(bills);

  // currentPeriod defaults to the month of `today` (Dec 2026).
  const res = buildArrears({ rooms, bills, today: TODAY });

  assert.deepEqual(res.rooms.map((r) => r.code), ['K01', 'K02', 'K03', 'K04']);
  assert.deepEqual(res.rooms.find((r) => r.code === 'K03').items.map((i) => i.period), [
    '2026-11',
    '2026-10',
  ]);
  assert.equal(JSON.stringify(rooms), roomsBefore);
  assert.equal(JSON.stringify(bills), billsBefore);
});

test('an invalid currentPeriod returns the error envelope', () => {
  const rooms = [room('K01')];
  const bills = [bill('K01', '2026-10')];
  const expected = { ok: false, error: 'Periode tidak valid', total: 0, count: 0, rooms: [] };

  for (const currentPeriod of ['2026-13', '2026-00', '2026-1', '', 'abc', null, 202612]) {
    assert.deepEqual(buildArrears({ rooms, bills, currentPeriod, today: TODAY }), expected);
  }
  assert.deepEqual(
    buildArrears({ rooms, bills, currentPeriod: '2026-01', today: TODAY }).rooms.length,
    0,
  );
});

test('arrearsLine formats the Indonesian summary and includes vacant rooms', () => {
  assert.equal(arrearsLine(null), null);
  assert.equal(arrearsLine(undefined), null);
  assert.equal(arrearsLine({ ok: false, rooms: [] }), null);
  assert.equal(arrearsLine(buildArrears({ rooms: [room('K01')], bills: [], currentPeriod: CURRENT })), null);

  const occupiedOnly = buildArrears({
    rooms: [room('K01'), room('K02')],
    bills: [bill('K01', '2026-11', { amount: 1500000 }), bill('K02', '2026-10', { amount: 1000000 })],
    currentPeriod: CURRENT,
    today: TODAY,
  });
  assert.equal(arrearsLine(occupiedOnly), 'Tunggakan: Rp 2.500.000 dari 2 kamar');

  const withVacant = buildArrears({
    rooms: [room('K01', { vacant: true, tenantName: '' }), room('K02')],
    bills: [
      bill('K01', '2026-11', { amount: 1500000, tenantName: 'Bu Sri (lama)' }),
      bill('K02', '2026-10', { amount: 1000000 }),
    ],
    currentPeriod: CURRENT,
    today: TODAY,
  });
  assert.equal(
    arrearsLine(withVacant),
    'Tunggakan: Rp 2.500.000 dari 2 kamar (1 kamar kosong)',
  );
});

test('flow: getAllBills returns every stored bill sorted by period then roomCode', async () => {
  const stored = [
    bill('K03', '2026-11'),
    bill('K01', '2026-12'),
    bill('K02', '2026-10'),
    bill('K01', '2026-11'),
    bill('K10', '2026-10'),
  ];
  for (const b of stored) await putBill(b);

  const all = await getAllBills();
  assert.deepEqual(
    all.map((b) => b.id),
    ['K02_2026-10', 'K10_2026-10', 'K01_2026-11', 'K03_2026-11', 'K01_2026-12'],
  );
  // Reading twice returns the same rows; nothing was written.
  assert.deepEqual((await getAllBills()).map((b) => b.id), all.map((b) => b.id));
});

test('flow: occupied room with an old unpaid bill and a paid current bill yields that arrears total', async () => {
  await ensureSeeded();
  const k01 = await getRoom('K01');
  const fd = new FormData();
  fd.set('tenantName', 'Bu Sri');
  fd.set('phone', '081234567890');
  fd.set('rent', '1250000');
  fd.set('dueDay', '5');
  await putRoom(normalizeRoomOnSave(k01, fd));
  await ensureBillsForCurrentPeriod();

  const now = new Date();
  const oldDate = new Date(now.getFullYear(), now.getMonth() - 2, 1);
  const oldPeriod = periodKey(oldDate.getFullYear(), oldDate.getMonth());
  const oldBill = bill('K01', oldPeriod, {
    tenantName: 'Bu Sri',
    amount: 1250000,
    dueDate: dueDateForPeriod(oldDate.getFullYear(), oldDate.getMonth(), 5).toISOString(),
  });
  await putBill(oldBill);

  // Current-period bill is settled through the real action path.
  await completeMarkPaid('K01', { method: 'Tunai', paymentRef: 'LUNAS' }, { markPaid: null });

  const rooms = await getAllRooms();
  const bills = await getAllBills();
  const res = buildArrears({ rooms, bills, today: now });

  assert.equal(res.ok, true);
  assert.equal(res.total, 1250000);
  assert.equal(res.count, 1);
  assert.deepEqual(res.rooms.map((r) => r.code), ['K01']);
  assert.equal(res.rooms[0].tenantName, 'Bu Sri');
  assert.equal(res.rooms[0].oldestPeriod, oldPeriod);
  assert.equal(res.rooms[0].items[0].id, billId('K01', oldPeriod));
  assert.equal(arrearsLine(res), 'Tunggakan: Rp 1.250.000 dari 1 kamar');

  // Building the ledger read only: stored bills are unchanged afterwards.
  const after = await getAllBills();
  assert.deepEqual(after.map((b) => [b.id, b.status]), bills.map((b) => [b.id, b.status]));
});
