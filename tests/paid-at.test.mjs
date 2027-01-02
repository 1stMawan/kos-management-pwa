// Flow gate for the honoured / correctable payment date (paidAt): parsePaidAtInput,
// the writeErrorMessage userMessage passthrough, and the mark-paid / attach-proof actions.
import 'fake-indexeddb/auto';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import { clearAllData, deleteBill, getBill, putBill } from '../js/db.js';
import { ensureSeeded } from '../js/seed.js';
import {
  completeMarkPaid,
  completeMarkPaidBill,
  openAttachProofSheet,
  saveAttachedProof,
} from '../js/actions.js';
import { saveRoomEdit } from '../js/room-save.js';
import {
  GENERIC_WRITE_MESSAGE,
  QUOTA_MESSAGE,
  guardWrite,
  writeErrorMessage,
} from '../js/write-guard.js';
import { billId, dueDateForPeriod, pad2, parsePaidAtInput, periodKey } from '../js/utils.js';

const NOW = new Date();
const PERIOD = periodKey(NOW.getFullYear(), NOW.getMonth());

// Fixed reference clock for the pure parser tests (local time, 20 Oct 2026).
const FIXED_NOW = new Date(2026, 9, 20, 10, 0, 0);

const realConsoleError = console.error;

const OCCUPY_FIELDS = {
  tenantName: 'Bu Sri',
  phone: '081234567890',
  rent: 1250000,
  dueDay: 5,
  amenities: 'Kipas + KM Luar',
};

function roomForm(fields) {
  const fd = new FormData();
  for (const [key, value] of Object.entries(fields)) fd.set(key, String(value));
  return fd;
}

/** `YYYY-MM-DD` and expected ISO for day 5 (local noon) of `monthsBack` months ago. */
function ymdNoon(monthsBack, day = 5) {
  const d = new Date(NOW.getFullYear(), NOW.getMonth() - monthsBack, day, 12, 0, 0);
  return {
    ymd: `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`,
    iso: d.toISOString(),
  };
}

const PAST_DATE = ymdNoon(2);
const TOMORROW = (() => {
  const d = new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() + 1);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
})();

function pastUnpaidBill({ code = 'K01', monthsBack = 2 } = {}) {
  const d = new Date(NOW.getFullYear(), NOW.getMonth() - monthsBack, 1);
  const period = periodKey(d.getFullYear(), d.getMonth());
  return {
    id: billId(code, period),
    roomCode: code,
    period,
    tenantName: 'Bu Sri',
    amount: 1250000,
    dueDate: dueDateForPeriod(d.getFullYear(), d.getMonth(), 5).toISOString(),
    status: 'unpaid',
    paidAt: null,
    proofThumb: null,
    proofImage: null,
    paymentMethod: null,
    paymentRef: null,
    paymentNote: null,
  };
}

beforeEach(async () => {
  await clearAllData();
  // guardWrite() logs expected validation failures; keep them out of the TAP stream.
  console.error = () => {};
  await ensureSeeded();
  const occupied = await saveRoomEdit('K01', roomForm(OCCUPY_FIELDS));
  assert.equal(occupied.ok, true);
});

afterEach(() => {
  console.error = realConsoleError;
});

test('parsePaidAtInput maps YYYY-MM-DD to local noon and empty input to null', () => {
  const expected = new Date(2026, 9, 5, 12, 0, 0).toISOString();
  assert.deepEqual(parsePaidAtInput('2026-10-05', FIXED_NOW), { ok: true, value: expected });
  assert.deepEqual(parsePaidAtInput('  2026-10-05  ', FIXED_NOW), { ok: true, value: expected });

  for (const empty of [undefined, null, '', '   ']) {
    assert.deepEqual(parsePaidAtInput(empty, FIXED_NOW), { ok: true, value: null });
  }
});

