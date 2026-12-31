/**
 * Advance payment ("bayar lanjut") UI model — DOM-free helpers shared by
 * js/render.js (the sheet markup) and js/app.js (the event handlers).
 *
 * The billing rules are NOT reimplemented here. The live summary and the warnings come
 * from the backend planner `planAdvancePayment` (js/advance.js) over the room's stored
 * bills, and saving dispatches the `advance-payment` action (js/actions.js), so what the
 * sheet previews is exactly what gets written.
 */
import { ACTION_HANDLERS, PAYMENT_METHODS } from './actions.js';
import { planAdvancePayment } from './advance.js';
import { formatRupiah, monthLabel, pad2, parsePeriod, periodKey } from './utils.js';

export const ADVANCE_DEFAULT_MONTHS = 3;
export const ADVANCE_MIN_MONTHS = 1;
export const ADVANCE_MAX_MONTHS = 12;
export const ADVANCE_DEFAULT_METHOD = PAYMENT_METHODS[0] || 'Transfer';
export const ADVANCE_YEARS_BACK = 2;
export const ADVANCE_YEARS_AHEAD = 5;

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

/** Indonesian month name from utils' monthLabel (single source of month names). */
export function monthName(monthIndex) {
  return monthLabel(2000, monthIndex).split(' ')[0];
}

/** Local calendar date as `YYYY-MM-DD` (the value a `<input type="date">` holds). */
export function isoDateLocal(date = new Date()) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** True for a real calendar date in `YYYY-MM-DD` form. */
export function isValidIsoDate(value) {
  const match = typeof value === 'string' ? ISO_DATE_RE.exec(value) : null;
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
}

/**
 * Turn the "Tanggal bayar" date input into the ISO timestamp the action expects, keeping
 * the current time of day so several payments on one day keep their order.
 * Returns null when the date is missing or invalid.
 */
export function paidAtFromDate(dateStr, now = new Date()) {
  if (!isValidIsoDate(dateStr)) return null;
  const [year, month, day] = dateStr.split('-').map(Number);
  const stamp = new Date(
    year,
    month - 1,
    day,
    now.getHours(),
    now.getMinutes(),
    now.getSeconds(),
    now.getMilliseconds(),
  );
  return stamp.toISOString();
}

/** Initial sheet form: 3 months starting this month, paid today, first payment method. */
export function createAdvanceForm(now = new Date()) {
  return {
    months: ADVANCE_DEFAULT_MONTHS,
    startPeriod: periodKey(now.getFullYear(), now.getMonth()),
    paidDate: isoDateLocal(now),
    method: ADVANCE_DEFAULT_METHOD,
    paymentRef: '',
    preview: null,
    proofThumb: null,
    proofImage: null,
  };
}

/**
 * Full sheet state for one room: room snapshot, its stored bills (for the live summary)
 * and the form. `bills` is a snapshot taken when the sheet opens; saving re-reads the
 * stored bills inside the action, so a stale snapshot can only under-report, never
 * double-write.
 */
export function createAdvanceSheet({ room, bills = [], now = new Date() }) {
  return {
    code: room.code,
    tenantName: room.tenantName || '',
    room,
    bills,
    form: createAdvanceForm(now),
    busy: false,
    error: null,
  };
}

/** Years offered by the start-year select: around the current clock, always containing the form's year. */
export function advanceYearOptions(startPeriod, now = new Date()) {
  const base = now.getFullYear();
  const parsed = PERIOD_RE.test(startPeriod || '') ? parsePeriod(startPeriod) : null;
  const startYear = parsed ? parsed.year : base;
  const min = Math.min(base - ADVANCE_YEARS_BACK, startYear);
  const max = Math.max(base + ADVANCE_YEARS_AHEAD, startYear);
  const years = [];
  for (let year = min; year <= max; year += 1) years.push(year);
  return years;
}

/**
 * Update one form field from a DOM control value and clear the last backend error.
 * Unknown fields are ignored. Returns the same sheet for chaining.
 */
