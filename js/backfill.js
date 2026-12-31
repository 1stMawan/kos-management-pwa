/**
 * Missing-bill backfill ("buat tagihan terlewat") — the owner records skipped months for
 * one occupied room.
 *
 * `planBackfill` is a pure planner (no DOM, no IndexedDB): given a room and an inclusive
 * `YYYY-MM` range it validates the input and returns every month in the range with the
 * unpaid bill that month would get. `applyBackfill` reads the room and its stored bills
 * and writes the missing bills in ONE IndexedDB transaction: existing bills (paid or
 * unpaid) are never touched, so a rerun is a no-op and a failure leaves no partial writes.
 */
import { runTransaction } from './db.js';
import { isRoomVacant } from './room-model.js';
import { billId, dueDateForPeriod, parsePeriod, periodKey } from './utils.js';

export const MAX_BACKFILL_MONTHS = 24;
const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function planFailure(error) {
  return { ok: false, error, roomCode: null, months: [], bills: [], total: 0 };
}

/** Every period from `startPeriod` to `endPeriod` inclusive, rolling over the year. */
function periodRange(startPeriod, endPeriod) {
  const start = parsePeriod(startPeriod);
  const end = parsePeriod(endPeriod);
  const months = [];
  for (let m = start.year * 12 + start.monthIndex; m <= end.year * 12 + end.monthIndex; m += 1) {
    months.push(periodKey(Math.floor(m / 12), m % 12));
  }
  return months;
}

/**
 * Pure backfill planner: validates the request and lists the unpaid bill each month in
 * the range would get. It knows nothing about stored bills — `applyBackfill` skips the
 * months that already have one; a preview caller can filter `bills` by existing ids.
 *
 * @param {object} input
 * @param {object} input.room         room record (`code`, `tenantName`, `vacant`, `rent`, `dueDay`)
 * @param {string} input.startPeriod  first period, `YYYY-MM`
 * @param {string} input.endPeriod    last period, `YYYY-MM` (inclusive, not after this month)
 * @param {Date|string} [input.today] reference clock for the "not in the future" rule
 * @returns {{ok: boolean, error: string|null, roomCode: string|null, months: string[],
 *   bills: object[], total: number}} `total` is the preview sum of the candidate bills.
 */
export function planBackfill({ room, startPeriod, endPeriod, today = new Date() } = {}) {
  if (typeof startPeriod !== 'string' || !PERIOD_RE.test(startPeriod)) {
    return planFailure('Periode awal harus berformat YYYY-MM');
  }
  if (typeof endPeriod !== 'string' || !PERIOD_RE.test(endPeriod)) {
    return planFailure('Periode akhir harus berformat YYYY-MM');
  }
  if (startPeriod > endPeriod) {
    return planFailure('Periode awal tidak boleh setelah periode akhir');
  }

  const now = today instanceof Date ? today : new Date(today);
  if (Number.isNaN(now.getTime())) return planFailure('Tanggal acuan tidak valid');

  const months = periodRange(startPeriod, endPeriod);
  if (months.length > MAX_BACKFILL_MONTHS) {
    return planFailure(`Rentang maksimal ${MAX_BACKFILL_MONTHS} bulan`);
  }
  const currentPeriod = periodKey(now.getFullYear(), now.getMonth());
  if (endPeriod > currentPeriod) {
    return planFailure('Periode belum berjalan — tidak bisa membuat tagihan untuk bulan depan');
  }

  if (!isPlainObject(room) || typeof room.code !== 'string' || !room.code.trim()) {
    return planFailure('Data kamar tidak valid');
  }
  if (isRoomVacant(room)) {
    return planFailure('Kamar kosong — tagihan tidak bisa dibuat');
  }
  if (!Number.isFinite(room.rent) || room.rent < 0) {
    return planFailure('Tarif kamar tidak valid');
  }
  if (!Number.isInteger(room.dueDay) || room.dueDay < 1 || room.dueDay > 31) {
    return planFailure('Tanggal jatuh tempo tidak valid');
  }

  const bills = months.map((period) => {
    const { year, monthIndex } = parsePeriod(period);
    return {
      id: billId(room.code, period),
      roomCode: room.code,
      period,
      tenantName: room.tenantName,
      amount: room.rent,
      dueDate: dueDateForPeriod(year, monthIndex, room.dueDay).toISOString(),
      status: 'unpaid',
      paidAt: null,
      proofThumb: null,
      proofImage: null,
      paymentMethod: null,
      paymentRef: null,
      paymentNote: null,
    };
  });

  return {
    ok: true,
    error: null,
    roomCode: room.code,
    months,
    bills,
    total: bills.reduce((sum, bill) => sum + bill.amount, 0),
  };
}

function applyFailure(error) {
  return { ok: false, created: 0, skipped: 0, total: 0, months: [], error };
}

/**
 * Handler for the `backfill-bills` action: create the missing unpaid bills of one
 * non-vacant room for an inclusive `YYYY-MM` range in a single IndexedDB transaction.
 *
 * @param {object} payload `{ roomCode, startPeriod, endPeriod }`
 * @returns {Promise<{ok: boolean, created: number, skipped: number, total: number,
 *   months: string[], error: string|null}>} `created` and `skipped` count months,
 *   `total` is the sum of the amounts of the created bills, `months` every month of the
 *   range. On `ok: false` nothing was written (`created: 0`, `skipped: 0`, `total: 0`).
 */
export async function applyBackfill(payload = {}) {
  if (!isPlainObject(payload)) return applyFailure('Data tagihan terlewat tidak valid');
  const roomCode = typeof payload.roomCode === 'string' ? payload.roomCode.trim() : '';
  if (!roomCode) return applyFailure('Kamar tidak ditemukan');

  try {
    return await runTransaction(['rooms', 'bills'], 'readwrite', async ({ store, request }) => {
      const [room, existingBills] = await Promise.all([
        request(store('rooms').get(roomCode)),
        request(store('bills').index('by_room').getAll(roomCode)),
      ]);
      if (!room) return applyFailure('Kamar tidak ditemukan');
      if (isRoomVacant(room)) return applyFailure('Kamar kosong — tagihan tidak bisa dibuat');

      const plan = planBackfill({
        room,
        startPeriod: payload.startPeriod,
        endPeriod: payload.endPeriod,
        today: new Date(),
      });
      if (!plan.ok) return applyFailure(plan.error);

      const existingIds = new Set(existingBills.map((bill) => bill.id));
      const toCreate = plan.bills.filter((bill) => !existingIds.has(bill.id));

      if (toCreate.length > 0) {
        // Queue every put before awaiting so the whole batch belongs to this transaction.
        await Promise.all(toCreate.map((bill) => request(store('bills').put(bill))));
      }

      return {
        ok: true,
        created: toCreate.length,
        skipped: plan.months.length - toCreate.length,
        total: toCreate.reduce((sum, bill) => sum + bill.amount, 0),
        months: plan.months,
        error: null,
      };
    });
  } catch (err) {
    return applyFailure(err?.message || 'Gagal membuat tagihan terlewat');
  }
}
