import { getRoom, putRoom } from './db.js';
import { normalizeRoomOnSave } from './room-model.js';
import { syncBillAfterRoomSave } from './bill-sync.js';
import { guardWrite } from './write-guard.js';

/**
 * Save the edit-room form for one room: validate the form, write the room, then
 * sync its current-period bill. Extracted from js/app.js so the UI path and the
 * tested path are the same code.
 *
 * Never rejects:
 * @param {string} code room code from the form
 * @param {FormData} formData the submitted form
 * @returns {Promise<
 *   {ok: true, room: object} |
 *   {ok: false, missing: true, message: string} |
 *   {ok: false, invalid: true, message: string} |
 *   {ok: false, message: string}
 * >} On `ok: false` the stored room is unchanged (or only the room was saved when
 *   the bill sync failed) and the caller leaves the form open with its input intact.
 */
export async function saveRoomEdit(code, formData) {
  const room = await getRoom(code);
  if (!room) return { ok: false, missing: true, message: 'Kamar tidak ditemukan' };

  let updated;
  try {
    updated = normalizeRoomOnSave(room, formData);
  } catch (err) {
    // Invalid tariff / due date: tell the user and do not save the room.
    return { ok: false, invalid: true, message: err.message || 'Data kamar tidak valid' };
  }

  const saved = await guardWrite(() => putRoom(updated));
  if (!saved.ok) return saved;

  const synced = await guardWrite(() => syncBillAfterRoomSave(code, updated));
  if (!synced.ok) return synced;

  return { ok: true, room: updated };
}
