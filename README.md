# Dahlia Kost PWA

Offline-first boarding house billing PWA (10 rooms). Data is stored in **IndexedDB** on the device.

**Live:** https://1stmawan.github.io/kos-management-pwa/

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

Live on **GitHub Pages** (repo `1stMawan/kos-management-pwa`, branch `master`, root). Pushes to `master` deploy automatically.

The repo root (`index.html`, `manifest.webmanifest`, `sw.js`, `icons/`, `js/`) also works on any static host with **HTTPS** (Cloudflare Pages, Netlify, Vercel). All paths are relative so subpath hosting works.

### iPhone install

1. Open the HTTPS URL in **Safari**
2. Share → **Add to Home Screen**
3. Open from the home screen icon

### Backup

Settings (tune icon) → **Ekspor Backup** → save JSON to Files/iCloud.

## Design reference

UI based on `design-ref/stitch_kos_management_pwa/` (KosKu Emerald design system).
