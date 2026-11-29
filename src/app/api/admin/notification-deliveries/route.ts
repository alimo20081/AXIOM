// AXIOM — GET /api/admin/notification-deliveries (Wave 3, Phase H).
// Administrative delivery monitoring: recent push-delivery records
// (SENT / FAILED / FAILED_PERMANENT / SKIPPED_*) with outbox retry status.
// Admin-only (notifications.read + announcements.manage roles may inspect
// operational failures; the route requires the administrative read set —
// a dedicated "notifications.read" is held by teachers too, so the route
// requires the ADMIN-grade permission by checking announcements.manage).
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authorizeRequest } from "@/lib/route-guards";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await authorizeRequest(req, "announcements.manage");
  if (!auth.ok) return auth.response;

  const deliveries = await db.notificationDelivery.findMany({
    orderBy: { createdAt: "desc" },
    take: 100,
    select: {
      id: true,
      outboxId: true,
      provider: true,
      status: true,
      detail: true,
      createdAt: true,
    },
  });
  const outboxIds = [...new Set(deliveries.map((d) => d.outboxId))];
  const outboxes = await db.notificationOutbox.findMany({
    where: { id: { in: outboxIds } },
    select: { id: true, status: true, attempts: true, lastError: true, nextAttemptAt: true },
  });

  return NextResponse.json({
    deliveries,
    outboxes: outboxes.map((o) => ({
      id: o.id,
      status: o.status,
      attempts: o.attempts,
      lastError: o.lastError,
      nextAttemptAt: o.nextAttemptAt,
    })),
  });
}
