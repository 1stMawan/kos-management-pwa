// Unit gate for the backup snapshot validator (js/backup.js), no DOM, no IndexedDB.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BACKUP_VERSION,
  MAX_BACKUP_BYTES,
  parseBackupText,
  validateSnapshot,
} from '../js/backup.js';

const EXPORTED_AT = '2026-12-30T12:00:00.000Z';

function validSnapshot() {
  return {
    version: 1,
    exportedAt: EXPORTED_AT,
    seeded: false,
    rooms: [
      { code: 'K01', vacant: false, tenantName: 'Bu Sri', rent: 1250000, dueDay: 5 },
      { code: 'K02', vacant: true, tenantName: '', rent: 1000000, dueDay: 10 },
    ],
    bills: [
      { id: 'K01_2026-12', roomCode: 'K01', period: '2026-12', amount: 1250000, status: 'unpaid' },
    ],
  };
}

function codes(result) {
  return result.errors.map((e) => e.code);
}

function assertIndonesianMessage(error) {
  assert.equal(typeof error.message, 'string');
  assert.ok(error.message.trim().length > 0);
}

test('exports the frozen backup contract constants', () => {
  assert.equal(BACKUP_VERSION, 1);
  assert.equal(MAX_BACKUP_BYTES, 25 * 1024 * 1024);
});

test('validateSnapshot accepts a valid snapshot and returns its summary', () => {
  const result = validateSnapshot(validSnapshot());

  assert.equal(result.ok, true);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.summary, {
    version: 1,
    exportedAt: EXPORTED_AT,
    roomCount: 2,
    billCount: 1,
  });
});

test('parseBackupText parses and validates a valid backup file text', () => {
  const snapshot = validSnapshot();
  const result = parseBackupText(JSON.stringify(snapshot, null, 2));

  assert.equal(result.ok, true);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.data, snapshot);
  assert.deepEqual(result.summary, {
    version: 1,
    exportedAt: EXPORTED_AT,
    roomCount: 2,
    billCount: 1,
  });
});

test('parseBackupText accepts a UTF-8 BOM before the JSON', () => {
  const result = parseBackupText(`\uFEFF${JSON.stringify(validSnapshot())}`);

  assert.equal(result.ok, true);
  assert.equal(result.summary.roomCount, 2);
});

test('parseBackupText rejects truncated JSON with NOT_JSON and still returns a summary', () => {
  const json = JSON.stringify(validSnapshot());
  const result = parseBackupText(json.slice(0, json.length - 25));

  assert.equal(result.ok, false);
  assert.deepEqual(codes(result), ['NOT_JSON']);
  assertIndonesianMessage(result.errors[0]);
  assert.equal(result.data, null);
  assert.deepEqual(result.summary, { version: null, exportedAt: null, roomCount: 0, billCount: 0 });
});

test('parseBackupText rejects non-JSON text with NOT_JSON', () => {
  const result = parseBackupText('ini bukan file backup');

  assert.equal(result.ok, false);
  assert.deepEqual(codes(result), ['NOT_JSON']);
  assert.equal(result.data, null);
  assert.equal(typeof result.summary, 'object');
  assert.ok('version' in result.summary);
});

test('validateSnapshot rejects non-object data with NOT_OBJECT', () => {
  for (const bad of [null, undefined, 'backup', 42, []]) {
    const result = validateSnapshot(bad);
    assert.equal(result.ok, false);
    assert.deepEqual(codes(result), ['NOT_OBJECT']);
    assertIndonesianMessage(result.errors[0]);
    assert.deepEqual(result.summary, {
      version: null,
      exportedAt: null,
      roomCount: 0,
      billCount: 0,
    });
  }
});

test('parseBackupText rejects a JSON array root with NOT_OBJECT', () => {
  const result = parseBackupText('[]');

  assert.equal(result.ok, false);
  assert.deepEqual(codes(result), ['NOT_OBJECT']);
  assert.equal(result.data, null);
});

test('validateSnapshot rejects missing or non-array rooms/bills with MISSING_ARRAYS', () => {
  const noBills = validSnapshot();
  delete noBills.bills;
  const roomsNotArray = { ...validSnapshot(), rooms: {} };
  const billsNotArray = { ...validSnapshot(), bills: 'none' };

  for (const bad of [noBills, roomsNotArray, billsNotArray]) {
    const result = validateSnapshot(bad);
    assert.equal(result.ok, false);
    assert.ok(codes(result).includes('MISSING_ARRAYS'));
    assertIndonesianMessage(result.errors.find((e) => e.code === 'MISSING_ARRAYS'));
  }
  const roomsNotArrayResult = validateSnapshot(roomsNotArray);
  assert.equal(roomsNotArrayResult.summary.roomCount, 0);
  assert.equal(roomsNotArrayResult.summary.billCount, 1);
});

