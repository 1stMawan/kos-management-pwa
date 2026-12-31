// Flow gate for the bill tenant snapshot (U3a): every bill-creation path stores who
// owed the bill, paid history keeps the old name after the room tenant changes, and
// render paths prefer the snapshot with a fallback to the room for older bills.
import 'fake-indexeddb/auto';
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  clearAllData,
  getBill,
  getRoom,
  putBill,
  putRoom,
} from '../js/db.js';
import { completeMarkPaid, openAttachProofSheet, openMarkPaidSheet } from '../js/actions.js';
import { normalizeRoomOnSave } from '../js/room-model.js';
import { billId, dueDateForPeriod, periodKey } from '../js/utils.js';
import { syncBillAfterRoomSave } from '../js/bill-sync.js';
import { completeSetupWizard, ensureSeeded } from '../js/seed.js';
import { renderHistory } from '../js/render.js';

const NOW = new Date();
const PERIOD = periodKey(NOW.getFullYear(), NOW.getMonth());
const DUE_ISO = dueDateForPeriod(NOW.getFullYear(), NOW.getMonth(), 5).toISOString();

async function saveRoom(code, fields) {
  const room = await getRoom(code);
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, String(v));
  const updated = normalizeRoomOnSave(room, fd);
  await putRoom(updated);
  await syncBillAfterRoomSave(code, updated);
  return updated;
}

/** Occupy a room without running the bill sync (simulates a room saved earlier). */
async function occupyOnly(code, fields) {
  const room = await getRoom(code);
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, String(v));
  const updated = normalizeRoomOnSave(room, fd);
  await putRoom(updated);
  return updated;
}

beforeEach(async () => {
  await clearAllData();
  await ensureSeeded();
});

test('every bill-creation path snapshots the tenant name onto the bill', async () => {
  // Path 1: save-room form -> syncBillAfterRoomSave.
  await saveRoom('K01', { tenantName: 'Bu Sri', rent: 1250000, dueDay: 5 });
  assert.equal((await getBill(billId('K01', PERIOD))).tenantName, 'Bu Sri');

  // Path 2: mark-paid -> getOrCreateCurrentBill.
  await occupyOnly('K02', { tenantName: 'Pak Andi', rent: 1100000, dueDay: 10 });
  assert.equal(await getBill(billId('K02', PERIOD)), undefined);
  await completeMarkPaid('K02', { method: 'Tunai' }, { markPaid: null });
  assert.equal((await getBill(billId('K02', PERIOD))).tenantName, 'Pak Andi');

  // Path 3: monthly pass (ensureBillsForCurrentPeriod via completeSetupWizard).
  await occupyOnly('K03', { tenantName: 'Budi', rent: 1000000, dueDay: 15 });
  await completeSetupWizard();
  assert.equal((await getBill(billId('K03', PERIOD))).tenantName, 'Budi');
});

test('a paid bill keeps the old tenant name after the room gets a new tenant or is vacated', async () => {
  await saveRoom('K01', { tenantName: 'Bu Sri', rent: 1250000, dueDay: 5 });
  await completeMarkPaid('K01', { method: 'Transfer BCA', paymentRef: 'TRX-010' }, { markPaid: null });
  const paidBefore = await getBill(billId('K01', PERIOD));
  assert.equal(paidBefore.tenantName, 'Bu Sri');

  // Same room, new tenant: the paid bill is history and stays exactly as it was.
  await saveRoom('K01', { tenantName: 'Pak Andi', rent: 1400000, dueDay: 5 });
  const paidAfter = await getBill(billId('K01', PERIOD));
  assert.deepEqual(paidAfter, paidBefore);
  assert.equal(paidAfter.tenantName, 'Bu Sri');
  assert.equal(paidAfter.amount, 1250000);

  // Bill-scoped sheets read the snapshot, not the room's current tenant.
  const sheet = await openAttachProofSheet(billId('K01', PERIOD));
  assert.equal(sheet.tenantName, 'Bu Sri');

  // Vacating the room leaves the paid bill (and its snapshot) untouched.
  await saveRoom('K01', { tenantName: '', rent: 1400000, dueDay: 5, vacant: 'on' });
  assert.deepEqual(await getBill(billId('K01', PERIOD)), paidBefore);
  assert.equal((await getRoom('K01')).tenantName, '');
});

