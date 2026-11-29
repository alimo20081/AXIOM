// AXIOM — PATCH/DELETE /api/assignments/[id] (Phase C).
// PATCH: teacher changes re-check the VERIFIED qualification (rule 13);
// weeklyLessonsApproved / maxBlockLength changes are blocked (409
// ASSIGNMENT_IN_USE) while placed lessons exist — the weekly invariant
// (Σ lesson.length == weeklyLessonsApproved, ADR-011) must never be broken
// behind the admin's back; lesson surgery is a Phase F editor operation.
// DELETE: Restrict FK (placed lessons) → friendly 409 (ADR-015).
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authorizeRequest, assertSameOrigin } from "@/lib/route-guards";
import { jsonError, parseJsonBody, prismaErrorResponse, auditTx } from "@/lib/api-helpers";
import { assignmentBlockPolicyIssues, AssignmentUpdateSchema } from "@/lib/validation";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

function assignmentSnapshot(a: {
  teacherId: string; weeklyLessonsApproved: number; maxBlockLength: number;
  requiredRoomId: string | null; preferredRoomId: string | null; status: string; notes: string | null;
}) {
  return {
    teacherId: a.teacherId, weeklyLessonsApproved: a.weeklyLessonsApproved,
    maxBlockLength: a.maxBlockLength, requiredRoomId: a.requiredRoomId,
    preferredRoomId: a.preferredRoomId, status: a.status, notes: a.notes,
  };
}

export async function PATCH(req: NextRequest, ctx: Ctx) {
  const origin = assertSameOrigin(req);
  if (origin) return origin;
  const auth = await authorizeRequest(req, "academic.write");
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(req, AssignmentUpdateSchema);
  if (!body.ok) return body.response;
  const patch = body.data;
  const { id } = await ctx.params;

  const result = await db
    .$transaction(async (tx) => {
      const existing = await tx.assignment.findUnique({
        where: { id },
        include: { subject: true, classGroup: true },
      });
      if (!existing) {
        throw Object.assign(new Error("not found"), { response: jsonError("NOT_FOUND", 404) });
      }
      const lessons = await tx.timetableLesson.count({ where: { assignmentId: id } });
      if (
        lessons > 0 &&
        (patch.weeklyLessonsApproved !== undefined || patch.maxBlockLength !== undefined)
      ) {
        throw Object.assign(
          new Error("assignment in use"),
          {
            response: jsonError("ASSIGNMENT_IN_USE", 409, {
              message: "Placed lessons exist for this assignment. Weekly requirement and block-policy changes are a Phase F (editor) operation over the lessons, not a silent configuration change.",
              lessons,
            }),
          },
        );
      }
      if (patch.teacherId !== undefined && patch.teacherId !== existing.teacherId) {
        const qualification = await tx.teacherQualification.findUnique({
          where: { teacherId_subjectId: { teacherId: patch.teacherId, subjectId: existing.subjectId } },
        });
        if (!qualification || qualification.status !== "VERIFIED") {
          throw Object.assign(
            new Error("teacher not qualified"),
            {
              response: jsonError("TEACHER_NOT_QUALIFIED", 400, {
                message: "The new teacher has no VERIFIED qualification for this subject (rule 13).",
              }),
            },
          );
        }
      }
      const maxBlockLength = patch.maxBlockLength ?? existing.maxBlockLength;
      const policyIssues = assignmentBlockPolicyIssues(maxBlockLength, existing.subject.maxBlockLength);
      if (policyIssues.length > 0) {
        throw Object.assign(
          new Error("block policy"),
          { response: jsonError("VALIDATION_ERROR", 400, policyIssues.map((message) => ({ path: "maxBlockLength", message }))) },
        );
      }
      if (patch.requiredRoomId) {
        const room = await tx.room.findUnique({ where: { id: patch.requiredRoomId } });
        if (!room) {
          throw Object.assign(
            new Error("room not found"),
            { response: jsonError("FK_INVALID", 409, { message: "requiredRoomId does not exist" }) },
          );
        }
      }
      if (patch.preferredRoomId) {
        const room = await tx.room.findUnique({ where: { id: patch.preferredRoomId } });
        if (!room) {
          throw Object.assign(
            new Error("room not found"),
            { response: jsonError("FK_INVALID", 409, { message: "preferredRoomId does not exist" }) },
          );
        }
      }
      const updated = await tx.assignment.update({
        where: { id },
        data: {
          ...(patch.teacherId !== undefined ? { teacherId: patch.teacherId } : {}),
          ...(patch.weeklyLessonsApproved !== undefined ? { weeklyLessonsApproved: patch.weeklyLessonsApproved } : {}),
          ...(patch.maxBlockLength !== undefined ? { maxBlockLength: patch.maxBlockLength } : {}),
          ...(patch.requiredRoomId !== undefined ? { requiredRoomId: patch.requiredRoomId } : {}),
          ...(patch.preferredRoomId !== undefined ? { preferredRoomId: patch.preferredRoomId } : {}),
          ...(patch.status !== undefined ? { status: patch.status } : {}),
          ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
        },
      });
      await auditTx(tx, {
        action: "assignment.update",
        actorUserId: auth.user.id,
        actorRole: auth.user.role,
        entityType: "assignment",
        entityId: id,
        before: assignmentSnapshot(existing),
        after: assignmentSnapshot(updated),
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
      const existing = await tx.assignment.findUnique({
        where: { id },
        include: { subject: true, classGroup: true, teacher: true },
      });
      if (!existing) {
        throw Object.assign(new Error("not found"), { response: jsonError("NOT_FOUND", 404) });
      }
      const lessons = await tx.timetableLesson.count({ where: { assignmentId: id } });
      if (lessons > 0) {
        throw Object.assign(
          new Error("assignment in use"),
          {
            response: jsonError("ASSIGNMENT_IN_USE", 409, {
              message: "Placed lessons reference this assignment — deleting them is an explicit, audited operation that arrives with the Phase F editor.",
              lessons,
            }),
          },
        );
      }
      await tx.assignment.delete({ where: { id } });
      await auditTx(tx, {
        action: "assignment.delete",
        actorUserId: auth.user.id,
        actorRole: auth.user.role,
        entityType: "assignment",
        entityId: id,
        before: {
          classCode: existing.classGroup.code, subjectCode: existing.subject.code,
          teacherCode: existing.teacher.code,
          ...assignmentSnapshot(existing),
        },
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
