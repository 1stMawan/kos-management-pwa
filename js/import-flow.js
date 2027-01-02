// Pure helpers for the backup import/export flow in js/app.js.
// No DOM, no IndexedDB: app.js only renders what these return, so the whole
// validate -> confirm -> import decision is testable with node (tests/import-flow.test.mjs).
import { parseBackupText, MAX_BACKUP_BYTES } from './backup.js';
import { formatPaidDateTime } from './utils.js';

/** Error code for a file whose size alone rules out an import (checked before reading). */
export const FILE_TOO_LARGE = 'FILE_TOO_LARGE';

/** Indonesian heading per frozen backup.js error code; the detail comes from errors[].message. */
export const IMPORT_ERROR_TITLES = {
  NOT_JSON: 'File backup tidak bisa dibaca',
  NOT_OBJECT: 'File bukan backup Kosku',
  MISSING_ARRAYS: 'File backup tidak lengkap',
  UNSUPPORTED_VERSION: 'Versi backup tidak didukung',
  ROOM_INVALID: 'Data kamar di backup rusak',
  ROOM_DUPLICATE: 'Ada kode kamar ganda di backup',
  BILL_INVALID: 'Data tagihan di backup rusak',
  BILL_DUPLICATE: 'Ada tagihan ganda di backup',
  BILL_ORPHAN: 'Ada tagihan tanpa kamar di backup',
  EXPENSE_INVALID: 'Data pengeluaran di backup rusak',
  EXPENSE_DUPLICATE: 'Ada pengeluaran ganda di backup',
  SETTINGS_INVALID: 'Pengaturan umum di backup rusak',
};

/** Human-readable Indonesian byte size: "512 B", "12,5 KB", "2,4 MB". */
export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '-';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1).replace('.', ',')} KB`;
  const mb = bytes / (1024 * 1024);
  return `${mb.toFixed(1).replace('.', ',')} MB`;
}

/** Reject oversized files before the text is read or parsed. */
export function checkBackupSize(size) {
  if (Number.isFinite(size) && size > MAX_BACKUP_BYTES) {
    return {
      ok: false,
      code: FILE_TOO_LARGE,
      message: `File backup terlalu besar (${formatBytes(size)}), batasnya ${formatBytes(MAX_BACKUP_BYTES)}.`,
    };
  }
  return { ok: true };
}

function describeErrors(errors) {
  const list = Array.isArray(errors)
    ? errors.filter((e) => e && typeof e === 'object' && typeof e.code === 'string')
    : [];
  const code = list[0]?.code || 'UNKNOWN';
  const title = IMPORT_ERROR_TITLES[code] || 'Backup tidak valid';
  // errors[].message is already a full Indonesian sentence per code; the title is the
  // fallback when a validator ever returns a bare code.
  const details = list.map((e) => String(e.message || '').trim()).filter(Boolean);
  const shown = details.slice(0, 2).join(' ');
  const rest = details.length > 2 ? ` (+${details.length - 2} masalah lain)` : '';
  return { code, message: shown ? `${shown}${rest}` : `${title}.` };
}

/**
 * Decide what the UI should show for a picked backup file.
 * @param {{ text: string, size: number }} input
 * @returns {{ ok: true, data: object, summary: object } | { ok: false, code: string, message: string }}
 * A failed plan carries no `data`, so a rejected file can never reach importSnapshot().
 */
export function planImport({ text, size }) {
  const sizeCheck = checkBackupSize(size);
  if (!sizeCheck.ok) return { ok: false, code: sizeCheck.code, message: sizeCheck.message };

  let parsed;
  try {
    parsed = parseBackupText(text);
  } catch (err) {
    return {
      ok: false,
      code: 'NOT_JSON',
      message: `${IMPORT_ERROR_TITLES.NOT_JSON}: ${err?.message || 'isi file tidak terbaca'}.`,
    };
  }
  if (!parsed?.ok) {
    const described = describeErrors(parsed?.errors);
    return { ok: false, code: described.code, message: described.message };
  }
  return { ok: true, data: parsed.data, summary: parsed.summary };
}

/**
 * Toast after a successful import: 'Backup diimpor: 10 kamar, 87 tagihan'.
 * Backups without expenses keep the short message; expenses append ', N pengeluaran'.
 */
export function importSuccessMessage(summary) {
  const rooms = summary?.roomCount ?? 0;
  const bills = summary?.billCount ?? 0;
  const expenses = summary?.expenseCount ?? 0;
  const base = `Backup diimpor: ${rooms} kamar, ${bills} tagihan`;
  return expenses > 0 ? `${base}, ${expenses} pengeluaran` : base;
}

/** Toast for an export: always quotes the file size, warns when the file can no longer be imported. */
export function exportToastMessage(bytes, { shared = false } = {}) {
  const size = formatBytes(bytes);
  if (Number.isFinite(bytes) && bytes > MAX_BACKUP_BYTES) {
    return `Backup ${size} — lebih besar dari batas impor ${formatBytes(MAX_BACKUP_BYTES)}; file ini tidak bisa diimpor kembali.`;
  }
  return shared
    ? `Backup dibagikan (${size})`
    : `Backup diunduh (${size}) — cek folder unduhan`;
}

/** Indonesian label for summary.exportedAt; 'tidak diketahui' when missing/unreadable. */
export function exportedAtLabel(exportedAt) {
  if (!exportedAt) return 'tidak diketahui';
  const d = new Date(exportedAt);
  if (Number.isNaN(d.getTime())) return 'tidak diketahui';
  return formatPaidDateTime(exportedAt);
}
