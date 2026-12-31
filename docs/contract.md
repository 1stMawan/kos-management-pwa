# Data contract — IndexedDB `kosku-emerald`

Everything in the UI reads and writes through the functions in `js/db.js`,
`js/seed.js`, `js/actions.js`. Changing the shape below is a contract change: update this
file in the same PR, bump `DB_VERSION` in `js/db.js` if an existing device needs a
migration, and never break an older export file.

## Stores (DB `kosku-emerald`, version 1)

### `rooms` — keyPath `code`

| field | type | notes |
|---|---|---|
| `code` | string | `K01` … `K10` |
| `vacant` | boolean | true = no tenant, no bill for the period |
| `tenantName` | string | empty when vacant |
| `phone` | string | empty when vacant; digits, 0/62 prefix |
| `rent` | number | rupiah per month, no separators |
| `dueDay` | number | 1..28 (clamped to the month when billing) |
| `amenities` | string | free text |
| `occupation`, `area` | string | empty when vacant |
| `moveInDate` | string \| null | `YYYY-MM-DD` or null |
| `emergencyName`, `emergencyPhone` | string \| null | null when vacant |

### `bills` — keyPath `id`

| field | type | notes |
|---|---|---|
| `id` | string | `${roomCode}_${period}`, e.g. `K01_2026-12` |
| `roomCode` | string | room `code` |
| `period` | string | `YYYY-MM` (index `by_period`) |
| `tenantName` | string | optional snapshot of the tenant when the bill was created; absent on older bills — no migration |
| `amount` | number | rupiah, copied from `room.rent` |
| `dueDate` | string | ISO timestamp of `dueDay` in that month |
| `status` | `'unpaid'` \| `'paid'` | |
| `paidAt` | string \| null | ISO timestamp when marked paid |
| `paymentMethod` | string \| null | one of the `PAYMENT_METHODS` in `js/actions.js` |
| `paymentRef` | string \| null | trimmed; null when empty |
| `paymentNote` | string \| null | `paymentLabel()`: `method • ref` when both, else method |
| `proofThumb`, `proofImage` | string \| null | data URLs (JPEG), thumb ≤ ~thumb size |

### `meta` — keyPath `key`

| key | value | notes |
|---|---|---|
| `setupComplete` | boolean | false until the setup wizard is finished |
| `demoData` | boolean | always false for real data |
| `billingPeriod` | string `YYYY-MM` | last period the billing pass ran for |
| `seeded` | boolean | read by `exportSnapshot()` |
| `lastExportAt` | string (ISO) | set on every successful backup export (compact or full); read by the Settings/dashboard backup health line — absent on older devices, treated as "Belum pernah" |

## Invariants

1. Bills exist only for rooms that are not vacant; a vacant room has **no** bill for the
   current period. Bills already stored for past periods of a room that later became
   vacant stay (stored debt — "Aturan tagihan" §3) and can still be marked paid by bill id;
   a vacant room never gets a **new** bill.
2. At most one bill per room per period, id `${code}_${period}`.
3. `amount` and `dueDate` are derived from the room (`rent`, `dueDay`) when the bill is
   created; re-running the monthly pass must not overwrite a `paid` bill.
4. Marking paid sets `status`, `paidAt`, `paymentMethod`, `paymentRef`, `paymentNote` and
   keeps/sets `proofThumb` / `proofImage` (a payment without a new proof keeps the proof
   already on the bill); `amount`, `dueDate`, `period` and `tenantName` are never changed by
   mark-paid. Undo clears all six back to unpaid/null. Both work for **any stored bill id**
   (`completeMarkPaidBill` / `undoMarkPaidBill`), not only the current period, so a missed
   or late payment can be settled later. Marking an already `paid` bill paid again and
   undoing a bill that is not `paid` are refused without writing anything. Opening the
   current-period mark-paid sheet (`openMarkPaidSheet` via `getOrCreateCurrentBill`)
   creates and persists the current period's unpaid bill when it was missing (nothing for
   a vacant room); the bill-id path never creates a bill.
5. `exportSnapshot()` returns `{version: 1, exportedAt, seeded, rooms, bills}` — rooms
   sorted by `code`, reads inside one transaction.
6. `importSnapshot(data, {replace})` validates `rooms` and `bills` arrays and throws
   `Invalid backup format` otherwise, leaving existing data untouched on failure.
7. `normalizeRoomOnSave` trims fields and empties tenant fields when vacated.
8. Advance payment ("bayar lanjut") only writes bills for a non-vacant room, one bill per
   room/period, never rewrites the `amount` of an existing bill, skips periods that are
   already paid, writes everything in one transaction (no partial writes) and is
   idempotent — see "Advance payment (bayar lanjut)" below.

