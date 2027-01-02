/**
 * Guard for the money-path IndexedDB writes (mark paid, attach proof, edit room).
 *
 * A rejected write (most often QuotaExceededError on a full phone) must never be
 * silent and must never close the form: the caller shows `message` as a toast and
 * keeps the sheet open with everything the user typed or attached.
 *
 * Pure module (no DOM, no direct IndexedDB access) so the guard can be flow-tested
 * with node; js/app.js only calls guardWrite() around its write sequence.
 */

export const QUOTA_MESSAGE = 'Penyimpanan penuh — ekspor backup dulu';
export const GENERIC_WRITE_MESSAGE = 'Gagal menyimpan — coba lagi';

const QUOTA_NAMES = new Set(['QuotaExceededError', 'NS_ERROR_DOM_QUOTA_REACHED']);
// Legacy DOMException codes for quota failures (Firefox/Safari/older Chrome).
const QUOTA_CODES = new Set([22, 1014]);

/** True when a rejected IndexedDB write means the device ran out of storage. */
export function isQuotaError(err) {
  if (!err) return false;
  if (QUOTA_NAMES.has(err.name)) return true;
  if (QUOTA_CODES.has(err.code)) return true;
  return /quota/i.test(String(err.message || ''));
}

/**
 * Indonesian toast text for a failed write.
 * An action that validates its input throws an Error carrying `userMessage`; that exact
 * message is shown to the user verbatim, ahead of the quota/generic mapping.
 */
export function writeErrorMessage(err) {
  if (err && typeof err.userMessage === 'string' && err.userMessage.trim()) {
    return err.userMessage;
  }
  return isQuotaError(err) ? QUOTA_MESSAGE : GENERIC_WRITE_MESSAGE;
}

/**
 * Run one write and never reject.
 * @template T
 * @param {() => Promise<T>} fn
 * @returns {Promise<{ok: true, value: T} | {ok: false, message: string}>}
 *   On failure `ok` is false and `message` is the Indonesian toast to show; the
 *   caller must not close or re-render the sheet, so the form keeps its input.
 */
export async function guardWrite(fn) {
  try {
    return { ok: true, value: await fn() };
  } catch (err) {
    console.error('write failed', err);
    return { ok: false, message: writeErrorMessage(err) };
  }
}
