// Pure expense helpers — no DOM, no IndexedDB.
// Used by js/actions.js (write path) and the expenses UI card (display path), so the
// validation rules and the monthly income/expense summary are node-testable.
import { formatRupiah, pad2, periodKey } from './utils.js';

export const INVALID_AMOUNT_ERROR = 'Jumlah pengeluaran harus lebih dari 0';
export const INVALID_DATE_ERROR = 'Tanggal pengeluaran tidak valid';
export const FUTURE_DATE_ERROR = 'Tanggal pengeluaran tidak boleh di masa depan';
export const INVALID_PERIOD_ERROR = 'Periode tidak valid';

const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Parse an expense date as `YYYY-MM-DD` (local noon) or any parseable date string/Date. */
function parseExpenseDate(value) {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    return new Date(value.getTime());
  }
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text) return null;
  const dateOnly = DATE_ONLY_RE.exec(text);
  if (dateOnly) {
    const year = Number(dateOnly[1]);
    const month = Number(dateOnly[2]);
    const day = Number(dateOnly[3]);
    const local = new Date(year, month - 1, day, 12, 0, 0);
    // Calendar check: e.g. 2026-02-30 rolls over to March, so it is not a real date.
    if (
      month < 1 ||
      month > 12 ||
      local.getFullYear() !== year ||
      local.getMonth() !== month - 1 ||
      local.getDate() !== day
    ) {
      return null;
    }
    return local;
  }
  const parsed = new Date(text);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed;
}

/** A form amount is a number or a numeric string; anything else is rejected. */
function parseAmount(value) {
  let n;
  if (typeof value === 'number') {
    n = value;
  } else if (typeof value === 'string') {
    const text = value.trim();
    if (!text) return null;
    n = Number(text);
  } else {
    return null;
  }
  if (!Number.isFinite(n) || n <= 0) return null;
  return n;
}

/**
 * Validate one expense form input.
 * @param {{ amount?: unknown, date?: unknown, note?: unknown }} input
 * @param {Date} [now] reference clock (future-date guard)
 * @returns {{ ok: boolean, error: string|null, values: { amount: number, date: string, period: string, note: string } | null }}
 */
export function validateExpenseInput({ amount, date, note } = {}, now = new Date()) {
  const parsedAmount = parseAmount(amount);
  if (parsedAmount === null) {
    return { ok: false, error: INVALID_AMOUNT_ERROR, values: null };
  }

  const parsedDate = parseExpenseDate(date);
  if (!parsedDate) {
    return { ok: false, error: INVALID_DATE_ERROR, values: null };
  }
  const endOfToday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    23,
    59,
    59,
    999,
  );
  if (parsedDate.getTime() > endOfToday.getTime()) {
    return { ok: false, error: FUTURE_DATE_ERROR, values: null };
  }

  const period = periodKey(parsedDate.getFullYear(), parsedDate.getMonth());
  const cleanNote = note === undefined || note === null ? '' : String(note).trim();
  return {
    ok: true,
    error: null,
    values: { amount: parsedAmount, date: parsedDate.toISOString(), period, note: cleanNote },
  };
}

/**
 * Build a storable expense record from a form input.
 * @param {{ amount?: unknown, date?: unknown, note?: unknown }} input
 * @param {{ now?: Date, id?: string }} [options] `id` is injectable for tests
 * @returns {{ ok: boolean, expense: object|null, error: string|null }}
 */
export function createExpense(input, { now = new Date(), id } = {}) {
  const checked = validateExpenseInput(input, now);
  if (!checked.ok) {
    return { ok: false, expense: null, error: checked.error };
  }
  const expense = {
    id: id ?? `exp_${now.getTime()}_${Math.random().toString(36).slice(2, 6)}`,
    period: checked.values.period,
    date: checked.values.date,
    amount: checked.values.amount,
    note: checked.values.note,
    createdAt: now.toISOString(),
  };
  return { ok: true, expense, error: null };
}

function sumAmounts(records) {
  return records.reduce(
    (total, record) =>
      total +
      (typeof record?.amount === 'number' && Number.isFinite(record.amount)
        ? record.amount
        : 0),
    0,
  );
}

/**
 * Month summary: income = paid bills of `period`, expense = expenses of `period`.
 * No net/balance field — the owner only wants the two figures.
 */
export function buildMonthSummary({ bills = [], expenses = [], period } = {}) {
  if (typeof period !== 'string' || !PERIOD_RE.test(period)) {
    return {
      ok: false,
      error: INVALID_PERIOD_ERROR,
      income: 0,
      expense: 0,
      incomeLabel: '',
      expenseLabel: '',
      expenseCount: 0,
    };
  }
  const billList = Array.isArray(bills) ? bills : [];
  const expenseList = Array.isArray(expenses) ? expenses : [];
  const paidBills = billList.filter(
    (bill) => bill && bill.period === period && bill.status === 'paid',
  );
  const periodExpenses = expenseList.filter((exp) => exp && exp.period === period);
  const income = sumAmounts(paidBills);
  const expense = sumAmounts(periodExpenses);
  return {
    ok: true,
    error: null,
    income,
    expense,
    incomeLabel: formatRupiah(income),
    expenseLabel: formatRupiah(expense),
    expenseCount: periodExpenses.length,
  };
}
