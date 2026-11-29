// Wave 3 — Gate 0 authorization & CSRF regression suite.
//
// Reproduces and locks the deployed-preview 403 class: behind a reverse
// proxy that rewrites the Host header, every browser Origin (the public
// domain) mismatched the app-visible Host → CSRF_ORIGIN_MISMATCH on every
// mutation (reported on /api/solver/runs). The fix (DECISION-23): Origin
// passes when same-host OR an explicitly configured trusted public origin
// (AXIOM_TRUSTED_ORIGINS). Cross-site origins stay rejected.
//
// Also locks the authorization matrix for solver runs (super admin / admin
// allowed; teacher denied; unauthenticated 401) and session-validity cases.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { createSession, revokeSession, SESSION_COOKIE } from "@/lib/auth/session";
import { assertSameOrigin, trustedOrigins } from "@/lib/route-guards";
import * as solverRunsRoute from "@/app/api/solver/runs/route";

const BASE = "http://localhost:3000";
const PREVIEW_ORIGIN = "https://preview-axiom.example"; // stands in for the public domain

function apiReq(
  path: string,
  method: string,
  opts: { token?: string; body?: unknown; origin?: string; host?: string } = {},
): NextRequest {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  if (opts.token) headers["cookie"] = `${SESSION_COOKIE}=${opts.token}`;
  if (opts.origin !== undefined) headers["origin"] = opts.origin;
  if (opts.host !== undefined) headers["host"] = opts.host;
  const url = opts.host ? `http://${opts.host}${path}` : `${BASE}${path}`;
  return new NextRequest(url, {
    method,
    headers,
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  }) as NextRequest;
}

async function bodyOf(res: Response) {
  return res.json() as Promise<{ error?: { code?: string } }>;
}

describe("Wave 3 G0 — CSRF origin guard behind a reverse proxy (the deployed 403)", () => {
  const PREV = process.env.AXIOM_TRUSTED_ORIGINS;
  afterAll(() => {
    if (PREV === undefined) delete process.env.AXIOM_TRUSTED_ORIGINS;
    else process.env.AXIOM_TRUSTED_ORIGINS = PREV;
  });

  test("same-origin still passes without any trusted-origin config", () => {
    process.env.AXIOM_TRUSTED_ORIGINS = "";
    const req = apiReq("/x", "POST", { origin: `${BASE}` });
    expect(assertSameOrigin(req)).toBeNull();
  });

  test("cross-site origin is rejected (403 CSRF_ORIGIN_MISMATCH) — unchanged", () => {
    process.env.AXIOM_TRUSTED_ORIGINS = PREVIEW_ORIGIN;
    const req = apiReq("/x", "POST", { origin: "https://evil.example" });
    const res = assertSameOrigin(req)!;
    expect(res.status).toBe(403);
  });

  test("absent Origin passes (non-browser clients) — unchanged", () => {
    process.env.AXIOM_TRUSTED_ORIGINS = "";
    const req = apiReq("/x", "POST", {});
    expect(assertSameOrigin(req)).toBeNull();
  });

  test("malformed Origin is rejected", () => {
    process.env.AXIOM_TRUSTED_ORIGINS = "";
    const req = apiReq("/x", "POST", { origin: "not-a-url" });
    const res = assertSameOrigin(req)!;
    expect(res.status).toBe(403);
  });

  test("REPRODUCTION: public-domain Origin over a Host-rewriting proxy passes when trusted", () => {
    // the deployed shape: browser Origin = public domain, app sees internal Host
    process.env.AXIOM_TRUSTED_ORIGINS = PREVIEW_ORIGIN;
    const req = apiReq("/x", "POST", { origin: PREVIEW_ORIGIN, host: "localhost:3000" });
    expect(assertSameOrigin(req)).toBeNull();
  });

  test("the same proxy shape WITHOUT the trusted config stays rejected (guards the fix)", () => {
    process.env.AXIOM_TRUSTED_ORIGINS = "";
    const req = apiReq("/x", "POST", { origin: PREVIEW_ORIGIN, host: "localhost:3000" });
    const res = assertSameOrigin(req)!;
    expect(res.status).toBe(403);
  });

  test("trustedOrigins parses/normalizes the env list; junk entries are dropped", () => {
    expect(trustedOrigins({ AXIOM_TRUSTED_ORIGINS: `${PREVIEW_ORIGIN}, https://other.example , not-a-url` }))
      .toEqual([PREVIEW_ORIGIN, "https://other.example"]);
    expect(trustedOrigins({})).toEqual([]);
  });

  test("END-TO-END reproduction: POST /api/solver/runs as admin via proxy shape passes CSRF (reaches real handling)", async () => {
    process.env.AXIOM_TRUSTED_ORIGINS = PREVIEW_ORIGIN;
    const user = await db.user.findFirst({ where: { username: "principal", role: "ADMIN" } });
    if (!user) return; // fixture absent in bare environments
    const token = await createSession(user.id, "127.0.0.1", "wave3-test");
    try {
      const req = apiReq("/api/solver/runs", "POST", {
        token,
        origin: PREVIEW_ORIGIN,
        host: "localhost:3000",
        body: { maxTimeSeconds: 0 }, // invalid on purpose: proves we got PAST CSRF+auth into zod
      });
      const res = await solverRunsRoute.POST(req);
      const data = await bodyOf(res);
      expect([400, 422]).toContain(res.status);
      expect(data.error?.code).not.toBe("CSRF_ORIGIN_MISMATCH");
    } finally {
      await revokeSession(token);
      process.env.AXIOM_TRUSTED_ORIGINS = "";
    }
  });
});

