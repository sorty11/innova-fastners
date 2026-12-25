# Innova Ops

Private Android factory-operations communication and automatic AI bookkeeping platform for **Innova Fasteners**.

Innova Ops connects factory staff directly with the owner through a fast, chat-first Android app while automatically transcribing Hindi, Marathi, English, and Hinglish voice notes, validating structured entries, and recording confirmed operations into Google Sheets.

---

## Application Overview

- **Staff App (Android — Chat-First):** After registration (`Full Name` + `+91` phone number, no OTP/email/password) and owner approval, staff enter directly into their private chat with the owner. Messages stay visible on staff devices for **24 hours**, enforced by Firestore Security Rules and the media Worker.
- **Owner Operations Console (Android & Responsive Web):** Email/password owner login with permanent historical access, live operations KPIs, private staff conversations, **General AI Entry** mode, staff approval & device phone-release controls, AI bookkeeping activity tracking, reports status, and light/dark themes.

## Key Features

- **Private Staff–Owner Chat:** Text, photos, PDF/document attachments, and normalized voice notes with playback, upload progress, and retry states.
- **Automatic AI Bookkeeping:** Hindi, Marathi, English, and Hinglish speech transcription and extraction across **Expenses**, **Sales**, **Purchases**, **Salary**, **Attendance**, and **Tooling** (machine-wise change matrix). Clear transactions record automatically with deterministic Firestore idempotency; ambiguous entries route to **Information Required** with specific clarification prompts (including multi-turn Tooling context).
- **Owner General AI Entry:** Owner can log text, voice, image, or document entries directly into the AI pipeline without selecting a staff member. Private replies to staff bypass AI extraction.
- **Push Notifications (FCM HTTP v1):** Owner devices receive instant native push alerts for incoming staff messages via the Cloudflare Worker, with conversation deep-linking on tap.
- **Device-Bound Staff Onboarding:** Firebase Anonymous Authentication backed by an atomic private `phone_registry`, owner approval listener (`onSnapshot`), and UID-safe phone release workflow.
- **Performance & Polish:** Split Vite vendor chunks, lazy-loaded Owner Console, non-blocking fonts, instant themed shell, `@capacitor/haptics` feedback, and reduced-motion-safe compositor animations.

---

## Screenshots

Captured from physical Android devices running `com.innovafasteners.ops` **v1.0.1** (`versionCode 2`). Personal phone numbers and emails have been redacted.

### Owner Operations Console — Samsung Galaxy A16 (`SM_A166P`, `1080×2340`)

| Overview (Light) | Conversations (Light) | Conversations (Dark) |
| :---: | :---: | :---: |
| <img src="docs/screenshots/owner/owner-dashboard.png" alt="Owner Operations Overview" width="240" /> | <img src="docs/screenshots/owner/owner-conversations.png" alt="Owner Conversations Light Theme" width="240" /> | <img src="docs/screenshots/owner/owner-conversations-dark.png" alt="Owner Conversations Dark Theme" width="240" /> |

| Staff Management (Redacted) | AI Bookkeeping Activity | Reports & Ledgers | Settings (Redacted) |
| :---: | :---: | :---: | :---: |
| <img src="docs/screenshots/owner/owner-staff-management.png" alt="Owner Staff Management" width="200" /> | <img src="docs/screenshots/owner/owner-ai-bookkeeping.png" alt="Owner AI Bookkeeping Activity" width="200" /> | <img src="docs/screenshots/owner/owner-reports.png" alt="Owner Reports and Ledgers" width="200" /> | <img src="docs/screenshots/owner/owner-settings.png" alt="Owner Settings" width="200" /> |

### Staff Chat App — Vivo V2153 (`V2153`, `1080×2400`)

| Private Staff Chat |
| :---: |
| <img src="docs/screenshots/staff/staff-chat.png" alt="Staff Private Chat on Vivo V2153" width="260" /> |

