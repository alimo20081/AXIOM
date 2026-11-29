// AXIOM — POST /api/subjects — create a subject in an academic year (Phase C).
// code unique per year (P2002 → 409); maxBlockLength 1..4 (zod + DB CHECK).
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authorizeRequest, assertSameOrigin } from "@/lib/route-guards";
import { jsonError, parseJsonBody, prismaErrorResponse, auditTx } from "@/lib/api-helpers";
import { SubjectCreateSchema } from "@/lib/validation";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const origin = assertSameOrigin(req);
  if (origin) return origin;
  const auth = await authorizeRequest(req, "academic.write");
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(req, SubjectCreateSchema);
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
      const subject = await tx.subject.create({
        data: {
          academicYearId: d.academicYearId,
          code: d.code,
          nameAr: d.nameAr,
          nameEn: d.nameEn,
          ...(d.color !== undefined ? { color: d.color } : {}),
          maxBlockLength: d.maxBlockLength,
          requiresSpecialRoom: d.requiresSpecialRoom ?? false,
          archived: d.archived ?? false,
          notes: d.notes ?? null,
        },
      });
      await auditTx(tx, {
        action: "subject.create",
        actorUserId: auth.user.id,
        actorRole: auth.user.role,
        entityType: "subject",
        entityId: subject.id,
        after: {
          academicYearId: d.academicYearId, code: subject.code, nameAr: subject.nameAr,
          maxBlockLength: subject.maxBlockLength, requiresSpecialRoom: subject.requiresSpecialRoom,
        },
      });
      return subject;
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
