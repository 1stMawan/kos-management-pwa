/**
 * Advance payment ("bayar lanjut") — one tenant pays N consecutive months upfront.
 *
 * `planAdvancePayment` is a pure planner (no DOM, no IndexedDB): given the room, the number
 * of months, the first period and the room's existing bills, it decides for each covered
 * period whether a bill is created, an unpaid bill is marked paid, or an already paid bill
 * is skipped. `applyAdvancePayment` reads the room + its bills and writes every planned
 * change in ONE IndexedDB transaction, so a failure leaves no partial writes behind.
 */
import { runTransaction } from './db.js';
import { isRoomVacant } from './room-model.js';
import { billId, dueDateForPeriod, parsePeriod, paymentLabel, periodKey } from './utils.js';

export const MAX_ADVANCE_MONTHS = 12;
const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function trimmedOrNull(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** `months` must be an integer 1..12 and `startPeriod` a valid `YYYY-MM`. */
function validatePeriodArgs({ months, startPeriod }) {
  if (!Number.isInteger(months) || months < 1 || months > MAX_ADVANCE_MONTHS) {
    return 'Jumlah bulan harus bilangan bulat 1–12';
  }
  if (typeof startPeriod !== 'string' || !PERIOD_RE.test(startPeriod)) {
    return 'Periode mulai harus berformat YYYY-MM';
  }
  return null;
}

/** `startPeriod` plus `months - 1` following periods, rolling over the year. */
function periodRange(startPeriod, months) {
  const { year, monthIndex } = parsePeriod(startPeriod);
  const periods = [];
  for (let i = 0; i < months; i += 1) {
    const monthsFromZero = year * 12 + monthIndex + i;
    periods.push(periodKey(Math.floor(monthsFromZero / 12), monthsFromZero % 12));
  }
  return periods;
}

/** Resolve an optional ISO timestamp; returns null when the value is present but invalid. */
function normalizePaidAt(value, fallbackIso) {
  if (value === undefined || value === null || value === '') return fallbackIso;
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) return null;
  return new Date(value).toISOString();
}

/** Payment fields shared by every bill the advance writes. */
function normalizePayment(payment, paidAtIso) {
  const paymentMethod = trimmedOrNull(payment.paymentMethod) || 'Transfer';
  const paymentRef = trimmedOrNull(payment.paymentRef);
  return {
    paidAt: paidAtIso,
    paymentMethod,
    paymentRef,
    paymentNote: paymentLabel({ paymentMethod, paymentRef }),
    proofThumb: typeof payment.proofThumb === 'string' && payment.proofThumb ? payment.proofThumb : null,
    proofImage: typeof payment.proofImage === 'string' && payment.proofImage ? payment.proofImage : null,
  };
}

function planFailure(error) {
  return { ok: false, error, actions: [], periods: [], created: 0, updated: 0, skipped: 0, total: 0 };
}

/**
 * Pure advance-payment planner.
 *
 * @param {object} input
 * @param {object} input.room          room record (`code`, `tenantName`, `vacant`, `rent`, `dueDay`)
 * @param {number} input.months        integer 1..12 consecutive months to cover
 * @param {string} input.startPeriod   first period, `YYYY-MM` (past or future)
 * @param {Date|string} [input.today]  reference clock; default paidAt when none is given
 * @param {object[]} [input.existingBills] the room's stored bills (matched by id)
 * @param {object} [input.payment]     optional payment fields: `paidAt`, `paymentMethod`,
 *                                     `paymentRef`, `proofThumb`, `proofImage`
 * @returns {{ok: boolean, error?: string, actions: object[], periods: string[],
 *            created: number, updated: number, skipped: number, total: number}}
 *   each action is `{ action: 'create'|'mark-paid'|'skip', period, id, bill }`; `total` is the
 *   sum of the amounts written (created + mark-paid), `skipped` counts already-paid periods.
 */
