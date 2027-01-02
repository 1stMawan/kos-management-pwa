const MONTHS_ID = [
  'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember',
];

const MONTHS_SHORT = [
  'Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun',
  'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des',
];

export function formatRupiah(amount) {
  return `Rp ${Number(amount).toLocaleString('id-ID')}`;
}

export function pad2(n) {
  return String(n).padStart(2, '0');
}

export function periodKey(year, monthIndex) {
  return `${year}-${pad2(monthIndex + 1)}`;
}

export function parsePeriod(period) {
  const [y, m] = period.split('-').map(Number);
  return { year: y, monthIndex: m - 1 };
}

export function monthLabel(year, monthIndex) {
  return `${MONTHS_ID[monthIndex]} ${year}`;
}

export function shortDate(year, monthIndex, day) {
  return `${day} ${MONTHS_SHORT[monthIndex]}`;
}

/** @param {string} iso */
export function formatPaidDateTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const day = d.getDate();
  const mon = MONTHS_SHORT[d.getMonth()];
  const year = d.getFullYear();
  const hh = pad2(d.getHours());
  const mm = pad2(d.getMinutes());
  return `${day} ${mon} ${year} • ${hh}:${mm} WIB`;
}

export function paymentLabel(bill) {
  if (bill.paymentMethod && bill.paymentRef) {
    return `${bill.paymentMethod} • ${bill.paymentRef}`;
  }
  return bill.paymentMethod || bill.paymentNote || 'Transfer';
}

export function dueDateForPeriod(year, monthIndex, dueDay) {
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  const day = Math.min(dueDay, daysInMonth);
  return new Date(year, monthIndex, day);
}

export function billId(roomCode, period) {
  return `${roomCode}_${period}`;
}

export function startOfDay(d) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

export function diffDays(a, b) {
  const ms = startOfDay(a) - startOfDay(b);
  return Math.round(ms / 86400000);
}

/** @returns {{ kind: 'paid'|'overdue'|'today'|'soon'|'ok', label: string, badgeClass: string }} */
export function paymentStatus(bill, dueDate, today = new Date()) {
  if (bill.status === 'paid') {
    return {
      kind: 'paid',
      label: 'Lunas',
      badgeClass:
        'px-sm py-xs rounded-full bg-surface-container-high text-primary font-label text-label-sm',
    };
  }
  const daysUntil = diffDays(dueDate, today);
  if (daysUntil < 0) {
    const late = Math.abs(daysUntil);
    return {
      kind: 'overdue',
      label: `Telat ${late} hari`,
      badgeClass:
        'shrink-0 px-sm py-xs rounded-full bg-error-container text-on-error-container font-label text-label-sm',
    };
  }
  if (daysUntil === 0) {
    return {
      kind: 'today',
      label: 'Hari ini',
      badgeClass:
        'shrink-0 px-sm py-xs rounded-full bg-warning-container text-on-warning-container font-label text-label-sm',
    };
  }
  if (daysUntil === 1) {
    return {
      kind: 'soon',
      label: 'Besok',
      badgeClass:
        'shrink-0 px-sm py-xs rounded-full bg-warning-container text-on-warning-container font-label text-label-sm',
    };
  }
  if (daysUntil <= 3) {
    return {
      kind: 'soon',
      label: `${daysUntil} hari lagi`,
      badgeClass:
        'shrink-0 px-sm py-xs rounded-full bg-warning-container text-on-warning-container font-label text-label-sm',
    };
  }
  return {
    kind: 'ok',
    label: `Tgl ${dueDate.getDate()}`,
    badgeClass:
      'shrink-0 px-sm py-xs rounded-full bg-surface-container-high text-on-surface-variant font-label text-label-sm',
  };
}

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export const INVALID_PAID_AT_ERROR = 'Tanggal pembayaran tidak valid';
export const FUTURE_PAID_AT_ERROR = 'Tanggal pembayaran tidak boleh di masa depan';

/**
 * Normalise an optional payment date coming from a form/action payload.
 * Empty input means "not given" (`value: null`); `YYYY-MM-DD` resolves to local noon of
 * that day; any other parseable date string or Date keeps its instant; a date after the
 * end of today's local day is refused.
 *
 * @param {unknown} value
 * @param {Date} [now]
 * @returns {{ ok: true, value: string | null } | { ok: false, error: string }}
 */
export function parsePaidAtInput(value, now = new Date()) {
  if (value === undefined || value === null) return { ok: true, value: null };
  let date;
  if (typeof value === 'string') {
    const text = value.trim();
    if (!text) return { ok: true, value: null };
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
        return { ok: false, error: INVALID_PAID_AT_ERROR };
      }
      date = local;
    } else {
      const parsed = new Date(text);
      if (Number.isNaN(parsed.getTime())) return { ok: false, error: INVALID_PAID_AT_ERROR };
      date = parsed;
    }
  } else if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return { ok: false, error: INVALID_PAID_AT_ERROR };
    date = new Date(value.getTime());
  } else {
    return { ok: false, error: INVALID_PAID_AT_ERROR };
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
  if (date.getTime() > endOfToday.getTime()) {
    return { ok: false, error: FUTURE_PAID_AT_ERROR };
  }
  return { ok: true, value: date.toISOString() };
}

export function formatPhoneDisplay(phone) {
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 10) return phone;
  const d = digits.startsWith('62') ? digits.slice(2) : digits.startsWith('0') ? digits.slice(1) : digits;
  const local = `0${d}`;
  if (local.length === 12) {
    return `${local.slice(0, 4)}-${local.slice(4, 8)}-${local.slice(8)}`;
  }
  return local;
}

export function waPhoneLink(phone) {
  let digits = phone.replace(/\D/g, '');
  if (digits.startsWith('0')) digits = `62${digits.slice(1)}`;
  else if (!digits.startsWith('62')) digits = `62${digits}`;
  return digits;
}

export function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
