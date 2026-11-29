// AXIOM — PATCH/DELETE /api/teacher-qualifications/[id] (Phase C).
// PATCH: status transitions (PENDING→VERIFIED records verifier+time;
// REJECTED / back to PENDING keep the historical verification record).
// DELETE: a VERIFIED qualification is protected (409 QUALIFICATION_IN_USE)
// while assignments rely on it (rule 13 invariant); PENDING/REJECTED rows
// and unreferenced ones are deletable.
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authorizeRequest, assertSameOrigin } from "@/lib/route-guards";
import { jsonError, parseJsonBody, prismaErrorResponse, auditTx } from "@/lib/api-helpers";
import { QualificationUpdateSchema } from "@/lib/validation";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(req: NextRequest, ctx: Ctx) {
  const origin = assertSameOrigin(req);
  if (origin) return origin;
  const auth = await authorizeRequest(req, "teachers.manage");
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(req, QualificationUpdateSchema);
  if (!body.ok) return body.response;
  const { status } = body.data;
  const { id } = await ctx.params;

  const result = await db
    .$transaction(async (tx) => {
      const existing = await tx.teacherQualification.findUnique({ where: { id } });
      if (!existing) {
        throw Object.assign(new Error("not found"), { response: jsonError("NOT_FOUND", 404) });
      }
      if (existing.status === "VERIFIED" && status !== "VERIFIED") {
        // UN-verifying (VERIFIED → PENDING/REJECTED) while assignments rely on
        // the eligibility would break the rule-13 invariant — block it; the
        // reverse direction (PENDING/REJECTED → VERIFIED) is always allowed:
        // it can only repair a data inconsistency, never create one.
        const relying = await tx.assignment.count({
          where: { teacherId: existing.teacherId, subjectId: existing.subjectId },
        });
        if (relying > 0) {
          throw Object.assign(
            new Error("qualification in use"),
            {
              response: jsonError("QUALIFICATION_IN_USE", 409, {
                message: "Assignments rely on this VERIFIED qualification — dissolve those assignments before un-verifying it.",
                assignments: relying,
              }),
            },
          );
        }
      }
      const updated = await tx.teacherQualification.update({
        where: { id },
        data: {
          status,
          ...(status === "VERIFIED"
            ? { verifiedById: auth.user.id, verifiedAt: new Date() }
            : {}),
        },
      });
      await auditTx(tx, {
        action: "qualification.update",
        actorUserId: auth.user.id,
        actorRole: auth.user.role,
        entityType: "teacherQualification",
        entityId: id,
        before: { status: existing.status, verifiedById: existing.verifiedById },
        after: { status: updated.status, verifiedById: updated.verifiedById },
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
  const auth = await authorizeRequest(req, "teachers.manage");
  if (!auth.ok) return auth.response;

  const { id } = await ctx.params;

  const result = await db
    .$transaction(async (tx) => {
      const existing = await tx.teacherQualification.findUnique({ where: { id } });
      if (!existing) {
        throw Object.assign(new Error("not found"), { response: jsonError("NOT_FOUND", 404) });
      }
      const relying = await tx.assignment.count({
        where: { teacherId: existing.teacherId, subjectId: existing.subjectId },
      });
      if (relying > 0) {
        throw Object.assign(
          new Error("qualification in use"),
          {
            response: jsonError("QUALIFICATION_IN_USE", 409, {
              message: "Assignments rely on this qualification — dissolve those assignments before deleting it.",
              assignments: relying,
            }),
          },
        );
      }
      await tx.teacherQualification.delete({ where: { id } });
      await auditTx(tx, {
        action: "qualification.delete",
        actorUserId: auth.user.id,
        actorRole: auth.user.role,
        entityType: "teacherQualification",
        entityId: id,
        before: { status: existing.status, verifiedById: existing.verifiedById },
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
