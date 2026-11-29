// AXIOM — GET /api/notifications (Wave 3, Phase H).
// The signed-in user's OWN notifications only (recipient isolation);
// unread count included; expired rows hidden; opportunistic outbox
// dispatch (at-least-once delivery without a separate worker process).
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authenticateRequest } from "@/lib/route-guards";
import { db } from "@/lib/db";
import { dispatchOutbox } from "@/lib/notifications/service";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await authenticateRequest(req);
  if (!auth.ok) return auth.response;
  const { user } = auth;

  // opportunistic dispatch: never blocks the response on failure
  try {
    await dispatchOutbox();
  } catch {
    // recorded inside dispatchOutbox where possible; ignore here
  }

  const url = new URL(req.url);
  const unreadOnly = url.searchParams.get("unreadOnly") === "1";

  const now = new Date();
  const where = {
    userId: user.id,
    ...(unreadOnly ? { readAt: null } : {}),
    OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
  };

  const [items, unreadCount] = await Promise.all([
    db.notification.findMany({ where, orderBy: { createdAt: "desc" }, take: 100 }),
    db.notification.count({ where: { userId: user.id, readAt: null } }),
  ]);

  return NextResponse.json({
    notifications: items.map((n) => ({
      id: n.id,
      category: n.category,
      titleAr: n.titleAr,
      titleEn: n.titleEn,
      bodyAr: n.bodyAr,
      bodyEn: n.bodyEn,
      entityType: n.entityType,
      entityId: n.entityId,
      readAt: n.readAt,
      createdAt: n.createdAt,
    })),
    unreadCount,
  });
}
