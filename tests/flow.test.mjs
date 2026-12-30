// End-to-end flow gate: add room -> bill -> paid -> export -> import.
// Runs the real modules (db/seed/actions/room-model) over fake-indexeddb, no DOM.
import 'fake-indexeddb/auto';
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  clearAllData,
  deleteBillsForRoom,
  exportSnapshot,
  getAllRooms,
  getBill,
  getBillsForPeriod,
  getMeta,
  getRoom,
  importSnapshot,
  putRoom,
} from '../js/db.js';
import { completeSetupWizard, ensureBillsForCurrentPeriod, ensureSeeded } from '../js/seed.js';
import { completeMarkPaid, openMarkPaidSheet, undoMarkPaid, buildWaReminder } from '../js/actions.js';
import { isRoomVacant, normalizeRoomOnSave } from '../js/room-model.js';
import { billId, dueDateForPeriod, paymentStatus, periodKey } from '../js/utils.js';

const NOW = new Date();
const PERIOD = periodKey(NOW.getFullYear(), NOW.getMonth());

async function occupy(code, fields) {
  const room = await getRoom(code);
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, String(v));
  const updated = normalizeRoomOnSave(room, fd);
  await putRoom(updated);
  return updated;
}

beforeEach(async () => {
  await clearAllData();
});

test('fresh install seeds 10 empty rooms and creates no bills', async () => {
  await ensureSeeded();
  const rooms = await getAllRooms();
  assert.equal(rooms.length, 10);
  assert.deepEqual(rooms.map((r) => r.code), ['K01', 'K02', 'K03', 'K04', 'K05', 'K06', 'K07', 'K08', 'K09', 'K10']);
  assert.equal(rooms.every(isRoomVacant), true);
  assert.equal((await getMeta('setupComplete')).value, false);
  await completeSetupWizard();
  assert.equal((await getBillsForPeriod(PERIOD)).length, 0);
});

test('occupying a room then finishing setup bills only that room with its rent and due date', async () => {
  await ensureSeeded();
  const room = await occupy('K01', { tenantName: 'Bu Sri', phone: '081234567890', rent: 1250000, dueDay: 5 });
  assert.equal(isRoomVacant(room), false);
  await completeSetupWizard();

  const bills = await getBillsForPeriod(PERIOD);
  assert.equal(bills.length, 1);
  const bill = bills[0];
  assert.equal(bill.id, billId('K01', PERIOD));
  assert.equal(bill.roomCode, 'K01');
  assert.equal(bill.amount, 1250000);
  assert.equal(bill.status, 'unpaid');
  assert.equal(bill.dueDate, dueDateForPeriod(NOW.getFullYear(), NOW.getMonth(), 5).toISOString());
  assert.equal(paymentStatus(bill, new Date(bill.dueDate), NOW).kind !== 'paid', true);
});

test('vacating a room removes its bill and mark-paid refuses a vacant room', async () => {
  await ensureSeeded();
  await occupy('K01', { tenantName: 'Bu Sri', rent: 1250000, dueDay: 5 });
  await completeSetupWizard();
  const vacated = await occupy('K01', { tenantName: '', rent: 1250000, dueDay: 5, vacant: 'on' });
  assert.equal(isRoomVacant(vacated), true);
  assert.equal(vacated.tenantName, '');
  await deleteBillsForRoom('K01');
  assert.equal((await getBillsForPeriod(PERIOD)).length, 0);
  assert.equal(await openMarkPaidSheet('K01'), null);
});

