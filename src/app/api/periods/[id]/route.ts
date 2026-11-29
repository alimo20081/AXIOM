// AXIOM — PATCH/DELETE /api/periods/[id] (Phase C).
// PATCH: edit name/kind/times/orderIndex (unique per year → 409 on collision).
// DELETE: blocked (409 PERIOD_IN_USE) while ANY timetable lesson of the same
// academic year COVERS the period (dayIndex any, periodIndex <= oi <
// periodIndex + length) — published history stays valid and drafts are not
// silently corrupted (DECISION-21).
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authorizeRequest, assertSameOrigin } from "@/lib/route-guards";
import { jsonError, parseJsonBody, prismaErrorResponse, auditTx } from "@/lib/api-helpers";
import { PeriodUpdateSchema } from "@/lib/validation";
import { db } from "@/lib/db";
import type { Prisma } from "@prisma/client";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

function periodSnapshot(p: {
  orderIndex: number; nameAr: string; nameEn: string; kind: string;
  startTime: string; endTime: string; academicYearId: string;
}) {
  return {
    orderIndex: p.orderIndex, nameAr: p.nameAr, nameEn: p.nameEn, kind: p.kind,
    startTime: p.startTime, endTime: p.endTime, academicYearId: p.academicYearId,
  };
}

/** Lessons of the year that COVER orderIndex oi (block-aware). */
async function lessonsCovering(tx: Prisma.TransactionClient, academicYearId: string, oi: number) {
  // fetch candidates then filter in JS: Prisma cannot compute
  // periodIndex + length in a WHERE clause
  const lessons = await tx.timetableLesson.findMany({
    where: { academicYearId, periodIndex: { lte: oi } },
  });
  return lessons.filter((l) => l.periodIndex + l.length > oi);
}

export async function PATCH(req: NextRequest, ctx: Ctx) {
  const origin = assertSameOrigin(req);
  if (origin) return origin;
  const auth = await authorizeRequest(req, "academic.write");
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(req, PeriodUpdateSchema);
  if (!body.ok) return body.response;
  const patch = body.data;

  const { id } = await ctx.params;

  const result = await db
    .$transaction(async (tx) => {
      const existing = await tx.period.findUnique({ where: { id } });
      if (!existing) {
        throw Object.assign(new Error("not found"), { response: jsonError("NOT_FOUND", 404) });
      }
      const startTime = patch.startTime ?? existing.startTime;
      const endTime = patch.endTime ?? existing.endTime;
      if (endTime <= startTime) {
        throw Object.assign(
          new Error("bad times"),
          { response: jsonError("VALIDATION_ERROR", 400, [{ path: "endTime", message: "endTime must be after startTime" }]) },
        );
      }
      const updated = await tx.period.update({
        where: { id },
        data: {
          ...(patch.orderIndex !== undefined ? { orderIndex: patch.orderIndex } : {}),
          ...(patch.nameAr !== undefined ? { nameAr: patch.nameAr } : {}),
          ...(patch.nameEn !== undefined ? { nameEn: patch.nameEn } : {}),
          ...(patch.kind !== undefined ? { kind: patch.kind } : {}),
          ...(patch.startTime !== undefined ? { startTime: patch.startTime } : {}),
          ...(patch.endTime !== undefined ? { endTime: patch.endTime } : {}),
        },
      });
      await auditTx(tx, {
        action: "period.update",
        actorUserId: auth.user.id,
        actorRole: auth.user.role,
        entityType: "period",
        entityId: id,
        before: periodSnapshot(existing),
        after: periodSnapshot(updated),
      });
      return updated;
    })
    .catch((e: unknown) => {
      const mapped = prismaErrorResponse(e);
      return mapped ?? ((e as { response?: NextResponse }).response ?? null);
    });

  if (result instanceof NextResponse || result === null) {
    return result ?? jsonError("INTERNAL", 500);
  }
  return NextResponse.json(result);
}

export async function DELETE(req: NextRequest, ctx: Ctx) {
  const origin = assertSameOrigin(req);
  if (origin) return origin;
  const auth = await authorizeRequest(req, "academic.write");
  if (!auth.ok) return auth.response;

  const { id } = await ctx.params;

  const result = await db
    .$transaction(async (tx) => {
      const existing = await tx.period.findUnique({ where: { id } });
      if (!existing) {
        throw Object.assign(new Error("not found"), { response: jsonError("NOT_FOUND", 404) });
      }
      const covering = await lessonsCovering(tx, existing.academicYearId, existing.orderIndex);
      if (covering.length > 0) {
        throw Object.assign(
          new Error("period in use"),
          {
            response: jsonError("PERIOD_IN_USE", 409, {
              message: "A timetable lesson covers this period — delete or move those lessons first.",
              lessons: covering.length,
            }),
          },
        );
      }
      await tx.period.delete({ where: { id } });
      await auditTx(tx, {
        action: "period.delete",
        actorUserId: auth.user.id,
        actorRole: auth.user.role,
        entityType: "period",
        entityId: id,
        before: periodSnapshot(existing),
      });
      return { ok: true };
    })
    .catch((e: unknown) => {
      const mapped = prismaErrorResponse(e);
      return mapped ?? ((e as { response?: NextResponse }).response ?? null);
    });

  if (result instanceof NextResponse || result === null) {
    return result ?? jsonError("INTERNAL", 500);
  }
  return NextResponse.json({ ok: true });
}