---

## Technology Stack

- **Android Client (`innova-ops-android/`):** React 19, TypeScript, Vite 6, Tailwind CSS 4, Capacitor 7 (`@capacitor/app`, `haptics`, `keyboard`, `push-notifications`, `splash-screen`, `status-bar`), `lucide-react`.
- **Auth & Database:** Firebase Authentication (Anonymous for staff, Email/Password for owner) & Cloud Firestore with strict Security Rules and composite indexes.
- **Backend API (`innova-ops-media-worker/`):** Cloudflare Workers (TypeScript), FCM HTTP v1 push delivery, authenticated media proxy, AI extraction & validation, and Google Sheets writer.
- **Media Storage & Ledgers:** Private Supabase Storage bucket (accessed only through authorized Worker endpoints) and Google Sheets operations workbook.

## Architecture Overview

```text
Staff / Owner Android App (Capacitor 7 + React)
        │
        ├── Firebase Auth & Firestore (ops_messages, staff_profiles, owner_devices)
        │      • Strict rules: staff own thread + 24h visibility, owner permanent history
        │      • Direct client creation of staff_profiles disabled
        │
        └── Cloudflare Worker (innova-ops-media)
               ├── /staff/register & /staff/release-phone  (atomic phone_registry)
               ├── /upload & /media                        (auth + expiry checked proxy)
               ├── /push/notify-message                    (FCM HTTP v1 to owner devices)
               └── /ai/process & /ai/review                (transcription, validation, Sheets)
                        ├── Firestore ai_ledger (deterministic idempotency)
                        ├── Supabase Storage (private media objects)
                        └── Google Sheets (Expenses, Sales, Purchases, Salary, Attendance, Tooling)
```

---

## Setup & Local Development

### Prerequisites
- Node.js 18+ and npm
- JDK 17/21 (Android Studio JBR recommended; avoid incompatible system JDKs)
- Android SDK Platform 35 & Build Tools 34+
- Configured Firebase, Supabase, Cloudflare Worker, and Google service-account environment/secrets (never commit secret files).

### Android App (`innova-ops-android/`)
```bash
cd innova-ops-android
npm install
npx tsc --noEmit
npm run build
npx cap sync android
```

To build a debug APK:
```powershell
$env:JAVA_HOME = "<path-to-android-studio-jbr>"
$env:ANDROID_HOME = "<path-to-android-sdk>"
cd android
.\gradlew.bat assembleDebug
```

### Cloudflare Worker (`innova-ops-media-worker/`)
```bash
cd innova-ops-media-worker
npm install
npm test
npx tsc --noEmit
```

---

## Current Project Status

- **App Version:** `v1.0.1` (`versionCode 2`, package `com.innovafasteners.ops`)
- **Cloudflare Worker:** Core routes, Tooling matrix V1, FCM HTTP v1 push, Hindi/Marathi/English/Hinglish extraction, and regression tests implemented (`39/39` unit tests passing in prior run).
- **Android Optimization Pass:** Cold start on Vivo V2153 improved from `3043 ms` to `877–1290 ms`; warm start improved from `36 ms` to `21 ms`; app entry JS split down to `73.49 kB` (+ lazy `23.38 kB` Owner Console); logo reduced by `87.7%`.

## Security & Deployment Notes

- **Never commit** `.env` files, release keystores (`.jks`), service-account JSONs, FCM tokens, or signing passwords.
- **Release Signing:** A production release keystore and `minifyEnabled true` R8/ProGuard verification are required before publishing a release APK/AAB (only debug builds are currently configured in `android/app/build.gradle`).
- **Rate Limiting:** Configure a Cloudflare WAF edge rate-limiting rule for `/staff/register` in addition to Worker-level validation.
- **Data Privacy:** Staff profiles cannot be created directly from clients; phone numbers are guarded by a private `phone_registry` collection, and staff devices never register as owner FCM recipients.
