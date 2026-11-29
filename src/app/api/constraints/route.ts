// AXIOM — POST /api/constraints — create an administrative constraint (Phase C).
// Administrative constraints are the fixed policy layer the solver must honor
// (rule 26: never silently overridden). Shape is zod-validated per type/scope;
// target ids are verified to exist before the write.
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authorizeRequest, assertSameOrigin } from "@/lib/route-guards";
import { jsonError, parseJsonBody, prismaErrorResponse, auditTx } from "@/lib/api-helpers";
import { AdminConstraintCreateSchema } from "@/lib/validation";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const origin = assertSameOrigin(req);
  if (origin) return origin;
  const auth = await authorizeRequest(req, "constraints.manage");
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(req, AdminConstraintCreateSchema);
  if (!body.ok) return body.response;
  const d = body.data;

  const created = await db
    .$transaction(async (tx) => {
      const year = await tx.academicYear.findUnique({ where: { id: d.academicYearId } });
      if (!year) {
        throw Object.assign(
          new Error("year not found"),
          { response: jsonError("FK_INVALID", 409, { message: "academicYearId does not exist" }) },
        );
      }
      // target ids must all exist (year-scoped for grades/classes/subjects,
      // school-scoped for teachers/rooms)
      if (d.target?.grades) {
        const found = await tx.grade.count({ where: { id: { in: d.target.grades }, academicYearId: d.academicYearId } });
        if (found !== d.target.grades.length) {
          throw Object.assign(
            new Error("bad target"),
            { response: jsonError("TARGET_NOT_FOUND", 409, { message: "One or more grade ids do not exist in this academic year" }) },
          );
        }
      }
      if (d.target?.classes) {
        const found = await tx.classGroup.count({ where: { id: { in: d.target.classes }, academicYearId: d.academicYearId } });
        if (found !== d.target.classes.length) {
          throw Object.assign(
            new Error("bad target"),
            { response: jsonError("TARGET_NOT_FOUND", 409, { message: "One or more class ids do not exist in this academic year" }) },
          );
        }
      }
      if (d.target?.subjects) {
        const found = await tx.subject.count({ where: { id: { in: d.target.subjects }, academicYearId: d.academicYearId } });
        if (found !== d.target.subjects.length) {
          throw Object.assign(
            new Error("bad target"),
            { response: jsonError("TARGET_NOT_FOUND", 409, { message: "One or more subject ids do not exist in this academic year" }) },
          );
        }
      }
      if (d.target?.teachers) {
        const found = await tx.teacher.count({ where: { id: { in: d.target.teachers } } });
        if (found !== d.target.teachers.length) {
          throw Object.assign(
            new Error("bad target"),
            { response: jsonError("TARGET_NOT_FOUND", 409, { message: "One or more teacher ids do not exist" }) },
          );
        }
      }
      if (d.target?.rooms) {
        const found = await tx.room.count({ where: { id: { in: d.target.rooms } } });
        if (found !== d.target.rooms.length) {
          throw Object.assign(
            new Error("bad target"),
            { response: jsonError("TARGET_NOT_FOUND", 409, { message: "One or more room ids do not exist" }) },
          );
        }
      }
      if (d.params.type === "MANDATORY_ROOM") {
        const found = await tx.room.count({ where: { id: { in: d.params.roomIds } } });
        if (found !== d.params.roomIds.length) {
          throw Object.assign(
            new Error("bad params"),
            { response: jsonError("TARGET_NOT_FOUND", 409, { message: "MANDATORY_ROOM references a room that does not exist" }) },
          );
        }
      }
      const isHard = d.isHard ?? true;
      const constraint = await tx.adminConstraint.create({
        data: {
          academicYearId: d.academicYearId,
          nameAr: d.nameAr,
          nameEn: d.nameEn ?? null,
          scope: d.scope,
          targetJson: d.target ? JSON.stringify(d.target) : null,
          type: d.params.type,
          paramsJson: JSON.stringify(d.params),
          isHard,
          ...(isHard ? { weight: null } : { weight: d.weight ?? null }),
          active: d.active ?? true,
        },
      });
      await auditTx(tx, {
        action: "constraint.create",
        actorUserId: auth.user.id,
        actorRole: auth.user.role,
        entityType: "adminConstraint",
        entityId: constraint.id,
        after: {
          academicYearId: d.academicYearId, nameAr: constraint.nameAr,
          scope: constraint.scope, type: constraint.type,
          isHard: constraint.isHard, weight: constraint.weight, active: constraint.active,
        },
      });
      return constraint;
    })
    .catch((e: unknown) => {
      const mapped = prismaErrorResponse(e);
      return mapped ?? ((e as { response?: NextResponse }).response ?? null);
    });

  if (created instanceof NextResponse || created === null) {
    return created ?? jsonError("INTERNAL", 500);
  }
  return NextResponse.json(created, { status: 201 });
}
