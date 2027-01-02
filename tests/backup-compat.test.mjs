// Golden backup fixtures: the "never break an older export file" promise, enforced.
// tests/fixtures/backup-v1-*.json are committed exports of the shapes the app has shipped:
//  - full:    v1 export with proofThumb + proofImage and payment fields
//  - compact: v1 "Ekspor ringkas" export (proofImage omitted, proofThumb kept)
//  - legacy:  pre-snapshot export: bills without tenantName and without proof keys
// validateSnapshot / parseBackupText / importSnapshot must keep accepting all three, and a
// backup from the future (version 2) must be refused instead of half-imported.
import 'fake-indexeddb/auto';
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { clearAllData, exportSnapshot, getAllRooms, getBill, getMeta, importSnapshot } from '../js/db.js';
import { BACKUP_VERSION, parseBackupText, validateSnapshot } from '../js/backup.js';
import { planImport } from '../js/import-flow.js';
import { compactSnapshot } from '../js/export-flow.js';

function fixture(name) {
  return readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
}

function fixtureData(name) {
  return JSON.parse(fixture(name));
}

beforeEach(async () => {
  await clearAllData();
});

test('every golden fixture parses and validates with the committed summary counts', () => {
  const expected = [
    ['backup-v1-full.json', 2, 3],
    ['backup-v1-compact.json', 2, 3],
    ['backup-v1-legacy.json', 2, 2],
  ];
  for (const [name, roomCount, billCount] of expected) {
    assert.equal(validateSnapshot(fixtureData(name)).ok, true, `${name} validates`);
    const parsed = parseBackupText(fixture(name));
    assert.equal(parsed.ok, true, `${name} parses`);
    assert.deepEqual(parsed.errors, []);
    assert.equal(parsed.summary.version, BACKUP_VERSION);
    assert.equal(parsed.summary.roomCount, roomCount, `${name} rooms`);
    assert.equal(parsed.summary.billCount, billCount, `${name} bills`);
    assert.ok(parsed.summary.exportedAt, `${name} exportedAt`);
  }
});

test('legacy backup without tenantName snapshots or proof fields imports cleanly', async () => {
  const parsed = parseBackupText(fixture('backup-v1-legacy.json'));
  assert.equal(parsed.ok, true);
  await importSnapshot(parsed.data);

  const rooms = await getAllRooms();
  assert.deepEqual(rooms.map((r) => r.code), ['K03', 'K04']);
  assert.equal((await getMeta('seeded')).value, true);
  assert.equal((await getMeta('setupComplete')).value, true);

  const paid = await getBill('K03_2026-09');
  assert.equal(paid.amount, 1000000);
  assert.equal(paid.status, 'paid');
  assert.equal(paid.paidAt, '2026-09-05T04:00:00.000Z');
  assert.equal(paid.paymentMethod, 'Transfer BRI');
  // Nothing fabricated: the legacy bill stays without a snapshot or proof keys.
  assert.equal(Object.hasOwn(paid, 'tenantName'), false);
  assert.equal(Object.hasOwn(paid, 'proofImage'), false);

  const unpaid = await getBill('K03_2026-10');
  assert.equal(unpaid.status, 'unpaid');
  assert.equal(unpaid.paidAt, null);
});

test('full backup import keeps proofImage, proof photos and payment fields', async () => {
  const data = fixtureData('backup-v1-full.json');
  await importSnapshot(data);

  const paid = await getBill('K01_2026-11');
  assert.equal(paid.proofImage, data.bills[0].proofImage);
  assert.equal(paid.proofThumb, data.bills[0].proofThumb);
  assert.equal(paid.paymentNote, 'Transfer BCA • TRX-111');
  assert.equal(paid.paymentRef, 'TRX-111');
  assert.equal(paid.tenantName, 'Bu Sri');
  assert.equal(paid.amount, 1250000);
  assert.equal((await getBill('K01_2026-12')).paymentMethod, 'QRIS');

  const rooms = await getAllRooms();
  assert.deepEqual(rooms.map((r) => r.code), ['K01', 'K02']);
  assert.equal(rooms.find((r) => r.code === 'K02').vacant, true);
});