test('renderHistory prefers the bill tenant snapshot and falls back to the room for older bills', async () => {
  await saveRoom('K01', { tenantName: 'Bu Sri', rent: 1250000, dueDay: 5 });
  await completeMarkPaid('K01', { method: 'Transfer BCA', paymentRef: 'TRX-011' }, { markPaid: null });
  await saveRoom('K01', { tenantName: 'Pak Andi', rent: 1400000, dueDay: 5 });

  // Older bill from before the snapshot existed: no tenantName on the bill.
  await occupyOnly('K02', { tenantName: 'Bu Ani', rent: 1100000, dueDay: 10 });
  await putBill({
    id: billId('K02', PERIOD),
    roomCode: 'K02',
    period: PERIOD,
    amount: 1100000,
    dueDate: DUE_ISO,
    status: 'paid',
    paidAt: `${PERIOD}-10T03:00:00.000Z`,
    proofThumb: null,
    proofImage: null,
    paymentMethod: 'Tunai',
    paymentRef: null,
    paymentNote: 'Tunai',
  });

  const appEl = { innerHTML: '' };
  await renderHistory(appEl, { historyPeriod: PERIOD });
  const html = appEl.innerHTML;

  assert.match(html, /Bu Sri/); // K01: snapshot wins over the room's new tenant
  assert.doesNotMatch(html, /Pak Andi/);
  assert.match(html, /Bu Ani/); // K02: legacy bill falls back to the room tenant
});

test('renderHistory keeps a legacy paid bill without a tenant snapshot after the room is vacated', async () => {
  // Legacy bill created before the snapshot existed: no tenantName on the bill.
  await occupyOnly('K01', { tenantName: 'Bu Sri', rent: 1250000, dueDay: 5 });
  await putBill({
    id: billId('K01', PERIOD),
    roomCode: 'K01',
    period: PERIOD,
    amount: 1250000,
    dueDate: DUE_ISO,
    status: 'paid',
    paidAt: `${PERIOD}-05T03:00:00.000Z`,
    proofThumb: null,
    proofImage: null,
    paymentMethod: 'Tunai',
    paymentRef: null,
    paymentNote: 'Tunai',
  });

  // Room saved vacant afterwards: the room no longer carries a tenant name,
  // while the paid bill survives (R1).
  await saveRoom('K01', { tenantName: '', rent: 1250000, dueDay: 5, vacant: 'on' });
  assert.equal((await getRoom('K01')).tenantName, '');
  assert.equal((await getBill(billId('K01', PERIOD))).status, 'paid');

  const appEl = { innerHTML: '' };
  await renderHistory(appEl, { historyPeriod: PERIOD });
  const html = appEl.innerHTML;

  const headerCount = Number(html.match(/(\d+) transaksi lunas/)[1]);
  const rows = html.match(/<article class="flex items-center justify-between/g) || [];
  assert.equal(headerCount, 1);
  assert.equal(rows.length, headerCount); // header count equals rendered rows
  assert.match(html, /Kamar kosong/); // Indonesian placeholder instead of dropping the row
  assert.match(html, /K01/);
  assert.doesNotMatch(html, /Belum ada pembayaran bulan ini\./);
});

test('openMarkPaidSheet shows the snapshot for an existing bill and falls back for a bill without one', async () => {
  await saveRoom('K01', { tenantName: 'Bu Sri', rent: 1250000, dueDay: 5 });
  const withSnapshot = await openMarkPaidSheet('K01');
  assert.equal(withSnapshot.tenantName, 'Bu Sri');

  // Drop the snapshot to mimic a bill created before this change.
  const legacy = await getBill(billId('K01', PERIOD));
  delete legacy.tenantName;
  await putBill(legacy);
  const fallback = await openMarkPaidSheet('K01');
  assert.equal(fallback.tenantName, 'Bu Sri');
});
