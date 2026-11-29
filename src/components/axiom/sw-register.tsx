"use client";

// AXIOM — PWA service-worker registration (Wave 3, Phase I).
// Registers the teacher-portal offline worker (public/sw.js) in secure
// contexts. The worker caches ONLY the signed-in teacher's own endpoints
// and static assets (see sw.js policy notes).
import { useEffect } from "react";

export function ServiceWorkerRegistrar() {
  useEffect(() => {
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    if (!window.isSecureContext) return; // https or localhost only
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {
      // offline support is best-effort: never break the app over it
    });
  }, []);
  return null;
}