export function planAdvancePayment({
  room,
  months,
  startPeriod,
  today = new Date(),
  existingBills = [],
  payment = {},
} = {}) {
  const argError = validatePeriodArgs({ months, startPeriod });
  if (argError) return planFailure(argError);

  const now = today instanceof Date ? today : new Date(today);
  if (Number.isNaN(now.getTime())) return planFailure('Tanggal acuan tidak valid');

  if (!isPlainObject(room) || typeof room.code !== 'string' || !room.code.trim()) {
    return planFailure('Data kamar tidak valid');
  }
  if (isRoomVacant(room)) return planFailure('Kamar kosong');
  if (!Number.isFinite(room.rent) || room.rent < 0) return planFailure('Tarif kamar tidak valid');
  if (!Number.isInteger(room.dueDay) || room.dueDay < 1 || room.dueDay > 31) {
    return planFailure('Tanggal jatuh tempo tidak valid');
  }
  if (!Array.isArray(existingBills)) return planFailure('Daftar tagihan tidak valid');
  if (!isPlainObject(payment)) return planFailure('Data pembayaran tidak valid');
  for (const key of ['proofThumb', 'proofImage']) {
    const value = payment[key];
    if (value !== undefined && value !== null && typeof value !== 'string') {
      return planFailure('Bukti pembayaran tidak valid');
    }
  }

  const paidAtIso = normalizePaidAt(payment.paidAt, now.toISOString());
  if (!paidAtIso) return planFailure('Tanggal pembayaran tidak valid');
  const paid = normalizePayment(payment, paidAtIso);

  const existingById = new Map(existingBills.filter(isPlainObject).map((bill) => [bill.id, bill]));
  const periods = periodRange(startPeriod, months);
  const actions = [];
  let created = 0;
  let updated = 0;
  let skipped = 0;
  let total = 0;

  for (const period of periods) {
    const id = billId(room.code, period);
    const existing = existingById.get(id);

    if (existing && existing.status === 'paid') {
      // Already settled: never touched, never duplicated.
      skipped += 1;
      actions.push({ action: 'skip', period, id, bill: existing });
      continue;
    }

    if (existing) {
      // Unpaid bill already on file: keep the charged amount (and due date / tenant
      // snapshot), only stamp the payment fields.
      const bill = {
        ...existing,
        status: 'paid',
        paidAt: paid.paidAt,
        proofThumb: paid.proofThumb || existing.proofThumb || null,
        proofImage: paid.proofImage || existing.proofImage || null,
        paymentMethod: paid.paymentMethod,
        paymentRef: paid.paymentRef,
        paymentNote: paid.paymentNote,
      };
      updated += 1;
      total += Number.isFinite(existing.amount) ? existing.amount : 0;
      actions.push({ action: 'mark-paid', period, id, bill });
      continue;
    }

    // Missing bill: create it directly as paid, amount + due date derived from the room.
    const { year, monthIndex } = parsePeriod(period);
    const bill = {
      id,
      roomCode: room.code,
      period,
      tenantName: typeof room.tenantName === 'string' ? room.tenantName : '',
      amount: room.rent,
      dueDate: dueDateForPeriod(year, monthIndex, room.dueDay).toISOString(),
      status: 'paid',
      paidAt: paid.paidAt,
      proofThumb: paid.proofThumb,
      proofImage: paid.proofImage,
      paymentMethod: paid.paymentMethod,
      paymentRef: paid.paymentRef,
      paymentNote: paid.paymentNote,
    };
    created += 1;
    total += room.rent;
    actions.push({ action: 'create', period, id, bill });
  }

  return { ok: true, actions, periods, created, updated, skipped, total };
}

function applyFailure(error) {
  return { ok: false, created: 0, updated: 0, skipped: 0, total: 0, periods: [], error };
}

/**
 * Apply an advance payment for one non-vacant room in a single IndexedDB transaction.
 *
 * @param {object} payload `{ room, months, startPeriod, paidAt?, paymentMethod?,
 *   paymentRef?, paymentNote?, proofThumb?, proofImage? }` — `room` is a room code or a
 *   room object; the stored room is authoritative. The stored `paymentNote` is derived
 *   (`paymentLabel`: `method • ref`, else method), not taken from the payload.
 * @returns {Promise<{ok: boolean, created: number, updated: number, skipped: number,
 *   total: number, periods: string[], error: string|null}>}
 */
export async function applyAdvancePayment(payload = {}) {
  if (!isPlainObject(payload)) return applyFailure('Data pembayaran lanjut tidak valid');

  const argError = validatePeriodArgs(payload);
  if (argError) return applyFailure(argError);

  const roomRef = payload.room;
  const roomCode =
    typeof roomRef === 'string'
      ? roomRef.trim()
      : isPlainObject(roomRef) && typeof roomRef.code === 'string'
        ? roomRef.code.trim()
        : '';
  if (!roomCode) return applyFailure('Kamar tidak ditemukan');

  for (const key of ['proofThumb', 'proofImage']) {
    const value = payload[key];
    if (value !== undefined && value !== null && typeof value !== 'string') {
      return applyFailure('Bukti pembayaran tidak valid');
    }
  }

  const now = new Date();
  const paidAt = normalizePaidAt(payload.paidAt, now.toISOString());
  if (!paidAt) return applyFailure('Tanggal pembayaran tidak valid');

  const payment = {
    paidAt,
    paymentMethod: payload.paymentMethod,
    paymentRef: payload.paymentRef,
    proofThumb: payload.proofThumb ?? null,
    proofImage: payload.proofImage ?? null,
  };

  try {
    return await runTransaction(['rooms', 'bills'], 'readwrite', async ({ store, request }) => {
      const [room, existingBills] = await Promise.all([
        request(store('rooms').get(roomCode)),
        request(store('bills').index('by_room').getAll(roomCode)),
      ]);
      if (!room) return applyFailure('Kamar tidak ditemukan');
      if (isRoomVacant(room)) return applyFailure('Kamar kosong');

      const plan = planAdvancePayment({
        room,
        months: payload.months,
        startPeriod: payload.startPeriod,
        today: now,
        existingBills,
        payment,
      });
      if (!plan.ok) return applyFailure(plan.error);

      // Queue every put before awaiting so the whole batch belongs to this transaction.
      await Promise.all(
        plan.actions
          .filter((entry) => entry.action !== 'skip')
          .map((entry) => request(store('bills').put(entry.bill))),
      );

      return {
        ok: true,
        created: plan.created,
        updated: plan.updated,
        skipped: plan.skipped,
        total: plan.total,
        periods: plan.periods,
        error: null,
      };
    });
  } catch (err) {
    return applyFailure(err?.message || 'Gagal menyimpan pembayaran lanjut');
  }
}
