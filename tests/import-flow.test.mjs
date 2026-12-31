// Flow gate for the backup import/export UI logic (js/import-flow.js over js/backup.js).
// Runs the real modules, no DOM: size gate -> parse/validate -> confirmation plan -> import.
import 'fake-indexeddb/auto';
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  clearAllData,
  exportSnapshot,
  getAllRooms,
  getBill,
  getBillsForPeriod,
  getMeta,
  getRoom,
  importSnapshot,
  putRoom,
} from '../js/db.js';
import {
  completeSetupWizard,
  ensureBillsForCurrentPeriod,
  ensureSeeded,
} from '../js/seed.js';
import { normalizeRoomOnSave } from '../js/room-model.js';
import { billId, periodKey } from '../js/utils.js';
import { MAX_BACKUP_BYTES, parseBackupText } from '../js/backup.js';
import {
  FILE_TOO_LARGE,
  IMPORT_ERROR_TITLES,
  checkBackupSize,
  exportToastMessage,
  exportedAtLabel,
  formatBytes,
  importSuccessMessage,
  planImport,
} from '../js/import-flow.js';

beforeEach(async () => {
  await clearAllData();
});

async function validBackupText() {
  await ensureSeeded();
  const room = await getRoom('K01');
  const fd = new FormData();
  fd.set('tenantName', 'Bu Sri');
  fd.set('phone', '081234567890');
  fd.set('rent', '1250000');
  fd.set('dueDay', '5');
  await putRoom(normalizeRoomOnSave(room, fd));
  await completeSetupWizard();
  await ensureBillsForCurrentPeriod();
  const snap = await exportSnapshot();
  return { snap, text: JSON.stringify(snap) };
}

test('an oversized file is rejected on size before any parsing', () => {
  const size = MAX_BACKUP_BYTES + 1;
  const plan = planImport({ text: 'this is not json {', size });

  assert.equal(plan.ok, false);
  assert.equal(plan.code, FILE_TOO_LARGE);
  assert.equal('data' in plan, false);
  assert.match(plan.message, /terlalu besar/i);
  assert.ok(plan.message.includes(formatBytes(MAX_BACKUP_BYTES)));
  // Exactly at the limit is still allowed; one byte over is not.
  assert.equal(checkBackupSize(MAX_BACKUP_BYTES).ok, true);
  assert.equal(checkBackupSize(size).ok, false);
});

test('broken JSON yields a specific Indonesian NOT_JSON message, not a raw SyntaxError', () => {
  const text = '{"version": 1, "rooms": [';
  const parsed = parseBackupText(text);
  assert.equal(parsed.ok, false);

  const plan = planImport({ text, size: 1024 });
  assert.equal(plan.ok, false);
  assert.equal(plan.code, 'NOT_JSON');
  assert.equal('data' in plan, false);
  assert.ok(plan.message.includes(parsed.errors[0].message));
  assert.doesNotMatch(plan.message, /SyntaxError/);
  assert.doesNotMatch(plan.message, /Invalid backup format/);
});

test('an unsupported version is reported under its own code', async () => {
  const { snap } = await validBackupText();
  const plan = planImport({ text: JSON.stringify({ ...snap, version: 999 }), size: 2048 });

  assert.equal(plan.ok, false);
  assert.equal(plan.code, 'UNSUPPORTED_VERSION');
  assert.match(plan.message, /Versi backup tidak didukung/);
  assert.equal('data' in plan, false);
});

test('every frozen backup.js error code has its own Indonesian title', () => {
  const codes = [
    'NOT_JSON',
    'NOT_OBJECT',
    'MISSING_ARRAYS',
    'UNSUPPORTED_VERSION',
    'ROOM_INVALID',
    'ROOM_DUPLICATE',
    'BILL_INVALID',
    'BILL_DUPLICATE',
    'BILL_ORPHAN',
  ];
  const titles = codes.map((code) => IMPORT_ERROR_TITLES[code]);
  for (const title of titles) {
    assert.equal(typeof title, 'string');
    assert.ok(title.length > 0);
    assert.doesNotMatch(title, /Invalid|Error/);
  }
  assert.equal(new Set(titles).size, codes.length);
});

test('a valid export plans a confirmation summary and only the confirmed data is imported', async () => {
  const { snap, text } = await validBackupText();
  const plan = planImport({ text, size: text.length });

  assert.equal(plan.ok, true);
  assert.equal(plan.summary.roomCount, snap.rooms.length);
  assert.equal(plan.summary.billCount, snap.bills.length);
  assert.equal(plan.summary.exportedAt, snap.exportedAt);
  assert.equal(plan.data.rooms.length, snap.rooms.length);
  // The confirmation dialog prints this label for exportedAt.
  assert.notEqual(exportedAtLabel(plan.summary.exportedAt), 'tidak diketahui');
  assert.equal(exportedAtLabel(null), 'tidak diketahui');

  // The app only calls importSnapshot after the user confirms the dialog.
  await clearAllData();
  await importSnapshot(plan.data);
  assert.equal((await getRoom('K01')).tenantName, 'Bu Sri');
});

test('toasts quote counts and file size, and warn when an export is too big to re-import', () => {
  assert.equal(
    importSuccessMessage({ roomCount: 10, billCount: 87 }),
    'Backup diimpor: 10 kamar, 87 tagihan',
  );

  const small = exportToastMessage(512 * 1024);
  assert.match(small, /512,0 KB/);
  assert.doesNotMatch(small, /batas impor/);

  const shared = exportToastMessage(1024, { shared: true });
  assert.match(shared, /dibagikan/);
  assert.match(shared, /1,0 KB/);

  const big = exportToastMessage(MAX_BACKUP_BYTES + 1);
  assert.match(big, /batas impor/);
  assert.match(big, /tidak bisa diimpor/);
});

