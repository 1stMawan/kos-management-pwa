import {
  getRoom,
  getBill,
  putBill,
  deleteBill,
  getAllExpenses,
  putExpense,
  deleteExpense as deleteExpenseRow,
} from './db.js';
import { createExpense } from './expenses.js';
import {
  billId,
  dueDateForPeriod,
  formatRupiah,
  monthLabel,
  parsePeriod,
  periodKey,
  shortDate,
  waPhoneLink,
  paymentLabel,
  parsePaidAtInput,
} from './utils.js';
import { isRoomVacant, roomDisplayName } from './room-model.js';
import { applyAdvancePayment } from './advance.js';
import { applyBackfill } from './backfill.js';

/** Validation failure thrown for guardWrite(); its `userMessage` is the toast text. */
function userMessageError(error) {
  return Object.assign(new Error(error), { userMessage: error });
}

export const PAYMENT_METHODS = [
  'Transfer BCA',
  'Transfer BRI',
  'Transfer Mandiri',
  'QRIS',
  'Tunai',
  'Lainnya',
];

async function getOrCreateCurrentBill(code) {
  const now = new Date();
  const period = periodKey(now.getFullYear(), now.getMonth());
  const id = billId(code, period);
  let bill = await getBill(id);
  const room = await getRoom(code);
  if (!room || isRoomVacant(room)) return null;
  if (!bill) {
    const due = dueDateForPeriod(now.getFullYear(), now.getMonth(), room.dueDay);
    bill = {
      id,
      roomCode: code,
      period,
      tenantName: room.tenantName,
      amount: room.rent,
      dueDate: due.toISOString(),
      status: 'unpaid',
      paidAt: null,
      proofThumb: null,
      proofImage: null,
      paymentMethod: null,
      paymentRef: null,
      paymentNote: null,
    };
    await putBill(bill);
  }
  return { bill, room, period };
}

/** Mark-paid sheet state for one bill; the bill id is what the form submits back. */
function markPaidSheet(bill, room) {
  return {
    billId: bill.id,
    code: bill.roomCode,
    period: bill.period,
    tenantName: bill.tenantName || (room ? roomDisplayName(room) : bill.roomCode),
    amount: bill.amount,
    method: 'Transfer BCA',
    paymentRef: '',
    preview: null,
    proofThumb: null,
    proofImage: null,
  };
}

/** Open the mark-paid sheet for the room's current-period bill (creates it if missing). */
export async function openMarkPaidSheet(code) {
  const ctx = await getOrCreateCurrentBill(code);
  if (!ctx || ctx.bill.status === 'paid') return null;
  return markPaidSheet(ctx.bill, ctx.room);
}

/**
 * Open the mark-paid sheet for any stored bill id (late payment for a past bill).
 * Returns null when the bill is missing or already paid.
 */
export async function openMarkPaidBill(billIdStr) {
  const bill = await getBill(billIdStr);
  if (!bill || bill.status === 'paid') return null;
  const room = await getRoom(bill.roomCode);
  return markPaidSheet(bill, room);
}

/**
 * Mark one stored bill paid (current or past period).
 * @returns {Promise<{ok: boolean, bill: object|null, message: string|null, error: string|null}>}
 *   `ok: false` when the bill is missing or already paid — nothing is written then.
 */
export async function completeMarkPaidBill(billIdStr, payload = {}, state) {
  const bill = await getBill(billIdStr);
  if (!bill) return { ok: false, bill: null, message: null, error: 'Tagihan tidak ditemukan' };
  if (bill.status === 'paid') {
    return { ok: false, bill, message: null, error: 'Tagihan sudah lunas' };
  }
  // An optional payment date is honoured; an invalid one refuses the whole write.
  const paidAt = parsePaidAtInput(payload?.paidAt);
  if (!paidAt.ok) return { ok: false, bill, message: null, error: paidAt.error };
  bill.status = 'paid';
  bill.paidAt = paidAt.value ?? new Date().toISOString();
  bill.paymentMethod = payload.method || 'Transfer';
  bill.paymentRef = payload.paymentRef?.trim() || null;
  bill.paymentNote = paymentLabel({
    paymentMethod: bill.paymentMethod,
    paymentRef: bill.paymentRef,
  });
  // A payment without a new proof keeps the proof already on the bill.
  bill.proofThumb = payload.proofThumb || bill.proofThumb || null;
  bill.proofImage = payload.proofImage || bill.proofImage || null;
  await putBill(bill);
  if (state) state.markPaid = null;
  const message = bill.proofThumb
    ? `${bill.roomCode} lunas — bukti tersimpan`
    : `${bill.roomCode} ditandai lunas`;
  return { ok: true, bill, message, error: null };
}

