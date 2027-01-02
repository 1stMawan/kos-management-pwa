// Flow gate for the general settings data core (js/general-settings.js): kos name,
// room count and logo over fake-indexeddb, plus the settings backup contract
// (js/db.js settings field, js/backup.js SETTINGS_INVALID, both export modes,
// js/import-flow.js title).
import 'fake-indexeddb/auto';
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  clearAllData,
  exportSnapshot,
  getAllBills,
  getAllRooms,
  getMeta,
  getRoom,
  importSnapshot,
  putBill,
  putRoom,
  runTransaction,
  setMeta,
} from '../js/db.js';
import {
  DEFAULT_KOS_NAME,
  KOS_NAME_MAX_LENGTH,
  LOGO_MAX_CHARS,
  MAX_ROOMS,
  META_KOS_LOGO,
  META_KOS_NAME,
  MIN_ROOMS,
  clearKosLogo,
  displayKosName,
  readGeneralSettings,
  saveKosLogo,
  saveKosName,
  saveRoomCount,
  validateKosLogo,
  validateKosName,
  validateRoomCount,
} from '../js/general-settings.js';
import { ensureSeeded } from '../js/seed.js';
import { createEmptyRoom } from '../js/room-model.js';
import { BACKUP_VERSION, parseBackupText, validateSnapshot } from '../js/backup.js';
import { compactSnapshot } from '../js/export-flow.js';
import { IMPORT_ERROR_TITLES, planImport } from '../js/import-flow.js';

const LOGO = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==';
const KOS_NAME_ERROR = 'Nama kos maksimal 40 karakter';
const ROOM_COUNT_ERROR = 'Jumlah kamar harus angka bulat 1–99';
const LOGO_INVALID_ERROR = 'Logo tidak valid — pilih gambar JPG/PNG';
const LOGO_TOO_LARGE_ERROR = 'Logo terlalu besar — coba gambar lain';
const SETTINGS_TYPES_ERROR = 'Pengaturan umum (settings) harus berupa objek.';
const SETTINGS_NAME_ERROR =
  'Pengaturan umum tidak valid: nama kos (kosName) harus berupa teks maksimal 40 karakter.';
const SETTINGS_LOGO_ERROR =
  'Pengaturan umum tidak valid: logo (kosLogo) harus berupa data URL gambar atau kosong.';

async function occupy(code, tenantName = 'Bu Sri') {
  const n = Number(code.slice(1));
  await putRoom({ ...createEmptyRoom(code, n), vacant: false, tenantName });
}

async function putHistoryBill(code, status = 'paid') {
  await putBill({
    id: `${code}_2026-11`,
    roomCode: code,
    period: '2026-11',
    tenantName: 'Bu Sri',
    amount: 1_000_000,
    dueDate: '2026-11-05T00:00:00.000Z',
    status,
    paidAt: status === 'paid' ? '2026-11-05T03:00:00.000Z' : null,
  });
}

function baseSnapshot(patch = {}) {
  return {
    version: BACKUP_VERSION,
    exportedAt: '2027-01-02T00:00:00.000Z',
    seeded: true,
    rooms: [{ code: 'K01', vacant: true, tenantName: '', rent: 1000000, dueDay: 5 }],
    bills: [],
    ...patch,
  };
}

beforeEach(async () => {
  await clearAllData();
});

test('general-settings exports the frozen constants', () => {
  assert.equal(DEFAULT_KOS_NAME, 'Kosku');
  assert.equal(KOS_NAME_MAX_LENGTH, 40);
  assert.equal(MIN_ROOMS, 1);
  assert.equal(MAX_ROOMS, 99);
  assert.equal(META_KOS_NAME, 'kosName');
  assert.equal(META_KOS_LOGO, 'kosLogo');
  assert.equal(LOGO_MAX_CHARS, 1_500_000);
});

