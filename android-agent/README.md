# ApplyPilot Android Agent v4.0 (Unified UI + Live Sync + Gemini Agent)

This Android app now mirrors the exact same **ApplyPilot Web Preview** layout, colors, tabs (**Agent | Applied | Resume**), KPI bar (**Queued | Applied | Total**), and **Live AI Agent Trace**.

## What It Does (v4.0)

1. **Exact Same UI & Live Sync** — Both Web Preview and Android connect to `/api/agent/sync` using your secure Device Sync Token (pre-loaded inside the downloaded ZIP). Profile edits, resume text, queued jobs, applied statuses, and every detailed AI action step sync automatically across both.
2. **Real Gemini AI Agent Loop** — Connects to your Published ApplyPilot HTTPS server (`POST /api/agent/decide-action`) so Gemini reasons through real job forms, open dropdowns, validation errors, and novel screening questions with full action history. Zero API keys are stored inside the APK.
3. **Detailed Live Execution Trace** — Every `OBSERVE`, `THINK`, `FILL`, `DROPDOWN`, `FIX`, `CLICK`, `VERIFY`, `PAUSED`, and `DONE` step appears live with target field, value chosen, reasoning, and timestamp—and streams straight back to your Web Preview.
4. **Autonomous Queue + In-Place Updates** — Tap **Start Auto-Apply Queue** to work through all approved jobs automatically, pausing safely on login, OTP, or CAPTCHA screens. GitHub Actions caches the signing keystore and increments `versionCode` automatically so future APKs update in place.

## Build the `.apk` on GitHub Actions

Push this repo to GitHub and open **Actions → Build Android APK** to download `ApplyPilot-Android-Agent-APK` (`app-debug.apk`).

## Install & Enable on Android

1. Because Play Protect blocks sideloaded APKs that use Accessibility Service, temporarily pause **Play Store → Profile → Play Protect → Settings → Scan apps with Play Protect**, install `app-debug.apk`, then turn Play Protect back **ON**.
2. On Android 13+, open **Settings → Apps → ApplyPilot Agent → ⋮ → Allow restricted settings**.
3. Open **ApplyPilot Agent → Enable** and turn ON **ApplyPilot Job Apply Assistant**.