test('mark paid stores method, ref and proof, and the sheet closes', async () => {
  await ensureSeeded();
  await occupy('K01', { tenantName: 'Bu Sri', rent: 1250000, dueDay: 5 });
  await completeSetupWizard();
  const state = { markPaid: { code: 'K01' } };

  const sheet = await openMarkPaidSheet('K01');
  assert.equal(sheet.amount, 1250000);
  assert.equal(sheet.tenantName, 'Bu Sri');
  assert.equal(sheet.method, 'Transfer BCA');

  const msg = await completeMarkPaid(
    'K01',
    { method: 'Transfer BCA', paymentRef: 'TRX-001', proofThumb: 'data:image/jpeg;base64,AAA' },
    state,
  );
  assert.equal(msg, 'K01 lunas — bukti tersimpan');
  assert.equal(state.markPaid, null);

  const bill = await getBill(billId('K01', PERIOD));
  assert.equal(bill.status, 'paid');
  assert.equal(bill.paymentMethod, 'Transfer BCA');
  assert.equal(bill.paymentRef, 'TRX-001');
  assert.equal(bill.paymentNote, 'Transfer BCA • TRX-001');
  assert.equal(bill.proofThumb, 'data:image/jpeg;base64,AAA');
  assert.match(bill.paidAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(paymentStatus(bill, new Date(bill.dueDate), NOW).kind, 'paid');
  assert.equal(await openMarkPaidSheet('K01'), null);
});

test('undo mark paid clears payment data and returns the bill to unpaid', async () => {
  await ensureSeeded();
  await occupy('K01', { tenantName: 'Bu Sri', rent: 1250000, dueDay: 5 });
  await completeSetupWizard();
  await completeMarkPaid('K01', { method: 'Tunai', paymentRef: 'X' }, { markPaid: null });
  const msg = await undoMarkPaid('K01', { markPaid: null });
  assert.match(msg, /belum bayar/);
  const bill = await getBill(billId('K01', PERIOD));
  assert.equal(bill.status, 'unpaid');
  assert.equal(bill.paidAt, null);
  assert.equal(bill.proofThumb, null);
  assert.equal(bill.paymentMethod, null);
  assert.equal(bill.paymentRef, null);
  assert.equal(bill.paymentNote, null);
});

test('export snapshot round-trips through JSON into a wiped device', async () => {
  await ensureSeeded();
  await occupy('K01', { tenantName: 'Bu Sri', phone: '081234567890', rent: 1250000, dueDay: 5 });
  await occupy('K02', { tenantName: 'Pak Andi', rent: 1100000, dueDay: 10 });
  await completeSetupWizard();
  await completeMarkPaid('K01', { method: 'QRIS', paymentRef: 'QR-77', proofThumb: 'data:image/jpeg;base64,BBB' }, { markPaid: null });

  const snapshot = await exportSnapshot();
  assert.equal(snapshot.version, 1);
  assert.equal(snapshot.rooms.length, 10);
  assert.equal(snapshot.bills.length, 2);
  assert.equal(snapshot.seeded, false);
  assert.match(snapshot.exportedAt, /^\d{4}-\d{2}-\d{2}T/);

  const backupText = JSON.stringify(snapshot, null, 2);
  await clearAllData();
  assert.equal((await getAllRooms()).length, 0);

  await importSnapshot(JSON.parse(backupText));
  const rooms = await getAllRooms();
  assert.equal(rooms.length, 10);
  assert.equal((await getRoom('K01')).tenantName, 'Bu Sri');
  assert.equal((await getRoom('K02')).tenantName, 'Pak Andi');
  const bills = await getBillsForPeriod(PERIOD);
  assert.equal(bills.length, 2);
  const paid = bills.find((b) => b.roomCode === 'K01');
  assert.equal(paid.status, 'paid');
  assert.equal(paid.paymentMethod, 'QRIS');
  assert.equal(paid.proofThumb, 'data:image/jpeg;base64,BBB');
  assert.equal((await getMeta('setupComplete')).value, true);
});

test('import rejects malformed backups without touching existing data', async () => {
  await ensureSeeded();
  await occupy('K01', { tenantName: 'Bu Sri', rent: 1250000, dueDay: 5 });
  await assert.rejects(() => importSnapshot({ rooms: 'nope' }), /Invalid backup format/);
  assert.equal((await getAllRooms()).length, 10);
  assert.equal((await getRoom('K01')).tenantName, 'Bu Sri');
});

test('re-running the monthly bill pass keeps a paid bill as it is', async () => {
  await ensureSeeded();
  await occupy('K01', { tenantName: 'Bu Sri', rent: 1250000, dueDay: 5 });
  await completeSetupWizard();
  await completeMarkPaid('K01', { method: 'Transfer BCA', paymentRef: 'TRX-002' }, { markPaid: null });
  await ensureBillsForCurrentPeriod();
  const bills = await getBillsForPeriod(PERIOD);
  assert.equal(bills.length, 1);
  assert.equal(bills[0].status, 'paid');
  assert.equal(bills[0].paymentRef, 'TRX-002');
});

test('WA reminder carries the tenant name, amount and a 62 phone link', async () => {
  await ensureSeeded();
  await occupy('K01', { tenantName: 'Bu Sri', phone: '081234567890', rent: 1250000, dueDay: 5 });
  const wa = await buildWaReminder('K01');
  assert.match(wa.message, /Bu Sri/);
  assert.match(wa.message, /K01/);
  assert.match(wa.phone, /^6281234567890$/);
  await occupy('K02', { tenantName: 'Pak Andi', rent: 1100000, dueDay: 10 });
  assert.equal(await buildWaReminder('K02'), null);
});
