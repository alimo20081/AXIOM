// AXIOM — POST /api/auth/login
// Rate-limited, audited login that sets an HttpOnly session cookie.
// Phase B review corrections:
//  * rate limiting now uses src/lib/rate-limit.ts (rightmost XFF entry as
//    the bucket key + map sweeping) instead of trusting the raw header;
//  * password verification is async (scrypt no longer blocks the event loop);
//  * auth audit events are critical: losing the record fails the request.
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { hashPassword, passwordNeedsRehash, verifyPassword } from "@/lib/auth/password";
import { createSession, SESSION_COOKIE, SESSION_TTL_MS } from "@/lib/auth/session";
import { audit } from "@/lib/audit";
import {
  clientIpFromXff,
  isRateLimited,
  recordRateFailure,
  sweepRateMap,
  type RateWindow,
} from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  username: z.string().min(1).max(100),
  password: z.string().min(1).max(200),
});

// Simple in-memory limiter (per IP). Phase 16 moves this to a durable store.
const WINDOW_MS = 5 * 60 * 1000;
const MAX_FAILURES = 10;
const RATE_OPTS = { windowMs: WINDOW_MS, max: MAX_FAILURES };
const failures = new Map<string, RateWindow>();

export async function POST(req: NextRequest) {
  // rightmost x-forwarded-for entry = address appended by the trusted proxy
  // (ADR-005); leftmost entries are client-controlled and spoofable.
  const ip = clientIpFromXff(req.headers.get("x-forwarded-for"));
  const userAgent = req.headers.get("user-agent") ?? undefined;

  if (isRateLimited(failures, ip, RATE_OPTS)) {
    return NextResponse.json(
      { error: { code: "RATE_LIMITED" } },
      { status: 429 },
    );
  }

  let body: z.infer<typeof bodySchema>;
  try {
    body = bodySchema.parse(await req.json());
  } catch {
    return NextResponse.json({ error: { code: "INVALID_INPUT" } }, { status: 400 });
  }

  const user = await db.user.findFirst({
    where: { OR: [{ username: body.username }, { email: body.username }] },
    orderBy: { createdAt: "asc" }, // deterministic when username==another user's email
  });

  const validCredentials = user ? await verifyPassword(body.password, user.passwordHash) : false;

  if (!user || !validCredentials) {
    recordRateFailure(failures, ip, RATE_OPTS);
    sweepRateMap(failures, RATE_OPTS); // bound memory under spoofed-key floods
    await audit(
      {
        action: "auth.login_failed",
        entityType: "user",
        entityId: user?.id ?? body.username,
        ip,
        userAgent,
        after: { username: body.username },
      },
      { critical: true },
    );
    return NextResponse.json({ error: { code: "INVALID_CREDENTIALS" } }, { status: 401 });
  }

  // Upgrade valid legacy hashes after successful authentication. This keeps
  // old accounts working while moving them to the current scrypt work factor.
  if (passwordNeedsRehash(user.passwordHash)) {
    await db.user.update({
      where: { id: user.id },
      data: { passwordHash: await hashPassword(body.password) },
    });
  }

  if (user.status !== "ACTIVE") {
    await audit(
      {
        action: "auth.login_blocked_disabled",
        actorUserId: user.id,
        actorRole: user.role,
        ip,
        userAgent,
      },
      { critical: true },
    );
    return NextResponse.json({ error: { code: "ACCOUNT_DISABLED" } }, { status: 403 });
  }

  const token = await createSession(user.id, ip, userAgent);
  await db.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
  await audit(
    {
      action: "auth.login",
      actorUserId: user.id,
      actorRole: user.role,
      entityType: "user",
      entityId: user.id,
      ip,
      userAgent,
    },
    { critical: true },
  );

  const res = NextResponse.json({
    user: { id: user.id, username: user.username, role: user.role, locale: user.locale },
  });
  res.cookies.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_TTL_MS / 1000,
    secure: process.env.NODE_ENV === "production",
  });
  return res;
}
