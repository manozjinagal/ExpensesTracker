# Kharcha — Expense Tracker (Android)

A personal expense tracker for Android. Add expenses by hand or let it **scan your bank SMS** (HDFC, ICICI, SBI, Axis, Kotak, Paytm, UPI…) and suggest expenses for you to confirm.

All data stays on your phone. SMS are read on-device only and never uploaded anywhere.

## Install

1. Open the [latest release](../../releases/latest) on your phone.
2. Download `Kharcha-v1.0.N.apk` and open it.
3. If asked, allow your browser / file manager to "install unknown apps".
4. In the app, open **SMS Scan → Scan SMS for Expenses** and allow the SMS permission.
   - If Android says the permission is a **restricted setting**, go to *Settings → Apps → Kharcha → ⋮ → Allow restricted settings*, then try again.

## How it's built

- `app/src/main/assets/` — the app UI (HTML/CSS/JS), data kept in on-device storage.
- `app/src/main/java/.../MainActivity.java` — hosts the UI in a WebView and exposes `window.AndroidSMS` to read the SMS inbox (last 90 days).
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
