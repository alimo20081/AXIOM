import type { CapacitorConfig } from "@capacitor/cli";

// AXIOM — Capacitor (Android) configuration (Wave 3, Phase I; ADR-028).
//
// ARCHITECTURE DECISION (ADR-028): the Android app is a thin native shell
// around the DEPLOYED teacher portal (server.url below) — the same
// authenticated backend, sessions, RBAC and UI the web app uses (no forked
// frontend, no second API). Native capabilities: push notifications through
// @capacitor/push-notifications registering the FCM token with the backend
// via POST /api/devices (provider-independent API). Offline behavior comes
// from the PWA service worker (teacher timetable cached + stale indicator).
//
// The server URL is a build-time constant: override it for a different
// deployment (AXIOM_APP_SERVER_URL at build time or edit this file).
const SERVER_URL =
  process.env.AXIOM_APP_SERVER_URL ??
  "https://preview-chat-bfc30c49-bfa9-4ce7-9696-ff99fbca2d4f.space-z.ai";

const config: CapacitorConfig = {
  appId: "school.axiom.timetable",
  appName: "AXIOM Teachers",
  // the native shell loads the deployed app (see android/app/src/main/...);
  // webDir is required by the CLI tooling even for server.url apps and is
  // used for the splash/error fallback page.
  webDir: "android-www",
  server: {
    url: SERVER_URL,
    androidScheme: "https",
    cleartext: false,
  },
  android: {
    allowMixedContent: false,
  },
  plugins: {
    PushNotifications: {
      presentationOptions: ["badge", "sound", "alert"],
    },
  },
};

export default config;