test('validateSnapshot rejects an unknown or missing version with UNSUPPORTED_VERSION', () => {
  const future = { ...validSnapshot(), version: 2 };
  const missing = validSnapshot();
  delete missing.version;

  const futureResult = validateSnapshot(future);
  assert.equal(futureResult.ok, false);
  assert.deepEqual(codes(futureResult), ['UNSUPPORTED_VERSION']);
  assertIndonesianMessage(futureResult.errors[0]);
  assert.equal(futureResult.summary.version, 2);

  const missingResult = validateSnapshot(missing);
  assert.deepEqual(codes(missingResult), ['UNSUPPORTED_VERSION']);
  assert.equal(missingResult.summary.version, null);
  assert.equal(missingResult.summary.roomCount, 2);
});

test('validateSnapshot rejects a room without a code with ROOM_INVALID', () => {
  const snapshot = validSnapshot();
  snapshot.rooms = [
    { code: 'K01', vacant: true, rent: 1000000 },
    { code: '', vacant: true, rent: 1000000 },
    { vacant: true, rent: 1000000 },
    null,
  ];

  const result = validateSnapshot(snapshot);

  assert.equal(result.ok, false);
  const roomErrors = result.errors.filter((e) => e.code === 'ROOM_INVALID');
  assert.equal(roomErrors.length, 3);
  roomErrors.forEach(assertIndonesianMessage);
  assert.equal(result.summary.roomCount, 4);
});

test('validateSnapshot rejects duplicate room codes with ROOM_DUPLICATE', () => {
  const snapshot = validSnapshot();
  snapshot.rooms.push({ code: 'K01', vacant: true, rent: 900000 });

  const result = validateSnapshot(snapshot);

  assert.equal(result.ok, false);
  assert.deepEqual(codes(result), ['ROOM_DUPLICATE']);
  assertIndonesianMessage(result.errors[0]);
  assert.match(result.errors[0].message, /K01/);
});

test('validateSnapshot rejects an invalid bill with BILL_INVALID', () => {
  const snapshot = validSnapshot();
  snapshot.bills = [
    { id: 'K01_2026-12', roomCode: 'K01', period: '2026-12' },
    { id: '', roomCode: 'K01', period: '2026-12' },
    { id: 'K01_2026-11', roomCode: '', period: '2026-11' },
    'not-a-bill',
  ];

  const result = validateSnapshot(snapshot);

  assert.equal(result.ok, false);
  const billErrors = result.errors.filter((e) => e.code === 'BILL_INVALID');
  assert.equal(billErrors.length, 3);
  billErrors.forEach(assertIndonesianMessage);
  assert.equal(result.summary.billCount, 4);
});

test('validateSnapshot rejects duplicate bill ids with BILL_DUPLICATE', () => {
  const snapshot = validSnapshot();
  snapshot.bills.push({ id: 'K01_2026-12', roomCode: 'K01', period: '2026-12' });

  const result = validateSnapshot(snapshot);

  assert.equal(result.ok, false);
  assert.deepEqual(codes(result), ['BILL_DUPLICATE']);
  assertIndonesianMessage(result.errors[0]);
  assert.match(result.errors[0].message, /K01_2026-12/);
});

test('validateSnapshot rejects a bill for a room that is not in the snapshot with BILL_ORPHAN', () => {
  const snapshot = validSnapshot();
  snapshot.bills.push({ id: 'K99_2026-12', roomCode: 'K99', period: '2026-12' });

  const result = validateSnapshot(snapshot);

  assert.equal(result.ok, false);
  assert.deepEqual(codes(result), ['BILL_ORPHAN']);
  assertIndonesianMessage(result.errors[0]);
  assert.match(result.errors[0].message, /K99/);
});

test('validateSnapshot collects every problem and parseBackupText returns no data on failure', () => {
  const snapshot = validSnapshot();
  snapshot.version = 3;
  snapshot.rooms.push({ code: 'K01', vacant: true, rent: 900000 });
  snapshot.bills.push({ id: 'K01_2026-12', roomCode: 'K01' });
  snapshot.bills.push({ id: 'K77_2026-12', roomCode: 'K77' });

  const parsed = parseBackupText(JSON.stringify(snapshot));

  assert.equal(parsed.ok, false);
  assert.equal(parsed.data, null);
  const found = codes(parsed);
  for (const expected of [
    'UNSUPPORTED_VERSION',
    'ROOM_DUPLICATE',
    'BILL_DUPLICATE',
    'BILL_ORPHAN',
  ]) {
    assert.ok(found.includes(expected), `expected ${expected} in ${found.join(', ')}`);
  }
  assert.equal(parsed.errors.length, found.length);
  parsed.errors.forEach(assertIndonesianMessage);
  assert.deepEqual(parsed.summary, {
    version: 3,
    exportedAt: EXPORTED_AT,
    roomCount: 3,
    billCount: 3,
  });
});

