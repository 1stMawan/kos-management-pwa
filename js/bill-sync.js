/**
 * Save-room-form -> bill sync.
 * Keeps the current period's bill in step with the room record without any DOM.
 */
import { getBill, putBill, deleteBillsForRoom } from './db.js';
import { isRoomVacant } from './room-model.js';
import { billId, dueDateForPeriod, periodKey } from './utils.js';

/**
 * @param {string} code room code
 * @param {object} room normalized room record (already saved)
 */
export async function syncBillAfterRoomSave(code, room) {
  if (isRoomVacant(room)) {
    await deleteBillsForRoom(code);
    return;
  }
  const now = new Date();
  const period = periodKey(now.getFullYear(), now.getMonth());
  const id = billId(code, period);
  const bill = await getBill(id);
  const dueIso = dueDateForPeriod(now.getFullYear(), now.getMonth(), room.dueDay).toISOString();
  if (!bill) {
    await putBill({
      id,
      roomCode: code,
      period,
      amount: room.rent,
      dueDate: dueIso,
      status: 'unpaid',
      paidAt: null,
      proofThumb: null,
      proofImage: null,
      paymentMethod: null,
      paymentRef: null,
      paymentNote: null,
    });
    return;
  }
  if (bill.status === 'unpaid') {
    bill.amount = room.rent;
    bill.dueDate = dueIso;
    await putBill(bill);
  }
}
