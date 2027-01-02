# Data contract — IndexedDB `kosku-emerald`

Everything in the UI reads and writes through the functions in `js/db.js`,
`js/seed.js`, `js/actions.js`. Changing the shape below is a contract change: update this
file in the same PR, bump `DB_VERSION` in `js/db.js` if an existing device needs a
migration, and never break an older export file.

## Stores (DB `kosku-emerald`, version 2)

`DB_VERSION` 1 → 2 in `js/db.js` only adds the `expenses` store (+ its `by_period` index) in
`onupgradeneeded`; existing v1 rooms/bills/meta are untouched (pinned by a real v1→v2 upgrade
test in `tests/expenses.test.mjs`).

### `rooms` — keyPath `code`

| field | type | notes |
|---|---|---|
| `code` | string | `K01` … `K10` |
| `vacant` | boolean | true = no tenant; the room has no current-period bill (paid history survives a vacate) |
| `tenantName` | string | empty when vacant |
| `phone` | string | empty when vacant; digits, 0/62 prefix |
| `rent` | number | rupiah per month, no separators; validated finite and >= 0 on save |
| `dueDay` | number | integer 1..31, validated on save; clamped to the month length when the due date is computed (`dueDateForPeriod`) |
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
| `tenantName` | string | optional snapshot of `room.tenantName` taken when the bill is created (all creation paths: `js/bill-sync.js`, `js/actions.js` `getOrCreateCurrentBill`, `js/seed.js` `ensureBillsForCurrentPeriod`); absent on older bills — no migration. An `unpaid` bill follows the room; a `paid` bill keeps its snapshot forever |
| `amount` | number | rupiah; snapshot of `room.rent` taken when the bill is created (an `unpaid` bill follows the room, a `paid` bill keeps its snapshot) |
| `dueDate` | string | ISO timestamp of `dueDay` in that month; snapshot at creation, refreshed on room save while `unpaid` |
| `status` | `'unpaid'` \| `'paid'` | |
| `paidAt` | string \| null | ISO timestamp when marked paid |
| `paymentMethod` | string \| null | one of the `PAYMENT_METHODS` in `js/actions.js` |
| `paymentRef` | string \| null | trimmed; null when empty |
| `paymentNote` | string \| null | `paymentLabel()`: `method • ref` when both, else method |
| `proofThumb`, `proofImage` | string \| null | data URLs (JPEG), thumb ≤ ~thumb size |

Render paths (`renderHistory`, the mark-paid sheet, the attach-proof sheet, view-proof)
prefer `bill.tenantName`, fall back to the room's `tenantName`, then `roomDisplayName(room)`
(`'Kamar kosong'`).

### `meta` — keyPath `key`

| key | value | notes |
|---|---|---|
| `setupComplete` | boolean | false until the setup wizard is finished |
| `demoData` | boolean | always false for real data |
| `billingPeriod` | string `YYYY-MM` | last period the billing pass ran for |
| `seeded` | boolean | read by `ensureSeeded()` (early return, never lays the 10 default rooms over imported data) and by `exportSnapshot()`; set `true` by `importSnapshot()` |
| `lastExportAt` | string (ISO) | set on every successful backup export (compact or full); read by the Settings/dashboard backup health line — absent on older devices, treated as "Belum pernah" |

### `expenses` — keyPath `id` (added in DB version 2)

| field | type | notes |
|---|---|---|
| `id` | string | `exp_<epochMs>_<rand4>` by default (injectable in tests) |
| `period` | string | `YYYY-MM` (index `by_period`), taken from `date` in local time |
| `date` | string | ISO timestamp of the expense date (`YYYY-MM-DD` → local noon; no future date) |
| `amount` | number | rupiah, finite and > 0 |
| `note` | string | trimmed, `''` when empty — no categories, no balance ledger |
| `createdAt` | string | ISO timestamp when the record was saved |

