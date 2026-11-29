// AXIOM — POST /api/grades — create a grade in an academic year (Phase C).
// level is unique per year (P2002 → 409); orderIndex defaults to max+1.
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authorizeRequest, assertSameOrigin } from "@/lib/route-guards";
import { jsonError, parseJsonBody, prismaErrorResponse, auditTx } from "@/lib/api-helpers";
import { GradeCreateSchema } from "@/lib/validation";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const origin = assertSameOrigin(req);
  if (origin) return origin;
  const auth = await authorizeRequest(req, "academic.write");
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(req, GradeCreateSchema);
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
      const maxOrder = await tx.grade.aggregate({
        where: { academicYearId: d.academicYearId },
        _max: { orderIndex: true },
      });
      const grade = await tx.grade.create({
        data: {
          academicYearId: d.academicYearId,
          level: d.level,
          nameAr: d.nameAr,
          nameEn: d.nameEn,
          orderIndex: d.orderIndex ?? (maxOrder._max.orderIndex ?? 0) + 1,
        },
      });
      await auditTx(tx, {
        action: "grade.create",
        actorUserId: auth.user.id,
        actorRole: auth.user.role,
        entityType: "grade",
        entityId: grade.id,
        after: { academicYearId: d.academicYearId, level: grade.level, nameAr: grade.nameAr, orderIndex: grade.orderIndex },
      });
      return grade;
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
