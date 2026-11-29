// AXIOM — PATCH/DELETE /api/subjects/[id] (Phase C).
// PATCH: shrinking maxBlockLength is blocked (409 BLOCK_LENGTH_IN_USE) while
// placed lessons are longer than the new cap — existing drafts/history stay
// valid. archived=true is the soft-removal flow (DECISION-19).
// DELETE: Restrict FKs (assignments, qualifications, room eligibility) → 409.
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authorizeRequest, assertSameOrigin } from "@/lib/route-guards";
import { jsonError, parseJsonBody, prismaErrorResponse, auditTx } from "@/lib/api-helpers";
import { SubjectUpdateSchema } from "@/lib/validation";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

function subjectSnapshot(s: {
  code: string; nameAr: string; nameEn: string; color: string;
  maxBlockLength: number; requiresSpecialRoom: boolean; archived: boolean; notes: string | null;
}) {
  return {
    code: s.code, nameAr: s.nameAr, nameEn: s.nameEn, color: s.color,
    maxBlockLength: s.maxBlockLength, requiresSpecialRoom: s.requiresSpecialRoom,
    archived: s.archived, notes: s.notes,
  };
}

export async function PATCH(req: NextRequest, ctx: Ctx) {
  const origin = assertSameOrigin(req);
  if (origin) return origin;
  const auth = await authorizeRequest(req, "academic.write");
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(req, SubjectUpdateSchema);
  if (!body.ok) return body.response;
  const patch = body.data;
  const { id } = await ctx.params;

  const result = await db
    .$transaction(async (tx) => {
      const existing = await tx.subject.findUnique({ where: { id } });
      if (!existing) {
        throw Object.assign(new Error("not found"), { response: jsonError("NOT_FOUND", 404) });
      }
      if (patch.maxBlockLength !== undefined && patch.maxBlockLength < existing.maxBlockLength) {
        const longLessons = await tx.timetableLesson.count({
          where: { assignment: { subjectId: id }, length: { gt: patch.maxBlockLength } },
        });
        if (longLessons > 0) {
          throw Object.assign(
            new Error("block length in use"),
            {
              response: jsonError("BLOCK_LENGTH_IN_USE", 409, {
                message: "Placed lessons are longer than the new max block length. Delete or shorten them first.",
                lessons: longLessons,
              }),
            },
          );
        }
      }
      const updated = await tx.subject.update({
        where: { id },
        data: {
          ...(patch.code !== undefined ? { code: patch.code } : {}),
          ...(patch.nameAr !== undefined ? { nameAr: patch.nameAr } : {}),
          ...(patch.nameEn !== undefined ? { nameEn: patch.nameEn } : {}),
          ...(patch.color !== undefined ? { color: patch.color } : {}),
          ...(patch.maxBlockLength !== undefined ? { maxBlockLength: patch.maxBlockLength } : {}),
          ...(patch.requiresSpecialRoom !== undefined ? { requiresSpecialRoom: patch.requiresSpecialRoom } : {}),
          ...(patch.archived !== undefined ? { archived: patch.archived } : {}),
          ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
        },
      });
      await auditTx(tx, {
        action: "subject.update",
        actorUserId: auth.user.id,
        actorRole: auth.user.role,
        entityType: "subject",
        entityId: id,
        before: subjectSnapshot(existing),
        after: subjectSnapshot(updated),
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
      const existing = await tx.subject.findUnique({ where: { id } });
      if (!existing) {
        throw Object.assign(new Error("not found"), { response: jsonError("NOT_FOUND", 404) });
      }
      const assignments = await tx.assignment.count({ where: { subjectId: id } });
      if (assignments > 0) {
        throw Object.assign(
          new Error("subject has history"),
          {
            response: jsonError("SUBJECT_HAS_HISTORY", 409, {
              message: "This subject has lesson assignments. Archive it instead.",
              assignments,
            }),
          },
        );
      }
      await tx.subject.delete({ where: { id } });
      await auditTx(tx, {
        action: "subject.delete",
        actorUserId: auth.user.id,
        actorRole: auth.user.role,
        entityType: "subject",
        entityId: id,
        before: subjectSnapshot(existing),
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
