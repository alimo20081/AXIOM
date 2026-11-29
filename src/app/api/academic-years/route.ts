// AXIOM — POST /api/academic-years — create an academic year (Phase C).
// Pipeline (DECISION-16): RBAC → same-origin → zod → transaction{mutation+audit}
// → Prisma error mapping. Setting isCurrent=true atomically unsets the
// previous current year (one-current-year rule, ADR-015).
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authorizeRequest, assertSameOrigin } from "@/lib/route-guards";
import { jsonError, parseJsonBody, prismaErrorResponse, auditTx } from "@/lib/api-helpers";
import { AcademicYearCreateSchema } from "@/lib/validation";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const origin = assertSameOrigin(req);
  if (origin) return origin;
  const auth = await authorizeRequest(req, "academic.write");
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(req, AcademicYearCreateSchema);
  if (!body.ok) return body.response;

  const created = await db
    .$transaction(async (tx) => {
      const school = await tx.school.findFirst();
      if (!school) {
        // single-school deployment: the school row must exist
        throw Object.assign(new Error("no school"), { response: jsonError("NO_SCHOOL", 409) });
      }
      const isCurrent = body.data.isCurrent === true;
      if (isCurrent) {
        // one current year per school — unset the previous inside the same
        // transaction so the partial unique index is never violated
        await tx.academicYear.updateMany({
          where: { schoolId: school.id, isCurrent: true },
          data: { isCurrent: false },
        });
      }
      const year = await tx.academicYear.create({
        data: {
          schoolId: school.id,
          name: body.data.name,
          startDate: body.data.startDate,
          endDate: body.data.endDate,
          // a current year is an ACTIVE year by definition
          status: isCurrent ? "ACTIVE" : (body.data.status ?? "DRAFT"),
          isCurrent,
        },
      });
      await auditTx(tx, {
        action: "academicYear.create",
        actorUserId: auth.user.id,
        actorRole: auth.user.role,
        entityType: "academicYear",
        entityId: year.id,
        after: {
          name: year.name, startDate: year.startDate, endDate: year.endDate,
          status: year.status, isCurrent: year.isCurrent,
        },
      });
      return year;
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
