// AXIOM — push notification providers (Wave 3, Phase H; ADR-025).
//
// PROVIDER-INDEPENDENT interface: the dispatcher and the persistence layer
// never reference a vendor SDK directly. Providers are registered in a
// registry resolved by name (DeviceRegistration.provider), so swapping FCM
// for another vendor (or adding one) is a new provider module + config —
// no change to the dispatch/outbox logic.
//
// FCM (implemented below) uses Firebase Cloud Messaging HTTP v1 with a
// service account (FCM_CREDENTIALS_JSON env: the downloaded service-account
// JSON). It signs a short-lived OAuth2 JWT with the account's private key
// (RS256 via node:crypto) and posts to
// https://fcm.googleapis.com/v1/projects/{project}/messages:send.
// WITHOUT credentials the provider reports `configured: false` and the
// dispatcher records SKIPPED_NO_PROVIDER (never a fake success).

import type { NotificationCategory } from "./categories";

export type PushMessage = {
  title: string;
  body: string;
  category: NotificationCategory;
  /** deep-link/entity reference for the client (e.g. {"entityType":"timetable"}) */
  data?: Record<string, string>;
};

export type PushTarget = { provider: string; token: string };

export type PerDeviceResult =
  | { token: string; ok: true }
  | { token: string; ok: false; permanent: boolean; error: string };

export interface PushProvider {
  readonly name: string;
  /** false when no credentials are configured (dispatcher records SKIPPED_NO_PROVIDER). */
  readonly configured: boolean;
  sendToMany(message: PushMessage, targets: PushTarget[]): Promise<PerDeviceResult[]>;
}

// ─────────────────────────────────────────────────────────────────────────────
// FCM HTTP v1 provider
// ─────────────────────────────────────────────────────────────────────────────

type FcmCredentials = { project_id: string; client_email: string; private_key: string };

let cachedJwt: { token: string; exp: number } | null = null;

function loadFcmCredentials(): FcmCredentials | null {
  const raw = process.env.FCM_CREDENTIALS_JSON;
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as FcmCredentials;
    if (!parsed.project_id || !parsed.client_email || !parsed.private_key) return null;
    return parsed;
  } catch {
    return null;
  }
}

function b64url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Sign a short-lived OAuth2 access-token JWT for FCM (RS256). */
async function fcmAccessToken(creds: FcmCredentials): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  if (cachedJwt && cachedJwt.exp - 60 > now) return cachedJwt.token;
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64url(
    JSON.stringify({
      iss: creds.client_email,
      scope: "https://www.googleapis.com/auth/firebase.messaging",
      aud: "https://oauth2.googleapis.com/token",
      iat: now,
      exp: now + 3600,
    }),
  );
  const signer = (await import("node:crypto")).createSign("RSA-SHA256");
  signer.update(`${header}.${claims}`);
  const signature = b64url(signer.sign(creds.private_key.replace(/\\n/g, "\n")));
  const assertion = `${header}.${claims}.${signature}`;
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
  });
  if (!res.ok) throw new Error(`FCM token exchange failed: ${res.status}`);
  const data = (await res.json()) as { access_token: string; expires_in: number };
  cachedJwt = { token: data.access_token, exp: now + data.expires_in };
  return data.access_token;
}

const UNREGISTERED = new Set([
  "UNREGISTERED",
  "INVALID_ARGUMENT",
  "SENDER_ID_MISMATCH",
  "QUOTA_EXCEEDED_PER_MESSAGE",
]);

export class FcmProvider implements PushProvider {
  readonly name = "fcm";

  get configured(): boolean {
    return loadFcmCredentials() !== null;
  }

  async sendToMany(message: PushMessage, targets: PushTarget[]): Promise<PerDeviceResult[]> {
    const creds = loadFcmCredentials();
    if (!creds) {
      return targets.map((t) => ({
        token: t.token, ok: false, permanent: true, error: "FCM credentials not configured",
      }));
    }
    const token = await fcmAccessToken(creds);
    const results: PerDeviceResult[] = [];
    for (const target of targets) {
      if (target.provider !== this.name) {
        results.push({ token: target.token, ok: false, permanent: true, error: "provider mismatch" });
        continue;
      }
      try {
        const res = await fetch(
          `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(creds.project_id)}/messages:send`,
          {
            method: "POST",
            headers: {
              authorization: `Bearer ${token}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({
              message: {
                token: target.token,
                notification: { title: message.title, body: message.body },
                data: message.data ?? {},
                android: { priority: "HIGH" as const },
              },
            }),
          },
        );
        if (res.ok) {
          results.push({ token: target.token, ok: true });
          continue;
        }
        const bodyText = (await res.text().catch(() => "")).slice(0, 300);
        const codeMatch = bodyText.match(/"reason"\s*:\s*"([A-Z_]+)"/);
        const reason = codeMatch ? codeMatch[1] : `HTTP ${res.status}`;
        results.push({
          token: target.token,
          ok: false,
          permanent: UNREGISTERED.has(reason),
          error: `${reason}: ${bodyText}`,
        });
      } catch (e) {
        results.push({
          token: target.token,
          ok: false,
          permanent: false,
          error: e instanceof Error ? e.message : String(e),
        });
      }
    }
    return results;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Registry
// ─────────────────────────────────────────────────────────────────────────────

const registry = new Map<string, PushProvider>();

export function registerPushProvider(provider: PushProvider): void {
  registry.set(provider.name, provider);
}

export function getPushProvider(name: string): PushProvider | null {
  return registry.get(name) ?? null;
}

export function registeredProviders(): PushProvider[] {
  return [...registry.values()];
}

// default registrations (swappable in tests)
registerPushProvider(new FcmProvider());
