# Kosku PWA

Offline-first boarding house billing PWA (10 rooms). Data is stored in **IndexedDB** on the device.

**Live:** https://1stmawan.github.io/kos-management-pwa/

## Features

- **First run wizard** — 10 empty rooms (`K01`–`K10`), set rent and due day per room, then go to the dashboard.
- **Vacant rooms** — a room without a tenant shows as *Kosong*; no bill is generated until a tenant is filled in. Set/clear via the **Kamar kosong** checkbox on the edit screen.
- **Mark paid sheet** — method (BCA/BRI/Mandiri/QRIS/Tunai), optional reference, optional transfer-proof photo (compressed JPEG stored in IndexedDB).
- **Attach proof later** — paid bill without (or with) a photo can add or replace the proof from the detail screen.
- **History** — per-month list of paid bills with proof viewer.
- **Tunggakan** — dashboard section listing unpaid bills from earlier months, including a vacated room's stored debt; tap a row to open the room.
- **Payment date** — the mark-paid and edit-proof sheets take an optional *Tanggal bayar* so a late-recorded payment keeps its real date; leave empty for today.
- **Delete a past unpaid bill** — a mistaken bill (wrong backfill range) can be removed from the room's Tagihan list; paid bills and the current month's bill are protected.
- **Pengeluaran (expenses)** — record expenses (amount, date, note) on the `Pengeluaran` screen; the dashboard shows two numbers for the month — **Masuk** (paid bills) and **Keluar** (expenses). No bookkeeping/balance.
- **Pengaturan umum** — set your own kos name (shown in the header, defaulting to **Kosku**), the number of rooms (1–99; adding creates empty rooms, removing refuses occupied rooms or rooms with bill history), and a logo (≤512×512). Stored per device and carried by backups; the product title, manifest and icon stay Kosku.
- **Backup** — settings → export/import JSON; “Reset ke 10 kamar kosong” wipes local data to start fresh.

## Local preview

```bash
./scripts/serve.sh
```

Open `http://127.0.0.1:8787` (or the LAN URL shown) on a phone/Safari for PWA install tests.

## Test gate

```bash
./test.sh
```

Ends with `test.sh: N pass / M fail`; exit code 0 only when all pass. It checks the
static bundle, serves it once (`curl`) and runs the data-layer flow tests
(`node --test`, real modules over `fake-indexeddb`): seed → occupy room → bill →
mark paid → undo → export backup → wipe → import backup.

Dev-only dependencies, no runtime build step: run `npm install` once for `fake-indexeddb`
plus the Tailwind CLI (`tailwindcss`, `@tailwindcss/forms`). `css/app.css` and the files in
`fonts/` are committed, so the shipped app loads prebuilt CSS and self-hosted fonts — no
CDN and no build step at deploy time. After changing classes or `css/input.css`, rebuild
the CSS with `npm run css`; CI fails when `css/app.css` is stale.
The save-room-form → bill sync path lives in `js/bill-sync.js` and is covered by
`tests/bill-sync.test.mjs`.

## Deploy (static hosting)

Live on **GitHub Pages** (repo `1stMawan/kos-management-pwa`, branch `master`, root). `master` is branch-protected: changes land through a PR (worker branch → PR → review → merge) and every merge deploys.

The repo root (`index.html`, `manifest.webmanifest`, `sw.js`, `icons/`, `js/`) also works on any static host with **HTTPS** (Cloudflare Pages, Netlify, Vercel). All paths are relative so subpath hosting works.

### iPhone install

1. Open the HTTPS URL in **Safari**
2. Share → **Add to Home Screen**
3. Open from the home screen icon

### Android APK

An installable Android build of Kosku lives in `android/` — a WebView shell that
bundles the same PWA assets offline inside the APK (`com.kosku.app`, label `Kosku`).

```bash
bash scripts/build-apk.sh   # -> dist/kosku-1.0.0.apk (debug-signed)
```

See [docs/android-apk.md](docs/android-apk.md) for the build/signing rules, the
version bump rule and the storage caveat (the APK keeps its own IndexedDB; move data
with Settings → Ekspor Backup / Impor Backup).

### Backup

Settings (tune icon) → **Ekspor Backup** → save JSON to Files/iCloud.

## Design reference

UI based on `design-ref/stitch_kos_management_pwa/` (KosKu Emerald design system).
