/**
 * View models for the billing rules (aturan tagihan): the per-room "Tagihan" list, the
 * missing-bill backfill defaults/preview and the vacate confirmation text.
 *
 * Pure — no DOM, no IndexedDB. The rules and writes live in js/actions.js and
 * js/backfill.js; this module only shapes what the UI renders and what it sends there.
 */
import { MAX_BACKFILL_MONTHS, planBackfill } from './backfill.js';
import { isRoomVacant } from './room-model.js';
import { formatRupiah, monthLabel, parsePeriod, periodKey } from './utils.js';

const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

/** Indonesian month label for a `YYYY-MM` period. */
export function periodLabel(period) {
  const { year, monthIndex } = parsePeriod(period);
  return monthLabel(year, monthIndex);
}

function shiftPeriod(period, delta) {
  const { year, monthIndex } = parsePeriod(period);
  const d = new Date(year, monthIndex + delta, 1);
  return periodKey(d.getFullYear(), d.getMonth());
}

/** `YYYY-MM-DD` (room.moveInDate) -> `YYYY-MM`; null when missing/invalid. */
function periodFromDateValue(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}/.test(value)) return null;
  return value.slice(0, 7);
}

/** Bills of one room, newest period first (does not mutate the input). */
export function sortBillsNewestFirst(bills = []) {
  return [...bills].sort((a, b) => String(b.period).localeCompare(String(a.period)));
}

/**
 * Row model for the "Tagihan" list. `canMarkPaid`, `canUndo` and `canDelete` are false for
 * the current period's bill: that bill is driven by the current-bill card above the list,
 * so the list must not offer duplicate actions for it. Only past unpaid bills can be
 * deleted; paid bills must be un-paid first.
 */
export function tagihanRow(bill, currentPeriod) {
  const isPaid = bill.status === 'paid';
  const isCurrent = bill.period === currentPeriod;
  return {
    id: bill.id,
    period: bill.period,
    label: periodLabel(bill.period),
    amount: bill.amount,
    amountLabel: formatRupiah(bill.amount),
    status: bill.status,
    isPaid,
    isCurrent,
    hasProof: Boolean(bill.proofThumb || bill.proofImage),
    canMarkPaid: !isPaid && !isCurrent,
    canUndo: isPaid && !isCurrent,
    canView: isPaid,
    canDelete: !isPaid && !isCurrent,
  };
}

/** Rows for the "Tagihan" section, newest first. */
export function tagihanRows(bills, currentPeriod) {
  return sortBillsNewestFirst(bills).map((bill) => tagihanRow(bill, currentPeriod));
}

/** First month the room could be billed for: move-in month when known, else earliest bill. */
function earliestBillablePeriod(room, bills, currentPeriod) {
  const moveIn = periodFromDateValue(room?.moveInDate);
  if (moveIn) return moveIn;
  const periods = bills.map((b) => b.period).filter((p) => PERIOD_RE.test(p)).sort();
  return periods[0] || currentPeriod;
}

/**
 * Month options for the backfill sheet: at most MAX_BACKFILL_MONTHS months ending at the
 * current period, never before the room's move-in month (no bills for unoccupied months).
 * `months` is empty when the move-in month is still in the future.
 */
export function backfillMonthOptions({ room, bills = [], today = new Date() } = {}) {
  const currentPeriod = periodKey(today.getFullYear(), today.getMonth());
  const floor = shiftPeriod(currentPeriod, -(MAX_BACKFILL_MONTHS - 1));
  const earliest = earliestBillablePeriod(room, bills, currentPeriod);
  if (earliest > currentPeriod) return { currentPeriod, months: [] };
  const start = earliest > floor ? earliest : floor;
  const months = [];
  for (let p = currentPeriod; p >= start; p = shiftPeriod(p, -1)) months.unshift(p);
  return { currentPeriod, months };
}

/**
 * Default range for the backfill sheet: start at the first month without a bill between
 * the room's first billable month and this month (falls back to this month), end this month.
 */
export function backfillDefaults({ room, bills = [], today = new Date() } = {}) {
  const { currentPeriod, months } = backfillMonthOptions({ room, bills, today });
  const withBill = new Set(bills.map((b) => b.period));
  const firstMissing = months.find((p) => !withBill.has(p));
  return { startPeriod: firstMissing || currentPeriod, endPeriod: currentPeriod };
}

/**
 * Preview for the sheet: the months in [startPeriod, endPeriod] that still have no bill,
 * priced at the room's current rent. Uses the same planner as the `backfill-bills` action.
 */
export function backfillPreview({
  room,
  bills = [],
  startPeriod,
  endPeriod,
  today = new Date(),
} = {}) {
  const plan = planBackfill({ room, startPeriod, endPeriod, today });
  if (!plan.ok) {
    return {
      ok: false,
      error: plan.error,
      missing: [],
      skippedCount: 0,
      total: 0,
      totalLabel: formatRupiah(0),
    };
  }
  const existing = new Set(bills.map((b) => b.id));
  const missing = plan.bills
    .filter((bill) => !existing.has(bill.id))
    .map((bill) => ({
      id: bill.id,
      period: bill.period,
      label: periodLabel(bill.period),
      amount: bill.amount,
      amountLabel: formatRupiah(bill.amount),
    }));
  const total = missing.reduce((sum, row) => sum + row.amount, 0);
  return {
    ok: true,
    error: null,
    missing,
    skippedCount: plan.months.length - missing.length,
    total,
    totalLabel: formatRupiah(total),
  };
}

/**
 * Whether the "Buat tagihan terlewat" action is offered: only for a non-vacant room with
 * at least one missing month in its default range. Never offered to a vacant room.
 */
export function backfillOffer({ room, bills = [], today = new Date() } = {}) {
  if (!room || isRoomVacant(room)) return { offer: false, reason: 'vacant', missingCount: 0 };
  const { months } = backfillMonthOptions({ room, bills, today });
  if (!months.length) return { offer: false, reason: 'not_started', missingCount: 0 };
  const { startPeriod, endPeriod } = backfillDefaults({ room, bills, today });
  const preview = backfillPreview({ room, bills, startPeriod, endPeriod, today });
  if (!preview.ok) return { offer: false, reason: 'error', missingCount: 0 };
  return {
    offer: preview.missing.length > 0,
    reason: preview.missing.length > 0 ? null : 'complete',
    missingCount: preview.missing.length,
    startPeriod,
    endPeriod,
  };
}

/** Toast text after the `backfill-bills` action returned. */
export function backfillToastMessage(result) {
  if (!result?.ok) return result?.error || 'Gagal membuat tagihan terlewat';
  if (!result.created) return 'Tidak ada tagihan baru — semua bulan sudah ada';
  return `Dibuat: ${result.created} tagihan • ${formatRupiah(result.total)}`;
}

/**
 * Confirm text before saving a room as vacant while its current bill is still unpaid
 * (saving vacant deletes that bill). Returns null when there is nothing to lose.
 */
export function vacateConfirmMessage(bill) {
  if (!bill || bill.status !== 'unpaid') return null;
  return `Tagihan bulan ini belum lunas, ${formatRupiah(bill.amount)} — hapus?`;
}

/** Heading for the mark-paid sheet: the bill's own month, never assumed to be "this month". */
export function markPaidPeriodLabel(sheet) {
  if (sheet?.period && PERIOD_RE.test(sheet.period)) return `Tagihan ${periodLabel(sheet.period)}`;
  return 'Tagihan bulan ini';
}