test('validateSnapshot rejects poisoned bill fields with BILL_INVALID and Indonesian messages', () => {
  const base = () => ({
    ...validSnapshot(),
    bills: [
      {
        id: 'K01_2026-12',
        roomCode: 'K01',
        period: '2026-12',
        amount: 1250000,
        status: 'unpaid',
      },
    ],
  });
  const cases = [
    { name: 'month 13', patch: { period: '2026-13' }, expected: /periode \(period\) harus berformat YYYY-MM/ },
    { name: 'short month', patch: { period: '2026-1' }, expected: /YYYY-MM/ },
    { name: 'unknown status', patch: { status: 'lunas' }, expected: /status harus "paid" atau "unpaid"/ },
    { name: 'NaN amount', patch: { amount: Number.NaN }, expected: /jumlah \(amount\) harus angka 0 atau lebih/ },
    { name: 'negative amount', patch: { amount: -1 }, expected: /jumlah \(amount\)/ },
    { name: 'unparseable dueDate', patch: { dueDate: 'bukan tanggal' }, expected: /tanggal jatuh tempo \(dueDate\)/ },
    { name: 'numeric proofThumb', patch: { proofThumb: 123 }, expected: /proofThumb/ },
    { name: 'javascript proofImage', patch: { proofImage: 'javascript:alert(1)' }, expected: /proofImage/ },
    { name: 'empty data url proofThumb', patch: { proofThumb: 'data:,' }, expected: /proofThumb/ },
    { name: 'numeric tenantName', patch: { tenantName: 42 }, expected: /tenantName/ },
  ];
  for (const c of cases) {
    const snapshot = base();
    Object.assign(snapshot.bills[0], c.patch);
    const result = validateSnapshot(snapshot);
    assert.equal(result.ok, false, c.name);
    const billErrors = result.errors.filter((e) => e.code === 'BILL_INVALID');
    assert.equal(
      billErrors.length,
      1,
      `${c.name}: expected one BILL_INVALID, got ${codes(result).join(', ')}`,
    );
    assertIndonesianMessage(billErrors[0]);
    assert.match(billErrors[0].message, c.expected, c.name);
  }

  // Several bad fields on one bill are all reported, not just the first one.
  const multi = base();
  Object.assign(multi.bills[0], { period: '2026-13', status: 'lunas', amount: -5 });
  const multiResult = validateSnapshot(multi);
  assert.equal(multiResult.ok, false);
  assert.equal(multiResult.errors.filter((e) => e.code === 'BILL_INVALID').length, 3);
});

test('validateSnapshot rejects a bill whose id does not match roomCode_period with BILL_INVALID', () => {
  const snapshot = validSnapshot();
  snapshot.bills = [
    { id: 'K01_2026-11', roomCode: 'K01', period: '2026-12', amount: 1250000, status: 'unpaid' },
    { id: 'K02_2026-12', roomCode: 'K01', period: '2026-12', amount: 1250000, status: 'unpaid' },
  ];

  const result = validateSnapshot(snapshot);

  assert.equal(result.ok, false);
  assert.deepEqual(codes(result), ['BILL_INVALID', 'BILL_INVALID']);
  result.errors.forEach(assertIndonesianMessage);
  assert.match(result.errors[0].message, /K01_2026-11/);
  assert.match(result.errors[0].message, /seharusnya "K01_2026-12"/);
  assert.match(result.errors[1].message, /K02_2026-12/);
});

test('validateSnapshot accepts valid optional bill fields and compact backups without proofImage', () => {
  const snapshot = validSnapshot();
  snapshot.bills = [
    {
      id: 'K01_2026-12',
      roomCode: 'K01',
      period: '2026-12',
      tenantName: 'Bu Sri',
      amount: 1250000,
      dueDate: '2026-12-05T00:00:00.000Z',
      status: 'paid',
      paidAt: '2026-12-05T03:00:00.000Z',
      paymentMethod: 'Transfer BCA',
      paymentRef: 'TRX-1',
      paymentNote: 'Transfer BCA • TRX-1',
      proofThumb: 'data:image/jpeg;base64,THUMB',
      // compact export: proofImage omitted, thumb kept
    },
    {
      id: 'K02_2026-12',
      roomCode: 'K02',
      period: '2026-12',
      tenantName: '',
      amount: 0,
      dueDate: '2026-12-10T00:00:00.000Z',
      status: 'unpaid',
      proofThumb: '',
      proofImage: null,
    },
  ];

  const result = validateSnapshot(snapshot);
  assert.equal(result.ok, true);
  assert.deepEqual(result.errors, []);

  const parsed = parseBackupText(JSON.stringify(snapshot));
  assert.equal(parsed.ok, true);
  assert.equal(parsed.data.bills[0].proofImage, undefined);
  assert.equal(parsed.data.bills[0].proofThumb, 'data:image/jpeg;base64,THUMB');
});