## Aturan tagihan

The owner's billing rules (2026-12-31):

1. **Only occupied months have bills.** A vacant room never gets a **new** bill: the
   monthly pass (`ensureBillsForCurrentPeriod`), the current-period mark-paid path
   (`openMarkPaidSheet` / `completeMarkPaid` via `getOrCreateCurrentBill`) and the backfill
   all refuse a vacant room and write nothing for it. Bills already stored for past periods
   of a room that later became vacant are **kept** (stored debt): the bill-id path
   (`openMarkPaidBill` / `completeMarkPaidBill` / `undoMarkPaidBill`) only ever operates on
   an existing stored bill, so it still settles that debt — see §3.
2. **Vacating a room keeps payment history.** Saving a room vacant deletes only the current
   period's **unpaid** bill; paid bills and past periods stay (`js/bill-sync.js`).
3. **Late payment.** The owner can mark any past unpaid bill as paid with method, ref, proof
   and date. `openMarkPaidBill(billId)`, `completeMarkPaidBill(billId, payload, state)` and
   `undoMarkPaidBill(billId)` in `js/actions.js` take a **bill id** (`K01_2026-10`); the
   existing code-based `openMarkPaidSheet` / `completeMarkPaid` / `undoMarkPaid` keep working
   for the current-period flow. `completeMarkPaidBill` returns
   `{ ok, bill, message, error }`: `ok: true` with the updated bill on success, `ok: false`
   with `error: 'Tagihan tidak ditemukan'` or `'Tagihan sudah lunas'` (no write) otherwise.
   `undoMarkPaidBill` returns the same envelope, with `error: 'Tagihan belum lunas'` when the
   bill is not paid. Marking paid never changes `amount`. A past bill can still be settled
   after the room is vacated — it is stored debt, and the bill-id path needs only the stored
   bill, not a non-vacant room. The bill-id functions never create a bill and never touch
   `amount`, `dueDate`, `period` or `tenantName`.
   **Stored-data note (current-period path):** opening the current-period mark-paid sheet
   (`openMarkPaidSheet`) calls `getOrCreateCurrentBill`, which **creates and persists
   (`putBill`) the period's unpaid bill** when the room is non-vacant and the bill is
   missing. So merely opening that sheet writes a bill row (earlier builds wrote nothing
   until `completeMarkPaid`); for a vacant room it returns `null` and writes nothing.
   `completeMarkPaid` uses the same helper (same create-then-pay behaviour).
4. **Backfill missing bills ("buat tagihan terlewat").** `js/backfill.js` creates the missing
   bills of one room for an inclusive `YYYY-MM` range (`startPeriod <= endPeriod`, at most
   `MAX_BACKFILL_MONTHS = 24` months, never a month after the current one). Never automatic:
   the owner asks for a range and sees a preview first (`planBackfill` returns the months and
   the candidate unpaid bills; it is pure and writes nothing). Each missing month gets an
   **unpaid** bill with `id` `${roomCode}_${period}`, `amount` `room.rent`, `dueDate`
   `dueDateForPeriod`, `status: 'unpaid'`, all payment/proof fields `null`, and the room's
   `tenantName` snapshot. A month that already has a bill (paid **or** unpaid) is skipped and
   that bill is never modified. Written in ONE IndexedDB transaction
   (`runTransaction`): an error aborts the transaction, so there are no partial writes.
   Idempotent: rerunning the same range creates nothing (`created: 0`, `total: 0`). A vacant
   room or an invalid range returns `{ ok: false }` and writes nothing.
5. **Action contracts.**
   - `backfill-bills` — payload `{ roomCode, startPeriod, endPeriod }`; response
     `{ ok, created, skipped, total, months, error }` where `created` and `skipped` count
     months, `total` is the sum of the amounts of the created bills, `months` lists every
     month of the range, and `error` is `null` on success. Handler: `backfillBills` /
     `ACTION_HANDLERS['backfill-bills']` in `js/actions.js` (= `applyBackfill`).
   - `mark-paid` (and undo) — the bill id (`billId` in the sheet returned by
     `openMarkPaidSheet` / `openMarkPaidBill`) is the key the form submits back to
     `completeMarkPaidBill(billId, payload, state)`; the payload is
     `{ method, paymentRef, proofThumb, proofImage }`.

## Module surface