/**
 * Mark the room's current-period bill paid; returns the toast message or undefined.
 * A `payload.paidAt` is validated before the bill is created so an invalid date never
 * leaves a new bill row behind; the thrown error's `userMessage` becomes the toast.
 */
export async function completeMarkPaid(code, payload, state) {
  const paidAt = parsePaidAtInput(payload?.paidAt);
  if (!paidAt.ok) throw userMessageError(paidAt.error);
  const ctx = await getOrCreateCurrentBill(code);
  if (!ctx) return undefined;
  const result = await completeMarkPaidBill(ctx.bill.id, payload, state);
  return result.ok ? result.message : undefined;
}

export async function openAttachProofSheet(billIdStr) {
  const bill = await getBill(billIdStr);
  if (!bill || bill.status !== 'paid') return null;
  const room = await getRoom(bill.roomCode);
  if (!room) return null;
  return {
    billId: bill.id,
    code: bill.roomCode,
    tenantName: bill.tenantName || roomDisplayName(room),
    amount: bill.amount,
    paidAt: bill.paidAt || '',
    method: bill.paymentMethod || 'Transfer BCA',
    paymentRef: bill.paymentRef || '',
    preview: bill.proofImage || bill.proofThumb || null,
    proofThumb: bill.proofThumb || null,
    proofImage: bill.proofImage || null,
  };
}

export async function saveAttachedProof(payload, state) {
  const paidAt = parsePaidAtInput(payload?.paidAt);
  if (!paidAt.ok) throw userMessageError(paidAt.error);
  const bill = await getBill(payload.billId);
  if (!bill) return;
  bill.paymentMethod = payload.method || bill.paymentMethod;
  bill.paymentRef = payload.paymentRef?.trim() || bill.paymentRef;
  bill.paymentNote = paymentLabel({
    paymentMethod: bill.paymentMethod,
    paymentRef: bill.paymentRef,
  });
  // Absent/empty paidAt leaves the recorded payment date untouched.
  if (paidAt.value) bill.paidAt = paidAt.value;
  if (payload.proofThumb) bill.proofThumb = payload.proofThumb;
  if (payload.proofImage) bill.proofImage = payload.proofImage;
  await putBill(bill);
  state.attachProof = null;
  return 'Bukti transfer disimpan';
}

/**
 * Undo a paid bill of any period: back to unpaid with the six payment fields cleared.
 * @returns {Promise<{ok: boolean, bill: object|null, message: string|null, error: string|null}>}
 *   `ok: false` when the bill is missing or not paid — nothing is written then.
 */
export async function undoMarkPaidBill(billIdStr) {
  const bill = await getBill(billIdStr);
  if (!bill) return { ok: false, bill: null, message: null, error: 'Tagihan tidak ditemukan' };
  if (bill.status !== 'paid') {
    return { ok: false, bill, message: null, error: 'Tagihan belum lunas' };
  }
  bill.status = 'unpaid';
  bill.paidAt = null;
  bill.proofThumb = null;
  bill.proofImage = null;
  bill.paymentMethod = null;
  bill.paymentRef = null;
  bill.paymentNote = null;
  await putBill(bill);
  return {
    ok: true,
    bill,
    message: `${bill.roomCode} dikembalikan ke belum bayar`,
    error: null,
  };
}

/** Undo the room's current-period bill; returns the toast message or undefined. */
export async function undoMarkPaid(code, state) {
  const now = new Date();
  const period = periodKey(now.getFullYear(), now.getMonth());
  const result = await undoMarkPaidBill(billId(code, period));
  return result.ok ? result.message : undefined;
}

/**
 * Delete a mistakenly created stored bill. Only a past-period unpaid bill can go:
 * a paid bill (undo it first) and the current-period bill (the monthly pass would
 * recreate it) are refused without writing anything.
 * @returns {Promise<{ok: boolean, bill: object|null, message: string|null, error: string|null}>}
 *   `ok: false` with `error` when the bill is missing, paid or of the current period.
 */