test('parsePaidAtInput rejects unparseable and non-existent calendar dates', () => {
  const invalid = { ok: false, error: 'Tanggal pembayaran tidak valid' };
  assert.deepEqual(parsePaidAtInput('garbage', FIXED_NOW), invalid);
  assert.deepEqual(parsePaidAtInput('2026-02-30', FIXED_NOW), invalid);
  assert.deepEqual(parsePaidAtInput('2026-13-01', FIXED_NOW), invalid);
  assert.deepEqual(parsePaidAtInput('2025-02-29', FIXED_NOW), invalid);
  assert.deepEqual(parsePaidAtInput(new Date('nope'), FIXED_NOW), invalid);
  assert.deepEqual(parsePaidAtInput(42, FIXED_NOW), invalid);
});

test('parsePaidAtInput keeps a Date or other parseable string instant and allows today', () => {
  const at = new Date(2026, 9, 5, 8, 30, 0);
  assert.deepEqual(parsePaidAtInput(at, FIXED_NOW), { ok: true, value: at.toISOString() });
  const localString = new Date('2026-10-05T08:30:00').toISOString();
  assert.deepEqual(parsePaidAtInput('2026-10-05T08:30:00', FIXED_NOW), {
    ok: true,
    value: localString,
  });

  // Today: a date-only value or any instant up to the last millisecond of the local day.
  assert.deepEqual(parsePaidAtInput('2026-10-20', FIXED_NOW), {
    ok: true,
    value: new Date(2026, 9, 20, 12, 0, 0).toISOString(),
  });
  const lastMs = new Date(2026, 9, 20, 23, 59, 59, 999);
  assert.deepEqual(parsePaidAtInput(lastMs, FIXED_NOW), { ok: true, value: lastMs.toISOString() });
});

test('parsePaidAtInput rejects dates after the end of today', () => {
  const future = { ok: false, error: 'Tanggal pembayaran tidak boleh di masa depan' };
  assert.deepEqual(parsePaidAtInput('2026-10-21', FIXED_NOW), future);
  assert.deepEqual(parsePaidAtInput(new Date(2026, 9, 21, 0, 0, 0), FIXED_NOW), future);
  assert.deepEqual(
    parsePaidAtInput(new Date(2026, 9, 21, 0, 0, 0).toISOString(), FIXED_NOW),
    future,
  );
});

test('writeErrorMessage returns a non-empty userMessage verbatim before the quota check', () => {
  const validation = Object.assign(new Error('Tanggal pembayaran tidak valid'), {
    userMessage: 'Tanggal pembayaran tidak valid',
  });
  assert.equal(writeErrorMessage(validation), 'Tanggal pembayaran tidak valid');
  assert.equal(writeErrorMessage({ userMessage: 'Pesan khusus' }), 'Pesan khusus');
  const quotaWithMessage = Object.assign(new DOMException('quota', 'QuotaExceededError'), {
    userMessage: 'Pesan khusus',
  });
  assert.equal(writeErrorMessage(quotaWithMessage), 'Pesan khusus');

  // Empty / whitespace userMessage falls through to the existing mapping.
  const quota = new DOMException('The quota has been exceeded.', 'QuotaExceededError');
  assert.equal(writeErrorMessage(quota), QUOTA_MESSAGE);
  assert.equal(
    writeErrorMessage(Object.assign(new Error('boom'), { userMessage: '' })),
    GENERIC_WRITE_MESSAGE,
  );
  assert.equal(
    writeErrorMessage(Object.assign(new Error('boom'), { userMessage: '   ' })),
    GENERIC_WRITE_MESSAGE,
  );
});

