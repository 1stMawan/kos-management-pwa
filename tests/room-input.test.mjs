// Flow gate for save-room-form input validation (R7): rent and dueDay are
// validated and rejected with an Indonesian error instead of silently clamped,
// so a typo never gets saved as a wrong tariff or due date.
import 'fake-indexeddb/auto';
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import { clearAllData, getRoom, putRoom } from '../js/db.js';
import { ensureSeeded } from '../js/seed.js';
import { normalizeRoomOnSave } from '../js/room-model.js';

function form(entries) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(entries)) fd.set(k, String(v));
  return fd;
}

beforeEach(async () => {
  await clearAllData();
  await ensureSeeded();
});

test('normalizeRoomOnSave rejects invalid rent with an Indonesian error and accepts 0 or more', async () => {
  const room = await getRoom('K01');

  for (const [input, expected] of [
    ['0', 0],
    ['1250000', 1250000],
    [' 1500000 ', 1500000],
  ]) {
    const updated = normalizeRoomOnSave(room, form({ tenantName: 'Bu Sri', rent: input, dueDay: '5' }));
    assert.equal(updated.rent, expected);
  }

  for (const bad of ['', '  ', 'abc', '-1', '-0.01', 'NaN', 'Infinity', '1.2.3']) {
    assert.throws(
      () => normalizeRoomOnSave(room, form({ tenantName: 'Bu Sri', rent: bad, dueDay: '5' })),
      /Tarif sewa tidak valid/,
      `expected rent ${JSON.stringify(bad)} to be rejected`,
    );
  }
});

test('normalizeRoomOnSave rejects dueDay outside integer 1–31 with an Indonesian error', async () => {
  const room = await getRoom('K01');

  for (const [input, expected] of [
    ['1', 1],
    ['31', 31],
    [' 05 ', 5],
  ]) {
    const updated = normalizeRoomOnSave(room, form({ tenantName: 'Bu Sri', rent: '1250000', dueDay: input }));
    assert.equal(updated.dueDay, expected);
  }

  for (const bad of ['', '0', '32', '1.5', 'abc', '-3', 'NaN']) {
    assert.throws(
      () => normalizeRoomOnSave(room, form({ tenantName: 'Bu Sri', rent: '1250000', dueDay: bad })),
      /Tanggal jatuh tempo harus angka bulat 1–31/,
      `expected dueDay ${JSON.stringify(bad)} to be rejected`,
    );
  }
});

test('invalid form values leave the saved room unchanged and a valid form still saves', async () => {
  const before = await getRoom('K01');
  assert.equal(before.tenantName, '');

  assert.throws(
    () =>
      normalizeRoomOnSave(
        before,
        form({ tenantName: 'Bu Sri', phone: '0812', rent: '1250000', dueDay: '32' }),
      ),
    /Tanggal jatuh tempo/,
  );
  assert.throws(
    () =>
      normalizeRoomOnSave(
        before,
        form({ tenantName: 'Bu Sri', phone: '0812', rent: '-5000', dueDay: '5' }),
      ),
    /Tarif sewa/,
  );
  // The caller (js/app.js handleSubmit) catches the error and returns before putRoom().
  assert.deepEqual(await getRoom('K01'), before);

  const updated = normalizeRoomOnSave(
    before,
    form({ tenantName: 'Bu Sri', phone: '0812', rent: '1250000', dueDay: '5' }),
  );
  await putRoom(updated);
  const saved = await getRoom('K01');
  assert.equal(saved.tenantName, 'Bu Sri');
  assert.equal(saved.rent, 1250000);
  assert.equal(saved.dueDay, 5);
});