test('displayKosName trims the stored name and falls back to Kosku', () => {
  assert.equal(displayKosName('  Dahlia Kost  '), 'Dahlia Kost');
  assert.equal(displayKosName('Kosku'), 'Kosku');
  for (const empty of ['', '   ', '\t\n', null, undefined, 42, {}, ['Dahlia']]) {
    assert.equal(displayKosName(empty), 'Kosku', `fallback for ${JSON.stringify(empty)}`);
  }
});

test('validateKosName trims, accepts an empty name and caps at 40 characters', () => {
  assert.deepEqual(validateKosName('  Dahlia Kost  '), { ok: true, value: 'Dahlia Kost' });
  assert.deepEqual(validateKosName(''), { ok: true, value: '' });
  assert.deepEqual(validateKosName('   '), { ok: true, value: '' });
  assert.deepEqual(validateKosName(null), { ok: true, value: '' });
  assert.deepEqual(validateKosName(undefined), { ok: true, value: '' });
  assert.deepEqual(validateKosName(123), { ok: true, value: '123' });

  const forty = 'x'.repeat(KOS_NAME_MAX_LENGTH);
  assert.deepEqual(validateKosName(forty), { ok: true, value: forty });
  assert.deepEqual(validateKosName(`  ${forty}  `), { ok: true, value: forty });

  const fortyOne = 'x'.repeat(KOS_NAME_MAX_LENGTH + 1);
  assert.deepEqual(validateKosName(fortyOne), { ok: false, error: KOS_NAME_ERROR });
  assert.equal(validateKosName(`  ${fortyOne}  `).ok, false);
});

test('validateRoomCount accepts integers 1-99 and rejects decimals, empty and out-of-range input', () => {
  for (const [raw, value] of [
    [1, 1],
    [99, 99],
    [10, 10],
    ['1', 1],
    ['99', 99],
    [' 12 ', 12],
  ]) {
    assert.deepEqual(validateRoomCount(raw), { ok: true, value }, `accepts ${JSON.stringify(raw)}`);
  }
  for (const bad of [0, 100, -1, 2.5, Number.NaN, Infinity, '0', '100', '2.5', 'abc', '', '   ', null, undefined, {}, []]) {
    assert.deepEqual(
      validateRoomCount(bad),
      { ok: false, error: ROOM_COUNT_ERROR },
      `rejects ${JSON.stringify(bad)}`,
    );
  }
});

test('validateKosLogo accepts image data URLs and rejects other values and oversized logos', () => {
  assert.deepEqual(validateKosLogo(LOGO), { ok: true, value: LOGO });
  assert.deepEqual(validateKosLogo('data:image/jpeg;base64,AAAA'), {
    ok: true,
    value: 'data:image/jpeg;base64,AAAA',
  });

  for (const bad of ['', null, undefined, 42, {}, ['data:image/png;base64,AA'], 'javascript:alert(1)', 'data:text/plain;base64,AAAA', 'data:,', 'bukan logo']) {
    assert.deepEqual(
      validateKosLogo(bad),
      { ok: false, error: LOGO_INVALID_ERROR },
      `rejects ${JSON.stringify(bad)}`,
    );
  }

  // Exactly at the cap is accepted; one character over is refused as too large.
  const prefix = 'data:image/png;base64,';
  const atCap = `${prefix}${'A'.repeat(LOGO_MAX_CHARS - prefix.length)}`;
  assert.equal(atCap.length, LOGO_MAX_CHARS);
  assert.deepEqual(validateKosLogo(atCap), { ok: true, value: atCap });
  const overCap = `${atCap}A`;
  assert.deepEqual(validateKosLogo(overCap), { ok: false, error: LOGO_TOO_LARGE_ERROR });
});