describe("Wave 3 G0 — solver-run authorization matrix", () => {
  const sessions: string[] = [];
  afterAll(async () => {
    for (const t of sessions) await revokeSession(t).catch(() => {});
  });
  const mkSession = async (role: "SUPER_ADMIN" | "ADMIN" | "TEACHER") => {
    const user = await db.user.findFirst({ where: { username: role === "TEACHER" ? "ahmed.t" : role === "ADMIN" ? "principal" : "sysadmin" } });
    if (!user) throw new Error(`no ${role} fixture user`);
    const token = await createSession(user.id, "127.0.0.1", "wave3-test");
    sessions.push(token);
    return token;
  };

  test("unauthenticated GET /api/solver/runs → 401 (not 403)", async () => {
    const res = await solverRunsRoute.GET(apiReq("/api/solver/runs", "GET"));
    expect(res.status).toBe(401);
    expect((await bodyOf(res)).error?.code).toBe("UNAUTHENTICATED");
  });

  test("super admin GET → 200", async () => {
    const res = await solverRunsRoute.GET(apiReq("/api/solver/runs", "GET", { token: await mkSession("SUPER_ADMIN") }));
    expect(res.status).toBe(200);
  });

  test("admin GET → 200", async () => {
    const res = await solverRunsRoute.GET(apiReq("/api/solver/runs", "GET", { token: await mkSession("ADMIN") }));
    expect(res.status).toBe(200);
  });

  test("teacher GET → 403 FORBIDDEN (correct denial, stays)", async () => {
    const res = await solverRunsRoute.GET(apiReq("/api/solver/runs", "GET", { token: await mkSession("TEACHER") }));
    expect(res.status).toBe(403);
    expect((await bodyOf(res)).error?.code).toBe("FORBIDDEN");
  });

  test("expired/revoked session GET → 401", async () => {
    const token = await mkSession("ADMIN");
    await revokeSession(token);
    const res = await solverRunsRoute.GET(apiReq("/api/solver/runs", "GET", { token }));
    expect(res.status).toBe(401);
  });

  test("garbage session cookie GET → 401", async () => {
    const res = await solverRunsRoute.GET(apiReq("/api/solver/runs", "GET", { token: "not-a-real-token" }));
    expect(res.status).toBe(401);
  });
});
