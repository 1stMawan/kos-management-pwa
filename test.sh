#!/usr/bin/env bash
# Kosku gate: static bundle checks, served-bundle smoke, headless flow tests.
# First line is the machine-readable summary: "test.sh: N pass / M fail".
# Exit 0 only when every check passes. No network, no browser, no machine-local paths.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"

PASS=0
FAIL=0
# Flow-test floor: bump when you add tests. A merge that lowers it fails the gate.
FLOW_FLOOR=270
ok()  { PASS=$((PASS + 1)); echo "ok   - $1"; }
bad() { FAIL=$((FAIL + 1)); echo "FAIL - $1"; }
check() { # check <name> <command...>
  local name="$1"; shift
  if "$@" >/dev/null 2>&1; then ok "$name"; else bad "$name"; fi
}
http_has() { # http_has <label> <path> <fixed-string>
  local label="$1" path="$2" needle="$3" body
  if body="$(curl -fsS "http://127.0.0.1:${PORT}${path}" 2>/dev/null)" && grep -qF -- "$needle" <<<"$body"; then
    ok "$label"
  else
    bad "$label"
  fi
}

# 1. Static bundle -----------------------------------------------------------
for f in index.html manifest.webmanifest sw.js css/app.css \
         js/app.js js/db.js js/render.js js/render-setup.js js/room-model.js \
         js/actions.js js/utils.js js/seed.js js/backup.js js/import-flow.js js/sw-status.js \
         js/general-settings.js js/export-flow.js js/expenses.js \
         js/advance.js \
         js/advance-ui.js \
         js/backfill.js js/billing-view.js \
         icons/icon-192.png icons/icon-512.png; do
  check "file present: $f" test -f "$f"
done

# 2. Served bundle (paths, SW registration hook, manifest) -------------------
PORT="${PORT:-8799}"
python3 -m http.server "$PORT" --bind 127.0.0.1 >/dev/null 2>&1 &
SERVER_PID=$!
trap 'kill "$SERVER_PID" 2>/dev/null || true' EXIT
sleep 0.4

http_has "index.html serves the app shell" /index.html "Kosku"
http_has "index.html loads js/app.js"      /index.html "js/app.js"
http_has "manifest served"                 /manifest.webmanifest "Kosku"
http_has "app.js exports setup wizard"     /js/app.js "completeSetupWizard"
http_has "room-model.js exports vacancy"   /js/room-model.js "isRoomVacant"
http_has "render.js renders vacant cards"  /js/render.js "vacantCard"
http_has "backup.js exports validator"     /js/backup.js "validateSnapshot"
http_has "general-settings.js exports settings API" /js/general-settings.js "saveRoomCount"
http_has "advance.js exports planner"      /js/advance.js "planAdvancePayment"
http_has "advance-ui.js exports summary"  /js/advance-ui.js "advanceSummary"
http_has "actions.js handles advance"      /js/actions.js "advance-payment"
http_has "render.js renders advance entry"  /js/render.js "open-advance"
http_has "app.js dispatches advance sheet"  /js/app.js "confirm-advance"
http_has "backfill.js exports planner"     /js/backfill.js "planBackfill"
http_has "billing-view.js exports preview" /js/billing-view.js "backfillPreview"
http_has "actions.js handles backfill"     /js/actions.js "backfill-bills"
http_has "sw.js precaches backfill.js"     /sw.js "backfill.js"
http_has "service worker served"           /sw.js "CACHE"
http_has "index.html loads prebuilt css"   /index.html "css/app.css"
http_has "sw.js precaches the shell css"   /sw.js "css/app.css"
check "index.html has no third-party render deps" bash -c '! grep -qE "https://(cdn\.tailwindcss\.com|fonts\.googleapis\.com|fonts\.gstatic\.com)" index.html'
check "self-hosted icon font present" test -f fonts/material-symbols-outlined.woff2

# Doc drift guard: docs/contract.md must name every js module and every flow test file.
undoc_modules="$(for f in js/*.js; do grep -qF -- "$f" docs/contract.md || printf '%s ' "$f"; done)"
if [ -z "$undoc_modules" ]; then ok "every js module is documented in docs/contract.md"; else bad "js modules missing from docs/contract.md: $undoc_modules"; fi
undoc_tests="$(for f in tests/*.test.mjs; do grep -qF -- "$f" docs/contract.md || printf '%s ' "$f"; done)"
if [ -z "$undoc_tests" ]; then ok "every flow test file is documented in docs/contract.md"; else bad "flow test files missing from docs/contract.md: $undoc_tests"; fi

# Every same-origin entry of sw.js PRECACHE must exist: a missing file fails the install.
missing="$(awk '/const PRECACHE = \[/{f=1;next} f&&/^\];/{f=0} f' sw.js | grep -oE "'[^']+'" | tr -d "'" | while read -r entry; do
  case "$entry" in
    ./ | http*) continue ;;
  esac
  [ -f "$entry" ] || printf '%s ' "$entry"
done)"
if [ -z "$missing" ]; then ok "every local sw.js PRECACHE entry exists"; else bad "sw.js precaches missing files: $missing"; fi

# 3. Flow tests (data layer over fake-indexeddb) -----------------------------
if ! command -v node >/dev/null 2>&1; then
  bad "flow tests: node not installed"
elif [ ! -d node_modules/fake-indexeddb ]; then
  bad "flow tests: dev dependency missing (run: npm install)"
else
  TAP="$(node --test --test-reporter=tap tests/*.test.mjs 2>&1)"
  T_PASS="$(grep -E '^# pass [0-9]+$' <<<"$TAP" | tail -1 | awk '{print $3}')"
  T_FAIL="$(grep -E '^# fail [0-9]+$' <<<"$TAP" | tail -1 | awk '{print $3}')"
  T_PASS="${T_PASS:-0}"; T_FAIL="${T_FAIL:-0}"
  PASS=$((PASS + T_PASS)); FAIL=$((FAIL + T_FAIL))
  if [ "$T_FAIL" -gt 0 ] || [ "$T_PASS" -eq 0 ]; then
    echo "FAIL - flow tests: ${T_PASS} pass / ${T_FAIL} fail"
    # Print the failing test block (name + YAML diagnostic), capped at 25 lines
    while read -r ln; do
      sed -n "${ln},$((ln + 25))p" <<<"$TAP" | sed 's/^/       /'
    done < <(grep -n '^not ok ' <<<"$TAP" | cut -d: -f1)
  elif [ "$T_PASS" -lt "$FLOW_FLOOR" ]; then
    FAIL=$((FAIL + 1))
    echo "FAIL - flow tests: ${T_PASS} passed, below floor ${FLOW_FLOOR} (a test was removed; raise the floor when adding)"
  else
    echo "ok   - flow tests: ${T_PASS} passed"
  fi
fi

echo "test.sh: ${PASS} pass / ${FAIL} fail"
[ "$FAIL" -eq 0 ]