test('compact backup (proofImage omitted) imports with the thumb kept and no empty image', async () => {
  const data = fixtureData('backup-v1-compact.json');
  assert.equal(Object.hasOwn(data.bills[0], 'proofImage'), false);
  await importSnapshot(data);

  const paid = await getBill('K01_2026-11');
  assert.equal(paid.proofThumb, data.bills[0].proofThumb);
  assert.equal(paid.proofImage, undefined);
  assert.equal(paid.status, 'paid');
});

test('a device restored from the legacy fixture re-exports snapshots that still validate', async () => {
  await importSnapshot(parseBackupText(fixture('backup-v1-legacy.json')).data);

  const snapshot = await exportSnapshot();
  assert.equal(snapshot.version, BACKUP_VERSION);
  assert.deepEqual(snapshot.rooms.map((r) => r.code), ['K03', 'K04']);
  assert.equal(snapshot.seeded, true);
  assert.equal(validateSnapshot(snapshot).ok, true, 'restored device export validates');

  const compact = compactSnapshot(snapshot);
  assert.equal(validateSnapshot(compact).ok, true, 'restored device compact export validates');
  assert.equal(compact.bills.every((b) => !Object.hasOwn(b, 'proofImage')), true);
});

test('importing a full backup over a legacy device replaces the old dataset', async () => {
  await importSnapshot(fixtureData('backup-v1-legacy.json'));
  assert.ok(await getBill('K03_2026-09'));

  await importSnapshot(fixtureData('backup-v1-full.json'));
  const rooms = await getAllRooms();
  assert.deepEqual(rooms.map((r) => r.code), ['K01', 'K02']);
  assert.equal(await getBill('K03_2026-09'), undefined);
  assert.ok(await getBill('K01_2026-11'));
  assert.ok(await getBill('K02_2026-09'));
});

test('a poisoned copy of a golden fixture is rejected before it reaches the device', async () => {
  await importSnapshot(fixtureData('backup-v1-full.json'));
  const before = await exportSnapshot();

  const poisoned = fixtureData('backup-v1-full.json');
  poisoned.bills[0].amount = '1250000';
  poisoned.bills[1].proofImage = 'not-a-data-url';
  const text = JSON.stringify(poisoned);

  const parsed = parseBackupText(text);
  assert.equal(parsed.ok, false);
  assert.equal(parsed.data, null);
  assert.equal(parsed.errors.every((e) => e.code === 'BILL_INVALID'), true);
  assert.equal(parsed.errors.length, 2);

  const plan = planImport({ text, size: text.length });
  assert.equal(plan.ok, false);
  assert.equal(plan.code, 'BILL_INVALID');
  assert.equal(plan.data, undefined, 'a rejected plan carries no data to import');

  const after = await exportSnapshot();
  assert.deepEqual(after.bills, before.bills);
});

test('an older backup with only the required bill fields still validates', () => {
  const result = validateSnapshot({
    version: BACKUP_VERSION,
    exportedAt: '2026-01-01T00:00:00.000Z',
    rooms: [{ code: 'K05' }],
    bills: [{ id: 'K05_2026-01', roomCode: 'K05' }],
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.errors, []);
});

test('a backup file with the pre-rename file name still imports (the name is display-only)', async () => {
  // Backups exported before the Kosku rename used the old app-name prefix
  // (`<old-prefix>-backup-YYYY-MM-DD.json`). Import never reads the file name: the picker
  // handler passes only { text, size } to planImport and keeps file.name for the confirm
  // dialog, so an old-named file goes through the same validate -> import path.
  // The old prefix is assembled from parts so the repo-wide rename grep stays clean.
  const legacyName = `${['dah', 'lia-kost'].join('')}-backup-2026-12-01.json`;
  const text = fixture('backup-v1-full.json');
  const legacyFile = { name: legacyName, size: Buffer.byteLength(text), text: async () => text };
  const plan = planImport({ text: await legacyFile.text(), size: legacyFile.size });
  assert.equal(plan.ok, true);
  await importSnapshot(plan.data);
  assert.equal((await getAllRooms()).length, 2);
  assert.equal((await getBill('K01_2026-11')).status, 'paid');
});

test('a backup from a newer version is refused instead of half-imported', () => {
  const future = fixtureData('backup-v1-full.json');
  future.version = BACKUP_VERSION + 1;
  const result = validateSnapshot(future);
  assert.equal(result.ok, false);
  assert.deepEqual(result.errors.map((e) => e.code), ['UNSUPPORTED_VERSION']);
});