test('a poisoned backup is rejected by planImport and leaves existing data untouched', async () => {
  await ensureSeeded();
  const room = await getRoom('K01');
  const fd = new FormData();
  fd.set('tenantName', 'Bu Sri');
  fd.set('rent', '1250000');
  fd.set('dueDay', '5');
  await putRoom(normalizeRoomOnSave(room, fd));
  await completeSetupWizard();
  await ensureBillsForCurrentPeriod();
  const before = await exportSnapshot();
  assert.equal(before.bills.length, 1);

  const poisons = [
    (bill) => {
      bill.amount = -5000;
    },
    (bill) => {
      bill.status = 'lunas';
    },
    (bill) => {
      bill.period = '2026-13';
    },
  ];
  for (const poison of poisons) {
    const bad = structuredClone(before);
    poison(bad.bills[0]);
    const plan = planImport({ text: JSON.stringify(bad), size: 2048 });
    assert.equal(plan.ok, false);
    assert.equal(plan.code, 'BILL_INVALID');
    assert.equal('data' in plan, false);
    assert.match(plan.message, /Data tagihan ke-1 tidak valid/);
  }

  const after = await exportSnapshot();
  assert.deepEqual(after.rooms, before.rooms);
  assert.deepEqual(after.bills, before.bills);
});

test('importing into an empty device sets setup/seed meta and keeps exactly the imported rooms', async () => {
  const backup = {
    version: 1,
    exportedAt: '2026-12-30T12:00:00.000Z',
    seeded: false,
    rooms: [
      { code: 'K01', vacant: false, tenantName: 'Bu Sri', phone: '0812', rent: 1250000, dueDay: 5 },
      { code: 'K02', vacant: false, tenantName: 'Pak Andi', phone: '', rent: 1100000, dueDay: 10 },
      { code: 'K03', vacant: true, tenantName: '', phone: '', rent: 1000000, dueDay: 15 },
    ],
    bills: [
      {
        id: 'K01_2025-01',
        roomCode: 'K01',
        period: '2025-01',
        tenantName: 'Bu Sri',
        amount: 1250000,
        dueDate: '2025-01-05T00:00:00.000Z',
        status: 'paid',
        paidAt: '2025-01-05T03:00:00.000Z',
        paymentMethod: 'Tunai',
        paymentRef: null,
        paymentNote: 'Tunai',
        proofThumb: null,
        proofImage: null,
      },
    ],
  };
  const text = JSON.stringify(backup);
  const plan = planImport({ text, size: text.length });
  assert.equal(plan.ok, true);

  await clearAllData();
  assert.equal((await getAllRooms()).length, 0);
  await importSnapshot(plan.data);

  assert.equal((await getMeta('setupComplete')).value, true);
  assert.equal((await getMeta('demoData')).value, false);
  assert.equal((await getMeta('seeded')).value, true);

  const rooms = await getAllRooms();
  assert.deepEqual(rooms.map((r) => r.code), ['K01', 'K02', 'K03']);
  assert.deepEqual(rooms.map((r) => r.tenantName), ['Bu Sri', 'Pak Andi', '']);

  // Next launch: ensureSeeded() must not lay 10 default rooms over the 3 imported ones.
  await ensureSeeded();
  const afterSeeded = await getAllRooms();
  assert.deepEqual(afterSeeded.map((r) => r.code), ['K01', 'K02', 'K03']);
  assert.deepEqual(afterSeeded.map((r) => r.tenantName), ['Bu Sri', 'Pak Andi', '']);
  assert.equal((await getMeta('setupComplete')).value, true);
  assert.equal((await getMeta('seeded')).value, true);

  // Current-period bills are still created for occupied imported rooms only.
  await ensureBillsForCurrentPeriod();
  const period = periodKey(new Date().getFullYear(), new Date().getMonth());
  const current = await getBillsForPeriod(period);
  assert.deepEqual(current.map((b) => b.roomCode).sort(), ['K01', 'K02']);
  assert.equal(await getBill(billId('K03', period)), undefined);
  assert.equal((await getBill('K01_2025-01')).status, 'paid');
});

test('a compact v1 backup without proofImage validates and imports with the thumb kept', async () => {
  const backup = {
    version: 1,
    exportedAt: '2026-12-30T12:00:00.000Z',
    seeded: true,
    rooms: [{ code: 'K01', vacant: false, tenantName: 'Bu Sri', rent: 1250000, dueDay: 5 }],
    bills: [
      {
        id: 'K01_2025-12',
        roomCode: 'K01',
        period: '2025-12',
        tenantName: 'Bu Sri',
        amount: 1250000,
        dueDate: '2025-12-05T00:00:00.000Z',
        status: 'paid',
        paidAt: '2025-12-05T03:00:00.000Z',
        paymentMethod: 'Transfer BCA',
        paymentRef: 'TRX-7',
        paymentNote: 'Transfer BCA • TRX-7',
        proofThumb: 'data:image/jpeg;base64,THUMB',
      },
    ],
  };
  const text = JSON.stringify(backup);
  const plan = planImport({ text, size: text.length });
  assert.equal(plan.ok, true);
  assert.equal(plan.summary.billCount, 1);

  await clearAllData();
  await importSnapshot(plan.data);

  const bill = await getBill('K01_2025-12');
  assert.equal(bill.status, 'paid');
  assert.equal(bill.proofThumb, 'data:image/jpeg;base64,THUMB');
  assert.equal('proofImage' in bill, false);
});