export async function deleteUnpaidBill(billIdStr) {
  if (!billIdStr) return { ok: false, bill: null, message: null, error: 'Tagihan tidak ditemukan' };
  const bill = await getBill(billIdStr);
  if (!bill) return { ok: false, bill: null, message: null, error: 'Tagihan tidak ditemukan' };
  if (bill.status === 'paid') {
    return {
      ok: false,
      bill,
      message: null,
      error: 'Tagihan sudah lunas — batalkan status lunas dulu',
    };
  }
  const now = new Date();
  const currentPeriod = periodKey(now.getFullYear(), now.getMonth());
  if (bill.period === currentPeriod) {
    return { ok: false, bill, message: null, error: 'Tagihan bulan ini tidak bisa dihapus' };
  }
  await deleteBill(bill.id);
  const { year, monthIndex } = parsePeriod(bill.period);
  return {
    ok: true,
    bill,
    message: `Tagihan ${monthLabel(year, monthIndex)} dihapus`,
    error: null,
  };
}

/**
 * Handler for the `delete-unpaid-bill` action: payload `{ billId }` (a bare bill id
 * string is also accepted), same envelope as `deleteUnpaidBill`.
 */
export async function deleteUnpaidBillAction(payload = {}) {
  const billIdStr = typeof payload === 'string' ? payload : payload?.billId;
  return deleteUnpaidBill(billIdStr);
}

/**
 * Handler for the `advance-payment` action (bayar lanjut): pays N consecutive months for
 * one non-vacant room and returns `{ok, created, updated, skipped, total, periods, error}`.
 */
export async function advancePayment(payload) {
  return applyAdvancePayment(payload);
}

/**
 * Handler for the `backfill-bills` action ("buat tagihan terlewat"):
 * payload `{ roomCode, startPeriod, endPeriod }` -> `{ ok, created, skipped, total, months, error }`.
 */
export async function backfillBills(payload) {
  return applyBackfill(payload);
}

/** Action-name -> handler map for string dispatch, e.g. `ACTION_HANDLERS['backfill-bills']`. */
export const ACTION_HANDLERS = {
  'advance-payment': advancePayment,
  'backfill-bills': backfillBills,
  'delete-unpaid-bill': deleteUnpaidBillAction,
};

/**
 * Record one expense (pengeluaran). Invalid input never writes.
 * @returns {Promise<{ok: boolean, expense: object|null, message: string|null, error: string|null}>}
 */
export async function addExpense(payload) {
  const created = createExpense(payload);
  if (!created.ok) {
    return { ok: false, expense: null, message: null, error: created.error };
  }
  await putExpense(created.expense);
  return { ok: true, expense: created.expense, message: 'Pengeluaran dicatat', error: null };
}

/**
 * Delete one stored expense by id.
 * @returns {Promise<{ok: boolean, expense: object|null, message: string|null, error: string|null}>}
 *   `ok: false` when the expense is missing — nothing is deleted then.
 */
export async function deleteExpense(id) {
  const all = await getAllExpenses();
  const existing = all.find((expense) => expense.id === id);
  if (!existing) {
    return { ok: false, expense: null, message: null, error: 'Pengeluaran tidak ditemukan' };
  }
  await deleteExpenseRow(id);
  return { ok: true, expense: existing, message: 'Pengeluaran dihapus', error: null };
}

export async function buildWaReminder(code) {
  const room = await getRoom(code);
  if (!room || isRoomVacant(room) || !room.phone?.trim()) return null;
  const now = new Date();
  const period = periodKey(now.getFullYear(), now.getMonth());
  const bill = await getBill(billId(code, period));
  const amount = formatRupiah(bill?.amount ?? room.rent);
  const { year, monthIndex } = parsePeriod(period);
  const dueStr = shortDate(year, monthIndex, room.dueDay);
  const message = `Halo ${room.tenantName}, pengingat sewa kamar ${code} sebesar ${amount} jatuh tempo tanggal ${dueStr}. Mohon konfirmasi jika sudah transfer ya. Terima kasih!`;
  return { message, phone: waPhoneLink(room.phone) };
}