| module | exports |
|---|---|
| `js/db.js` | `runTransaction`, `getMeta`, `setMeta`, `getAllRooms`, `getRoom`, `putRoom`, `getBill`, `putBill`, `deleteBill`, `getBillsForPeriod`, `getBillsForRoom`, `exportSnapshot`, `deleteBillsForRoom`, `clearAllData`, `importSnapshot` |
| `js/seed.js` | `ensureSeeded`, `completeSetupWizard`, `ensureBillsForCurrentPeriod` |
| `js/actions.js` | `PAYMENT_METHODS`, `openMarkPaidSheet`, `openMarkPaidBill`, `completeMarkPaid`, `completeMarkPaidBill`, `openAttachProofSheet`, `saveAttachedProof`, `undoMarkPaid`, `undoMarkPaidBill`, `backfillBills`, `advancePayment` (`ACTION_HANDLERS['advance-payment']`), `ACTION_HANDLERS`, `buildWaReminder` |
| `js/advance.js` | `MAX_ADVANCE_MONTHS`, `planAdvancePayment`, `applyAdvancePayment` |
| `js/room-model.js` | `isRoomVacant`, `roomDisplayName`, `createEmptyRoom`, `createDefaultRooms`, `normalizeRoomOnSave` |
| `js/utils.js` | `formatRupiah`, `periodKey`, `parsePeriod`, `monthLabel`, `shortDate`, `formatPaidDateTime`, `paymentLabel`, `dueDateForPeriod`, `billId`, `startOfDay`, `diffDays`, `paymentStatus`, `formatPhoneDisplay`, `waPhoneLink`, `escapeHtml` |
| `js/bill-sync.js` | `syncBillAfterRoomSave` |
| `js/backfill.js` | `MAX_BACKFILL_MONTHS`, `planBackfill`, `applyBackfill` |
| `js/export-flow.js` | `EXPORT_MODES`, `BACKUP_NUDGE_DAYS`, `compactSnapshot`, `backupFileName`, `exportResultToast`, `backupStatus`, `backupStatusLine`, `finishExport` |
| `js/storage-info.js` | `PERSIST_GRANTED_TEXT`, `PERSIST_DENIED_TEXT`, `formatStorageBytes`, `requestPersistentStorage`, `readStorageInfo`, `storageUsageLabel`, `storagePersistLabel` |
| `js/update-flow.js` | `UPDATE_AVAILABLE_TEXT`, `UPDATE_RELOAD_LABEL`, `createUpdateFlow` |
| `js/write-guard.js` | `QUOTA_MESSAGE`, `GENERIC_WRITE_MESSAGE`, `isQuotaError`, `writeErrorMessage`, `guardWrite` |
| `js/room-save.js` | `saveRoomEdit` |
| `js/reminders.js` | `REMINDER_WINDOW_DAYS`, `buildTodayReminders` |

## Backup export modes and health

Settings offers two export buttons (no schema change):

- **Ekspor ringkas** (default): same snapshot as `exportSnapshot()` but each bill's
  `proofImage` is omitted; `proofThumb`, every room and every bill stay. File name
  `dahlia-kost-backup-YYYY-MM-DD.json`. Importable: `js/backup.js` validates `proofImage`
  only when present, and a missing `proofImage` is stored as absent (read paths use
  `proofThumb` as fallback).
- **Ekspor lengkap**: the untouched snapshot including `proofImage`. File name
  `dahlia-kost-backup-YYYY-MM-DD-lengkap.json`.

On a successful export (share sheet resolved or download triggered) the app stores
`meta.lastExportAt` (ISO string, best effort — a failed meta write never fails the export),
re-renders the current screen so the Settings backup line/nudge update in the same
session, and only then shows the toast (`finishExport()` in `js/export-flow.js`).
Settings always shows `Terakhir backup: <Hari ini | N hari lalu | Belum pernah>` and the
dashboard shows the same line plus a nudge when there is no backup yet or the last one is
older than 30 days.


## Advance payment (bayar lanjut)

A tenant can pay N consecutive months upfront. Implemented in `js/advance.js`, exposed as
the `advance-payment` action in `js/actions.js`. No schema change and no `DB_VERSION` bump:
it only writes the `bills` shape above (including the optional `tenantName` snapshot).

### Action `advance-payment`

Handler: `advancePayment(payload)` in `js/actions.js`, also mapped as
`ACTION_HANDLERS['advance-payment']`; delegates to `applyAdvancePayment(payload)`.

Payload:

