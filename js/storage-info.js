// Storage visibility for the Settings screen (navigator.storage.persist/estimate).
// Every function is graceful when the Storage API is missing or rejects: it returns
// neutral values instead of throwing, and never needs a dependency.

export const PERSIST_GRANTED_TEXT = 'Data dilindungi dari pembersihan otomatis';
export const PERSIST_DENIED_TEXT =
  'Belum dilindungi — browser bisa menghapus data saat penyimpanan HP penuh';

/** Human-readable Indonesian byte size up to GB ("12,1 KB", "2,0 GB"). */
export function formatStorageBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '-';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1).replace('.', ',')} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1).replace('.', ',')} MB`;
  return `${(mb / 1024).toFixed(1).replace('.', ',')} GB`;
}

/**
 * Ask the browser to keep this origin's data (best effort).
 * @returns {Promise<boolean>} true only when persistence was granted.
 */
export async function requestPersistentStorage(nav = globalThis.navigator) {
  const storage = nav && nav.storage;
  if (!storage || typeof storage.persist !== 'function') return false;
  try {
    return (await storage.persist()) === true;
  } catch {
    return false;
  }
}

/**
 * Read persistence + usage estimate in one call.
 * @returns {Promise<{supported: boolean, persisted: boolean|null, usage: number|null, quota: number|null}>}
 */
export async function readStorageInfo(nav = globalThis.navigator) {
  const storage = nav && nav.storage;
  const info = { supported: Boolean(storage), persisted: null, usage: null, quota: null };
  if (!storage) return info;

  if (typeof storage.persisted === 'function') {
    try {
      const persisted = await storage.persisted();
      if (typeof persisted === 'boolean') info.persisted = persisted;
    } catch {
      /* persisted() unavailable: leave null */
    }
  }
  if (typeof storage.estimate === 'function') {
    try {
      const estimate = await storage.estimate();
      if (Number.isFinite(estimate?.usage)) info.usage = estimate.usage;
      if (Number.isFinite(estimate?.quota)) info.quota = estimate.quota;
    } catch {
      /* estimate() unavailable: leave null */
    }
  }
  return info;
}

/** `"12,3 KB dari 2,0 GB"` (or just the usage when the quota is unknown), else null. */
export function storageUsageLabel(info) {
  if (!info || !Number.isFinite(info.usage)) return null;
  const usage = formatStorageBytes(info.usage);
  return Number.isFinite(info.quota)
    ? `${usage} dari ${formatStorageBytes(info.quota)}`
    : usage;
}

/** Indonesian persistence status line, or null when the browser cannot report it. */
export function storagePersistLabel(info) {
  if (!info || (info.persisted !== true && info.persisted !== false)) return null;
  return info.persisted ? PERSIST_GRANTED_TEXT : PERSIST_DENIED_TEXT;
}
