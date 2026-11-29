// AXIOM — opaque server-side sessions (HttpOnly cookie + hashed token).
// The cookie carries a random 32-byte token; only its sha256 is stored,
// so a database leak does not expose usable session tokens.
import { createHash, randomBytes } from "crypto";
import type { NextRequest } from "next/server";
import { cookies } from "next/headers";
import { db } from "@/lib/db";

export const SESSION_COOKIE = "axiom_session";
export const SESSION_TTL_MS = 8 * 60 * 60 * 1000; // 8 hours

export function sha256(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

export type SessionUser = {
  id: string;
  username: string;
  role: "SUPER_ADMIN" | "ADMIN" | "TEACHER";
  locale: "ar" | "en";
  displayName: string | null;
};

export async function createSession(
  userId: string,
  ip?: string,
  userAgent?: string,
): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await db.session.create({
    data: {
      tokenHash: sha256(token),
      userId,
      expiresAt: new Date(Date.now() + SESSION_TTL_MS),
      ip: ip ?? null,
      userAgent: userAgent ?? null,
    },
  });
  return token;
}

/** Resolve the authenticated user from the request cookie, or null. */
export async function getSessionUser(req?: NextRequest): Promise<SessionUser | null> {
  let token: string | undefined;
  if (req) {
    token = req.cookies.get(SESSION_COOKIE)?.value;
  } else {
    const store = await cookies();
    token = store.get(SESSION_COOKIE)?.value;
  }
  if (!token) return null;
  const session = await db.session.findUnique({
    where: { tokenHash: sha256(token) },
    include: { user: true },
  });
  if (!session || session.revokedAt || session.expiresAt < new Date()) return null;
  if (session.user.status !== "ACTIVE") return null;
  return {
    id: session.user.id,
    username: session.user.username,
    role: session.user.role as SessionUser["role"],
    locale: session.user.locale as "ar" | "en",
    displayName: session.user.email ?? session.user.username,
  };
}

export async function revokeSession(token: string): Promise<void> {
  await db.session.updateMany({
    where: { tokenHash: sha256(token), revokedAt: null },
    data: { revokedAt: new Date() },
  });
}
