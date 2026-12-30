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

## Invariants

1. Bills exist only for rooms that are not vacant; a vacant room has **no** bill for the
   current period.
2. At most one bill per room per period, id `${code}_${period}`.
3. `amount` and `dueDate` are derived from the room (`rent`, `dueDay`) when the bill is
   created; re-running the monthly pass must not overwrite a `paid` bill.
4. Marking paid sets `status`, `paidAt`, `paymentMethod`, `paymentRef`, `paymentNote` and
   keeps/sets `proofThumb` / `proofImage`. Undo clears all six back to unpaid/null.
5. `exportSnapshot()` returns `{version: 1, exportedAt, seeded, rooms, bills}` — rooms
   sorted by `code`, reads inside one transaction.
6. `importSnapshot(data, {replace})` validates `rooms` and `bills` arrays and throws
   `Invalid backup format` otherwise, leaving existing data untouched on failure.
7. `normalizeRoomOnSave` trims fields and empties tenant fields when vacated.

## Module surface

| module | exports |
|---|---|
| `js/db.js` | `getMeta`, `setMeta`, `getAllRooms`, `getRoom`, `putRoom`, `getBill`, `putBill`, `getBillsForPeriod`, `getBillsForRoom`, `exportSnapshot`, `deleteBillsForRoom`, `clearAllData`, `importSnapshot` |
| `js/seed.js` | `ensureSeeded`, `completeSetupWizard`, `ensureBillsForCurrentPeriod` |
| `js/actions.js` | `PAYMENT_METHODS`, `openMarkPaidSheet`, `completeMarkPaid`, `openAttachProofSheet`, `saveAttachedProof`, `undoMarkPaid`, `buildWaReminder` |
| `js/room-model.js` | `isRoomVacant`, `roomDisplayName`, `createEmptyRoom`, `createDefaultRooms`, `normalizeRoomOnSave` |
| `js/utils.js` | `formatRupiah`, `periodKey`, `parsePeriod`, `monthLabel`, `shortDate`, `formatPaidDateTime`, `paymentLabel`, `dueDateForPeriod`, `billId`, `startOfDay`, `diffDays`, `paymentStatus`, `formatPhoneDisplay`, `waPhoneLink`, `escapeHtml` |
| `js/bill-sync.js` | `syncBillAfterRoomSave` |

## Covered by `tests/flow.test.mjs` (9 flow tests)

seed 10 empty rooms → occupy a room → setup creates the bill with rent + due date →
vacant room has no bill and mark-paid refuses it → mark paid stores method/ref/proof →
undo clears it → export round-trips through JSON into a wiped device → malformed import
rejected without touching data → monthly pass keeps a paid bill → WA reminder text/phone.

Plus `tests/bill-sync.test.mjs` (4 flow tests) for the save-room-form → bill sync path
(invariants 1 and 3 above).

## Known gap — closed

`syncBillAfterRoomSave()` now lives in `js/bill-sync.js` and is covered by
`tests/bill-sync.test.mjs` (4 flow tests): occupying a room creates the current-period
bill, changing `rent`/`dueDay` updates an unpaid bill, a `paid` bill is left untouched, and
clearing the tenant removes the room's bills. `js/app.js` imports it and calls it from the
save-room form handler, so the UI path and the tested path are the same code.
