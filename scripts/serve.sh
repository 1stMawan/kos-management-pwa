#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
PORT="${PORT:-8787}"
echo "Serving KosKu PWA at http://127.0.0.1:${PORT}"
echo "LAN: http://$(hostname -I 2>/dev/null | awk '{print $1}'):${PORT}"
exec python3 -m http.server "$PORT" --bind 0.0.0.0
