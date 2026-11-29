// AXIOM — /api/notifications/preferences (Wave 3, Phase H).
// GET: the user's own preference rows (created on first read so the UI can
// toggle them) + provider configuration status. PUT: update ONE category's
// enabled / mutedUntil. The BACKEND dispatcher honors these (not just UI).
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authenticateRequest, assertSameOrigin } from "@/lib/route-guards";
import { parseJsonBody } from "@/lib/api-helpers";
import { NotificationPrefUpdateSchema } from "@/lib/validation";
import { db } from "@/lib/db";
import { registeredProviders } from "@/lib/notifications/push-providers";

export const dynamic = "force-dynamic";

const KNOWN = ["ALL", "TIMETABLE_PUBLISHED", "DEMAND_REVIEWED", "ANNOUNCEMENT", "SYSTEM"] as const;

async function ensureRows(userId: string) {
  for (const category of KNOWN) {
    await db.notificationPreference.upsert({
      where: { userId_category: { userId, category } },
      create: { userId, category, enabled: true },
      update: {},
    });
  }
}

export async function GET(req: NextRequest) {
  const auth = await authenticateRequest(req);
  if (!auth.ok) return auth.response;
  const { user } = auth;
  await ensureRows(user.id);
  const prefs = await db.notificationPreference.findMany({
    where: { userId: user.id },
    orderBy: { category: "asc" },
  });
  return NextResponse.json({
    preferences: prefs.map((p) => ({
      category: p.category, enabled: p.enabled, mutedUntil: p.mutedUntil,
    })),
    pushProviders: registeredProviders().map((p) => ({
      name: p.name, configured: p.configured,
    })),
  });
}

export async function PUT(req: NextRequest) {
  const origin = assertSameOrigin(req);
  if (origin) return origin;
  const auth = await authenticateRequest(req);
  if (!auth.ok) return auth.response;
  const { user } = auth;

  const body = await parseJsonBody(req, NotificationPrefUpdateSchema);
  if (!body.ok) return body.response;
  const input = body.data;

  const mutedUntil = input.mutedUntil === null ? null : input.mutedUntil ?? undefined;
  const data: { enabled?: boolean; mutedUntil?: Date | null } = {};
  if (input.enabled !== undefined) data.enabled = input.enabled;
  if (mutedUntil !== undefined) data.mutedUntil = mutedUntil;

  await db.notificationPreference.upsert({
    where: { userId_category: { userId: user.id, category: input.category } },
    create: { userId: user.id, category: input.category, ...data },
    update: data,
  });

  const prefs = await db.notificationPreference.findMany({
    where: { userId: user.id },
    orderBy: { category: "asc" },
  });
  return NextResponse.json({
    preferences: prefs.map((p) => ({
      category: p.category, enabled: p.enabled, mutedUntil: p.mutedUntil,
    })),
  });
}