test('saveKosName persists the trimmed name and reports the right message', async () => {
  const saved = await saveKosName('  Dahlia Kost  ');
  assert.deepEqual(saved, {
    ok: true,
    kosName: 'Dahlia Kost',
    message: 'Nama kos disimpan',
    error: null,
  });
  assert.equal((await getMeta(META_KOS_NAME)).value, 'Dahlia Kost');

  // Clearing the name stores '' and tells the user it shows as Kosku again.
  const cleared = await saveKosName('   ');
  assert.deepEqual(cleared, {
    ok: true,
    kosName: '',
    message: 'Nama kos disimpan — tampil sebagai Kosku',
    error: null,
  });
  assert.equal((await getMeta(META_KOS_NAME)).value, '');

  const empty = await saveKosName('');
  assert.equal(empty.message, 'Nama kos disimpan — tampil sebagai Kosku');
  assert.equal(empty.kosName, '');

  // Invalid input writes nothing: the stored value stays as it was.
  const tooLong = await saveKosName('x'.repeat(KOS_NAME_MAX_LENGTH + 1));
  assert.deepEqual(tooLong, { ok: false, kosName: null, message: null, error: KOS_NAME_ERROR });
  assert.equal((await getMeta(META_KOS_NAME)).value, '');

  const forty = 'y'.repeat(KOS_NAME_MAX_LENGTH);
  assert.equal((await saveKosName(forty)).kosName, forty);
  assert.equal((await getMeta(META_KOS_NAME)).value, forty);
});

test('saveRoomCount 10 -> 12 adds K11 and K12 as empty rooms and creates no bills', async () => {
  await ensureSeeded();
  const result = await saveRoomCount(12);

  assert.deepEqual(result, {
    ok: true,
    roomCount: 12,
    added: ['K11', 'K12'],
    removed: [],
    message: 'Jumlah kamar disimpan: 12 kamar (2 kamar ditambahkan)',
    error: null,
  });
  const rooms = await getAllRooms();
  assert.deepEqual(
    rooms.map((r) => r.code),
    ['K01', 'K02', 'K03', 'K04', 'K05', 'K06', 'K07', 'K08', 'K09', 'K10', 'K11', 'K12'],
  );
  assert.deepEqual(await getRoom('K11'), createEmptyRoom('K11', 11));
  assert.deepEqual(await getRoom('K12'), createEmptyRoom('K12', 12));
  assert.deepEqual(await getAllBills(), []);
});

test('saveRoomCount fills the lowest missing code before adding a new one', async () => {
  await ensureSeeded();
  await runTransaction(['rooms'], 'readwrite', ({ store, request }) =>
    request(store('rooms').delete('K03')),
  );
  assert.equal((await getAllRooms()).length, 9);

  const result = await saveRoomCount(10);
  assert.equal(result.ok, true);
  assert.deepEqual(result.added, ['K03']);
  assert.deepEqual(result.removed, []);
  assert.equal(result.roomCount, 10);
  assert.equal(result.message, 'Jumlah kamar disimpan: 10 kamar (1 kamar ditambahkan)');
  assert.deepEqual(
    (await getAllRooms()).map((r) => r.code),
    ['K01', 'K02', 'K03', 'K04', 'K05', 'K06', 'K07', 'K08', 'K09', 'K10'],
  );
  assert.deepEqual(await getRoom('K03'), createEmptyRoom('K03', 3));
});

test('saveRoomCount 10 -> 8 removes K09 and K10 when they are vacant and bill-free', async () => {
  await ensureSeeded();
  const result = await saveRoomCount(8);

  assert.deepEqual(result, {
    ok: true,
    roomCount: 8,
    added: [],
    removed: ['K09', 'K10'],
    message: 'Jumlah kamar disimpan: 8 kamar (2 kamar dihapus)',
    error: null,
  });
  assert.deepEqual(
    (await getAllRooms()).map((r) => r.code),
    ['K01', 'K02', 'K03', 'K04', 'K05', 'K06', 'K07', 'K08'],
  );
  assert.equal(await getRoom('K09'), undefined);
  assert.equal(await getRoom('K10'), undefined);
  assert.deepEqual(await getAllBills(), []);
});

test('saveRoomCount refuses to remove occupied rooms and names them without removing anything', async () => {
  await ensureSeeded();
  await occupy('K09', 'Bu Sri');
  await occupy('K10', 'Pak Andi');

  const result = await saveRoomCount(8);
  assert.deepEqual(result, {
    ok: false,
    roomCount: null,
    added: [],
    removed: [],
    message: null,
    error: 'Tidak bisa mengurangi jumlah kamar: K09 (terisi), K10 (terisi)',
  });
  assert.equal((await getAllRooms()).length, 10);
  assert.equal((await getRoom('K09')).tenantName, 'Bu Sri');
  assert.equal((await getRoom('K10')).tenantName, 'Pak Andi');
});

