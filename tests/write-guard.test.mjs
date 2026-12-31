// Flow gate for the guarded money-path writes (js/write-guard.js, js/room-save.js).
// Forces a real QuotaExceededError on IndexedDB put(): the guard must report an
// Indonesian toast, keep the sheet/form state, leave the stored data untouched and
// let the same input succeed on a retry.
import 'fake-indexeddb/auto';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { IDBObjectStore } from 'fake-indexeddb';

import { clearAllData, getBill, getBillsForPeriod, getRoom } from '../js/db.js';
import { completeSetupWizard, ensureSeeded } from '../js/seed.js';
import {
  completeMarkPaid,
  openAttachProofSheet,
  openMarkPaidSheet,
  saveAttachedProof,
} from '../js/actions.js';
import {
  GENERIC_WRITE_MESSAGE,
  QUOTA_MESSAGE,
  guardWrite,
  isQuotaError,
  writeErrorMessage,
} from '../js/write-guard.js';
import { saveRoomEdit } from '../js/room-save.js';
import { billId, periodKey } from '../js/utils.js';

const NOW = new Date();
const PERIOD = periodKey(NOW.getFullYear(), NOW.getMonth());

const realPut = IDBObjectStore.prototype.put;
const realConsoleError = console.error;
let putPatched = false;

function quotaError() {
  return new DOMException('The quota has been exceeded.', 'QuotaExceededError');
}

function failPutsWith(err) {
  putPatched = true;
  IDBObjectStore.prototype.put = function patchedPut() {
    throw err;
  };
}

function restorePuts() {
  if (!putPatched) return;
  IDBObjectStore.prototype.put = realPut;
  putPatched = false;
}

function roomForm(fields) {
  const fd = new FormData();
  for (const [key, value] of Object.entries(fields)) fd.set(key, String(value));
  return fd;
}

const OCCUPY_FIELDS = {
  tenantName: 'Bu Sri',
  phone: '081234567890',
  rent: 1250000,
  dueDay: 5,
  amenities: 'Kipas + KM Luar',
};

beforeEach(async () => {
  await clearAllData();
  restorePuts();
  // guardWrite() logs every failed write; expected failures stay out of the TAP stream.
  console.error = () => {};
});

afterEach(() => {
  restorePuts();
  console.error = realConsoleError;
});

test('write errors map to Indonesian messages and guardWrite never rejects', async () => {
  assert.equal(isQuotaError(quotaError()), true);
  assert.equal(isQuotaError({ name: 'QuotaExceededError' }), true);
  assert.equal(isQuotaError({ code: 22 }), true);
  assert.equal(isQuotaError(new Error('QuotaExceededError: disk full')), true);
  assert.equal(isQuotaError(new Error('boom')), false);
  assert.equal(isQuotaError(null), false);

  assert.equal(writeErrorMessage(quotaError()), QUOTA_MESSAGE);
  assert.equal(QUOTA_MESSAGE, 'Penyimpanan penuh — ekspor backup dulu');
  assert.equal(writeErrorMessage(new Error('boom')), GENERIC_WRITE_MESSAGE);

  const ok = await guardWrite(async () => 'saved');
  assert.deepEqual(ok, { ok: true, value: 'saved' });

  const failed = await guardWrite(async () => {
    throw quotaError();
  });
  assert.equal(failed.ok, false);
  assert.equal(failed.message, QUOTA_MESSAGE);
});

test('a quota failure on mark-paid keeps the sheet open and the bill unpaid; retry succeeds', async () => {
  await ensureSeeded();
  const occupied = await saveRoomEdit('K01', roomForm(OCCUPY_FIELDS));
  assert.equal(occupied.ok, true);
  await completeSetupWizard();

  const state = { markPaid: await openMarkPaidSheet('K01') };
  // What the user typed / attached lives on the open sheet until the write lands.
  state.markPaid.paymentRef = 'TRX-77';
  state.markPaid.proofThumb = 'data:image/jpeg;base64,AAA';
  state.markPaid.proofImage = 'data:image/jpeg;base64,AAA';

  failPutsWith(quotaError());
  const payload = {
    method: 'Transfer BCA',
    paymentRef: state.markPaid.paymentRef,
    proofThumb: state.markPaid.proofThumb,
    proofImage: state.markPaid.proofImage,
  };
  const failed = await guardWrite(() => completeMarkPaid('K01', payload, state));
  assert.equal(failed.ok, false);
  assert.equal(failed.message, QUOTA_MESSAGE);
  // Sheet still open with its input intact; the stored bill was not touched.
  assert.ok(state.markPaid);
  assert.equal(state.markPaid.paymentRef, 'TRX-77');
  assert.equal(state.markPaid.proofThumb, 'data:image/jpeg;base64,AAA');
  const stored = await getBill(billId('K01', PERIOD));
  assert.equal(stored.status, 'unpaid');
  assert.equal(stored.paidAt, null);
  assert.equal(stored.proofThumb, null);

  // Storage frees up: the same open sheet saves on retry.
  restorePuts();
  const retried = await guardWrite(() => completeMarkPaid('K01', payload, state));
  assert.equal(retried.ok, true);
  assert.equal(retried.value, 'K01 lunas — bukti tersimpan');
  assert.equal(state.markPaid, null);
  const paid = await getBill(billId('K01', PERIOD));
  assert.equal(paid.status, 'paid');
  assert.equal(paid.paymentRef, 'TRX-77');
  assert.equal(paid.proofThumb, 'data:image/jpeg;base64,AAA');
});