export function applyAdvanceChange(sheet, field, value) {
  if (!sheet?.form) return sheet;
  const form = sheet.form;
  switch (field) {
    case 'months': {
      const months = Number(value);
      if (Number.isFinite(months)) {
        form.months = Math.min(ADVANCE_MAX_MONTHS, Math.max(ADVANCE_MIN_MONTHS, Math.trunc(months)));
      }
      break;
    }
    case 'startPeriod':
      if (typeof value === 'string' && PERIOD_RE.test(value)) form.startPeriod = value;
      break;
    case 'startMonth': {
      const { year } = parsePeriod(form.startPeriod);
      const month = Number(value);
      if (Number.isInteger(month) && month >= 1 && month <= 12) {
        form.startPeriod = periodKey(year, month - 1);
      }
      break;
    }
    case 'startYear': {
      const { monthIndex } = parsePeriod(form.startPeriod);
      const year = Number(value);
      if (Number.isInteger(year) && year >= 1970 && year <= 2999) {
        form.startPeriod = periodKey(year, monthIndex);
      }
      break;
    }
    case 'paidDate':
      form.paidDate = typeof value === 'string' ? value : '';
      break;
    case 'method':
      form.method = typeof value === 'string' && value ? value : ADVANCE_DEFAULT_METHOD;
      break;
    case 'paymentRef':
      form.paymentRef = typeof value === 'string' ? value : '';
      break;
    default:
      return sheet;
  }
  sheet.error = null;
  return sheet;
}

function periodRangeLabel(periods) {
  if (!periods.length) return '';
  const label = (period) => {
    const { year, monthIndex } = parsePeriod(period);
    return monthLabel(year, monthIndex);
  };
  if (periods.length === 1) return label(periods[0]);
  return `${label(periods[0])} – ${label(periods[periods.length - 1])}`;
}

const ACTION_STATUS_TEXT = {
  create: 'Baru',
  'mark-paid': 'Belum bayar → lunas',
  skip: 'Sudah lunas • dilewati',
};

/**
 * Live summary of the sheet: periods covered, total to be recorded, per-period rows and
 * warnings, all computed by the backend planner against the room's stored bills.
 *
 * @returns {{ok: boolean, error: string|null, notice: string|null, periods: string[],
 *   periodLabel: string, total: number, created: number, updated: number, skipped: number,
 *   allPaid: boolean, canSubmit: boolean, warnings: string[],
 *   rows: Array<{period: string, label: string, action: string, statusText: string}>}}
 */
export function advanceSummary({ room, bills = [], form, now = new Date() } = {}) {
  const base = {
    ok: false,
    error: null,
    notice: null,
    periods: [],
    periodLabel: '',
    total: 0,
    created: 0,
    updated: 0,
    skipped: 0,
    allPaid: false,
    canSubmit: false,
    warnings: [],
    rows: [],
  };
  if (!form) return { ...base, error: 'Data pembayaran lanjut tidak valid' };

  const paidAt = paidAtFromDate(form.paidDate, now);
  const plan = planAdvancePayment({
    room,
    months: form.months,
    startPeriod: form.startPeriod,
    today: now,
    existingBills: bills,
    payment: {
      // A missing/invalid date must refuse the preview, not silently fall back to now.
      paidAt: paidAt ?? 'invalid',
      paymentMethod: form.method,
      paymentRef: form.paymentRef,
      proofThumb: form.proofThumb ?? null,
      proofImage: form.proofImage ?? null,
    },
  });
  if (!plan.ok) return { ...base, error: plan.error || 'Data pembayaran lanjut tidak valid' };

  const allPaid = plan.created + plan.updated === 0;
  const warnings = [];
  if (plan.skipped > 0) warnings.push(`${plan.skipped} bulan sudah lunas — akan dilewati`);
  if (plan.updated > 0) warnings.push(`${plan.updated} bulan belum bayar — akan ditandai lunas`);
  if (plan.created > 0) warnings.push(`${plan.created} bulan baru — akan dibuat lunas`);
  const rows = plan.actions.map((entry) => {
    const { year, monthIndex } = parsePeriod(entry.period);
    return {
      period: entry.period,
      label: monthLabel(year, monthIndex),
      action: entry.action,
      statusText: ACTION_STATUS_TEXT[entry.action] || entry.action,
    };
  });

  return {
    ok: true,
    error: null,
    notice: allPaid ? 'Semua bulan sudah tercatat' : null,
    periods: plan.periods,
    periodLabel: periodRangeLabel(plan.periods),
    total: plan.total,
    created: plan.created,
    updated: plan.updated,
    skipped: plan.skipped,
    allPaid,
    canSubmit: !allPaid,
    warnings,
    rows,
  };
}

