// Flow gate for the dashboard "Pengingat hari ini" list (js/reminders.js).
// Pure cases pin the window/filters; the flow case runs over fake-indexeddb and
// checks that building the list never creates or moves a bill.
import 'fake-indexeddb/auto';
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  clearAllData,
  getBillsForPeriod,
  getAllRooms,
  getRoom,
  putBill,
  putRoom,
} from '../js/db.js';
import { completeMarkPaid } from '../js/actions.js';
import { normalizeRoomOnSave } from '../js/room-model.js';
import { REMINDER_WINDOW_DAYS, buildTodayReminders } from '../js/reminders.js';
import { billId, periodKey } from '../js/utils.js';

const NOW = new Date();
const PERIOD = periodKey(NOW.getFullYear(), NOW.getMonth());

function at(daysFromToday) {
  const d = new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() + daysFromToday, 0, 0, 0, 0);
  return d;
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

function bill(roomCode, dueDate, extra = {}) {
  return {
    id: `${roomCode}_${PERIOD}`,
    roomCode,
    period: PERIOD,
    tenantName: `Penghuni ${roomCode}`,
    amount: 1000000,
    dueDate: dueDate.toISOString(),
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

test('reminders list overdue, due today and due within 3 days; paid, far-future and vacant rooms stay out', () => {
  const rooms = [
    room('K01'),
    room('K02'),
    room('K03'),
    room('K04'),
    room('K05'),
    room('K06'),
    room('K07'),
    room('K08', { tenantName: '', vacant: true, rent: 900000 }),
  ];
  const bills = [
    bill('K01', at(0)), // due today
    bill('K02', at(-5)), // overdue
    bill('K03', at(2)), // soon
    bill('K04', at(3)), // last day in the window
    bill('K05', at(4)), // outside the window
    bill('K06', at(0), { status: 'paid', paidAt: NOW.toISOString() }), // already paid
    bill('K07', at(0), { dueDate: 'not-a-date' }), // unreadable due date
    bill('K08', at(0)), // orphan unpaid bill for a vacant room
  ];
  const rows = buildTodayReminders({ rooms, bills, today: NOW });

  assert.equal(REMINDER_WINDOW_DAYS, 3);
  assert.deepEqual(rows.map((r) => r.code), ['K02', 'K01', 'K03', 'K04']);
  const byCode = Object.fromEntries(rows.map((r) => [r.code, r]));
  assert.equal(byCode.K02.daysUntil, -5);
  assert.equal(byCode.K02.status.kind, 'overdue');
  assert.match(byCode.K02.status.label, /Telat 5 hari/);
  assert.equal(byCode.K01.daysUntil, 0);
  assert.equal(byCode.K01.status.label, 'Hari ini');
  assert.equal(byCode.K03.status.label, '2 hari lagi');
  assert.equal(byCode.K04.status.label, '3 hari lagi');
  assert.equal(byCode.K02.amount, 1000000);
  assert.equal(byCode.K02.tenantName, 'Penghuni K02');
  // No room appears twice and nothing outside the list leaks in.
  assert.equal(rows.length, 4);
});

test('reminders sort most overdue first, then by room code, and never mutate input', () => {
  const rooms = [room('K09'), room('K02'), room('K05'), room('K01')];
  const bills = [
    bill('K09', at(1)),
    bill('K02', at(-2)),
    bill('K05', at(-2)),
    bill('K01', at(1)),
  ];
  const snapshotRooms = JSON.stringify(rooms);
  const snapshotBills = JSON.stringify(bills);
  const rows = buildTodayReminders({ rooms, bills, today: NOW });
  assert.deepEqual(rows.map((r) => r.code), ['K02', 'K05', 'K01', 'K09']);
  assert.equal(JSON.stringify(rooms), snapshotRooms);
  assert.equal(JSON.stringify(bills), snapshotBills);
});

test('reminder rows fall back to the room tenant and skip rooms without an unpaid bill', () => {
  const rooms = [room('K01'), room('K02')];
  const bills = [bill('K01', at(0), { tenantName: '' }), bill('K02', at(0), { status: 'paid' })];
  const rows = buildTodayReminders({ rooms, bills, today: NOW });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].code, 'K01');
  assert.equal(rows[0].tenantName, 'Penghuni K01');
  assert.deepEqual(buildTodayReminders({ rooms, bills: [], today: NOW }), []);
  assert.deepEqual(buildTodayReminders({ rooms: [], bills, today: NOW }), []);
});

test('flow: reminder list uses stored period bills only and creates nothing', async () => {
  const { ensureSeeded } = await import('../js/seed.js');
  await ensureSeeded();
  const today = new Date();
  const day = today.getDate();

  // K01: occupied, bill due today (created by the form save path).
  const k01 = await getRoom('K01');
  const fd = new FormData();
  fd.set('tenantName', 'Bu Sri');
  fd.set('phone', '081234567890');
  fd.set('rent', '1250000');
  fd.set('dueDay', String(day));
  await putRoom(normalizeRoomOnSave(k01, fd));

  // K02: occupied, stored bill due in 4 days (outside the window).
  const k02 = await getRoom('K02');
  const fd2 = new FormData();
  fd2.set('tenantName', 'Pak Andi');
  fd2.set('rent', '1100000');
  fd2.set('dueDay', '5');
  await putRoom(normalizeRoomOnSave(k02, fd2));
  const farDue = at(4);
  await putBill({
    ...bill('K02', farDue, { tenantName: 'Pak Andi', amount: 1100000 }),
    period: PERIOD,
  });

  // K03: vacant room with a stale unpaid bill must never be reminded.
  await putBill(bill('K03', at(0), { tenantName: 'Mantan', amount: 900000 }));

  const { completeSetupWizard } = await import('../js/seed.js');
  await completeSetupWizard();
  // K01 gets its current-period bill from the monthly pass; K02/K03 keep the stored ones.
  const before = await getBillsForPeriod(PERIOD);
  const rooms = await getAllRooms();
  const rows = buildTodayReminders({ rooms, bills: before, today });

  assert.deepEqual(rows.map((r) => r.code), ['K01']);
  assert.equal(rows[0].amount, 1250000);
  assert.equal(rows[0].status.kind, 'today');

  // Building the reminder list created, deleted or moved nothing.
  const after = await getBillsForPeriod(PERIOD);
  assert.equal(after.length, before.length);
  assert.deepEqual(
    after.map((b) => [b.id, b.dueDate, b.status]).sort(),
    before.map((b) => [b.id, b.dueDate, b.status]).sort(),
  );
  const k01Bill = after.find((b) => b.roomCode === 'K01');
  assert.equal(k01Bill.id, billId('K01', PERIOD));

  // Once the bill is paid the room drops out of the reminders.
  await completeMarkPaid('K01', { method: 'Tunai', paymentRef: 'X' }, { markPaid: null });
  const paidBills = await getBillsForPeriod(PERIOD);
  const afterPay = buildTodayReminders({ rooms, bills: paidBills, today });
  assert.deepEqual(afterPay.map((r) => r.code), []);
});
