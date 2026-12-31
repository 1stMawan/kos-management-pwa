import {
  getMeta,
  setMeta,
  putRoom,
  putBill,
  getAllRooms,
  getBill,
} from './db.js';
import { billId, dueDateForPeriod, periodKey } from './utils.js';
import { createDefaultRooms, isRoomVacant } from './room-model.js';

/** First launch: 10 empty rooms, no demo tenants or fake bills. */
export async function ensureSeeded() {
  const seeded = await getMeta('seeded');
  const setup = await getMeta('setupComplete');
  const rooms = await getAllRooms();
  // Imported data is complete: never overwrite it with the default rooms, even when
  // the backup holds fewer than 10 rooms.
  if (seeded?.value === true) return;
  if (setup?.value === true && rooms.length > 0) return;

  if (rooms.length < 10) {
    for (const room of createDefaultRooms(10)) {
      await putRoom(room);
    }
  }

  if (setup?.value !== true) {
    await setMeta('setupComplete', false);
  }
  await setMeta('demoData', false);
}

export async function completeSetupWizard() {
  await setMeta('setupComplete', true);
  await setMeta('demoData', false);
  await ensureBillsForCurrentPeriod();
}

export async function ensureBillsForCurrentPeriod() {
  const setup = await getMeta('setupComplete');
  if (setup?.value !== true) return;

  const rooms = await getAllRooms();
  const now = new Date();
  const year = now.getFullYear();
  const monthIndex = now.getMonth();
  const period = periodKey(year, monthIndex);

  for (const room of rooms) {
    if (isRoomVacant(room)) continue;

    const id = billId(room.code, period);
    const existing = await getBill(id);
    if (existing) continue;

    const due = dueDateForPeriod(year, monthIndex, room.dueDay);
    await putBill({
      id,
      roomCode: room.code,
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
    });
  }
  await setMeta('billingPeriod', period);
}
