# ApplyPilot Android Agent v2.0 (Native Kotlin + Accessibility Service)

This is a self-contained Android app pre-loaded with your ApplyPilot profile and search preferences. It runs **100% on your Android phone** without needing a PC running every day.

## What It Does (v2.0)

1. **Discover** — Searches live matching jobs directly on your phone across LinkedIn Guest Jobs, Remotive, Jobicy, Arbeitnow, Greenhouse, and Lever based on your role keywords and location filter (South India / Remote / All India), plus quick launchers to browse Naukri, LinkedIn, and Indeed inside their installed apps.
2. **Approve** — Shows every matching role as *Pending Approval* so you can tap **Approve**, **Skip**, or **Approve All** before anything runs.
3. **Open & Auto-Apply** — Launches each approved job inside **the exact app that posted it** (`LinkedIn`, `Naukri`, `Indeed`, or `Chrome` fallback), auto-fills empty form inputs (including sibling labels) & Yes/No screening questions from your saved **Rules**, auto-scrolls when needed, and advances Apply / Next / Submit steps.
4. **Safety** — Scoped strictly to Naukri, LinkedIn, Indeed, and Chrome, capped at 20 steps per job, and automatically pauses on login, password, OTP, or CAPTCHA screens.

## Build the `.apk` on GitHub Actions

Push this repo to GitHub and open **Actions → Build Android APK** to download `ApplyPilot-Android-Agent-APK` (`app-debug.apk`).

## Install & Enable on Android

1. Because Play Protect blocks sideloaded APKs that use Accessibility Service, temporarily pause **Play Store → Profile → Play Protect → Settings → Scan apps with Play Protect**, install `app-debug.apk`, then turn Play Protect back **ON**.
2. On Android 13+, open **Settings → Apps → ApplyPilot Agent → ⋮ → Allow restricted settings**.
3. Open **ApplyPilot Agent → Enable** and turn ON **ApplyPilot Job Apply Assistant**.
