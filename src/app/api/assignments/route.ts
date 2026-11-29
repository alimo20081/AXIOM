// AXIOM — POST /api/assignments — create a class×subject×teacher assignment
// with its weekly lesson requirement (Phase C).
// Business rules enforced BEFORE the write:
//   * the class and the subject must belong to the SAME academic year
//     (ADR-014 composite FKs also enforce this at the DB level — friendly 400);
//   * the teacher must hold a VERIFIED qualification for the subject
//     (rule 13, DECISION-20);
//   * maxBlockLength must be ≤ the subject's cap (ADR-011 policy);
//   * (classGroupId, subjectId, teacherId) is unique (P2002 → 409) — multiple
//     teachers for the same class-subject are SEPARATE rows (rule 10).
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authorizeRequest, assertSameOrigin } from "@/lib/route-guards";
import { jsonError, parseJsonBody, prismaErrorResponse, auditTx } from "@/lib/api-helpers";
import { assignmentBlockPolicyIssues, AssignmentCreateSchema } from "@/lib/validation";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const origin = assertSameOrigin(req);
  if (origin) return origin;
  const auth = await authorizeRequest(req, "academic.write");
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(req, AssignmentCreateSchema);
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
      const cls = await tx.classGroup.findUnique({ where: { id: d.classGroupId } });
      if (!cls) {
        throw Object.assign(
          new Error("class not found"),
          { response: jsonError("FK_INVALID", 409, { message: "classGroupId does not exist" }) },
        );
      }
      if (cls.academicYearId !== d.academicYearId) {
        throw Object.assign(
          new Error("year mismatch"),
          { response: jsonError("YEAR_MISMATCH", 400, { message: "The class belongs to a different academic year" }) },
        );
      }
      const subject = await tx.subject.findUnique({ where: { id: d.subjectId } });
      if (!subject) {
        throw Object.assign(
          new Error("subject not found"),
          { response: jsonError("FK_INVALID", 409, { message: "subjectId does not exist" }) },
        );
      }
      if (subject.academicYearId !== d.academicYearId) {
        throw Object.assign(
          new Error("year mismatch"),
          { response: jsonError("YEAR_MISMATCH", 400, { message: "The subject belongs to a different academic year" }) },
        );
      }
      const teacher = await tx.teacher.findUnique({ where: { id: d.teacherId } });
      if (!teacher) {
        throw Object.assign(
          new Error("teacher not found"),
          { response: jsonError("FK_INVALID", 409, { message: "teacherId does not exist" }) },
        );
      }
      // rule 13 — only VERIFIED qualifications gate eligibility
      const qualification = await tx.teacherQualification.findUnique({
        where: { teacherId_subjectId: { teacherId: d.teacherId, subjectId: d.subjectId } },
      });
      if (!qualification || qualification.status !== "VERIFIED") {
        throw Object.assign(
          new Error("teacher not qualified"),
          {
            response: jsonError("TEACHER_NOT_QUALIFIED", 400, {
              message: "The teacher has no VERIFIED qualification for this subject — verify the qualification first (rule 13).",
            }),
          },
        );
      }
      const maxBlockLength = d.maxBlockLength ?? 1;
      const policyIssues = assignmentBlockPolicyIssues(maxBlockLength, subject.maxBlockLength);
      if (policyIssues.length > 0) {
        throw Object.assign(
          new Error("block policy"),
          { response: jsonError("VALIDATION_ERROR", 400, policyIssues.map((message) => ({ path: "maxBlockLength", message }))) },
        );
      }
      if (d.requiredRoomId) {
        const room = await tx.room.findUnique({ where: { id: d.requiredRoomId } });
        if (!room) {
          throw Object.assign(
            new Error("room not found"),
            { response: jsonError("FK_INVALID", 409, { message: "requiredRoomId does not exist" }) },
          );
        }
      }
      if (d.preferredRoomId) {
        const room = await tx.room.findUnique({ where: { id: d.preferredRoomId } });
        if (!room) {
          throw Object.assign(
            new Error("room not found"),
            { response: jsonError("FK_INVALID", 409, { message: "preferredRoomId does not exist" }) },
          );
        }
      }
      const assignment = await tx.assignment.create({
        data: {
          academicYearId: d.academicYearId,
          classGroupId: d.classGroupId,
          subjectId: d.subjectId,
          teacherId: d.teacherId,
          weeklyLessonsApproved: d.weeklyLessonsApproved,
          maxBlockLength,
          requiredRoomId: d.requiredRoomId ?? null,
          preferredRoomId: d.preferredRoomId ?? null,
          status: d.status ?? "ACTIVE",
          notes: d.notes ?? null,
        },
      });
      await auditTx(tx, {
        action: "assignment.create",
        actorUserId: auth.user.id,
        actorRole: auth.user.role,
        entityType: "assignment",
        entityId: assignment.id,
        after: {
          academicYearId: d.academicYearId,
          classCode: cls.code, subjectCode: subject.code, teacherCode: teacher.code,
          weeklyLessonsApproved: assignment.weeklyLessonsApproved,
          maxBlockLength: assignment.maxBlockLength,
          requiredRoomId: assignment.requiredRoomId, preferredRoomId: assignment.preferredRoomId,
          status: assignment.status,
        },
      });
      return assignment;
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
