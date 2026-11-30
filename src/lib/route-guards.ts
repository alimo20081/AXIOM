// AXIOM — API request authorization guards (Phase B review correction).
// rbac.ts defines the permission MATRIX (single source of truth for who may
// do what); this module is the single entry point routes use to APPLY it.
// Phase B review found rbac.requirePermission was dead code — no route called
// it — while /api/overview did ad-hoc checks. Every authenticated route must
// now go through authenticateRequest + authorizeUser (ADR-013).
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { getSessionUser, type SessionUser } from "@/lib/auth/session";
import { can, type Permission } from "@/lib/rbac";

function jsonError(code: string, status: number): NextResponse {
  return NextResponse.json({ error: { code } }, { status });
}

/** Step 1 — resolve the session; 401 (NextResponse) when absent/invalid. */
export async function authenticateRequest(
  req: NextRequest,
): Promise<{ ok: true; user: SessionUser } | { ok: false; response: NextResponse }> {
  const user = await getSessionUser(req);
  if (!user) {
    return { ok: false, response: jsonError("UNAUTHENTICATED", 401) };
  }
  return { ok: true, user };
}

/** Step 2 — role-vs-permission check; 403 (NextResponse) when denied, else null. */
export function authorizeUser(user: SessionUser, permission: Permission): NextResponse | null {
  if (!can(user.role, permission)) {
    return jsonError("FORBIDDEN", 403);
  }
  return null;
}

/** Convenience wrapper for the common two-step route shape. */
export async function authorizeRequest(
  req: NextRequest,
  permission: Permission,
): Promise<{ ok: true; user: SessionUser } | { ok: false; response: NextResponse }> {
  const auth = await authenticateRequest(req);
  if (!auth.ok) return auth;
  const denied = authorizeUser(auth.user, permission);
  if (denied) return { ok: false, response: denied };
  return auth;
}

/** Parse an absolute origin ("scheme://host[:port]") into a comparable key. */
function originKey(value: string): string | null {
  try {
    const u = new URL(value);
    return u.host ? `${u.protocol}//${u.host}`.toLowerCase() : null;
  } catch {
    return null;
  }
}

/** Deployment allowlist (Wave 3, DECISION-23): comma-separated absolute origins
 *  that the app is legitimately served from BEHIND a reverse proxy that
 *  rewrites the Host header (e.g. the preview gateway). Same-host requests
 *  keep passing as before; only EXPLICITLY configured public origins of this
 *  app itself are additionally accepted. A CSRF attacker cannot place their
 *  site in the operator's allowlist, so the protection is not weakened. */
export function trustedOrigins(env: Record<string, string | undefined> = process.env): string[] {
  return (env.AXIOM_TRUSTED_ORIGINS ?? "")
    .split(",")
    .map((entry) => originKey(entry.trim()))
    .filter((v): v is string => v !== null);
}

/** CSRF layer (DECISION-17, Phase C): browsers always attach an Origin header
 *  to cross-site state-changing requests, so a present-but-mismatched Origin
 *  reliably identifies cross-site request forgery. Sessions are additionally
 *  SameSite=Lax. An ABSENT Origin is allowed (non-browser clients, which CSRF
 *  protection cannot help anyway — they would need a stolen cookie). Every
 *  POST/PATCH/DELETE route calls this BEFORE touching the body.
 *
 *  Wave 3 correction (the deployed-preview 403 class): when the app runs
 *  behind a proxy that rewrites Host, the browser's Origin (public domain) no
 *  longer matches the Host the app sees — every mutation returned
 *  CSRF_ORIGIN_MISMATCH. Origin now passes when it is same-host OR an
 *  explicitly configured trusted public origin of this app. */
export function assertSameOrigin(req: NextRequest): NextResponse | null {
  const origin = req.headers.get("origin");
  if (!origin) return null;
  // Host header is mandatory in HTTP/1.1 but some runtimes (and tests) omit
  // it — fall back to the request URL's authority.
  const host = req.headers.get("host") ?? new URL(req.url).host;
  try {
    const requestOrigin = originKey(`${new URL(req.url).protocol}//${host}`);
    if (host && requestOrigin !== null && originKey(origin) === requestOrigin) return null;
  } catch {
    // malformed Origin falls through to rejection
  }
  const key = originKey(origin);
  if (key && trustedOrigins().includes(key)) return null;
  return NextResponse.json({ error: { code: "CSRF_ORIGIN_MISMATCH" } }, { status: 403 });
}