test('completeMarkPaidBill stores the given past payment date', async () => {
  const old = pastUnpaidBill();
  await putBill(old);

  const result = await completeMarkPaidBill(old.id, {
    method: 'Transfer BRI',
    paymentRef: ' TRX-LATE ',
    paidAt: PAST_DATE.ymd,
  });

  assert.equal(result.ok, true);
  assert.equal(result.error, null);
  assert.equal(result.bill.paidAt, PAST_DATE.iso);
  assert.equal(result.message, 'K01 ditandai lunas');
  const stored = await getBill(old.id);
  assert.equal(stored.status, 'paid');
  assert.equal(stored.paidAt, PAST_DATE.iso);
  assert.equal(stored.paymentMethod, 'Transfer BRI');
  assert.equal(stored.paymentRef, 'TRX-LATE');
});

test('completeMarkPaidBill refuses an invalid paidAt with the exact error and no write', async () => {
  const old = pastUnpaidBill();
  await putBill(old);
  const before = await getBill(old.id);

  const bad = await completeMarkPaidBill(old.id, { method: 'Transfer BCA', paidAt: '2026-02-30' });
  assert.equal(bad.ok, false);
  assert.equal(bad.message, null);
  assert.equal(bad.error, 'Tanggal pembayaran tidak valid');
  assert.equal(bad.bill.id, old.id);
  assert.deepEqual(await getBill(old.id), before);

  const tomorrow = await completeMarkPaidBill(old.id, {
    method: 'Transfer BCA',
    paidAt: TOMORROW,
  });
  assert.equal(tomorrow.ok, false);
  assert.equal(tomorrow.message, null);
  assert.equal(tomorrow.error, 'Tanggal pembayaran tidak boleh di masa depan');
  assert.deepEqual(await getBill(old.id), before);
});

test('completeMarkPaidBill defaults paidAt to now when the payload has no date', async () => {
  const old = pastUnpaidBill();
  await putBill(old);

  const before = Date.now();
  const result = await completeMarkPaidBill(old.id, { method: 'Tunai', paidAt: '' });
  const after = Date.now();

  assert.equal(result.ok, true);
  const paidMs = Date.parse(result.bill.paidAt);
  assert.ok(paidMs >= before && paidMs <= after);
  assert.equal(new Date(result.bill.paidAt).getDate(), new Date(before).getDate());
  const stored = await getBill(old.id);
  assert.equal(stored.paidAt, result.bill.paidAt);
});

test('completeMarkPaid honours payload.paidAt for the current-period bill', async () => {
  const state = { markPaid: null };
  const message = await completeMarkPaid(
    'K01',
    { method: 'Transfer BCA', paymentRef: 'TRX-CUR', paidAt: PAST_DATE.ymd },
    state,
  );
  assert.equal(message, 'K01 ditandai lunas');
  const stored = await getBill(billId('K01', PERIOD));
  assert.equal(stored.status, 'paid');
  assert.equal(stored.paidAt, PAST_DATE.iso);
  assert.equal(stored.paymentNote, 'Transfer BCA • TRX-CUR');
});

test('completeMarkPaid throws a userMessage error for an invalid paidAt and creates no bill', async () => {
  // Drop the current-period bill so a wrongly created row would be visible.
  await deleteBill(billId('K01', PERIOD));
  assert.equal(await getBill(billId('K01', PERIOD)), undefined);

  await assert.rejects(
    () => completeMarkPaid('K01', { method: 'Transfer BCA', paidAt: 'garbage' }, { markPaid: null }),
    (err) => {
      assert.equal(err.userMessage, 'Tanggal pembayaran tidak valid');
      assert.equal(err.message, 'Tanggal pembayaran tidak valid');
      return true;
    },
  );
  assert.equal(await getBill(billId('K01', PERIOD)), undefined);

  await assert.rejects(
    () => completeMarkPaid('K01', { method: 'Transfer BCA', paidAt: TOMORROW }, { markPaid: null }),
    (err) => err.userMessage === 'Tanggal pembayaran tidak boleh di masa depan',
  );
  assert.equal(await getBill(billId('K01', PERIOD)), undefined);

  // guardWrite turns the thrown error into the toast text and leaves the sheet open.
  const state = { markPaid: { paymentRef: 'TRX-STILL-TYPED' } };
  const wrapped = await guardWrite(() =>
    completeMarkPaid('K01', { method: 'Transfer BCA', paidAt: 'garbage' }, state),
  );
  assert.equal(wrapped.ok, false);
  assert.equal(wrapped.message, 'Tanggal pembayaran tidak valid');
  assert.ok(state.markPaid);
  assert.equal(state.markPaid.paymentRef, 'TRX-STILL-TYPED');
  assert.equal(await getBill(billId('K01', PERIOD)), undefined);
});