test('saveRoomCount refuses to remove rooms with stored bill history (paid or unpaid)', async () => {
  await ensureSeeded();
  await putHistoryBill('K09', 'unpaid');
  await putHistoryBill('K10', 'paid');

  const both = await saveRoomCount(8);
  assert.equal(both.ok, false);
  assert.equal(
    both.error,
    'Tidak bisa mengurangi jumlah kamar: K09 (punya riwayat tagihan), K10 (punya riwayat tagihan)',
  );
  assert.equal((await getAllRooms()).length, 10);
  assert.equal((await getAllBills()).length, 2);

  // One step down only looks at K10, the highest-coded room.
  const one = await saveRoomCount(9);
  assert.equal(one.ok, false);
  assert.equal(one.error, 'Tidak bisa mengurangi jumlah kamar: K10 (punya riwayat tagihan)');
  assert.equal((await getAllRooms()).length, 10);
});

test('saveRoomCount reports both reasons per blocking room', async () => {
  await ensureSeeded();
  await occupy('K09', 'Bu Sri');
  await occupy('K10', 'Pak Andi');
  await putHistoryBill('K09', 'paid');

  const result = await saveRoomCount(8);
  assert.equal(result.ok, false);
  assert.equal(
    result.error,
    'Tidak bisa mengurangi jumlah kamar: K09 (terisi, punya riwayat tagihan), K10 (terisi)',
  );
  assert.deepEqual(result, { ok: false, roomCount: null, added: [], removed: [], message: null, error: result.error });
  assert.equal((await getAllRooms()).length, 10);
});

test('saveRoomCount is atomic when only one candidate blocks: the clean one is kept too', async () => {
  await ensureSeeded();
  await putHistoryBill('K10', 'paid');

  const result = await saveRoomCount(8);
  assert.equal(result.ok, false);
  assert.equal(result.error, 'Tidak bisa mengurangi jumlah kamar: K10 (punya riwayat tagihan)');
  // K09 was removable on its own but must not be removed when K10 blocks.
  assert.ok(await getRoom('K09'));
  assert.equal((await getAllRooms()).length, 10);
});

test('saveRoomCount keeps the count unchanged for the same target and rejects invalid input', async () => {
  await ensureSeeded();

  const same = await saveRoomCount(10);
  assert.deepEqual(same, {
    ok: true,
    roomCount: 10,
    added: [],
    removed: [],
    message: 'Jumlah kamar disimpan: 10 kamar',
    error: null,
  });

  for (const bad of [0, 100, 2.5, 'abc', '', null]) {
    const result = await saveRoomCount(bad);
    assert.deepEqual(result, {
      ok: false,
      roomCount: null,
      added: [],
      removed: [],
      message: null,
      error: ROOM_COUNT_ERROR,
    });
  }
  assert.equal((await getAllRooms()).length, 10);
});

test('saveKosLogo stores a valid logo, refuses invalid/oversized ones and clearKosLogo removes it', async () => {
  const saved = await saveKosLogo(LOGO);
  assert.deepEqual(saved, { ok: true, kosLogo: LOGO, message: 'Logo disimpan', error: null });
  assert.equal((await getMeta(META_KOS_LOGO)).value, LOGO);

  const invalid = await saveKosLogo('not-a-logo');
  assert.deepEqual(invalid, { ok: false, kosLogo: null, message: null, error: LOGO_INVALID_ERROR });
  assert.equal((await getMeta(META_KOS_LOGO)).value, LOGO);

  const oversized = await saveKosLogo(`data:image/png;base64,${'A'.repeat(LOGO_MAX_CHARS)}`);
  assert.equal(oversized.ok, false);
  assert.equal(oversized.error, LOGO_TOO_LARGE_ERROR);
  assert.equal(oversized.kosLogo, null);
  assert.equal((await getMeta(META_KOS_LOGO)).value, LOGO);

  const cleared = await clearKosLogo();
  assert.deepEqual(cleared, { ok: true, message: 'Logo dihapus', error: null });
  assert.equal((await getMeta(META_KOS_LOGO)).value, null);
});

