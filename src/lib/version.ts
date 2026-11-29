// AXIOM — single source of truth for the application version label.
// Wave 3 correction: the login screen shipped a stale hard-coded
// "Phase B · skeleton · v0.1.0" badge while the real application had moved
// far past it (the deployed code contained the full Wave 1+2 engines).
// Labels rendered in the UI MUST come from here so they stay honest.
export const APP_VERSION = "0.3.0";

/** Human-readable release label (shown in the login footer/badge). */
export const APP_RELEASE_LABEL = `AXIOM · v${APP_VERSION} · Wave 3`;
