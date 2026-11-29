// AXIOM — POST /api/notifications/mark-read (Wave 3, Phase H).
// Mark the user's OWN notifications read (by ids or all). Recipient
// isolation is enforced by the userId filter — one user can never touch
// another user's notification rows.
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authenticateRequest, assertSameOrigin } from "@/lib/route-guards";
import { parseJsonBody } from "@/lib/api-helpers";
import { NotificationsMarkReadSchema } from "@/lib/validation";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const origin = assertSameOrigin(req);
  if (origin) return origin;
  const auth = await authenticateRequest(req);
  if (!auth.ok) return auth.response;
  const { user } = auth;

  const body = await parseJsonBody(req, NotificationsMarkReadSchema);
  if (!body.ok) return body.response;
  const input = body.data;

  const result = await db.notification.updateMany({
    where: {
      userId: user.id,
      // explicit ids: only those rows; all: every unread row
      ...(input.ids !== undefined ? { id: { in: input.ids } } : { readAt: null }),
    },
    data: { readAt: new Date() },
  });

  return NextResponse.json({ updated: result.count });
}
