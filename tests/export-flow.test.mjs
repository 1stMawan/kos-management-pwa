// Flow gate for the backup export modes and backup health (js/export-flow.js).
// Builds a real snapshot over fake-indexeddb and round-trips both export modes
// through the frozen import validator (js/backup.js) + importSnapshot into a wiped
// database: compact keeps every room/bill and proofThumb, full keeps proofImage too.
import 'fake-indexeddb/auto';
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  clearAllData,
  exportSnapshot,
  getAllRooms,
  getBill,
  getBillsForPeriod,
  getRoom,
  getMeta,
  importSnapshot,
  putRoom,
  setMeta,
} from '../js/db.js';
import { completeSetupWizard, ensureSeeded } from '../js/seed.js';
import { completeMarkPaid } from '../js/actions.js';
import { normalizeRoomOnSave } from '../js/room-model.js';
import { MAX_BACKUP_BYTES, parseBackupText } from '../js/backup.js';
import { formatBytes } from '../js/import-flow.js';
import {
  BACKUP_NUDGE_DAYS,
  backupFileName,
  backupStatus,
  backupStatusLine,
  compactSnapshot,
  exportResultToast,
  finishExport,
} from '../js/export-flow.js';
import { renderKelola } from '../js/render.js';
import { billId, periodKey } from '../js/utils.js';

const NOW = new Date();
const PERIOD = periodKey(NOW.getFullYear(), NOW.getMonth());
const THUMB = `data:image/jpeg;base64,${'T'.repeat(64)}`;
const FULL = `data:image/jpeg;base64,${'F'.repeat(4096)}`;

async function occupy(code, fields) {
  const room = await getRoom(code);
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, String(v));
  const updated = normalizeRoomOnSave(room, fd);
  await putRoom(updated);
  return updated;
}

async function seedTwoRoomsWithProof() {
  await ensureSeeded();
  await occupy('K01', { tenantName: 'Bu Sri', phone: '081234567890', rent: 1250000, dueDay: 5 });
  await occupy('K02', { tenantName: 'Pak Andi', rent: 1100000, dueDay: 10 });
  await completeSetupWizard();
  await completeMarkPaid(
    'K01',
    { method: 'QRIS', paymentRef: 'QR-77', proofThumb: THUMB, proofImage: FULL },
    { markPaid: null },
  );
}

beforeEach(async () => {
  await clearAllData();
});

test('compact export keeps rooms, bills and proofThumb, drops proofImage, and validates', async () => {
  await seedTwoRoomsWithProof();
  const snapshot = await exportSnapshot();
  const compact = compactSnapshot(snapshot);

  assert.equal(compact.version, 1);
  assert.equal(compact.seeded, snapshot.seeded);
  assert.equal(compact.exportedAt, snapshot.exportedAt);
  assert.equal(compact.rooms.length, 10);
  assert.equal(compact.bills.length, 2);
  const paid = compact.bills.find((b) => b.roomCode === 'K01');
  assert.equal(paid.status, 'paid');
  assert.equal(paid.paymentMethod, 'QRIS');
  assert.equal(paid.paymentRef, 'QR-77');
  assert.equal(paid.proofThumb, THUMB);
  assert.equal('proofImage' in paid, false);
  const unpaid = compact.bills.find((b) => b.roomCode === 'K02');
  assert.equal(unpaid.status, 'unpaid');
  assert.equal('proofImage' in unpaid, false);

  // The input snapshot is untouched: full export can still be produced from it.
  assert.equal(snapshot.bills.find((b) => b.roomCode === 'K01').proofImage, FULL);

  const parsed = parseBackupText(JSON.stringify(compact, null, 2));
  assert.equal(parsed.ok, true, JSON.stringify(parsed.errors));
  assert.equal(parsed.summary.roomCount, 10);
  assert.equal(parsed.summary.billCount, 2);
});

test('compact export round-trips into a wiped device without losing rooms/bills/proofThumb', async () => {
  await seedTwoRoomsWithProof();
  const compact = compactSnapshot(await exportSnapshot());
  const text = JSON.stringify(compact, null, 2);
  const parsed = parseBackupText(text);
  assert.equal(parsed.ok, true);

  await clearAllData();
  assert.equal((await getAllRooms()).length, 0);
  await importSnapshot(parsed.data);

  const rooms = await getAllRooms();
  assert.equal(rooms.length, 10);
  assert.equal((await getRoom('K01')).tenantName, 'Bu Sri');
  assert.equal((await getRoom('K02')).tenantName, 'Pak Andi');
  const bills = await getBillsForPeriod(PERIOD);
  assert.equal(bills.length, 2);
  const paid = await getBill(billId('K01', PERIOD));
  assert.equal(paid.status, 'paid');
  assert.equal(paid.paymentMethod, 'QRIS');
  assert.equal(paid.paymentRef, 'QR-77');
  assert.equal(paid.proofThumb, THUMB);
  assert.equal(paid.proofImage, undefined);
  assert.equal((await getBill(billId('K02', PERIOD))).status, 'unpaid');
});

