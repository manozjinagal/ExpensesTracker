# Wealfy — Expense Tracker (Android)

_Formerly "Kharcha"._

> **This is the `play-store` branch:** the public, offline version (no Google Sheet sync; backup, restore and Excel export instead). Publishing steps: [PLAY_STORE.md](PLAY_STORE.md). Privacy policy: [PRIVACY.md](PRIVACY.md). Your personal sheet-sync version is on `main`.

A personal expense tracker for Android. Add expenses by hand, or **share a bank SMS to Wealfy** (HDFC, ICICI, SBI, Axis, Kotak, Paytm, UPI…) and it fills in the amount, merchant, date and category for you to confirm.

All data stays on your phone. The app needs no SMS permission: Google Play Protect blocks sideloaded apps that ask to read SMS, so messages come in via the Share menu or copy-paste instead.

## Google Sheet sync

Wealfy syncs two-way with your Google Sheet: expenses added in the app are written to the month tab, and the sheet's full history (with charts) shows in the app. One-time setup: **[SHEET_SYNC.md](SHEET_SYNC.md)**.

## Install

1. Open the [latest release](../../releases/latest) on your phone.
2. Download `Wealfy-v1.0.N.apk` and open it.
3. If asked, allow your browser / file manager to "install unknown apps".
4. To add an expense from SMS: in your Messages app, long-press a bank SMS → **Share** → **Wealfy**. Or copy several SMS and paste them into **SMS Import**.

## How it's built

- `app/src/main/assets/` — the app UI (HTML/CSS/JS), data kept in on-device storage.
- `app/src/main/java/.../MainActivity.java` — hosts the UI in a WebView, receives shared text (`ACTION_SEND`) and exposes `window.AndroidApp` for shared text and the clipboard.
- `apps-script/Code.gs` — the Google Apps Script web app that reads and writes the sheet (tests in `apps-script/test`, run with `node apps-script/test/test.js`).
- `.github/workflows/build-apk.yml` — every push to `main` builds the APK and publishes it as a GitHub Release.

## Signing key (so updates install over the old version)

Android only installs an update if it's signed with the same key as the installed app. Add these repo secrets once (*Settings → Secrets and variables → Actions*):

| Secret | Value |
|---|---|
| `KEYSTORE_BASE64` | your `.jks` keystore, base64-encoded (`base64 -w0 kharcha.jks`) |
| `KEYSTORE_PASSWORD` | keystore password |
| `KEY_ALIAS` | key alias |
| `KEY_PASSWORD` | key password |

Create a keystore with:

```sh
keytool -genkeypair -keystore kharcha.jks -alias kharcha -keyalg RSA -keysize 2048 -validity 10000
```

Without these secrets the build still works, but each APK is signed with a throwaway key — installing a newer one means uninstalling first, which deletes your saved expenses.

## Build locally

Requires JDK 17 and the Android SDK (or Android Studio):

```sh
gradle assembleRelease
```
