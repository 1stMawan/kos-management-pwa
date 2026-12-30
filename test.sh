#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"

required=(
  index.html
  manifest.webmanifest
  sw.js
  js/app.js
  js/db.js
  js/render.js
  js/render-setup.js
  js/room-model.js
  icons/icon-192.png
)

for f in "${required[@]}"; do
  test -f "$f" || { echo "missing: $f"; exit 1; }
done

PORT="${PORT:-8799}"
python3 -m http.server "$PORT" --bind 127.0.0.1 &
PID=$!
cleanup() { kill "$PID" 2>/dev/null || true; }
trap cleanup EXIT

sleep 0.4
body="$(curl -fsS "http://127.0.0.1:${PORT}/index.html")"
echo "$body" | grep -q 'Dahlia Kost'
echo "$body" | grep -q 'js/app.js'

curl -fsS "http://127.0.0.1:${PORT}/manifest.webmanifest" | grep -q 'Dahlia Kost'
curl -fsS "http://127.0.0.1:${PORT}/js/app.js" | grep -q 'completeSetupWizard'
curl -fsS "http://127.0.0.1:${PORT}/js/room-model.js" | grep -q 'isRoomVacant'
curl -fsS "http://127.0.0.1:${PORT}/js/render.js" | grep -q 'vacantCard'

echo "OK: static PWA bundle looks good on port ${PORT}"
