import { getRoom, getBill, putBill } from './db.js';
import {
  billId,
  dueDateForPeriod,
  formatRupiah,
  parsePeriod,
  periodKey,
  shortDate,
  waPhoneLink,
  paymentLabel,
} from './utils.js';
import { isRoomVacant, roomDisplayName } from './room-model.js';
import { applyAdvancePayment } from './advance.js';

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
  }
  return { bill, room, period };
}

export async function openMarkPaidSheet(code) {
  const ctx = await getOrCreateCurrentBill(code);
  if (!ctx || ctx.bill.status === 'paid') return null;
  const { bill, room } = ctx;
  return {
    code,
    tenantName: bill.tenantName || roomDisplayName(room),
    amount: bill.amount,
    method: 'Transfer BCA',
    paymentRef: '',
    preview: null,
    proofThumb: null,
    proofImage: null,
  };
}

export async function completeMarkPaid(code, payload, state) {
  const ctx = await getOrCreateCurrentBill(code);
  if (!ctx) return;
  const { bill } = ctx;
  const now = new Date();
  bill.status = 'paid';
  bill.paidAt = now.toISOString();
  bill.paymentMethod = payload.method || 'Transfer';
  bill.paymentRef = payload.paymentRef?.trim() || null;
  bill.paymentNote = paymentLabel({
    paymentMethod: bill.paymentMethod,
    paymentRef: bill.paymentRef,
  });
  bill.proofThumb = payload.proofThumb || bill.proofThumb || null;
  bill.proofImage = payload.proofImage || bill.proofImage || null;
  await putBill(bill);
  state.markPaid = null;
  return bill.proofThumb ? `${code} lunas — bukti tersimpan` : `${code} ditandai lunas`;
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
    method: bill.paymentMethod || 'Transfer BCA',
    paymentRef: bill.paymentRef || '',
    preview: bill.proofImage || bill.proofThumb || null,
    proofThumb: bill.proofThumb || null,
    proofImage: bill.proofImage || null,
  };
}

export async function saveAttachedProof(payload, state) {
  const bill = await getBill(payload.billId);
  if (!bill) return;
  bill.paymentMethod = payload.method || bill.paymentMethod;
  bill.paymentRef = payload.paymentRef?.trim() || bill.paymentRef;
  bill.paymentNote = paymentLabel({
    paymentMethod: bill.paymentMethod,
    paymentRef: bill.paymentRef,
  });
  if (payload.proofThumb) bill.proofThumb = payload.proofThumb;
  if (payload.proofImage) bill.proofImage = payload.proofImage;
  await putBill(bill);
  state.attachProof = null;
  return 'Bukti transfer disimpan';
}

export async function undoMarkPaid(code, state) {
  const ctx = await getOrCreateCurrentBill(code);
  if (!ctx || ctx.bill.status !== 'paid') return;
  const { bill } = ctx;
  bill.status = 'unpaid';
  bill.paidAt = null;
  bill.proofThumb = null;
  bill.proofImage = null;
  bill.paymentMethod = null;
  bill.paymentRef = null;
  bill.paymentNote = null;
  await putBill(bill);
  return `${code} dikembalikan ke belum bayar`;
}

/**
 * Handler for the `advance-payment` action (bayar lanjut): pays N consecutive months for
 * one non-vacant room and returns `{ok, created, updated, skipped, total, periods, error}`.
 */
export async function advancePayment(payload) {
  return applyAdvancePayment(payload);
}

/** Action-name -> handler map for string dispatch, e.g. `ACTION_HANDLERS['advance-payment']`. */
export const ACTION_HANDLERS = {
  'advance-payment': advancePayment,
};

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