test('saveAttachedProof corrects paidAt and still returns the pinned message', async () => {
  await completeMarkPaid('K01', { method: 'Tunai', paymentRef: 'X' }, { markPaid: null });
  const id = billId('K01', PERIOD);
  const original = await getBill(id);
  const state = { attachProof: await openAttachProofSheet(id) };
  assert.equal(state.attachProof.paidAt, original.paidAt);

  const message = await saveAttachedProof(
    {
      billId: id,
      method: 'QRIS',
      paymentRef: ' QR-55 ',
      paidAt: PAST_DATE.ymd,
      proofThumb: 'data:image/jpeg;base64,NEW',
    },
    state,
  );
  assert.equal(message, 'Bukti transfer disimpan');
  assert.equal(state.attachProof, null);
  let stored = await getBill(id);
  assert.equal(stored.paidAt, PAST_DATE.iso);
  assert.equal(stored.paymentMethod, 'QRIS');
  assert.equal(stored.paymentRef, 'QR-55');
  assert.equal(stored.proofThumb, 'data:image/jpeg;base64,NEW');

  // No date in the payload: the recorded paidAt is left untouched.
  const keep = await saveAttachedProof(
    { billId: id, method: 'Tunai', paymentRef: '' },
    { attachProof: null },
  );
  assert.equal(keep, 'Bukti transfer disimpan');
  stored = await getBill(id);
  assert.equal(stored.paidAt, PAST_DATE.iso);
  assert.equal(stored.paymentMethod, 'Tunai');
});

test('saveAttachedProof rejects an invalid date with no write and keeps the open sheet', async () => {
  await completeMarkPaid('K01', { method: 'Tunai', paymentRef: 'X' }, { markPaid: null });
  const id = billId('K01', PERIOD);
  const before = await getBill(id);
  const state = { attachProof: await openAttachProofSheet(id) };
  state.attachProof.method = 'QRIS';
  state.attachProof.paidAt = '2026-02-30';

  await assert.rejects(
    () => saveAttachedProof({ billId: id, method: 'QRIS', paidAt: '2026-02-30' }, state),
    (err) => err.userMessage === 'Tanggal pembayaran tidak valid',
  );
  assert.ok(state.attachProof);
  assert.equal(state.attachProof.method, 'QRIS');
  assert.deepEqual(await getBill(id), before);

  const wrapped = await guardWrite(() =>
    saveAttachedProof({ billId: id, method: 'QRIS', paidAt: TOMORROW }, state),
  );
  assert.equal(wrapped.ok, false);
  assert.equal(wrapped.message, 'Tanggal pembayaran tidak boleh di masa depan');
  assert.ok(state.attachProof);
  assert.deepEqual(await getBill(id), before);
});

test('openAttachProofSheet exposes paidAt or an empty string', async () => {
  const id = billId('K01', PERIOD);
  await completeMarkPaid('K01', { method: 'Transfer BCA', paidAt: PAST_DATE.ymd }, { markPaid: null });

  const sheet = await openAttachProofSheet(id);
  assert.equal(sheet.paidAt, PAST_DATE.iso);
  assert.equal(sheet.billId, id);
  assert.equal(sheet.amount, 1250000);

  // A legacy paid bill without a stored date shows an empty field.
  await putBill({ ...(await getBill(id)), paidAt: null });
  assert.equal((await openAttachProofSheet(id)).paidAt, '');
});
