// Pure "Tunggakan" ledger: every unpaid bill older than the current period, grouped by
// room. Built only from stored rooms + bills: never creates a bill, never writes, never
// moves a due date. Vacant rooms are included because their past unpaid bills are stored
// debt ("Aturan tagihan" §3); orphan bills (no matching room) are skipped.
import { diffDays, formatRupiah, monthLabel, parsePeriod, periodKey } from './utils.js';
import { isRoomVacant, roomDisplayName } from './room-model.js';

const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

function invalidPeriod() {
  return { ok: false, error: 'Periode tidak valid', total: 0, count: 0, rooms: [] };
}

function billAmount(bill) {
  return Number.isFinite(bill.amount) ? bill.amount : 0;
}

function daysLateFor(bill, today) {
  const due = new Date(bill.dueDate);
  if (Number.isNaN(due.getTime())) return 0;
  return Math.max(0, diffDays(today, due));
}

function arrearsItem(bill, today) {
  const { year, monthIndex } = parsePeriod(bill.period);
  return {
    id: bill.id,
    period: bill.period,
    periodLabel: monthLabel(year, monthIndex),
    amount: billAmount(bill),
    dueDate: bill.dueDate,
    daysLate: daysLateFor(bill, today),
  };
}

/**
 * @param {object} [input]
 * @param {Array} [input.rooms] getAllRooms()
 * @param {Array} [input.bills] getAllBills()
 * @param {string} [input.currentPeriod] YYYY-MM; defaults to the month of `today`
 * @param {Date} [input.today]
 * @returns {{ok: boolean, error: string|null, total: number, count: number, rooms: Array}}
 *   Rooms sorted by total desc then code asc; each room's items newest period first.
 */
export function buildArrears({ rooms = [], bills = [], currentPeriod, today = new Date() } = {}) {
  const period =
    currentPeriod === undefined ? periodKey(today.getFullYear(), today.getMonth()) : currentPeriod;
  if (typeof period !== 'string' || !PERIOD_RE.test(period)) return invalidPeriod();

  const roomByCode = new Map();
  for (const room of rooms) {
    if (room && typeof room.code === 'string' && !roomByCode.has(room.code)) {
      roomByCode.set(room.code, room);
    }
  }

  const billsByRoom = new Map();
  for (const bill of bills) {
    if (!bill || bill.status !== 'unpaid') continue;
    if (typeof bill.period !== 'string' || !PERIOD_RE.test(bill.period)) continue;
    if (bill.period >= period) continue;
    if (!roomByCode.has(bill.roomCode)) continue;
    if (!billsByRoom.has(bill.roomCode)) billsByRoom.set(bill.roomCode, []);
    billsByRoom.get(bill.roomCode).push(bill);
  }

  const rows = [];
  let total = 0;
  let count = 0;
  for (const [code, roomBills] of billsByRoom) {
    const room = roomByCode.get(code);
    const newestFirst = roomBills
      .slice()
      .sort((a, b) => (a.period < b.period ? 1 : a.period > b.period ? -1 : 0));
    const items = newestFirst.map((bill) => arrearsItem(bill, today));
    const roomTotal = items.reduce((sum, item) => sum + item.amount, 0);
    total += roomTotal;
    count += items.length;
    rows.push({
      code,
      tenantName:
        (newestFirst[0].tenantName || room.tenantName || '').trim() || roomDisplayName(room),
      vacant: isRoomVacant(room),
      total: roomTotal,
      count: items.length,
      oldestPeriod: items[items.length - 1].period,
      items,
    });
  }

  rows.sort((a, b) => b.total - a.total || a.code.localeCompare(b.code));
  return { ok: true, error: null, total, count, rooms: rows };
}

/**
 * One-line Indonesian summary for the dashboard, or null when there is nothing to show.
 * @param {{ok?: boolean, total?: number, rooms?: Array}} arrears
 */
export function arrearsLine(arrears) {
  if (!arrears?.ok || !arrears.rooms?.length) return null;
  const vacantCount = arrears.rooms.filter((room) => room.vacant === true).length;
  const line = `Tunggakan: ${formatRupiah(arrears.total)} dari ${arrears.rooms.length} kamar`;
  return vacantCount > 0 ? `${line} (${vacantCount} kamar kosong)` : line;
}
