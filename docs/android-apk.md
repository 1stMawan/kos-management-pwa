# Kosku Android APK

A thin native shell that wraps the existing Kosku PWA in a full-screen `WebView`, so
Kosku can be installed on Android directly from an APK with no Play Store and no
network. The PWA sources in this repo (`index.html`, `css/`, `js/`, `fonts/`,
`icons/`, `manifest.webmanifest`, `sw.js`) are bundled inside the APK at build time;
there is no separate Android copy of the app.

## Identity

| Field | Value |
| --- | --- |
| `applicationId` | `com.kosku.app` |
| App label | `Kosku` |
| `versionCode` / `versionName` | `1` / `1.0.0` |
| `minSdkVersion` / `targetSdkVersion` | `24` / `35` |
| Output APK | `dist/kosku-1.0.0.apk` |
| Icon | generated from `icons/icon-512.png` (all mipmap densities) |
| Background | `#0C1511` (matches the PWA `theme_color` / `background_color`) |
| Permissions | none |

The app label is the generic product name **Kosku** on purpose. The owner's kos name
is an in-app setting (**Pengaturan umum**), so the same APK serves any kos owner
(for example the owner's wife's kosan *Dahlia Kost* on iPhone and another kos on
Android).

## How it works

- `android/src/com/kosku/app/MainActivity.java` — a single Activity with one
  full-screen `WebView` on a `#0C1511` background, edge-to-edge inset handling,
  DOM storage and database storage enabled, and no permissions.
- `android/src/com/kosku/app/AssetServer.java` — intercepts requests for the
  virtual origin `https://appassets.androidplatform.net/` and serves the bundled
  files from `assets/www/` inside the APK (same origin shape as the AndroidX
  `WebViewAssetLoader`). A real HTTPS origin keeps the service worker, ES modules
  and IndexedDB working exactly as they do on GitHub Pages, offline. Responses are
  buffered in memory before being handed to the WebView (returning the raw
  `AssetInputStream` crashes the WebView with `AssetInputStream is closed`).
- Requests issued by the service worker are routed through the same asset server
  via `ServiceWorkerController.setServiceWorkerClient`.
- Off-origin links open in the system browser, never inside the shell.
- **Back button** walks the WebView history first (`webView.canGoBack()` →
  `goBack()`) and only exits the activity when there is no history left.
- **Backup export**: the PWA exports with a blob `<a download>`; the WebView cannot
  download blob URLs, so the `DownloadListener` reads the blob and hands it to the
  `KoskuBridge` JavaScript interface, which writes `kosku-backup-YYYY-MM-DD.json`
  to the device's `Downloads` folder (and shows a toast).
- **Backup import**: the PWA's `<input type="file">` is handled by
  `WebChromeClient.onShowFileChooser`, which opens the system file picker.

## Storage — the APK keeps its own data

The APK has its own WebView storage (IndexedDB lives in the app's private data
directory). It is **not shared** with the browser or an installed PWA of
https://1stmawan.github.io/kos-management-pwa/ — nor with the iPhone home-screen
PWA. On first launch the APK starts on the app's own setup wizard; that is expected.

To move data between the browser/PWA and the APK:

1. In the old app: **Settings → Ekspor Backup**, save the JSON file.
2. In the APK: **Settings → Impor Backup**, pick that JSON file.

Data survives app restarts and reinstalls that use the same signing key. Clearing
the app data or uninstalling removes it, so export a backup before either.

## Build

No Gradle and no network: the build is a direct SDK pipeline driven by
`scripts/build-apk.sh` (`aapt2` compile/link → `javac` → `d8` → `zipalign` →
`apksigner`).

Prerequisites on the build machine:

- A JDK with `javac` (17+; verified with OpenJDK 21). The script looks at
  `JAVA_HOME`, then `javac` on `PATH`, then common JDK locations.
- Android SDK (`ANDROID_HOME`, default `~/android-sdk`) with `platforms/android-35`
  and `build-tools/35.0.0` (`aapt2`, `d8`, `zipalign`, `apksigner`).
- The debug keystore `~/.android/debug.keystore` (alias `androiddebugkey`). No
  keystore or password is stored in git.

```bash
bash scripts/build-apk.sh
```

The script is idempotent and needs no arguments. Progress goes to stdout; the last
line is the absolute path of the produced APK. Exit code 0 only on a signed,
verified APK containing the expected PWA assets.

Environment overrides: `ANDROID_HOME`, `ANDROID_DEBUG_KEYSTORE`,
`ANDROID_DEBUG_KEYSTORE_PASS` (default `android`), `ANDROID_DEBUG_KEY_ALIAS`
(default `androiddebugkey`).

### Signing

The APK is debug-signed with `~/.android/debug.keystore` (`androiddebugkey`). That
is fine for sideloading to your own phone; it is not a Play Store release key.

**Upgrades must be signed with the same key.** Android refuses to install an update
whose signing key differs from the installed app (`INSTALL_FAILED_UPDATE_INCOMPATIBLE`);
the only way around that is uninstalling, which deletes the app's data. If a
release keystore is ever introduced, keep it out of git and pass it through the
`ANDROID_DEBUG_KEYSTORE*` variables (or extend the script), and keep using that
same key for every future version.

### Version bumps

Edit `versionCode` and `versionName` in `android/AndroidManifest.xml` only — the
build script reads them from there and names the output
`dist/kosku-<versionName>.apk`. Bump `versionCode` by one for every build that is
installed over an older one.

### Launcher icons

`android/res/mipmap-*/ic_launcher.png` are generated from `icons/icon-512.png`:

```bash
python3 android/make-icons.py   # needs Pillow
```

The generated PNGs are committed, so this only needs to run when the source icon
changes.

## Project layout

```
android/
  AndroidManifest.xml          package, versions, activity, no permissions
  src/com/kosku/app/MainActivity.java   WebView shell, bridge, back handling
  src/com/kosku/app/AssetServer.java    APK asset server for appassets.androidplatform.net
  res/values/strings.xml       app_name = Kosku
  res/values/colors.xml        app_background = #0C1511
  res/values/styles.xml        no-action-bar theme, dark system bars
  res/mipmap-*/ic_launcher.png launcher icons
  make-icons.py                regenerates icons from icons/icon-512.png
scripts/build-apk.sh           single build entry point (SDK-only, no Gradle)
```

`android/build/` and `dist/` are build output and are gitignored.

## Verification

```bash
bash scripts/build-apk.sh
$HOME/android-sdk/build-tools/35.0.0/apksigner verify --verbose dist/kosku-1.0.0.apk | head -5
$HOME/android-sdk/build-tools/35.0.0/aapt2 dump badging dist/kosku-1.0.0.apk | head -3

$HOME/android-sdk/emulator/emulator -avd tablet -no-window -no-audio -gpu swiftshader_indirect &
$HOME/android-sdk/platform-tools/adb wait-for-device
$HOME/android-sdk/platform-tools/adb install -r dist/kosku-1.0.0.apk
$HOME/android-sdk/platform-tools/adb shell am start -n com.kosku.app/.MainActivity
```

The wizard's **Lanjut ke dashboard** button leads to the dashboard shown in
`docs/screenshots/android-app-home.png`.
