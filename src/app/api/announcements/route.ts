// AXIOM — POST /api/announcements (Wave 3, Phase H).
// Administrative announcement → persistent in-app notification for every
// ACTIVE teacher with a teacher profile (announce scope), created in ONE
// transaction through the outbox (dedup on the announcement event id).
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authorizeRequest, assertSameOrigin } from "@/lib/route-guards";
import { parseJsonBody, auditTx } from "@/lib/api-helpers";
import { AnnouncementCreateSchema } from "@/lib/validation";
import { db } from "@/lib/db";
import { notifyUsers } from "@/lib/notifications/service";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const origin = assertSameOrigin(req);
  if (origin) return origin;
  const auth = await authorizeRequest(req, "announcements.manage");
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(req, AnnouncementCreateSchema);
  if (!body.ok) return body.response;
  const input = body.data;

  const expiresAt = input.expiresAfterDays
    ? new Date(Date.now() + input.expiresAfterDays * 86_400_000)
    : null;

  const result = await db.$transaction(async (tx) => {
    // recipients: every ACTIVE teacher user
    const teachers = await tx.teacher.findMany({
      where: { status: "ACTIVE" },
      select: { userId: true },
    });
    const userIds = (
      await tx.user.findMany({
        where: {
          id: { in: teachers.map((t) => t.userId).filter((v): v is string => v !== null) },
          status: "ACTIVE",
        },
        select: { id: true },
      })
    ).map((u) => u.id);

    // dedup key: the announcement content + minute bucket (admin retry of an
    // identical announcement within the same minute is not a new event)
    const dedupKey = `announcement:${Buffer.from(
      `${input.titleAr}|${input.titleEn}|${userIds.length}|${Math.floor(Date.now() / 60_000)}`,
    ).toString("base64url").slice(0, 60)}`;

    const created = await notifyUsers(tx, {
      userIds,
      category: "ANNOUNCEMENT",
      titleAr: input.titleAr,
      titleEn: input.titleEn,
      bodyAr: input.bodyAr,
      bodyEn: input.bodyEn,
      entityType: "announcement",
      dedupKey,
      expiresAt: expiresAt ?? undefined,
    });

    await auditTx(tx, {
      action: "announcement.create",
      actorUserId: auth.user.id,
      actorRole: auth.user.role,
      entityType: "announcement",
      entityId: dedupKey,
      after: { titleAr: input.titleAr, titleEn: input.titleEn, recipients: userIds.length, created: created.length },
    });
    return { recipients: created.length };
  });

  return NextResponse.json({ ok: true, notifications: result.recipients });
}
