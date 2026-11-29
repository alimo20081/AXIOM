// AXIOM — POST /api/teacher-qualifications — add a qualification (Phase C).
// The qualification is the rule-13 eligibility gate: only VERIFIED rows let
// a teacher receive an assignment for the subject. Verifying directly records
// the verifier (session user) and timestamp.
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authorizeRequest, assertSameOrigin } from "@/lib/route-guards";
import { jsonError, parseJsonBody, prismaErrorResponse, auditTx } from "@/lib/api-helpers";
import { QualificationCreateSchema } from "@/lib/validation";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const origin = assertSameOrigin(req);
  if (origin) return origin;
  const auth = await authorizeRequest(req, "teachers.manage");
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(req, QualificationCreateSchema);
  if (!body.ok) return body.response;
  const d = body.data;

  const created = await db
    .$transaction(async (tx) => {
      const teacher = await tx.teacher.findUnique({ where: { id: d.teacherId } });
      if (!teacher) {
        throw Object.assign(
          new Error("teacher not found"),
          { response: jsonError("FK_INVALID", 409, { message: "teacherId does not exist" }) },
        );
      }
      const subject = await tx.subject.findUnique({ where: { id: d.subjectId } });
      if (!subject) {
        throw Object.assign(
          new Error("subject not found"),
          { response: jsonError("FK_INVALID", 409, { message: "subjectId does not exist" }) },
        );
      }
      const status = d.status ?? "PENDING";
      const qualification = await tx.teacherQualification.create({
        data: {
          teacherId: d.teacherId,
          subjectId: d.subjectId,
          status,
          ...(status === "VERIFIED" ? { verifiedById: auth.user.id, verifiedAt: new Date() } : {}),
        },
      });
      await auditTx(tx, {
        action: "qualification.create",
        actorUserId: auth.user.id,
        actorRole: auth.user.role,
        entityType: "teacherQualification",
        entityId: qualification.id,
        after: {
          teacherCode: teacher.code, subjectCode: subject.code,
          status: qualification.status,
          verifiedById: qualification.verifiedById,
        },
      });
      return qualification;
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
