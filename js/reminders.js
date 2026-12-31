// Pure "Pengingat hari ini" rows for the dashboard: rooms whose current-period bill
// is unpaid and overdue, due today, or due within REMINDER_WINDOW_DAYS. Built only
// from stored rooms + bills: it never creates a bill, never moves a due date and
// never lists a vacant room.
import { diffDays, paymentStatus } from './utils.js';
import { isRoomVacant, roomDisplayName } from './room-model.js';

/** Bills due in 1..N days ahead are included in the reminder list. */
export const REMINDER_WINDOW_DAYS = 3;

/**
 * @param {object} [input]
 * @param {Array} [input.rooms] getAllRooms()
 * @param {Array} [input.bills] getBillsForPeriod(currentPeriod)
 * @param {Date} [input.today]
 * @returns {Array<{code: string, tenantName: string, amount: number, dueDate: string, daysUntil: number, status: object}>}
 *   Most urgent first (most overdue -> due today -> soonest), ties by room code.
 */
export function buildTodayReminders({ rooms = [], bills = [], today = new Date() } = {}) {
  const billByRoom = new Map();
  for (const bill of bills) {
    if (bill && typeof bill.roomCode === 'string' && !billByRoom.has(bill.roomCode)) {
      billByRoom.set(bill.roomCode, bill);
    }
  }
  const rows = [];
  for (const room of rooms) {
    if (!room || typeof room.code !== 'string' || isRoomVacant(room)) continue;
    const bill = billByRoom.get(room.code);
    if (!bill || bill.status !== 'unpaid') continue;
    const due = new Date(bill.dueDate);
    if (Number.isNaN(due.getTime())) continue;
    const daysUntil = diffDays(due, today);
    if (daysUntil > REMINDER_WINDOW_DAYS) continue;
    rows.push({
      code: room.code,
      tenantName: (bill.tenantName || room.tenantName || '').trim() || roomDisplayName(room),
      amount: Number.isFinite(bill.amount) ? bill.amount : room.rent,
      dueDate: bill.dueDate,
      daysUntil,
      status: paymentStatus(bill, due, today),
    });
  }
  return rows.sort((a, b) => a.daysUntil - b.daysUntil || a.code.localeCompare(b.code));
}