test('a quota failure on attach-proof keeps the sheet and photo; retry stores the proof', async () => {
  await ensureSeeded();
  await saveRoomEdit('K01', roomForm(OCCUPY_FIELDS));
  await completeSetupWizard();
  await completeMarkPaid('K01', { method: 'Tunai', paymentRef: 'X' }, { markPaid: null });

  const id = billId('K01', PERIOD);
  const state = { attachProof: await openAttachProofSheet(id) };
  // The user picked a new photo in the open sheet.
  state.attachProof.method = 'QRIS';
  state.attachProof.paymentRef = 'QR-55';
  state.attachProof.proofThumb = 'data:image/jpeg;base64,NEW';
  state.attachProof.proofImage = 'data:image/jpeg;base64,NEWFULL';

  failPutsWith(quotaError());
  const payload = {
    billId: id,
    method: state.attachProof.method,
    paymentRef: state.attachProof.paymentRef,
    proofThumb: state.attachProof.proofThumb,
    proofImage: state.attachProof.proofImage,
  };
  const failed = await guardWrite(() => saveAttachedProof(payload, state));
  assert.equal(failed.ok, false);
  assert.equal(failed.message, QUOTA_MESSAGE);
  assert.ok(state.attachProof);
  assert.equal(state.attachProof.proofThumb, 'data:image/jpeg;base64,NEW');
  assert.equal(state.attachProof.paymentRef, 'QR-55');
  assert.equal((await getBillsForPeriod(PERIOD)).length, 1);
  const stored = await getBill(id);
  assert.equal(stored.proofThumb, null);
  assert.equal(stored.paymentMethod, 'Tunai');

  restorePuts();
  const retried = await guardWrite(() => saveAttachedProof(payload, state));
  assert.equal(retried.ok, true);
  assert.equal(retried.value, 'Bukti transfer disimpan');
  assert.equal(state.attachProof, null);
  const updated = await getBill(id);
  assert.equal(updated.proofThumb, 'data:image/jpeg;base64,NEW');
  assert.equal(updated.paymentMethod, 'QRIS');
  assert.equal(updated.paymentRef, 'QR-55');
});

test('a quota failure on edit-room save leaves room and bill untouched; the same form retries cleanly', async () => {
  await ensureSeeded();
  const first = await saveRoomEdit('K01', roomForm(OCCUPY_FIELDS));
  assert.equal(first.ok, true);
  assert.equal(first.room.tenantName, 'Bu Sri');
  assert.equal((await getBill(billId('K01', PERIOD))).amount, 1250000);

  // The user edits the tariff and the phone, then storage is full.
  const fd = roomForm({ ...OCCUPY_FIELDS, rent: 1350000, phone: '081299998888' });
  failPutsWith(quotaError());
  const failed = await saveRoomEdit('K01', fd);
  assert.equal(failed.ok, false);
  assert.equal(failed.message, QUOTA_MESSAGE);
  // The form still holds what was typed and the stored data is unchanged.
  assert.equal(fd.get('rent'), '1350000');
  const stillOld = await getRoom('K01');
  assert.equal(stillOld.rent, 1250000);
  assert.equal(stillOld.phone, '081234567890');
  assert.equal((await getBill(billId('K01', PERIOD))).amount, 1250000);

  restorePuts();
  const retried = await saveRoomEdit('K01', fd);
  assert.equal(retried.ok, true);
  assert.equal(retried.room.rent, 1350000);
  assert.equal((await getRoom('K01')).rent, 1350000);
  assert.equal((await getBill(billId('K01', PERIOD))).amount, 1350000);
});

test('edit-room save reports invalid input and unknown rooms without writing', async () => {
  await ensureSeeded();
  await saveRoomEdit('K01', roomForm(OCCUPY_FIELDS));

  const invalid = await saveRoomEdit('K01', roomForm({ ...OCCUPY_FIELDS, rent: '' }));
  assert.equal(invalid.ok, false);
  assert.equal(invalid.invalid, true);
  assert.match(invalid.message, /Tarif sewa tidak valid/);
  assert.equal((await getRoom('K01')).rent, 1250000);

  const missing = await saveRoomEdit('K99', roomForm(OCCUPY_FIELDS));
  assert.equal(missing.ok, false);
  assert.equal(missing.missing, true);
  assert.match(missing.message, /tidak ditemukan/);
});