test('full export keeps proofImage and round-trips into a wiped device', async () => {
  await seedTwoRoomsWithProof();
  const snapshot = await exportSnapshot();
  assert.equal(snapshot.bills.find((b) => b.roomCode === 'K01').proofImage, FULL);
  const parsed = parseBackupText(JSON.stringify(snapshot, null, 2));
  assert.equal(parsed.ok, true);

  await clearAllData();
  await importSnapshot(parsed.data);
  const paid = await getBill(billId('K01', PERIOD));
  assert.equal(paid.proofThumb, THUMB);
  assert.equal(paid.proofImage, FULL);
  assert.equal((await getRoom('K01')).tenantName, 'Bu Sri');
  assert.equal((await getBillsForPeriod(PERIOD)).length, 2);

  // A compact export of the same data is strictly smaller.
  const compactJson = JSON.stringify(compactSnapshot(snapshot), null, 2);
  const fullJson = JSON.stringify(snapshot, null, 2);
  assert.ok(compactJson.length < fullJson.length);
  assert.equal(fullJson.includes(FULL), true);
  assert.equal(compactJson.includes(FULL), false);
});

test('export file names make the mode obvious and keep the date pattern', () => {
  const day = new Date('2026-12-31T05:00:00.000Z');
  assert.equal(backupFileName('compact', day), 'dahlia-kost-backup-2026-12-31.json');
  assert.equal(backupFileName(undefined, day), 'dahlia-kost-backup-2026-12-31.json');
  assert.equal(backupFileName('full', day), 'dahlia-kost-backup-2026-12-31-lengkap.json');
});

test('export toast always shows the size and the mode, and keeps the oversized warning', () => {
  const compactDownload = exportResultToast(2048, { mode: 'compact' });
  assert.match(compactDownload, /Backup ringkas diunduh/);
  assert.ok(compactDownload.includes(formatBytes(2048)));
  assert.match(compactDownload, /tanpa foto penuh/);
  assert.match(compactDownload, /cek folder unduhan/);

  const compactShared = exportResultToast(2048, { shared: true, mode: 'compact' });
  assert.match(compactShared, /Backup ringkas dibagikan/);
  assert.match(compactShared, /tanpa foto penuh/);

  const fullDownload = exportResultToast(2 * 1024 * 1024, { mode: 'full' });
  assert.match(fullDownload, /Backup lengkap diunduh/);
  assert.ok(fullDownload.includes('2,0 MB'));
  assert.match(fullDownload, /cek folder unduhan/);

  const fullShared = exportResultToast(1024, { shared: true, mode: 'full' });
  assert.match(fullShared, /Backup lengkap dibagikan/);

  const oversized = MAX_BACKUP_BYTES + 1;
  assert.match(exportResultToast(oversized, { mode: 'compact' }), /tidak bisa diimpor kembali/);
  assert.match(exportResultToast(oversized, { mode: 'full' }), /tidak bisa diimpor kembali/);
  assert.ok(exportResultToast(oversized, { mode: 'full' }).includes(formatBytes(MAX_BACKUP_BYTES)));
});

test('backup health labels ages and nudges after 30 days', () => {
  assert.equal(BACKUP_NUDGE_DAYS, 30);
  const now = new Date(2026, 11, 31, 10, 0, 0);

  const never = backupStatus(null, now);
  assert.equal(never.hasBackup, false);
  assert.equal(never.label, 'Belum pernah');
  assert.equal(never.stale, true);
  assert.match(never.nudge, /Belum ada backup/);
  assert.equal(backupStatusLine(never), 'Terakhir backup: Belum pernah');

  const invalid = backupStatus('bukan-tanggal', now);
  assert.equal(invalid.label, 'Belum pernah');
  assert.equal(invalid.stale, true);

  const today = backupStatus(new Date(2026, 11, 31, 1, 0, 0).toISOString(), now);
  assert.equal(today.days, 0);
  assert.equal(today.label, 'Hari ini');
  assert.equal(today.stale, false);
  assert.equal(today.nudge, null);
  assert.equal(backupStatusLine(today), 'Terakhir backup: Hari ini');

  const yesterday = backupStatus(new Date(2026, 11, 30, 1, 0, 0).toISOString(), now);
  assert.equal(yesterday.label, '1 hari lalu');
  assert.equal(yesterday.stale, false);

  const fresh = backupStatus(new Date(2026, 11, 1, 1, 0, 0).toISOString(), now);
  assert.equal(fresh.days, 30);
  assert.equal(fresh.label, '30 hari lalu');
  assert.equal(fresh.stale, false);
  assert.equal(fresh.nudge, null);
  assert.equal(backupStatusLine(fresh), 'Terakhir backup: 30 hari lalu');

  const stale = backupStatus(new Date(2026, 10, 30, 1, 0, 0).toISOString(), now);
  assert.equal(stale.days, 31);
  assert.equal(stale.label, '31 hari lalu');
  assert.equal(stale.stale, true);
  assert.match(stale.nudge, /31 hari/);
  assert.match(stale.nudge, /ekspor backup/);
});

