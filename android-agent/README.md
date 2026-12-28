# ApplyPilot Android Agent v3.2 (AI Page Analyzer + Auto-Repair + Queue Mode)

This is a self-contained Android app pre-loaded with your ApplyPilot profile and search preferences. It runs **100% on your Android phone** without needing a PC running every day.

## What It Does (v3.2)

1. **Discover** — Searches live matching jobs directly on your phone across LinkedIn Guest Jobs, Remotive, Jobicy, Arbeitnow, Greenhouse, and Lever based on your role keywords and location filter (South India / Remote / All India), plus quick launchers to browse Naukri, LinkedIn, and Indeed inside their installed apps.
2. **Approve & Queue** — Shows matching roles as *Pending Approval*. Tap **Start Auto-Apply Queue** to open and apply through all approved jobs automatically, one after another.
3. **Analyze, Repair & Auto-Apply** — Reads screen structure and inline validation errors (e.g. automatically changing decimal years like `3.2666` to whole integer `3` when LinkedIn shows *Invalid input*), handles LinkedIn/Naukri/Indeed/Chrome/Samsung Internet/Greenhouse/Lever, dismisses popups, answers Bachelor's/Master's/MCA/BCA education questions, uses swipe-up gesture scrolling and clipboard-paste fallback, and shows a floating **Skip / Stop** pill.
4. **Optional AI Reasoning** — Add your deployed ApplyPilot server URL in **Rules → AI Backend URL (optional)** to let Gemini decide actions via `POST /api/agent/decide-action` on unfamiliar custom forms (zero API keys stored inside the APK).
5. **In-Place Updates & Safety** — GitHub Actions caches the signing keystore and increments `versionCode` automatically so future APKs update in place. Pauses safely on login, password, OTP, or CAPTCHA screens.

## Build the `.apk` on GitHub Actions

Push this repo to GitHub and open **Actions → Build Android APK** to download `ApplyPilot-Android-Agent-APK` (`app-debug.apk`).

## Install & Enable on Android

1. Because Play Protect blocks sideloaded APKs that use Accessibility Service, temporarily pause **Play Store → Profile → Play Protect → Settings → Scan apps with Play Protect**, install `app-debug.apk`, then turn Play Protect back **ON**.
2. On Android 13+, open **Settings → Apps → ApplyPilot Agent → ⋮ → Allow restricted settings**.
3. Open **ApplyPilot Agent → Enable** and turn ON **ApplyPilot Job Apply Assistant**.