/**
 * Payload for the `advance-payment` action (docs/contract.md § "Advance payment"):
 * `{ room, months, startPeriod, paidAt, paymentMethod, paymentRef, proofThumb, proofImage }`
 * — `room` is the room code; the stored room is authoritative.
 *
 * No `paymentNote` is sent: per docs/contract.md (payload table, `paymentNote` row) the
 * stored note is always derived by `paymentLabel()` (`method • ref`, else method), so an
 * editable note field would silently discard what the owner typed. Referensi is the
 * stored free-text field.
 */
export function advancePayload({ room, form }, now = new Date()) {
  const code = typeof room === 'string' ? room : room?.code;
  return {
    room: code,
    months: form.months,
    startPeriod: form.startPeriod,
    paidAt: paidAtFromDate(form.paidDate, now),
    paymentMethod: form.method,
    paymentRef: (form.paymentRef || '').trim(),
    proofThumb: form.proofThumb || null,
    proofImage: form.proofImage || null,
  };
}

/** Toast text for a successful `advance-payment` response. */
export function advanceSuccessMessage(result) {
  if (!result || result.ok !== true) return '';
  const months = Array.isArray(result.periods) ? result.periods.length : 0;
  const created = result.created ?? 0;
  const updated = result.updated ?? 0;
  const skipped = result.skipped ?? 0;
  if (created + updated === 0) return 'Semua bulan sudah tercatat';
  const parts = [];
  if (created) parts.push(`${created} baru`);
  if (updated) parts.push(`${updated} diperbarui`);
  if (skipped) parts.push(`${skipped} dilewati`);
  return `Dicatat: ${months} bulan • ${formatRupiah(result.total ?? 0)} (${parts.join(', ')})`;
}

/**
 * Dispatch the advance payment for a sheet.
 * Refuses when the live summary is invalid or every covered month is already paid, so a
 * second confirm can never write anything. Returns `{ok, error, result, message}` and
 * never throws: a thrown/error response stays on the sheet as an Indonesian message.
 */
export async function submitAdvance(sheet, { dispatch, now = new Date() } = {}) {
  const run =
    dispatch || (typeof ACTION_HANDLERS['advance-payment'] === 'function' ? ACTION_HANDLERS['advance-payment'] : null);
  if (!run) {
    return { ok: false, error: 'Fitur bayar lanjut belum tersedia di versi ini', result: null, message: null };
  }
  if (!sheet?.form) {
    return { ok: false, error: 'Data pembayaran lanjut tidak valid', result: null, message: null };
  }
  const summary = advanceSummary({ room: sheet.room, bills: sheet.bills, form: sheet.form, now });
  if (!summary.ok) {
    return { ok: false, error: summary.error || 'Data pembayaran lanjut tidak valid', result: null, message: null };
  }
  if (summary.allPaid) {
    return { ok: false, error: 'Semua bulan sudah tercatat', result: null, message: null };
  }
  const payload = advancePayload({ room: sheet.room, form: sheet.form }, now);
  let result;
  try {
    result = await run(payload);
  } catch (err) {
    return { ok: false, error: err?.message || 'Gagal menyimpan pembayaran lanjut', result: null, message: null };
  }
  if (!result || result.ok !== true) {
    return {
      ok: false,
      error: result?.error || 'Gagal menyimpan pembayaran lanjut',
      result: result || null,
      message: null,
    };
  }
  return { ok: true, error: null, result, message: advanceSuccessMessage(result) };
}
