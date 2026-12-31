// Pure helpers for the backup export modes and backup health (used by js/app.js
// and js/render.js). No DOM, no IndexedDB: app.js wires these to exportSnapshot()
// and setMeta('lastExportAt'), so the snapshot shaping, file name, toast and the
// 30-day nudge math are all node-testable.
import { MAX_BACKUP_BYTES } from './backup.js';
import { formatBytes } from './import-flow.js';
import { diffDays } from './utils.js';

export const EXPORT_MODES = Object.freeze({ compact: 'compact', full: 'full' });

/** A backup older than this many days triggers the nudge. */
export const BACKUP_NUDGE_DAYS = 30;

/**
 * Compact snapshot: every bill keeps `proofThumb`, `proofImage` is left out.
 * The result is importable because js/backup.js validates optional fields only when
 * present. The input snapshot is not mutated.
 */
export function compactSnapshot(snapshot) {
  const source = Array.isArray(snapshot?.bills) ? snapshot.bills : [];
  const bills = source.map((bill) => {
    if (!bill || typeof bill !== 'object' || !('proofImage' in bill)) return bill;
    const copy = { ...bill };
    delete copy.proofImage;
    return copy;
  });
  return { ...snapshot, bills };
}

/**
 * Backup file name: `dahlia-kost-backup-YYYY-MM-DD.json` for the compact default,
 * with a `-lengkap` suffix for the full export so the mode is obvious.
 */
export function backupFileName(mode = 'compact', date = new Date()) {
  const when = date instanceof Date ? date : new Date(date);
  const day = when.toISOString().slice(0, 10);
  const suffix = mode === 'full' ? '-lengkap' : '';
  return `dahlia-kost-backup-${day}${suffix}.json`;
}

/**
 * Toast after a successful export: always quotes the size and the mode, and keeps
 * the oversized warning from js/import-flow.js (a file over the import limit).
 */
export function exportResultToast(bytes, { shared = false, mode = 'compact' } = {}) {
  const size = formatBytes(bytes);
  if (Number.isFinite(bytes) && bytes > MAX_BACKUP_BYTES) {
    return `Backup ${size} — lebih besar dari batas impor ${formatBytes(MAX_BACKUP_BYTES)}; file ini tidak bisa diimpor kembali.`;
  }
  const how = shared ? 'dibagikan' : 'diunduh';
  if (mode === 'full') {
    return shared
      ? `Backup lengkap ${how} (${size})`
      : `Backup lengkap ${how} (${size}) — cek folder unduhan`;
  }
  return shared
    ? `Backup ringkas ${how} (${size}) — tanpa foto penuh`
    : `Backup ringkas ${how} (${size}) — tanpa foto penuh • cek folder unduhan`;
}

/**
 * Backup health from `meta.lastExportAt`.
 * @param {unknown} lastExportAt ISO timestamp stored on the last successful export
 * @param {Date} [now]
 * @returns {{ hasBackup: boolean, days: number|null, label: string, stale: boolean, nudge: string|null }}
 *   `label` is the Indonesian age text ("Belum pernah", "Hari ini", "3 hari lalu");
 *   `stale` is true when there is no backup yet or the last one is older than
 *   BACKUP_NUDGE_DAYS; `nudge` is the Indonesian nudge line (null when fresh).
 */
export function backupStatus(lastExportAt, now = new Date()) {
  const at = lastExportAt ? new Date(lastExportAt) : null;
  if (!at || Number.isNaN(at.getTime())) {
    return {
      hasBackup: false,
      days: null,
      label: 'Belum pernah',
      stale: true,
      nudge: 'Belum ada backup — ekspor backup sekarang',
    };
  }
  const days = Math.max(0, diffDays(now, at));
  const label = days === 0 ? 'Hari ini' : days === 1 ? '1 hari lalu' : `${days} hari lalu`;
  const stale = days > BACKUP_NUDGE_DAYS;
  const nudge = stale
    ? `Sudah ${days} hari sejak backup terakhir — sebaiknya ekspor backup sekarang`
    : null;
  return { hasBackup: true, days, label, stale, nudge };
}

/** Full Settings line: `Terakhir backup: 3 hari lalu`. */
export function backupStatusLine(status) {
  const label = status?.label || 'Belum pernah';
  return `Terakhir backup: ${label}`;
}

/**
 * Bookkeeping after a successful export (share sheet resolved or download
 * triggered), shared by both success branches in js/app.js. Order matters:
 * 1. `remember()` stores meta.lastExportAt,
 * 2. `rerender()` refreshes the current screen so the Settings backup line and
 *    nudge reflect the export in the same session (no stale "Belum pernah"),
 * 3. `notify(message)` shows the toast last, on top of the fresh screen.
 * Dependencies are injected so this stays DOM-free and node-testable.
 * @returns {Promise<string>} the toast message that was passed to `notify`.
 */
export async function finishExport({ size, mode = 'compact', shared = false, remember, rerender, notify }) {
  await remember();
  try {
    await rerender();
  } catch (err) {
    // A failed screen refresh must never turn a finished export into an error.
    console.error('post-export re-render failed', err);
  }
  const message = exportResultToast(size, { shared, mode });
  notify(message);
  return message;
}
