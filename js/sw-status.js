/** Reads the shell-precache status that sw.js writes into its own small cache. */
export const STATUS_CACHE = 'kosku-sw-status';
export const STATUS_KEY = './sw-status.json';

/** @returns {Promise<null | {ok: boolean, cache: string, total: number, cached: number, failed: string[], at: string}>} */
export async function readShellStatus() {
  if (typeof caches === 'undefined') return null;
  try {
    const cache = await caches.open(STATUS_CACHE);
    const res = await cache.match(STATUS_KEY);
    return res ? await res.json() : null;
  } catch {
    return null;
  }
}

/** Indonesian one-liner for the Settings screen and the console. */
export function shellStatusLabel(status) {
  if (!status) return 'Status shell offline belum tercatat.';
  if (status.ok) return `Shell offline siap: ${status.cached}/${status.total} berkas (${status.cache}).`;
  const failed = (status.failed || []).join(', ') || '-';
  return `Shell offline gagal: ${status.cached}/${status.total} berkas (${status.cache}). Gagal: ${failed}`;
}