Only bills describe money coming in; a month shows two numbers — **Masuk** (sum of
`status: 'paid'` bills of that period) and **Keluar** (sum of that period's `expenses`) — via
`buildMonthSummary()`. No net/balance is stored or shown.

## Invariants

1. Bills exist only for rooms that are not vacant; a vacant room has **no** bill for the
   current period. Bills already stored for past periods of a room that later became
   vacant stay (stored debt — "Aturan tagihan" §3) and can still be marked paid by bill id;
   a vacant room never gets a **new** bill. Vacating a room deletes ONLY the current
   period's bill and only when it is still `unpaid`; paid bills and past periods survive.
   The app path calls `deleteBill(id)`; `deleteBillsForRoom` is still exported by
   `js/db.js` but used only by `tests/flow.test.mjs`.
2. At most one bill per room per period, id `${code}_${period}`.
3. `amount`, `dueDate` and `tenantName` are derived from the room (`rent`, `dueDay`,
   `tenantName`) when the bill is created; re-running the monthly pass must not overwrite a
   `paid` bill. Saving a room refreshes `tenantName`, `amount` and `dueDate` on an `unpaid`
   current-period bill and leaves a `paid` bill untouched.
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
5. `exportSnapshot()` returns `{version: 1, exportedAt, seeded, rooms, bills, expenses}` —
   rooms sorted by `code`, `expenses` sorted `date` asc then `id` asc, `seeded` read from
   `meta`, all reads inside one transaction. Snapshot `version` stays 1.
6. `importSnapshot(data, {replace})` validates `rooms` and `bills` arrays and throws
   `Invalid backup format` otherwise, leaving existing data untouched on failure. In the
   same transaction it writes `rooms` / `bills`, writes `data.expenses` when it is an array
   (with `replace: true` the `expenses` store is cleared first, even when the file has no
   `expenses` key — the device mirrors the file) and sets the `meta` keys
   `setupComplete=true`, `demoData=false`, `seeded=true`.
7. `normalizeRoomOnSave` trims fields and empties tenant fields when vacated. It validates
   `rent` (finite, >= 0) and `dueDay` (integer 1–31) and throws an Indonesian error instead
   of clamping; `js/app.js handleSubmit` catches, shows the toast and does not save the
   room (nor sync its bill).
8. `ensureSeeded()` returns early when `seeded === true`, or when `setupComplete === true`
   and rooms exist; it never lays the 10 default rooms over imported data.
9. Advance payment ("bayar lanjut") only writes bills for a non-vacant room, one bill per
   room/period, never rewrites the `amount` of an existing bill, skips periods that are
   already paid, writes everything in one transaction (no partial writes) and is
   idempotent — see "Advance payment (bayar lanjut)" below.
10. Expenses never change bills and bills never change expenses: `addExpense` / `deleteExpense`
    only touch the `expenses` store, and the month summary is always derived
    (`buildMonthSummary`) — no balance is ever stored.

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
   **Payment date (`paidAt`).** `completeMarkPaidBill(billIdStr, payload, state)` honours an
   optional `payload.paidAt`: absent/empty → `now.toISOString()`; valid → stored as that ISO;
   invalid → `{ok:false, bill, message:null, error}` with **no write** (same envelope).
   `completeMarkPaid(code, payload, state)` validates `paidAt` **before** creating a bill and
   throws an Error carrying `userMessage` (surfaced by `guardWrite` → toast, sheet stays
   open). `saveAttachedProof(payload, state)` accepts optional `payload.paidAt` (invalid →
   throws with `userMessage`, no write; absent → stored `paidAt` untouched) and still returns
   the bare string `'Bukti transfer disimpan'`. `openAttachProofSheet` returns
   `paidAt: bill.paidAt || ''`. Parsing lives in `parsePaidAtInput(value, now)` (`js/utils.js`):
   `YYYY-MM-DD` → calendar-checked local noon; other parseable strings/Dates → ISO;
   unparseable → `'Tanggal pembayaran tidak valid'`; later than local 23:59:59.999 of today →
   `'Tanggal pembayaran tidak boleh di masa depan'` (constants `INVALID_PAID_AT_ERROR`,
   `FUTURE_PAID_AT_ERROR`). `writeErrorMessage(err)` (`js/write-guard.js`) returns a non-empty
   `err.userMessage` verbatim before the quota/generic mapping.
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
   - `delete-unpaid-bill` — `deleteUnpaidBill(billIdStr)` (also `deleteUnpaidBillAction(payload)`
     and `ACTION_HANDLERS['delete-unpaid-bill']`; payload `{ billId }` or a bare string)
     returns `{ ok, bill, message, error }`. Refusals with **no write**: missing →
     `'Tagihan tidak ditemukan'`; paid → `'Tagihan sudah lunas — batalkan status lunas dulu'`;
     current period → `'Tagihan bulan ini tidak bisa dihapus'`. A past-period `unpaid` bill
     (even of a vacant room — stored debt) is removed with `deleteBill(id)`; success message
     `Tagihan <Bulan YYYY> dihapus`. Paid bills and the current-period bill are never deleted.
   - `mark-paid` (and undo) — the bill id (`billId` in the sheet returned by
     `openMarkPaidSheet` / `openMarkPaidBill`) is the key the form submits back to
     `completeMarkPaidBill(billId, payload, state)`; the payload is
     `{ method, paymentRef, proofThumb, proofImage }`.

## Backup validation (`js/backup.js`)

`validateSnapshot` and `parseBackupText` return `{ok, errors, summary}` with a closed set of
error codes (`NOT_JSON`, `NOT_OBJECT`, `MISSING_ARRAYS`, `UNSUPPORTED_VERSION`,
`ROOM_INVALID`, `ROOM_DUPLICATE`, `BILL_INVALID`, `BILL_DUPLICATE`, `BILL_ORPHAN`,
`EXPENSE_INVALID`, `EXPENSE_DUPLICATE`), every message in Indonesian.

`validateSnapshot` field-checks each bill when the field is present; all failures use code
`BILL_INVALID`:

- `period` matches `^\d{4}-(0[1-9]|1[0-2])$`
- `id` equals `${roomCode}_${period}`
- `status` is `paid` or `unpaid`
- `amount` is a finite number >= 0
- `dueDate` is a parseable date string
- `proofThumb` / `proofImage` are null, empty, or a `data:` URL
- `tenantName` is a string

`expenses` is **optional** in a snapshot (older files without the key stay valid). When the
key is present it must be an array — otherwise `EXPENSE_INVALID`
(`'Daftar pengeluaran (expenses) harus berupa array.'`); each entry must be a plain object with
a non-empty string `id` (`EXPENSE_INVALID`, `Data pengeluaran ke-N tidak valid: id wajib diisi.`),
a unique id (`EXPENSE_DUPLICATE`, `ID pengeluaran "<id>" muncul lebih dari sekali di backup.`),
and — when present — `period` matching `YYYY-MM`, a parseable `date`, a finite `amount` >= 0
and a string `note` (violations → `EXPENSE_INVALID`). `summary` gains `expenseCount` (0 when
absent). `js/import-flow.js` maps the two codes in `IMPORT_ERROR_TITLES`
(`'Data pengeluaran di backup rusak'`, `'Ada pengeluaran ganda di backup'`) and
`importSuccessMessage(summary)` appends `, N pengeluaran` only when `expenseCount > 0`.

Compact v1 backups with `proofImage` absent (and `proofThumb` kept) remain valid;
`BACKUP_VERSION` stays 1. `MAX_BACKUP_BYTES` is 25 MiB, enforced by `checkBackupSize` /
`planImport` in `js/import-flow.js` before the text is parsed.

## Module surface

| module | exports |
|---|---|
| `js/actions.js` | `PAYMENT_METHODS`, `openMarkPaidSheet`, `openMarkPaidBill`, `completeMarkPaidBill`, `completeMarkPaid`, `openAttachProofSheet`, `saveAttachedProof`, `undoMarkPaidBill`, `undoMarkPaid`, `deleteUnpaidBill`, `deleteUnpaidBillAction`, `advancePayment` (`ACTION_HANDLERS['advance-payment']`), `backfillBills` (`ACTION_HANDLERS['backfill-bills']`), `ACTION_HANDLERS` (also `delete-unpaid-bill`), `addExpense`, `deleteExpense`, `buildWaReminder` |
| `js/advance-ui.js` | `ADVANCE_DEFAULT_MONTHS`, `ADVANCE_MIN_MONTHS`, `ADVANCE_MAX_MONTHS`, `ADVANCE_DEFAULT_METHOD`, `ADVANCE_YEARS_BACK`, `ADVANCE_YEARS_AHEAD`, `monthName`, `isoDateLocal`, `isValidIsoDate`, `paidAtFromDate`, `createAdvanceForm`, `createAdvanceSheet`, `advanceYearOptions`, `applyAdvanceChange`, `advanceSummary`, `advancePayload`, `advanceSuccessMessage`, `submitAdvance` |
| `js/advance.js` | `MAX_ADVANCE_MONTHS`, `planAdvancePayment`, `applyAdvancePayment` |
| `js/app.js` | (DOM entry point — no exports; routing, click/submit handlers, render loop) |
| `js/arrears.js` | `buildArrears`, `arrearsLine` |
| `js/backfill.js` | `MAX_BACKFILL_MONTHS`, `planBackfill`, `applyBackfill` |
| `js/backup.js` | `BACKUP_VERSION` (`1`), `MAX_BACKUP_BYTES`, `validateSnapshot`, `parseBackupText` |
| `js/bill-sync.js` | `syncBillAfterRoomSave` |
| `js/billing-view.js` | `periodLabel`, `sortBillsNewestFirst`, `tagihanRow`, `tagihanRows`, `backfillMonthOptions`, `backfillDefaults`, `backfillPreview`, `backfillOffer`, `backfillToastMessage`, `vacateConfirmMessage`, `markPaidPeriodLabel` |
| `js/db.js` | `runTransaction`, `getMeta`, `setMeta`, `getAllRooms`, `getRoom`, `putRoom`, `getBill`, `putBill`, `deleteBill`, `getBillsForPeriod`, `getAllBills`, `getBillsForRoom`, `getExpensesForPeriod`, `getAllExpenses`, `putExpense`, `deleteExpense`, `exportSnapshot`, `deleteBillsForRoom`, `clearAllData`, `importSnapshot` |
| `js/expenses.js` | `INVALID_AMOUNT_ERROR`, `INVALID_DATE_ERROR`, `FUTURE_DATE_ERROR`, `INVALID_PERIOD_ERROR`, `validateExpenseInput`, `createExpense`, `buildMonthSummary` |
| `js/export-flow.js` | `EXPORT_MODES`, `BACKUP_NUDGE_DAYS`, `compactSnapshot`, `backupFileName`, `exportResultToast`, `backupStatus`, `backupStatusLine`, `finishExport` |
| `js/import-flow.js` | `FILE_TOO_LARGE`, `IMPORT_ERROR_TITLES`, `formatBytes`, `checkBackupSize`, `planImport`, `importSuccessMessage`, `exportToastMessage`, `exportedAtLabel` |
| `js/media.js` | `validateProofDataUrl`, `prepareProofImages` — empty/non-image canvas output (`''`, `data:,`) throws an Indonesian error; the caller shows the toast |
| `js/reminders.js` | `REMINDER_WINDOW_DAYS`, `buildTodayReminders` |
| `js/render-setup.js` | `renderSetup` |
| `js/render.js` | `renderDashboard`, `renderHistory`, `todayLocalDate`, `renderExpenses`, `renderDetail`, `renderEdit`, `renderKelola`, `renderOverlay` |
| `js/room-model.js` | `isRoomVacant`, `roomDisplayName`, `createEmptyRoom`, `createDefaultRooms`, `normalizeRoomOnSave` |
| `js/room-save.js` | `saveRoomEdit` |
| `js/seed.js` | `ensureSeeded`, `completeSetupWizard`, `ensureBillsForCurrentPeriod` |
| `js/shell.js` | `shellHeader` |
| `js/storage-info.js` | `PERSIST_GRANTED_TEXT`, `PERSIST_DENIED_TEXT`, `formatStorageBytes`, `requestPersistentStorage`, `readStorageInfo`, `storageUsageLabel`, `storagePersistLabel` |
| `js/sw-status.js` | `STATUS_CACHE`, `STATUS_KEY`, `readShellStatus`, `shellStatusLabel` |
| `js/update-flow.js` | `UPDATE_AVAILABLE_TEXT`, `UPDATE_RELOAD_LABEL`, `createUpdateFlow` |
| `js/utils.js` | `formatRupiah`, `pad2`, `periodKey`, `parsePeriod`, `monthLabel`, `shortDate`, `formatPaidDateTime`, `paymentLabel`, `dueDateForPeriod`, `billId`, `startOfDay`, `diffDays`, `paymentStatus`, `INVALID_PAID_AT_ERROR`, `FUTURE_PAID_AT_ERROR`, `parsePaidAtInput`, `formatPhoneDisplay`, `waPhoneLink`, `escapeHtml` |
| `js/write-guard.js` | `QUOTA_MESSAGE`, `GENERIC_WRITE_MESSAGE`, `isQuotaError`, `writeErrorMessage`, `guardWrite` |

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

## Tunggakan (arrears)

`js/arrears.js` (pure, no DOM/IndexedDB) turns stored bills into the dashboard "Tunggakan"
section — unpaid bills of **past periods**, including a vacated room's stored debt:

- `buildArrears({ rooms = [], bills = [], currentPeriod, today = new Date() })` →
  `{ ok, error, total, count, rooms: [{ code, tenantName, vacant, total, count, oldestPeriod,
  items: [{ id, period, periodLabel, amount, dueDate, daysLate }] }] }`. Counts every bill
  with `status === 'unpaid'` and `period < currentPeriod` whose room exists in `rooms`
  (orphan bills skipped; vacant rooms included). `currentPeriod` defaults to
  `periodKey(today)`; invalid → `{ ok:false, error:'Periode tidak valid', total:0, count:0,
  rooms:[] }`. Per room: `items` newest first, `periodLabel = monthLabel(...)`,
  `daysLate = max(0, diffDays(today, dueDate))` (0 when unparseable), `tenantName` from the
  newest counted bill's snapshot → `room.tenantName` → `roomDisplayName(room)`,
  `vacant = isRoomVacant(room)`. Rooms sorted by `total` desc then `code`. Pure: no writes.
- `arrearsLine(arrears)` → `null` when `!ok` or no rooms, else
  `Tunggakan: Rp <total> dari <N> kamar` (+ ` (<V> kamar kosong)` when a counted room is vacant).

`js/db.js` exposes `getAllBills()` (readonly, every bill, sorted `period` asc then `roomCode`
asc) — the only all-periods read besides `exportSnapshot()`. The dashboard renders the section
only when `arrears.ok && arrears.rooms.length > 0`, between the Pemasukan card and the status
filter chips, with text-only 44px rows (`data-action="open-detail" data-code="..."`).

## Pengeluaran (expenses)

Simple expense recorder (owner request 2027-01-02): no bookkeeping, no categories, no balance.
The month view shows two numbers only — **Masuk** (paid bills of the period) and **Keluar**
(expenses of the period).

- `js/expenses.js` (pure): `validateExpenseInput({ amount, date, note }, now)` →
  `{ ok, error, values }` with frozen errors `'Jumlah pengeluaran harus lebih dari 0'`,
  `'Tanggal pengeluaran tidak valid'`, `'Tanggal pengeluaran tidak boleh di masa depan'`
  (constants `INVALID_AMOUNT_ERROR`, `INVALID_DATE_ERROR`, `FUTURE_DATE_ERROR`,
  `INVALID_PERIOD_ERROR`); `values = { amount, date(ISO), period(YYYY-MM), note }`.
  `createExpense(input, { now, id })` → `{ ok, expense, error }`, `expense = { id, period,
  date, amount, note, createdAt }` (default id `exp_<epochMs>_<rand4>`).
  `buildMonthSummary({ bills, expenses, period })` → `{ ok, error, income, expense,
  incomeLabel, expenseLabel, expenseCount }` where `income` = sum of `amount` of bills with
  that `period` and `status === 'paid'` and `expense` = sum of `amount` of that period's
  expenses; invalid period → `ok:false, error:'Periode tidak valid'`. No net/balance field.
- `js/actions.js`: `addExpense(payload)` → `{ ok, expense, message, error }` (success
  `'Pengeluaran dicatat'`; invalid → `ok:false` + error, no write) and `deleteExpense(id)` →
  `'Pengeluaran dihapus'` / error `'Pengeluaran tidak ditemukan'`. Neither is in
  `ACTION_HANDLERS` — `js/app.js` calls them directly.
- `js/db.js`: store `expenses` (see Stores); `getExpensesForPeriod(period)`,
  `getAllExpenses()` (date asc, id asc), `putExpense(expense)`, `deleteExpense(id)`;
  `clearAllData()` clears `expenses` too.
- UI: the dashboard Pemasukan card shows a two-column stat row `Masuk` / `Keluar` (current
  period, values from `buildMonthSummary`) and a text button `Lihat pengeluaran`
  (`data-action="open-expenses"` → `#/pengeluaran`). `#/pengeluaran` renders
  `renderExpenses(appEl, state)` (`state.expensePeriod` default current period; month
  prev/next `expense-month-prev` / `expense-month-next`; summary from `buildMonthSummary`;
  `Tambah pengeluaran` → overlay `state.expenseForm` titled `Catat pengeluaran` with
  `amount` / `date` / `note` fields, `confirm-expense`, `close-expense-form`; per-row
  `data-action="delete-expense" data-id="..."`; empty month `Belum ada pengeluaran bulan ini`).

## Test inventory (233 flow tests across 29 test files — `FLOW_FLOOR=233`)

`tests/flow.test.mjs` covers the end-to-end core flows:

seed 10 empty rooms → occupy a room → setup creates the bill with rent + due date →
vacant room has no current bill and mark-paid refuses it → mark paid stores method/ref/proof →
undo clears it → export round-trips through JSON into a wiped device → malformed import
rejected without touching data → monthly pass keeps a paid bill → WA reminder text/phone.

The full suite on `master`: 233 flow tests across 29 test files (`FLOW_FLOOR=233` in `test.sh`).

| test file | tests | coverage |
|---|---|---|
| `tests/flow.test.mjs` | 9 | end-to-end flows above |
| `tests/bill-sync.test.mjs` | 6 | save-room-form → bill sync: occupying creates the current-period bill, changing `rent`/`dueDay` updates an unpaid bill, a `paid` bill is untouched, clearing the tenant deletes the current unpaid bill, vacating keeps paid history and past periods, vacating a room whose current bill is paid deletes nothing |
| `tests/bill-history.test.mjs` | 5 | tenant snapshot on every bill-creation path; a `paid` bill keeps the old tenant name after re-let/vacate; `renderHistory` prefers the snapshot and falls back to the room; legacy paid bills without a snapshot still render after a vacate; `openMarkPaidSheet` snapshot and fallback |
| `tests/advance.test.mjs` | 9 | advance payment (bayar lanjut): 3-month create (amount, due dates, paidAt, ref, proof), skip / mark-paid / create mix with the stored amount kept, idempotent rerun, vacant and unknown room with zero writes, invalid `months` / `startPeriod` / `paidAt` rejected without writes, proof on every written bill, pure planner with year rollover, transaction abort (no partial writes), `ACTION_HANDLERS['advance-payment']` dispatch with default `paidAt` |
| `tests/backfill.test.mjs` | 9 | missing-bill backfill: 3 missing months created as unpaid bills with room rent and due dates, existing paid/unpaid bills untouched, idempotent rerun, vacant room and invalid ranges / unwritten periods refused with zero writes, exactly `MAX_BACKFILL_MONTHS` accepted, unknown room / non-object payload rejected, pure `planBackfill` preview, `backfill-bills` action dispatch (payload/response) |
| `tests/late-payment.test.mjs` | 7 | marking and undoing a past bill by bill id: paid bill shows up in history, undo clears the six payment fields, double-paid no-op, missing ids and undoing an unpaid bill refused without writes, a payment without new proof keeps the stored proof, a past bill is still payable after the room is vacated, current-period path via `completeMarkPaid` / `undoMarkPaid` |
| `tests/backup.test.mjs` | 19 | frozen constants; valid snapshot and `parseBackupText` (valid, BOM, truncated/non-JSON); `NOT_OBJECT`, `MISSING_ARRAYS`, `UNSUPPORTED_VERSION`, `ROOM_INVALID`, `ROOM_DUPLICATE`, `BILL_INVALID`, `BILL_DUPLICATE`, `BILL_ORPHAN`; collecting every problem; poisoned bill fields → `BILL_INVALID` with Indonesian messages; id vs `roomCode_period` mismatch; compact v1 backup without `proofImage` accepted |
| `tests/import-flow.test.mjs` | 9 | size gate before parsing; broken JSON → `NOT_JSON`; unsupported version code; every error code has an Indonesian title; valid export plans a confirmation and only confirmed data is imported; toasts quote counts/size and warn on oversized exports; poisoned backup rejected by `planImport` leaving data untouched; import into an empty device sets the meta keys and keeps exactly the imported rooms; compact v1 backup without `proofImage` imports with the thumb kept |
| `tests/media.test.mjs` | 3 | `validateProofDataUrl` accepts image data URLs, rejects empty/non-image; `prepareProofImages` returns thumb + full; throws an Indonesian error instead of storing an empty canvas image |
| `tests/room-input.test.mjs` | 3 | `normalizeRoomOnSave` rejects invalid rent (Indonesian error, accepts 0 or more) and `dueDay` outside integer 1–31; invalid form values leave the saved room unchanged and a valid form still saves |
| `tests/a11y.test.mjs` | 5 | dashboard settings/filter chips and history month chips/arrows are 44px targets with labels; detail / edit / kelola / setup back buttons labelled 44px targets; edit and setup inputs keep the focus ring; every overlay sheet close button carries `aria-label="Tutup"`, a 44px target and an `aria-hidden` icon |
| `tests/sw-status.test.mjs` | 4 | `shellStatusLabel` reports a completed shell with cached/total counts and cache name, names the failed entries, and handles a missing status without throwing; `readShellStatus` returns null without the Cache API and exposes `STATUS_CACHE` / `STATUS_KEY` |
| `tests/advance-ui.test.mjs` | 9 | advance payment sheet: form defaults/validation, year options, live summary, payload, submit + dispatch |
| `tests/billing-ui.test.mjs` | 11 | Tagihan list rows + capabilities, late payment by bill id, backfill preview/confirm, vacate confirm |
| `tests/backup-compat.test.mjs` | 9 | golden fixtures v1 full / compact (no `proofImage`) / legacy (no `tenantName`, no proof keys) validate + import; poisoned copy refused before the device; minimal old bill validates; `version: 2` refused |
| `tests/export-flow.test.mjs` | 9 | compact snapshot, backup file names, export toasts, backup status/nudge, `finishExport` ordering |
| `tests/render.test.mjs` | 17 | render layer over real modules: dashboard (vacant/unpaid/paid cards, totals, filters, reminders, backup nudge, escaping), detail, history, edit, kelola, every overlay |
| `tests/arrears.test.mjs` | 8 | Tunggakan data core: past unpaid per room, current/paid/future excluded, vacant stored debt with name fallback, orphans skipped, sort, `daysLate`, `arrearsLine`, `getAllBills` |
| `tests/arrears-ui.test.mjs` | 7 | dashboard Tunggakan section: hidden when empty, rows/labels/totals, escaping, 44px buttons, icon-only count still 1 |
| `tests/paid-at.test.mjs` | 13 | `parsePaidAtInput` rules, mark-paid/attach-proof `paidAt` honoured + refusals, `userMessage` through `guardWrite`, `openAttachProofSheet.paidAt` |
| `tests/paid-at-ui.test.mjs` | 8 | Tanggal bayar inputs in mark-paid + attach-proof sheets, prefilled `YYYY-MM-DD`, payload wiring, stored date integration |
| `tests/delete-unpaid.test.mjs` | 8 | `deleteUnpaidBill` refusals (missing / paid / current period), past + vacant debt deleted, `ACTION_HANDLERS['delete-unpaid-bill']` |
| `tests/delete-bill-ui.test.mjs` | 6 | `tagihanRow.canDelete` flags, Hapus button markup + 44px, flow: delete then detail re-render |
| `tests/expenses.test.mjs` | 13 | expenses validation/create/summary, `addExpense`/`deleteExpense`, DB v1→v2 upgrade, export/import round trip, `EXPENSE_INVALID`/`EXPENSE_DUPLICATE`, `importSuccessMessage` |
| `tests/expenses-ui.test.mjs` | 10 | dashboard Masuk/Keluar rows, `#/pengeluaran` screen, month nav, expense sheet overlay, escaping, add/delete flow |
| `tests/reminders.test.mjs` | 4 | `buildTodayReminders`: window, ordering, vacant/paid excluded, snapshot name |
| `tests/storage-info.test.mjs` | 4 | storage labels, persistent-storage request, usage/persist text |
| `tests/update-flow.test.mjs` | 4 | SW update banner flow (hadController, reload, dismiss, status) |
| `tests/write-guard.test.mjs` | 5 | quota detection, messages, `guardWrite` keeps state on failure, retry, `userMessage` passthrough |

## Known gap — closed

`syncBillAfterRoomSave()` now lives in `js/bill-sync.js` and is covered by
`tests/bill-sync.test.mjs` (6 flow tests) plus `tests/bill-history.test.mjs` (5 flow
tests): occupying a room creates the current-period bill with a `tenantName` snapshot,
changing `rent`/`dueDay` updates an unpaid bill, a `paid` bill is left untouched, and
vacating a room deletes only the current period's unpaid bill — paid bills and past
periods survive. `js/app.js` imports it and calls it from the save-room form handler, so
the UI path and the tested path are the same code.
