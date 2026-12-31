/**
 * Save-room-form -> bill sync.
 * Keeps the current period's bill in step with the room record without any DOM.
 */
import { getBill, putBill, deleteBill } from './db.js';
import { isRoomVacant } from './room-model.js';
import { billId, dueDateForPeriod, periodKey } from './utils.js';

/**
 * @param {string} code room code
 * @param {object} room normalized room record (already saved)
 */
export async function syncBillAfterRoomSave(code, room) {
  const now = new Date();
  const period = periodKey(now.getFullYear(), now.getMonth());
  const id = billId(code, period);
  const bill = await getBill(id);
  if (isRoomVacant(room)) {
    // A vacated room only loses the current period's unpaid bill. Paid bills and
    // past periods are payment history and must survive the room being emptied.
    if (bill && bill.status === 'unpaid') await deleteBill(id);
    return;
  }
  const dueIso = dueDateForPeriod(now.getFullYear(), now.getMonth(), room.dueDay).toISOString();
  if (!bill) {
    await putBill({
      id,
      roomCode: code,
      period,
      tenantName: room.tenantName,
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
    bill.tenantName = room.tenantName;
    bill.amount = room.rent;
    bill.dueDate = dueIso;
    await putBill(bill);
  }
}