| field | type | notes |
|---|---|---|
| `room` | string \| room object | room `code` or a room record; the stored room is authoritative |
| `months` | number | integer 1..12 consecutive months |
| `startPeriod` | string | `YYYY-MM`, past or future |
| `paidAt` | string (optional) | ISO timestamp; defaults to now |
| `paymentMethod` | string (optional) | defaults to `Transfer` |
| `paymentRef` | string (optional) | trimmed; null when empty |
| `paymentNote` | string (optional) | accepted for symmetry; the stored note is always derived by `paymentLabel()` (`method • ref`, else method) |
| `proofThumb`, `proofImage` | string \| null (optional) | attached to every bill written (one lump payment covers several months) |

Response: `{ok, created, updated, skipped, total, periods, error}` — `created` / `updated` /
`skipped` are bill counts, `total` is the rupiah sum of the bills written (created +
marked-paid; skipped bills add nothing), `periods` is the covered `YYYY-MM` list in order,
`error` is an Indonesian message when `ok` is false (null otherwise).

Rules for each period from `startPeriod` for `months` months, id `${roomCode}_${period}`:

- no bill → create it **paid**: `amount` = `room.rent`, `dueDate` from `room.dueDay`,
  `status` `paid`, `paidAt`, payment fields, proof and the `tenantName` snapshot;
- bill exists `unpaid` → mark paid, keeping its stored `amount` and `dueDate` (history is
  not rewritten) and stamping `paidAt` / payment fields / proof (a proof already on the
  bill is kept when the payload has none);
- bill exists `paid` → skip, untouched, no duplicate.

Validation and safety:

- `months` must be an integer 1..12 and `startPeriod` a valid `YYYY-MM`; invalid input
  returns `ok: false` with an Indonesian error and zero writes.
- The room must exist and be non-vacant (invariant 1). Vacant →
  `{ok: false, error: 'Kamar kosong'}`; unknown → `{ok: false, error: 'Kamar tidak ditemukan'}`;
  both write nothing.
- Reads the room + its bills and writes every changed bill in ONE IndexedDB transaction
  (`runTransaction`). Any failure aborts it: no partial writes.
- Idempotent: rerunning with the same inputs (or different payment details) skips every
  already-paid period → `created: 0, updated: 0, total: 0`.

### Planner `planAdvancePayment({ room, months, startPeriod, today, existingBills, payment })`

Pure — no DOM, no IndexedDB. `existingBills` is the room's stored bill list (matched by
`id`), `today` the reference clock (default `paidAt`), `payment` the optional payment
fields. Returns `{ok, error, actions, periods, created, updated, skipped, total}` where each
action is `{action: 'create' | 'mark-paid' | 'skip', period, id, bill}` and `bill` is the
exact record to store. `applyAdvancePayment` writes the non-skip actions.

## Covered by `tests/flow.test.mjs` (9 flow tests)

seed 10 empty rooms → occupy a room → setup creates the bill with rent + due date →
vacant room has no bill and the current-period mark-paid refuses it → mark paid stores
method/ref/proof →
undo clears it → export round-trips through JSON into a wiped device → malformed import
rejected without touching data → monthly pass keeps a paid bill → WA reminder text/phone.

Plus `tests/bill-sync.test.mjs` (4 flow tests) for the save-room-form → bill sync path
(invariants 1 and 3 above), `tests/backfill.test.mjs` (9 flow tests) for the missing-bill
backfill (months, skip-existing, idempotency, vacant room, invalid ranges, pure planner,
`backfill-bills` action), and `tests/late-payment.test.mjs` (7 flow tests) for marking and
undoing a past bill by bill id (history, undo, double-paid no-op, missing ids, kept proof,
vacated room, current-period path).

Plus `tests/advance.test.mjs` (9 flow tests) for advance payment (bayar lanjut): 3-month
create (amount, due dates, paidAt, ref, proof), skip / mark-paid / create mix with the
stored amount kept, idempotent rerun, vacant and unknown room with zero writes, invalid
`months` / `startPeriod` / `paidAt` rejected without writes, proof on every written bill,
pure planner with year rollover, transaction abort (no partial writes), and the
`ACTION_HANDLERS['advance-payment']` dispatch with the default `paidAt`.

## Known gap — closed

`syncBillAfterRoomSave()` now lives in `js/bill-sync.js` and is covered by
`tests/bill-sync.test.mjs` (4 flow tests): occupying a room creates the current-period
bill, changing `rent`/`dueDay` updates an unpaid bill, a `paid` bill is left untouched, and
clearing the tenant removes the room's bills. `js/app.js` imports it and calls it from the
save-room form handler, so the UI path and the tested path are the same code.
