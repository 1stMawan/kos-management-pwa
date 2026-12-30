# KosKu PWA

Offline-first boarding house billing PWA (10 rooms). Data is stored in **IndexedDB** on the device.

## Features

- **First run wizard** — 10 empty rooms (`K01`–`K10`), set rent and due day per room, then go to the dashboard.
- **Vacant rooms** — a room without a tenant shows as *Kosong*; no bill is generated until a tenant is filled in. Set/clear via the **Kamar kosong** checkbox on the edit screen.
- **Mark paid sheet** — method (BCA/BRI/Mandiri/QRIS/Tunai), optional reference, optional transfer-proof photo (compressed JPEG stored in IndexedDB).
- **Attach proof later** — paid bill without (or with) a photo can add or replace the proof from the detail screen.
- **History** — per-month list of paid bills with proof viewer.
- **Backup** — settings → export/import JSON; “Reset ke 10 kamar kosong” wipes local data to start fresh.

## Local preview

```bash
./scripts/serve.sh
```

Open `http://127.0.0.1:8787` (or the LAN URL shown) on a phone/Safari for PWA install tests.

## Deploy (static hosting)

Upload the repo root (`index.html`, `manifest.webmanifest`, `sw.js`, `icons/`, `js/`) to any static host with **HTTPS** (Cloudflare Pages, Netlify, GitHub Pages, etc.).

### iPhone install

1. Open the HTTPS URL in **Safari**
2. Share → **Add to Home Screen**
3. Open from the home screen icon

### Backup

Settings (tune icon) → **Ekspor Backup** → save JSON to Files/iCloud.

## Design reference

UI based on `design-ref/stitch_kos_management_pwa/` (KosKu Emerald design system).
