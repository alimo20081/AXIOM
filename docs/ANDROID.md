# AXIOM — Android application (Wave 3, Phase I)

## Architecture decision (ADR-028)

The Android application is a **thin native shell (Capacitor) around the
deployed AXIOM teacher portal** — not a forked frontend:

* the app loads the same authenticated web application (sessions, RBAC,
  teacher portal, notifications center, settings) from the school's
  deployment — `server.url` in `capacitor.config.ts`;
* there is exactly ONE application to maintain: every Wave 3 teacher
  feature (today/weekly timetable, exports, notifications, demand history,
  language + notification settings) works in the browser AND in the app;
* native capabilities are added where the browser cannot reach them:
  push notifications (`@capacitor/push-notifications` + FCM) with the token
  registered to the backend through the provider-independent
  `POST /api/devices` API (see NOTIFICATIONS.md);
* offline behavior is provided by the same PWA service worker the browser
  uses (`public/sw.js`): the teacher's own timetable is cached and served
  stale with an honest offline indicator; administrative data and
  mutations are never cached (immutable demands cannot be "edited"
  offline — no mutation is ever issued offline).

The alternative considered — a fully offline-first native app with a local
database — was rejected for Wave 3: it would duplicate the editor/API
surface, weaken the single validation/publishing pipeline, and still need
the backend as the source of truth.

## Status

| Item | Status |
| --- | --- |
| Capacitor project (`android/`, `capacitor.config.ts`) | implemented, builds |
| Debug APK | **built and verified** (`download/axiom-teachers-v1.0-debug.apk`, 5.7 MB, package `school.axiom.timetable` v1.0, minSdk 24 / target 36, permissions: INTERNET, ACCESS_NETWORK_STATE, POST_NOTIFICATIONS, WAKE_LOCK, FCM RECEIVE) |
| Push integration (client side) | implemented (`NativePushBridge` registers the FCM token with `/api/devices`) |
| Push delivery | **requires operator Firebase configuration** (google-services.json + server-side FCM_CREDENTIALS_JSON) — see NOTIFICATIONS.md |
| Release signing | **not done — no release keystore in this environment** (see below) |
| Play Store listing | out of scope (Wave 3) |

The APK was verified with the Android build tools (`aapt dump badging`):
correct package, version, permissions, and label. The debug APK is signed
with the generated debug keystore and installs directly on Android devices
(`adb install` or file transfer).

## Building

Requirements: JDK 21 (with `javac`), Android SDK (platform 36, build-tools
34+), and the project's dependencies.

```bash
bun install
bunx cap sync android
cd android
ANDROID_HOME=$HOME/android-sdk JAVA_HOME=$JDK21_HOME ./gradlew assembleDebug
# → android/app/build/outputs/apk/debug/app-debug.apk
```

Release build (when a release keystore exists):

```bash
# 1. create/obtain the release keystore ONCE and store it securely
keytool -genkey -v -keystore axiom-release.keystore -alias axiom -keyalg RSA -keysize 4096 -validity 10000

# 2. add to android/gradle.properties (never commit real values):
#   AXIOM_STORE_FILE=/secure/path/axiom-release.keystore
#   AXIOM_STORE_PASSWORD=...
#   AXIOM_KEY_ALIAS=axiom
#   AXIOM_KEY_PASSWORD=...
# (android/app/build.gradle already wires the signingConfig from these)

# 3. assemble + verify
cd android && ./gradlew assembleRelease
```

## Versioning strategy

* `android/app/build.gradle`: `versionCode` (monotonic integer) +
  `versionName` (`major.minor`) — bump both per release;
* `src/lib/version.ts`: `APP_VERSION` — the WEB application version shown
  in the UI footer; keep both in sync per release;
* the app updates by re-publishing the server deployment (remote-URL
  architecture — no store round-trip needed for content changes); APK
  re-releases are only needed for native changes (permissions, push).

## Pointing the app at a different deployment

`capacitor.config.ts` reads `AXIOM_APP_SERVER_URL` at build time:

```bash
AXIOM_APP_SERVER_URL=https://timetables.my-school.example bunx cap sync android
cd android && ./gradlew assembleDebug
```

The current build targets the Wave 3 demo deployment.

## Testing on the demo APK

1. install `axiom-teachers-v1.0-debug.apk` on an Android 7.0+ device;
2. sign in with a TEACHER account (the app shows the teacher portal only —
   administrative sections are hidden by the same server-side RBAC that
   guards the APIs);
3. today's + weekly timetable, exports (PDF/XLSX/ICS), notifications,
   demand history, language and notification settings all work as in the
   browser;
4. offline: enable airplane mode and reopen — the last synchronized
   timetable is shown with an honest offline banner;
5. push notifications require the Firebase configuration (NOTIFICATIONS.md);
   without it the in-app notification center still works fully.
