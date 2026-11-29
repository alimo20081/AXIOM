// AXIOM — PATCH/DELETE /api/academic-years/[id] (Phase C).
// PATCH: rename/dates/status; isCurrent switch runs as a transaction
// (unset the old current year, set this one — ADR-015). The current year
// cannot be archived or un-set directly (switch to another year instead).
// DELETE: blocked by Restrict FKs while timetables/demands/solver runs
// reference the year — published history is never cascade-erased (ADR-015).
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authorizeRequest, assertSameOrigin } from "@/lib/route-guards";
import { jsonError, parseJsonBody, prismaErrorResponse, auditTx } from "@/lib/api-helpers";
import { AcademicYearUpdateSchema } from "@/lib/validation";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

function yearSnapshot(y: {
  name: string; startDate: Date; endDate: Date; status: string; isCurrent: boolean;
}) {
  return {
    name: y.name, startDate: y.startDate, endDate: y.endDate,
    status: y.status, isCurrent: y.isCurrent,
  };
}

export async function PATCH(req: NextRequest, ctx: Ctx) {
  const origin = assertSameOrigin(req);
  if (origin) return origin;
  const auth = await authorizeRequest(req, "academic.write");
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(req, AcademicYearUpdateSchema);
  if (!body.ok) return body.response;
  const patch = body.data;

  const { id } = await ctx.params;

  const result = await db
    .$transaction(async (tx) => {
      const existing = await tx.academicYear.findUnique({ where: { id } });
      if (!existing) {
        throw Object.assign(new Error("not found"), { response: jsonError("NOT_FOUND", 404) });
      }
      if (patch.isCurrent === false && existing.isCurrent) {
        throw Object.assign(
          new Error("cannot unset current"),
          { response: jsonError("CANNOT_UNSET_CURRENT", 409, { message: "Switch the current year to another year instead of unsetting this one." }) },
        );
      }
      if (patch.status === "ARCHIVED" && (existing.isCurrent || patch.isCurrent === true)) {
        throw Object.assign(
          new Error("cannot archive current"),
          { response: jsonError("CANNOT_ARCHIVE_CURRENT", 409, { message: "Switch the current year away before archiving this one." }) },
        );
      }
      // merged date range check (zod only sees the patch in isolation)
      const startDate = patch.startDate ?? existing.startDate;
      const endDate = patch.endDate ?? existing.endDate;
      if (endDate <= startDate) {
        throw Object.assign(
          new Error("bad dates"),
          { response: jsonError("VALIDATION_ERROR", 400, [{ path: "endDate", message: "endDate must be after startDate" }]) },
        );
      }
      if (patch.isCurrent === true) {
        await tx.academicYear.updateMany({
          where: { schoolId: existing.schoolId, isCurrent: true, NOT: { id } },
          data: { isCurrent: false },
        });
      }
      const updated = await tx.academicYear.update({
        where: { id },
        data: {
          ...(patch.name !== undefined ? { name: patch.name } : {}),
          ...(patch.status !== undefined ? { status: patch.status } : {}),
          ...(patch.isCurrent !== undefined ? { isCurrent: patch.isCurrent } : {}),
          ...(patch.startDate !== undefined ? { startDate: patch.startDate } : {}),
          ...(patch.endDate !== undefined ? { endDate: patch.endDate } : {}),
          // a current year is an ACTIVE year by definition (same rule as create)
          ...(patch.isCurrent === true && patch.status === undefined
            ? { status: "ACTIVE" as const }
            : {}),
        },
      });
      await auditTx(tx, {
        action: "academicYear.update",
        actorUserId: auth.user.id,
        actorRole: auth.user.role,
        entityType: "academicYear",
        entityId: id,
        before: yearSnapshot(existing),
        after: yearSnapshot(updated),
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
      const existing = await tx.academicYear.findUnique({ where: { id } });
      if (!existing) {
        throw Object.assign(new Error("not found"), { response: jsonError("NOT_FOUND", 404) });
      }
      // Restrict FKs (timetables / teacher demands / solver runs) raise P2003;
      // map it to a friendlier code so the admin knows WHY deletion is blocked.
      const [timetableCount, demandCount, solverRunCount] = await Promise.all([
        tx.timetable.count({ where: { academicYearId: id } }),
        tx.teacherDemand.count({ where: { academicYearId: id } }),
        tx.solverRun.count({ where: { academicYearId: id } }),
      ]);
      if (timetableCount > 0 || demandCount > 0 || solverRunCount > 0) {
        throw Object.assign(
          new Error("year has history"),
          {
            response: jsonError("YEAR_HAS_HISTORY", 409, {
              message: "This academic year has timetables, demands, or solver runs and cannot be deleted. Archive it instead.",
              timetableCount, demandCount, solverRunCount,
            }),
          },
        );
      }
      // audit D29 (Wave 2 audit): relying on the database cascades alone
      // BREAKS on SQLite (and is fragile on PostgreSQL): the Grade→ClassGroup
      // cascade can fire while Assignment rows still reference the class
      // (Restrict), so deleting a POPULATED year failed with a raw FK error
      // even though the history guard above passed. Delete the children in
      // explicit FK-safe order, then the year row itself.
      await tx.assignment.deleteMany({ where: { academicYearId: id } });
      await tx.classGroup.deleteMany({ where: { academicYearId: id } });
      await tx.grade.deleteMany({ where: { academicYearId: id } });
      await tx.subject.deleteMany({ where: { academicYearId: id } });
      await tx.period.deleteMany({ where: { academicYearId: id } });
      await tx.adminConstraint.deleteMany({ where: { academicYearId: id } });
      await tx.academicYear.delete({ where: { id } });
      await auditTx(tx, {
        action: "academicYear.delete",
        actorUserId: auth.user.id,
        actorRole: auth.user.role,
        entityType: "academicYear",
        entityId: id,
        before: yearSnapshot(existing),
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
