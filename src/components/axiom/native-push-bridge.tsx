"use client";

// AXIOM — native push bridge (Wave 3, Phase H; ADR-025/028).
// Inside the Android app (Capacitor), the SAME web app registers the
// device for push through the @capacitor/push-notifications plugin bundled
// in the APK and posts the FCM token to the backend's provider-independent
// device API (POST /api/devices). In a normal browser this component is a
// no-op (Capacitor runtime absent).
import { useEffect } from "react";

type CapacitorLike = {
  isNativePlatform: () => boolean;
  Plugins: {
    PushNotifications: {
      requestPermissions: () => Promise<{ receive: string }>;
      register: () => void;
      addListener: (event: string, cb: (data: unknown) => void) => void;
      removeAllListeners: () => void;
    };
  };
};

export function NativePushBridge() {
  useEffect(() => {
    const cap = (window as unknown as { Capacitor?: CapacitorLike }).Capacitor;
    if (!cap || !cap.isNativePlatform()) return;
    const Push = cap.Plugins.PushNotifications;
    if (!Push) return;

    Push.addListener("registration", (data) => {
      const token = (data as { value: string }).value;
      if (!token || token.length < 32) return;
      void fetch("/api/devices", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ provider: "fcm", token, platform: "android" }),
      }).catch(() => undefined);
    });
    Push.addListener("registrationError", () => {
      // FCM delivery requires the operator's Firebase configuration
      // (google-services.json + FCM_CREDENTIALS_JSON server-side) — a
      // registration failure is expected until that is configured.
    });
    void Push.requestPermissions()
      .then((result) => {
        if (result.receive === "granted") Push.register();
      })
      .catch(() => undefined);

    return () => {
      try {
        Push.removeAllListeners();
      } catch {
        // best-effort cleanup
      }
    };
  }, []);
  return null;
}
