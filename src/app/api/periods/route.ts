// AXIOM — POST /api/periods — add a period/break to an academic year (Phase C).
// Period identity is orderIndex (1-based position in the school day
// INCLUDING breaks — canonical semantics, ADR-011). Unique per year.
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authorizeRequest, assertSameOrigin } from "@/lib/route-guards";
import { jsonError, parseJsonBody, prismaErrorResponse, auditTx } from "@/lib/api-helpers";
import { PeriodCreateSchema } from "@/lib/validation";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const origin = assertSameOrigin(req);
  if (origin) return origin;
  const auth = await authorizeRequest(req, "academic.write");
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(req, PeriodCreateSchema);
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
      const period = await tx.period.create({
        data: {
          academicYearId: d.academicYearId,
          orderIndex: d.orderIndex,
          nameAr: d.nameAr,
          nameEn: d.nameEn,
          kind: d.kind,
          startTime: d.startTime,
          endTime: d.endTime,
        },
      });
      await auditTx(tx, {
        action: "period.create",
        actorUserId: auth.user.id,
        actorRole: auth.user.role,
        entityType: "period",
        entityId: period.id,
        after: {
          academicYearId: d.academicYearId, orderIndex: period.orderIndex,
          nameAr: period.nameAr, kind: period.kind,
          startTime: period.startTime, endTime: period.endTime,
        },
      });
      return period;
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
