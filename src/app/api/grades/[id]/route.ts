// AXIOM — PATCH/DELETE /api/grades/[id] (Phase C).
// PATCH: level/name/orderIndex; archived=true is the soft-removal flow.
// DELETE: DB Restrict chain (timetables / assignments via classes) → 409
// with an explicit reason; grades with only configuration children are
// deletable (cascade removes their classes — config only, never history).
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authorizeRequest, assertSameOrigin } from "@/lib/route-guards";
import { jsonError, parseJsonBody, prismaErrorResponse, auditTx } from "@/lib/api-helpers";
import { GradeUpdateSchema } from "@/lib/validation";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

function gradeSnapshot(g: { level: number; nameAr: string; nameEn: string; orderIndex: number; archived: boolean }) {
  return { level: g.level, nameAr: g.nameAr, nameEn: g.nameEn, orderIndex: g.orderIndex, archived: g.archived };
}

export async function PATCH(req: NextRequest, ctx: Ctx) {
  const origin = assertSameOrigin(req);
  if (origin) return origin;
  const auth = await authorizeRequest(req, "academic.write");
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(req, GradeUpdateSchema);
  if (!body.ok) return body.response;
  const patch = body.data;
  const { id } = await ctx.params;

  const result = await db
    .$transaction(async (tx) => {
      const existing = await tx.grade.findUnique({ where: { id } });
      if (!existing) {
        throw Object.assign(new Error("not found"), { response: jsonError("NOT_FOUND", 404) });
      }
      const updated = await tx.grade.update({
        where: { id },
        data: {
          ...(patch.level !== undefined ? { level: patch.level } : {}),
          ...(patch.nameAr !== undefined ? { nameAr: patch.nameAr } : {}),
          ...(patch.nameEn !== undefined ? { nameEn: patch.nameEn } : {}),
          ...(patch.orderIndex !== undefined ? { orderIndex: patch.orderIndex } : {}),
          ...(patch.archived !== undefined ? { archived: patch.archived } : {}),
        },
      });
      await auditTx(tx, {
        action: "grade.update",
        actorUserId: auth.user.id,
        actorRole: auth.user.role,
        entityType: "grade",
        entityId: id,
        before: gradeSnapshot(existing),
        after: gradeSnapshot(updated),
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
      const existing = await tx.grade.findUnique({ where: { id } });
      if (!existing) {
        throw Object.assign(new Error("not found"), { response: jsonError("NOT_FOUND", 404) });
      }
      // friendly pre-checks for the Restrict chains (DB enforces them anyway)
      const [assignments, timetables] = await Promise.all([
        tx.assignment.count({ where: { classGroup: { gradeId: id } } }),
        tx.timetable.count({ where: { gradeId: id } }),
      ]);
      if (assignments > 0 || timetables > 0) {
        throw Object.assign(
          new Error("grade has history"),
          {
            response: jsonError("GRADE_HAS_HISTORY", 409, {
              message: "This grade has classes with assignments or timetables. Archive it instead.",
              assignments, timetables,
            }),
          },
        );
      }
      const classes = await tx.classGroup.findMany({ where: { gradeId: id }, select: { id: true, code: true } });
      await tx.grade.delete({ where: { id } }); // cascades its (assignment-free) classes
      await auditTx(tx, {
        action: "grade.delete",
        actorUserId: auth.user.id,
        actorRole: auth.user.role,
        entityType: "grade",
        entityId: id,
        before: { ...gradeSnapshot(existing), cascadedClasses: classes.map((c) => c.code) },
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
