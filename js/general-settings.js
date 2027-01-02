// General settings data core: nama kos, jumlah kamar and logo (owner request 2027-01-02).
//
// Storage (see docs/contract.md):
// - kosName -> meta.kosName (trimmed string, '' means "show the default Kosku")
// - kosLogo -> meta.kosLogo (image data URL, null when no logo is set)
// - jumlah kamar -> materialized by the `rooms` store: roomCount is always
//   (await getAllRooms()).length, so it can never disagree with the rooms data.
//   There is deliberately NO `roomCount` meta key.
//
// Both meta keys travel with backup export/import inside `snapshot.settings`
// (`{ kosName, kosLogo }`); js/backup.js rejects a malformed `settings` with
// SETTINGS_INVALID and treats an absent `settings` as a valid older backup.
//
// No DOM here: the UI card calls these functions and renders what they return.
import { getAllRooms, getMeta, runTransaction, setMeta } from './db.js';
import { createEmptyRoom, isRoomVacant } from './room-model.js';

export const DEFAULT_KOS_NAME = 'Kosku';
export const KOS_NAME_MAX_LENGTH = 40;
export const MIN_ROOMS = 1;
export const MAX_ROOMS = 99;
export const META_KOS_NAME = 'kosName';
export const META_KOS_LOGO = 'kosLogo';
/** ~1.1 MiB of base64: far under the IndexedDB quota, plenty for a 512×512 logo. */
export const LOGO_MAX_CHARS = 1_500_000;

const INVALID_KOS_NAME = `Nama kos maksimal ${KOS_NAME_MAX_LENGTH} karakter`;
const INVALID_ROOM_COUNT = `Jumlah kamar harus angka bulat ${MIN_ROOMS}–${MAX_ROOMS}`;
const LOGO_TOO_LARGE = 'Logo terlalu besar — coba gambar lain';
const INVALID_LOGO = 'Logo tidak valid — pilih gambar JPG/PNG';

/**
 * Name shown to the user: the trimmed stored name, or the default 'Kosku'.
 * Pure and tolerant: null/undefined/non-string/whitespace fall back to the default.
 */
export function displayKosName(stored) {
  if (typeof stored !== 'string') return DEFAULT_KOS_NAME;
  const trimmed = stored.trim();
  return trimmed === '' ? DEFAULT_KOS_NAME : trimmed;
}

/**
 * Validate a nama kos input. `''` is allowed (it means "use the default Kosku").
 * Non-strings are coerced with String(raw ?? '').
 * @returns {{ ok: true, value: string } | { ok: false, error: string }}
 */
export function validateKosName(raw) {
  const value = String(raw ?? '').trim();
  if (value.length > KOS_NAME_MAX_LENGTH) {
    return { ok: false, error: INVALID_KOS_NAME };
  }
  return { ok: true, value };
}

/**
 * Validate a jumlah kamar input: an integer 1–99, given as a number or a numeric string.
 * Rejects decimals, empty/whitespace, non-numeric text, < 1 and > 99.
 * @returns {{ ok: true, value: number } | { ok: false, error: string }}
 */
export function validateRoomCount(raw) {
  let value;
  if (typeof raw === 'number') {
    value = raw;
  } else if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) {
    value = Number(raw.trim());
  } else {
    return { ok: false, error: INVALID_ROOM_COUNT };
  }
  if (!Number.isInteger(value) || value < MIN_ROOMS || value > MAX_ROOMS) {
    return { ok: false, error: INVALID_ROOM_COUNT };
  }
  return { ok: true, value };
}

/**
 * Validate a logo value: an image data URL (`data:image/...`, longer than `data:,`)
 * that fits in LOGO_MAX_CHARS.
 * @returns {{ ok: true, value: string } | { ok: false, error: string }}
 */
export function validateKosLogo(value) {
  if (typeof value !== 'string' || !value.startsWith('data:image/') || value.length <= 'data:,'.length) {
    return { ok: false, error: INVALID_LOGO };
  }
  if (value.length > LOGO_MAX_CHARS) {
    return { ok: false, error: LOGO_TOO_LARGE };
  }
  return { ok: true, value };
}

/**
 * Read the three general settings.
 * Never throws on missing meta keys: kosName is '' when absent, kosLogo is null.
 * @returns {Promise<{ kosName: string, kosLogo: string|null, roomCount: number }>}
 */
export async function readGeneralSettings() {
  const [nameRec, logoRec, rooms] = await Promise.all([
    getMeta(META_KOS_NAME),
    getMeta(META_KOS_LOGO),
    getAllRooms(),
  ]);
  const storedName = nameRec?.value;
  const storedLogo = logoRec?.value;
  return {
    kosName: typeof storedName === 'string' ? storedName.trim() : '',
    kosLogo: typeof storedLogo === 'string' && storedLogo !== '' ? storedLogo : null,
    roomCount: rooms.length,
  };
}