// Settings must reflect an export made in the same session (finished review
// round 1 defect: the screen kept showing "Belum pernah" + nudge after export).
// finishExport() is the helper js/app.js calls in both the share and download
// success branches; renderKelola() is the real Settings renderer.
test('Settings reflects an export made in the same session (fresh profile)', async () => {
  await ensureSeeded();
  await completeSetupWizard();
  const appEl = { innerHTML: '' };

  await renderKelola(appEl, null, null);
  assert.match(appEl.innerHTML, /Terakhir backup: Belum pernah/);
  assert.match(appEl.innerHTML, /Belum ada backup/);

  const events = [];
  let htmlWhenToasted = '';
  const message = await finishExport({
    size: 3996,
    mode: 'compact',
    remember: async () => {
      events.push('remember');
      await setMeta('lastExportAt', new Date().toISOString());
    },
    rerender: async () => {
      events.push('rerender');
      await renderKelola(appEl, null, null);
    },
    notify: (msg) => {
      events.push(`notify:${msg}`);
      htmlWhenToasted = appEl.innerHTML;
    },
  });

  // Order: store lastExportAt -> re-render Settings -> toast (toast stays visible).
  assert.deepEqual(events, ['remember', 'rerender', `notify:${message}`]);
  assert.match(message, /Backup ringkas diunduh/);
  assert.match(message, /tanpa foto penuh/);
  // The screen behind the toast already shows the fresh backup state.
  assert.match(htmlWhenToasted, /Terakhir backup: Hari ini/);
  assert.doesNotMatch(htmlWhenToasted, /Belum pernah/);
  assert.doesNotMatch(htmlWhenToasted, /Belum ada backup/);
  // And the stored meta agrees (a later navigation/refresh shows the same line).
  assert.ok((await getMeta('lastExportAt'))?.value);
});

test('Settings drops a stale-backup nudge after an export in the same session', async () => {
  await ensureSeeded();
  await completeSetupWizard();
  const old = new Date(Date.now() - 45 * 24 * 60 * 60 * 1000).toISOString();
  await setMeta('lastExportAt', old);
  const appEl = { innerHTML: '' };

  await renderKelola(appEl, null, null);
  assert.match(appEl.innerHTML, /Terakhir backup: 4[45] hari lalu/);
  assert.match(appEl.innerHTML, /Sudah 4[45] hari sejak backup terakhir/);

  const toasts = [];
  const message = await finishExport({
    size: 64043,
    mode: 'full',
    shared: true,
    remember: async () => setMeta('lastExportAt', new Date().toISOString()),
    rerender: async () => renderKelola(appEl, null, null),
    notify: (msg) => toasts.push(msg),
  });

  assert.match(message, /Backup lengkap dibagikan/);
  assert.deepEqual(toasts, [message]);
  assert.match(appEl.innerHTML, /Terakhir backup: Hari ini/);
  assert.doesNotMatch(appEl.innerHTML, /hari lalu/);
  assert.doesNotMatch(appEl.innerHTML, /sejak backup terakhir/);
});

test('a failed post-export re-render still shows the toast and keeps the stored backup time', async () => {
  await ensureSeeded();
  await completeSetupWizard();
  const toasts = [];
  const message = await finishExport({
    size: 2048,
    mode: 'compact',
    remember: async () => setMeta('lastExportAt', '2026-12-31T10:00:00.000Z'),
    rerender: async () => {
      throw new Error('render boom');
    },
    notify: (msg) => toasts.push(msg),
  });
  assert.match(message, /Backup ringkas diunduh/);
  assert.deepEqual(toasts, [message]);
  assert.equal((await getMeta('lastExportAt')).value, '2026-12-31T10:00:00.000Z');
});
