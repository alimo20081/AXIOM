// AXIOM — POST/DELETE /api/devices (Wave 3, Phase H).
// Push device registration for the signed-in user. Tokens are tied to the
// OWNING user; DELETE unregisters (server-side, idempotent). A token that
// registers under a different user replaces the old binding (FCM tokens
// are per-device — the newest owner wins; the old row is deactivated).
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authenticateRequest, assertSameOrigin } from "@/lib/route-guards";
import { parseJsonBody } from "@/lib/api-helpers";
import { DeviceRegisterSchema, DeviceUnregisterSchema } from "@/lib/validation";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const origin = assertSameOrigin(req);
  if (origin) return origin;
  const auth = await authenticateRequest(req);
  if (!auth.ok) return auth.response;
  const { user } = auth;

  const body = await parseJsonBody(req, DeviceRegisterSchema);
  if (!body.ok) return body.response;
  const { provider, token, platform } = body.data;

  await db.$transaction(async (tx) => {
    // same token re-registered under a different user: deactivate the old
    // binding (a physical device push channel belongs to its current user)
    await tx.deviceRegistration.updateMany({
      where: { provider, token, NOT: { userId: user.id }, active: true },
      data: { active: false, deactivatedAt: new Date(), deactivatedReason: "REPLACED" },
    });
    await tx.deviceRegistration.upsert({
      where: { provider_token: { provider, token } },
      create: { userId: user.id, provider, token, platform },
      update: { userId: user.id, platform, active: true, lastSeenAt: new Date(), deactivatedAt: null, deactivatedReason: null },
    });
  });

  return NextResponse.json({ ok: true });
}

export async function DELETE(req: NextRequest) {
  const origin = assertSameOrigin(req);
  if (origin) return origin;
  const auth = await authenticateRequest(req);
  if (!auth.ok) return auth.response;
  const { user } = auth;

  const body = await parseJsonBody(req, DeviceUnregisterSchema);
  if (!body.ok) return body.response;
  const { provider, token } = body.data;

  // only the owner may unregister their device binding
  const result = await db.deviceRegistration.updateMany({
    where: { provider, token, userId: user.id, active: true },
    data: { active: false, deactivatedAt: new Date(), deactivatedReason: "UNREGISTERED" },
  });
  return NextResponse.json({ updated: result.count });
}