test('readGeneralSettings returns defaults on a fresh device and the saved values afterwards', async () => {
  assert.deepEqual(await readGeneralSettings(), { kosName: '', kosLogo: null, roomCount: 0 });

  // A stored name is returned trimmed; a missing logo key never throws.
  await setMeta(META_KOS_NAME, '  Bu Sri Kost  ');
  assert.deepEqual(await readGeneralSettings(), { kosName: 'Bu Sri Kost', kosLogo: null, roomCount: 0 });

  await ensureSeeded();
  await saveKosName('Dahlia Kost');
  await saveKosLogo(LOGO);
  assert.deepEqual(await readGeneralSettings(), {
    kosName: 'Dahlia Kost',
    kosLogo: LOGO,
    roomCount: 10,
  });

  await saveRoomCount(7);
  assert.equal((await readGeneralSettings()).roomCount, 7);
});

test('exportSnapshot carries settings and a full import restores name and logo', async () => {
  await ensureSeeded();
  await saveKosName('Dahlia Kost');
  await saveKosLogo(LOGO);

  const snapshot = await exportSnapshot();
  assert.deepEqual(snapshot.settings, { kosName: 'Dahlia Kost', kosLogo: LOGO });
  // Existing fields are kept untouched.
  assert.equal(snapshot.version, 1);
  assert.equal(snapshot.rooms.length, 10);
  assert.deepEqual(snapshot.bills, []);
  assert.deepEqual(snapshot.expenses, []);
  assert.equal(snapshot.seeded, false);
  assert.equal(validateSnapshot(snapshot).ok, true, 'exported snapshot validates');

  await clearAllData();
  await importSnapshot(snapshot);
  assert.deepEqual(await readGeneralSettings(), {
    kosName: 'Dahlia Kost',
    kosLogo: LOGO,
    roomCount: 10,
  });
  assert.equal((await getMeta(META_KOS_NAME)).value, 'Dahlia Kost');
  assert.equal((await getMeta(META_KOS_LOGO)).value, LOGO);
});

test('exportSnapshot defaults settings to an empty name and no logo', async () => {
  assert.deepEqual((await exportSnapshot()).settings, { kosName: '', kosLogo: null });

  await ensureSeeded();
  await saveKosLogo(LOGO);
  assert.deepEqual((await exportSnapshot()).settings, { kosName: '', kosLogo: LOGO });
});

test('compact export keeps settings and round-trips them into a wiped device', async () => {
  await ensureSeeded();
  await saveKosName('Dahlia Kost');
  await saveKosLogo(LOGO);

  const snapshot = await exportSnapshot();
  const compact = compactSnapshot(snapshot);
  assert.deepEqual(compact.settings, { kosName: 'Dahlia Kost', kosLogo: LOGO });
  assert.equal(validateSnapshot(compact).ok, true, 'compact export validates');

  const parsed = parseBackupText(JSON.stringify(compact, null, 2));
  assert.equal(parsed.ok, true, JSON.stringify(parsed.errors));
  assert.deepEqual(parsed.data.settings, { kosName: 'Dahlia Kost', kosLogo: LOGO });

  await clearAllData();
  await importSnapshot(parsed.data);
  assert.deepEqual(await readGeneralSettings(), {
    kosName: 'Dahlia Kost',
    kosLogo: LOGO,
    roomCount: 10,
  });
});

