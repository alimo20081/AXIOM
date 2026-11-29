// AXIOM — POST /api/auth/logout — revokes the session server-side.
import { NextRequest, NextResponse } from "next/server";
import { revokeSession, SESSION_COOKIE, getSessionUser } from "@/lib/auth/session";
import { audit } from "@/lib/audit";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const user = await getSessionUser(req);
  const token = req.cookies.get(SESSION_COOKIE)?.value;
  if (token) await revokeSession(token);
  if (user) {
    await audit(
      {
        action: "auth.logout",
        actorUserId: user.id,
        actorRole: user.role,
        entityType: "user",
        entityId: user.id,
      },
      { critical: true }, // ADR-012: auth events are fail-closed
    );
  }
  const res = NextResponse.json({ ok: true });
  res.cookies.set(SESSION_COOKIE, "", { path: "/", maxAge: 0 });
  return res;
}
