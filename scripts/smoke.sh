#!/usr/bin/env bash
# Post-deploy smoke: the live GitHub Pages site serves the app shell and its assets.
# Prints "smoke.sh: N pass / M fail"; exit 0 only when every check passes.
# Override the target with SMOKE_URL=... to smoke another host.
set -uo pipefail

URL="${SMOKE_URL:-https://1stmawan.github.io/kos-management-pwa}"
PASS=0
FAIL=0
ok()  { PASS=$((PASS + 1)); echo "ok   - $1"; }
bad() { FAIL=$((FAIL + 1)); echo "FAIL - $1"; }

fetch_has() { # fetch_has <label> <path> <fixed-string>
  local label="$1" path="$2" needle="$3" body
  if body="$(curl -fsS --max-time 20 "${URL}${path}" 2>/dev/null)" && grep -qF -- "$needle" <<<"$body"; then
    ok "$label"
  else
    bad "$label"
  fi
}

fetch_has "index.html serves the app shell"  /                    "Dahlia Kost"
fetch_has "index.html loads js/app.js"       /                    "js/app.js"
fetch_has "manifest served"                  /manifest.webmanifest "Dahlia Kost"
fetch_has "service worker served"            /sw.js               "CACHE"
fetch_has "app.js exports setup wizard"      /js/app.js           "completeSetupWizard"
fetch_has "db.js exports exportSnapshot"     /js/db.js            "exportSnapshot"
fetch_has "test.sh shipped at repo root"    /test.sh             "test.sh:"

echo "smoke.sh: ${PASS} pass / ${FAIL} fail"
[ "$FAIL" -eq 0 ]