test('an old backup without settings still validates and imports, resetting settings to defaults', async () => {
  await ensureSeeded();
  await saveKosName('Dahlia Kost');
  await saveKosLogo(LOGO);

  const oldBackup = baseSnapshot();
  assert.equal('settings' in oldBackup, false);
  assert.equal(validateSnapshot(oldBackup).ok, true);

  await importSnapshot(oldBackup);
  assert.equal(await getMeta(META_KOS_NAME), undefined);
  assert.equal(await getMeta(META_KOS_LOGO), undefined);
  assert.deepEqual(await readGeneralSettings(), { kosName: '', kosLogo: null, roomCount: 1 });
  assert.deepEqual((await exportSnapshot()).settings, { kosName: '', kosLogo: null });
});

test('validateSnapshot rejects malformed settings with SETTINGS_INVALID and accepts valid or absent ones', () => {
  const invalidTypes = [null, 'x', [], 42, true];
  for (const settings of invalidTypes) {
    const result = validateSnapshot(baseSnapshot({ settings }));
    assert.equal(result.ok, false, `settings ${JSON.stringify(settings)}`);
    assert.deepEqual(result.errors.map((e) => e.code), ['SETTINGS_INVALID']);
    assert.equal(result.errors[0].message, SETTINGS_TYPES_ERROR);
  }

  for (const kosName of [42, null, true, 'x'.repeat(KOS_NAME_MAX_LENGTH + 1)]) {
    const result = validateSnapshot(baseSnapshot({ settings: { kosName } }));
    assert.equal(result.ok, false, `kosName ${JSON.stringify(kosName)}`);
    assert.deepEqual(result.errors.map((e) => e.code), ['SETTINGS_INVALID']);
    assert.equal(result.errors[0].message, SETTINGS_NAME_ERROR);
  }

  for (const kosLogo of ['not-a-data-url', 'data:text/plain;base64,AA', 123, {}]) {
    const result = validateSnapshot(baseSnapshot({ settings: { kosLogo } }));
    assert.equal(result.ok, false, `kosLogo ${JSON.stringify(kosLogo)}`);
    assert.deepEqual(result.errors.map((e) => e.code), ['SETTINGS_INVALID']);
    assert.equal(result.errors[0].message, SETTINGS_LOGO_ERROR);
  }

  // Both bad settings fields are reported together.
  const both = validateSnapshot(
    baseSnapshot({ settings: { kosName: 1, kosLogo: 'nope' } }),
  );
  assert.deepEqual(both.errors.map((e) => e.code), ['SETTINGS_INVALID', 'SETTINGS_INVALID']);

  // Valid shapes: absent settings (old backup), {}, empty/40-char name, null/empty/data-URL logo.
  for (const patch of [
    {},
    { settings: {} },
    { settings: { kosName: '' } },
    { settings: { kosName: 'x'.repeat(KOS_NAME_MAX_LENGTH) } },
    { settings: { kosLogo: null } },
    { settings: { kosLogo: '' } },
    { settings: { kosLogo: LOGO } },
    { settings: { kosName: 'Dahlia Kost', kosLogo: LOGO } },
  ]) {
    const result = validateSnapshot(baseSnapshot(patch));
    assert.equal(result.ok, true, JSON.stringify(patch));
    assert.deepEqual(result.errors, []);
  }

  // The summary keys stay untouched by the new settings checks.
  const summary = validateSnapshot(baseSnapshot({ settings: { kosName: 'Dahlia Kost', kosLogo: LOGO } })).summary;
  assert.deepEqual(summary, {
    version: BACKUP_VERSION,
    exportedAt: '2027-01-02T00:00:00.000Z',
    roomCount: 1,
    billCount: 0,
  });
});

test('IMPORT_ERROR_TITLES covers SETTINGS_INVALID and planImport reports it before touching data', () => {
  assert.equal(IMPORT_ERROR_TITLES.SETTINGS_INVALID, 'Pengaturan umum di backup rusak');

  const text = JSON.stringify(baseSnapshot({ settings: 'rusak' }));
  const plan = planImport({ text, size: text.length });
  assert.equal(plan.ok, false);
  assert.equal(plan.code, 'SETTINGS_INVALID');
  assert.match(plan.message, /Pengaturan umum \(settings\) harus berupa objek\./);
  assert.equal('data' in plan, false);
});