/**
 * Save the nama kos (trimmed, even ''). Invalid input writes nothing.
 * @returns {Promise<{ ok: true, kosName: string, message: string, error: null }
 *   | { ok: false, kosName: null, message: null, error: string }>}
 */
export async function saveKosName(raw) {
  const check = validateKosName(raw);
  if (!check.ok) {
    return { ok: false, kosName: null, message: null, error: check.error };
  }
  await setMeta(META_KOS_NAME, check.value);
  const message =
    check.value === ''
      ? 'Nama kos disimpan — tampil sebagai Kosku'
      : 'Nama kos disimpan';
  return { ok: true, kosName: check.value, message, error: null };
}

/**
 * Change the number of rooms (jumlah kamar). One readwrite transaction over
 * `rooms` + `bills`, so a refusal or a failure leaves the data untouched.
 *
 * Increase: adds the lowest missing `Knn` codes as empty rooms (vacant, no bills)
 * until the room count reaches the target.
 * Decrease: removes the highest-coded rooms, but refuses the whole change when any
 * of them is occupied or has any stored bill (paid or unpaid) — the error names the
 * blocking rooms and their reasons.
 *
 * @returns {Promise<{ ok: true, roomCount: number, added: string[], removed: string[], message: string, error: null }
 *   | { ok: false, roomCount: null, added: [], removed: [], message: null, error: string }>}
 */
export async function saveRoomCount(raw) {
  const check = validateRoomCount(raw);
  if (!check.ok) {
    return { ok: false, roomCount: null, added: [], removed: [], message: null, error: check.error };
  }
  const target = check.value;

  return runTransaction(['rooms', 'bills'], 'readwrite', async ({ store, request }) => {
    const roomsStore = store('rooms');
    const billsStore = store('bills');
    const rooms = await request(roomsStore.getAll());
    const current = rooms.length;
    const sorted = [...rooms].sort((a, b) => a.code.localeCompare(b.code));

    if (target > current) {
      const present = new Set(sorted.map((room) => room.code));
      const added = [];
      let count = current;
      for (let n = 1; n <= target && count < target; n += 1) {
        const code = `K${String(n).padStart(2, '0')}`;
        if (present.has(code)) continue;
        await request(roomsStore.put(createEmptyRoom(code, n)));
        present.add(code);
        added.push(code);
        count += 1;
      }
      return {
        ok: true,
        roomCount: count,
        added,
        removed: [],
        message: `Jumlah kamar disimpan: ${target} kamar (${added.length} kamar ditambahkan)`,
        error: null,
      };
    }

    if (target < current) {
      // Highest-coded rooms go first; `sorted` is ascending, so the candidates stay ascending.
      const candidates = sorted.slice(-(current - target));
      const billsByRoom = billsStore.index('by_room');
      const blockers = [];
      for (const room of candidates) {
        const reasons = [];
        if (!isRoomVacant(room)) reasons.push('terisi');
        const bills = await request(billsByRoom.getAll(room.code));
        if (bills.length > 0) reasons.push('punya riwayat tagihan');
        if (reasons.length > 0) blockers.push({ code: room.code, reasons });
      }
      if (blockers.length > 0) {
        const detail = blockers
          .map((blocker) => `${blocker.code} (${blocker.reasons.join(', ')})`)
          .join(', ');
        return {
          ok: false,
          roomCount: null,
          added: [],
          removed: [],
          message: null,
          error: `Tidak bisa mengurangi jumlah kamar: ${detail}`,
        };
      }
      const removed = candidates.map((room) => room.code);
      for (const code of removed) {
        await request(roomsStore.delete(code));
      }
      return {
        ok: true,
        roomCount: target,
        added: [],
        removed,
        message: `Jumlah kamar disimpan: ${target} kamar (${removed.length} kamar dihapus)`,
        error: null,
      };
    }

    return {
      ok: true,
      roomCount: target,
      added: [],
      removed: [],
      message: `Jumlah kamar disimpan: ${target} kamar`,
      error: null,
    };
  });
}

/**
 * Save the logo data URL. Validated with validateKosLogo; invalid input writes nothing.
 * @returns {Promise<{ ok: true, kosLogo: string, message: string, error: null }
 *   | { ok: false, kosLogo: null, message: null, error: string }>}
 */
export async function saveKosLogo(dataUrl) {
  const check = validateKosLogo(dataUrl);
  if (!check.ok) {
    return { ok: false, kosLogo: null, message: null, error: check.error };
  }
  await setMeta(META_KOS_LOGO, check.value);
  return { ok: true, kosLogo: check.value, message: 'Logo disimpan', error: null };
}

/** Remove the logo (stores null). */
export async function clearKosLogo() {
  await setMeta(META_KOS_LOGO, null);
  return { ok: true, message: 'Logo dihapus', error: null };
}
