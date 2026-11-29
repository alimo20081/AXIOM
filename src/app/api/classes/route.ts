// AXIOM — POST /api/classes — create a class group (Phase C).
// academicYearId is DERIVED from the grade (ADR-014: the denormalized year is
// pinned by the composite FK — the API never trusts a client-supplied year).
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authorizeRequest, assertSameOrigin } from "@/lib/route-guards";
import { jsonError, parseJsonBody, prismaErrorResponse, auditTx } from "@/lib/api-helpers";
import { ClassCreateSchema } from "@/lib/validation";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const origin = assertSameOrigin(req);
  if (origin) return origin;
  const auth = await authorizeRequest(req, "academic.write");
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(req, ClassCreateSchema);
  if (!body.ok) return body.response;
  const d = body.data;

  const created = await db
    .$transaction(async (tx) => {
      const grade = await tx.grade.findUnique({ where: { id: d.gradeId } });
      if (!grade) {
        throw Object.assign(
          new Error("grade not found"),
          { response: jsonError("FK_INVALID", 409, { message: "gradeId does not exist" }) },
        );
      }
      if (d.homeroomTeacherId) {
        const t = await tx.teacher.findUnique({ where: { id: d.homeroomTeacherId } });
        if (!t) {
          throw Object.assign(
            new Error("teacher not found"),
            { response: jsonError("FK_INVALID", 409, { message: "homeroomTeacherId does not exist" }) },
          );
        }
      }
      if (d.defaultRoomId) {
        const r = await tx.room.findUnique({ where: { id: d.defaultRoomId } });
        if (!r) {
          throw Object.assign(
            new Error("room not found"),
            { response: jsonError("FK_INVALID", 409, { message: "defaultRoomId does not exist" }) },
          );
        }
      }
      const maxOrder = await tx.classGroup.aggregate({
        where: { gradeId: d.gradeId },
        _max: { orderIndex: true },
      });
      const cls = await tx.classGroup.create({
        data: {
          gradeId: d.gradeId,
          academicYearId: grade.academicYearId, // derived — never client-supplied
          code: d.code,
          nameAr: d.nameAr,
          nameEn: d.nameEn,
          capacity: d.capacity,
          orderIndex: d.orderIndex ?? (maxOrder._max.orderIndex ?? 0) + 1,
          homeroomTeacherId: d.homeroomTeacherId ?? null,
          defaultRoomId: d.defaultRoomId ?? null,
        },
      });
      await auditTx(tx, {
        action: "classGroup.create",
        actorUserId: auth.user.id,
        actorRole: auth.user.role,
        entityType: "classGroup",
        entityId: cls.id,
        after: {
          gradeId: d.gradeId, academicYearId: cls.academicYearId, code: cls.code,
          nameAr: cls.nameAr, capacity: cls.capacity, orderIndex: cls.orderIndex,
        },
      });
      return cls;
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
