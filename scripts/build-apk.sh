#!/usr/bin/env bash
# Build a signed debug APK of Kosku from the PWA sources in this repo.
# SDK-only toolchain: aapt2 + javac + d8 + zipalign + apksigner (no Gradle, no network).
# Idempotent. Progress goes to stdout; the LAST stdout line is the absolute APK path.
# Exit code 0 only on a built, signed and verified APK.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

die() { echo "build-apk: $*" >&2; exit 1; }
log() { echo "build-apk: $*"; }

# --- toolchain -----------------------------------------------------------------
SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/android-sdk}}"
[ -d "$SDK" ] || die "Android SDK not found at $SDK (set ANDROID_HOME)"
BUILD_TOOLS="$(ls -1d "$SDK"/build-tools/*/ 2>/dev/null | sort -V | tail -1 || true)"
[ -n "$BUILD_TOOLS" ] || die "no build-tools found under $SDK"
BUILD_TOOLS="${BUILD_TOOLS%/}"
AAPT2="$BUILD_TOOLS/aapt2"
D8="$BUILD_TOOLS/d8"
ZIPALIGN="$BUILD_TOOLS/zipalign"
APKSIGNER="$BUILD_TOOLS/apksigner"
for tool in "$AAPT2" "$D8" "$ZIPALIGN" "$APKSIGNER"; do
  [ -x "$tool" ] || die "missing build tool: $tool"
done

ANDROID_JAR="$SDK/platforms/android-35/android.jar"
if [ ! -f "$ANDROID_JAR" ]; then
  ANDROID_JAR="$(ls -1 "$SDK"/platforms/android-*/android.jar 2>/dev/null | sort -V | tail -1 || true)"
fi
[ -f "$ANDROID_JAR" ] || die "android.jar not found under $SDK/platforms"

# javac is not always on PATH (the box java may be a JRE). Find a full JDK.
if [ -z "${JAVA_HOME:-}" ] || [ ! -x "$JAVA_HOME/bin/javac" ]; then
  if command -v javac >/dev/null 2>&1; then
    JAVA_HOME="$(dirname "$(dirname "$(command -v javac)")")"
  else
    for candidate in "$HOME/.hermes/tools/jdk21" /usr/lib/jvm/java-21-openjdk-amd64 \
                     /usr/lib/jvm/java-17-openjdk-amd64 /usr/lib/jvm/*; do
      if [ -x "$candidate/bin/javac" ]; then JAVA_HOME="$candidate"; break; fi
    done
  fi
fi
[ -n "${JAVA_HOME:-}" ] && [ -x "$JAVA_HOME/bin/javac" ] || die "no JDK with javac found (set JAVA_HOME)"
export JAVA_HOME
export PATH="$JAVA_HOME/bin:$PATH"
JAVAC="$JAVA_HOME/bin/javac"

KEYSTORE="${ANDROID_DEBUG_KEYSTORE:-$HOME/.android/debug.keystore}"
[ -f "$KEYSTORE" ] || die "keystore not found: $KEYSTORE (see docs/android-apk.md for the keytool command)"
# The standard Android debug keystore credentials are public; override via env if yours differ.
KEYSTORE_PASS="${ANDROID_DEBUG_KEYSTORE_PASS:-android}"
KEY_ALIAS="${ANDROID_DEBUG_KEY_ALIAS:-androiddebugkey}"

# --- version (single source of truth: android/AndroidManifest.xml) -------------
MANIFEST="$ROOT/android/AndroidManifest.xml"
VERSION_CODE="$(sed -n 's/.*android:versionCode="\([0-9][0-9]*\)".*/\1/p' "$MANIFEST" | head -1)"
VERSION_NAME="$(sed -n 's/.*android:versionName="\([^"]*\)".*/\1/p' "$MANIFEST" | head -1)"
[ -n "$VERSION_CODE" ] && [ -n "$VERSION_NAME" ] || die "versionCode/versionName missing in $MANIFEST"

BUILD="$ROOT/android/build"
DIST="$ROOT/dist"
APK="$DIST/kosku-${VERSION_NAME}.apk"

log "version: ${VERSION_NAME} (${VERSION_CODE})"
log "toolchain: build-tools $(basename "$BUILD_TOOLS"), $(basename "$(dirname "$ANDROID_JAR")"), $("$JAVAC" -version 2>&1)"

rm -rf "$BUILD"
mkdir -p "$BUILD/gen" "$BUILD/classes" "$BUILD/dex" "$BUILD/assets/www" "$DIST"

# --- 1. resources + bundled PWA assets -----------------------------------------
log "staging PWA assets and compiling resources"
cp "$ROOT/index.html" "$ROOT/manifest.webmanifest" "$ROOT/sw.js" "$BUILD/assets/www/"
cp -R "$ROOT/css" "$ROOT/js" "$ROOT/fonts" "$ROOT/icons" "$BUILD/assets/www/"
"$AAPT2" compile --dir "$ROOT/android/res" -o "$BUILD/res.zip"

# --- 2. link resources + assets, generate R.java --------------------------------
"$AAPT2" link -o "$BUILD/base.apk" -I "$ANDROID_JAR" \
  --manifest "$MANIFEST" -R "$BUILD/res.zip" -A "$BUILD/assets" \
  --auto-add-overlay --java "$BUILD/gen" --min-sdk-version 24 --target-sdk-version 35

# --- 3. javac -------------------------------------------------------------------
log "compiling Java sources"
mapfile -t JAVA_SOURCES < <(find "$BUILD/gen" "$ROOT/android/src" -name '*.java' | sort)
"$JAVAC" --release 11 -nowarn -classpath "$ANDROID_JAR" -d "$BUILD/classes" "${JAVA_SOURCES[@]}"

# --- 4. d8 ----------------------------------------------------------------------
log "dexing"
mapfile -t CLASS_FILES < <(find "$BUILD/classes" -name '*.class' | sort)
"$D8" --min-api 24 --lib "$ANDROID_JAR" --output "$BUILD/dex" "${CLASS_FILES[@]}"

# --- 5. add classes.dex to the linked APK --------------------------------------
cp "$BUILD/base.apk" "$BUILD/unaligned.apk"
(cd "$BUILD/dex" && zip -q -X "$BUILD/unaligned.apk" classes.dex)

# --- 6. zipalign + sign ---------------------------------------------------------
log "aligning and signing"
"$ZIPALIGN" -f -p 4 "$BUILD/unaligned.apk" "$BUILD/aligned.apk"
"$APKSIGNER" sign --ks "$KEYSTORE" --ks-key-alias "$KEY_ALIAS" \
  --ks-pass "pass:$KEYSTORE_PASS" --key-pass "pass:$KEYSTORE_PASS" \
  --v4-signing-enabled false \
  --out "$APK" "$BUILD/aligned.apk"

# --- 7. verify ------------------------------------------------------------------
"$APKSIGNER" verify "$APK" >/dev/null || die "apksigner verify failed"
APK_ENTRIES="$(unzip -Z1 "$APK")"
for needle in AndroidManifest.xml classes.dex \
              assets/www/index.html assets/www/sw.js assets/www/js/app.js \
              assets/www/css/app.css assets/www/manifest.webmanifest; do
  if ! grep -qxF "$needle" <<<"$APK_ENTRIES"; then
    die "APK is missing $needle"
  fi
done

log "built $APK ($(du -h "$APK" | cut -f1))"
echo "$APK"
