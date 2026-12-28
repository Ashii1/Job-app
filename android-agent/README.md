# ApplyPilot Android Agent (Native Kotlin + Accessibility Service)

This is a real, complete Android Studio project pre-loaded with your ApplyPilot profile and queued South India jobs. It runs **100% on your Android phone** without needing a PC running every day.

## Easiest Way to Get the `.apk` (No Android Studio Required)

1. Unzip this folder.
2. Create a free GitHub repository (can be **Private**) and upload the contents of `ApplyPilot-Android-Agent/` (make sure `.github/workflows/build-apk.yml` is included).
3. Open the **Actions** tab on GitHub -> **Build Android APK** -> wait ~3 minutes.
4. Tap **Artifacts -> ApplyPilot-Android-Agent-APK** to download `app-debug.apk` straight onto your Android phone and install it.

*(Or open the folder directly in Android Studio on Windows/Mac/Linux and press **Build -> Build APK(s)**.)*

## How to Use on Your Android Phone

1. Open **ApplyPilot Agent** on your phone.
2. Tap **Enable Accessibility Permission** -> turn ON **ApplyPilot Job Apply Assistant**.
   *(On Android 13/14/15 sideloaded APKs, if it says "Restricted setting", open App Info -> ⋮ -> Allow restricted settings first.)*
3. Keep **Auto-click Submit without pausing** ON if you want automatic submission.
4. Tap **Open & Auto-Apply** on any job — it opens Naukri, LinkedIn, Indeed, or Chrome, auto-fills empty fields from your resume rules, and taps Apply / Next / Submit.

## Safety & Honest Limits

- Scoped strictly to **Naukri**, **LinkedIn**, **Indeed**, and **Chrome** (does NOT read other apps).
- Automatically **pauses** on password, OTP, or CAPTCHA screens — complete those once yourself, then resume.
- Android may occasionally change button labels inside Naukri/LinkedIn updates; you can adjust matching words inside `ApplyAccessibilityService.kt`.
