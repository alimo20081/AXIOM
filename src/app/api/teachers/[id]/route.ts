// AXIOM — PATCH/DELETE /api/teachers/[id] (Phase C).
// PATCH: identity/workload/status (ARCHIVED is the removal flow)/availability.
// DELETE: Restrict FKs (assignments, demands, lessons) → friendly 409
// recommending ARCHIVE; never-used teachers (created by mistake) are
// deletable. ADR-015: published history is never cascade-erased.
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authorizeRequest, assertSameOrigin } from "@/lib/route-guards";
import { jsonError, parseJsonBody, prismaErrorResponse, auditTx } from "@/lib/api-helpers";
import { serializeAvailability, TeacherUpdateSchema } from "@/lib/validation";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

function teacherSnapshot(t: {
  code: string; fullNameAr: string; fullNameEn: string; status: string;
  maxWeeklyLessons: number | null; maxConsecutivePeriods: number | null;
  availabilityJson: string | null; qualificationsJson: string | null; notes: string | null;
}) {
  return {
    code: t.code, fullNameAr: t.fullNameAr, fullNameEn: t.fullNameEn, status: t.status,
    maxWeeklyLessons: t.maxWeeklyLessons, maxConsecutivePeriods: t.maxConsecutivePeriods,
    availabilityJson: t.availabilityJson, qualificationsJson: t.qualificationsJson, notes: t.notes,
  };
}

export async function PATCH(req: NextRequest, ctx: Ctx) {
  const origin = assertSameOrigin(req);
  if (origin) return origin;
  const auth = await authorizeRequest(req, "teachers.manage");
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(req, TeacherUpdateSchema);
  if (!body.ok) return body.response;
  const patch = body.data;
  const { id } = await ctx.params;

  const result = await db
    .$transaction(async (tx) => {
      const existing = await tx.teacher.findUnique({ where: { id } });
      if (!existing) {
        throw Object.assign(new Error("not found"), { response: jsonError("NOT_FOUND", 404) });
      }
      const updated = await tx.teacher.update({
        where: { id },
        data: {
          ...(patch.code !== undefined ? { code: patch.code } : {}),
          ...(patch.fullNameAr !== undefined ? { fullNameAr: patch.fullNameAr } : {}),
          ...(patch.fullNameEn !== undefined ? { fullNameEn: patch.fullNameEn } : {}),
          ...(patch.status !== undefined ? { status: patch.status } : {}),
          ...(patch.maxWeeklyLessons !== undefined ? { maxWeeklyLessons: patch.maxWeeklyLessons } : {}),
          ...(patch.maxConsecutivePeriods !== undefined ? { maxConsecutivePeriods: patch.maxConsecutivePeriods } : {}),
          ...(patch.availability !== undefined ? { availabilityJson: serializeAvailability(patch.availability) } : {}),
          ...(patch.qualifications !== undefined ? { qualificationsJson: JSON.stringify(patch.qualifications) } : {}),
          ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
        },
      });
      await auditTx(tx, {
        action: "teacher.update",
        actorUserId: auth.user.id,
        actorRole: auth.user.role,
        entityType: "teacher",
        entityId: id,
        before: teacherSnapshot(existing),
        after: teacherSnapshot(updated),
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
  const auth = await authorizeRequest(req, "teachers.manage");
  if (!auth.ok) return auth.response;

  const { id } = await ctx.params;

  const result = await db
    .$transaction(async (tx) => {
      const existing = await tx.teacher.findUnique({ where: { id } });
      if (!existing) {
        throw Object.assign(new Error("not found"), { response: jsonError("NOT_FOUND", 404) });
      }
      const [assignments, demands, lessons, homeroomClasses] = await Promise.all([
        tx.assignment.count({ where: { teacherId: id } }),
        tx.teacherDemand.count({ where: { teacherId: id } }),
        tx.timetableLesson.count({ where: { teacherId: id } }),
        tx.classGroup.count({ where: { homeroomTeacherId: id } }),
      ]);
      if (assignments > 0 || demands > 0 || lessons > 0 || homeroomClasses > 0) {
        throw Object.assign(
          new Error("teacher has history"),
          {
            response: jsonError("TEACHER_HAS_HISTORY", 409, {
              message: "This teacher is referenced by assignments, demands, lessons, or classes. Archive the teacher instead.",
              assignments, demands, lessons, homeroomClasses,
            }),
          },
        );
      }
      await tx.teacher.delete({ where: { id } }); // qualifications cascade (config)
      await auditTx(tx, {
        action: "teacher.delete",
        actorUserId: auth.user.id,
        actorRole: auth.user.role,
        entityType: "teacher",
        entityId: id,
        before: teacherSnapshot(existing),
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
