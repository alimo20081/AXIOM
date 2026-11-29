// AXIOM — PATCH/DELETE /api/constraints/[id] (Phase C).
// PATCH: edit name/params/target/hardness/weight; hard→soft requires a weight;
// active=false is the soft deactivation flow (the constraint row and its
// exceptions/history remain).
// DELETE: Restrict FK (exceptions) → friendly 409 CONSTRAINT_HAS_EXCEPTIONS —
// the audited exception trail must survive (rule 27/ADR-015).
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authorizeRequest, assertSameOrigin } from "@/lib/route-guards";
import { jsonError, parseJsonBody, prismaErrorResponse, auditTx } from "@/lib/api-helpers";
import { AdminConstraintUpdateSchema } from "@/lib/validation";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

function constraintSnapshot(c: {
  nameAr: string; nameEn: string | null; scope: string; targetJson: string | null;
  type: string; paramsJson: string; isHard: boolean; weight: number | null; active: boolean;
}) {
  return {
    nameAr: c.nameAr, nameEn: c.nameEn, scope: c.scope, targetJson: c.targetJson,
    type: c.type, paramsJson: c.paramsJson, isHard: c.isHard, weight: c.weight, active: c.active,
  };
}

export async function PATCH(req: NextRequest, ctx: Ctx) {
  const origin = assertSameOrigin(req);
  if (origin) return origin;
  const auth = await authorizeRequest(req, "constraints.manage");
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(req, AdminConstraintUpdateSchema);
  if (!body.ok) return body.response;
  const patch = body.data;
  const { id } = await ctx.params;

  const result = await db
    .$transaction(async (tx) => {
      const existing = await tx.adminConstraint.findUnique({ where: { id } });
      if (!existing) {
        throw Object.assign(new Error("not found"), { response: jsonError("NOT_FOUND", 404) });
      }
      // hardness transition: hard→soft requires a weight (now or in the patch)
      if (patch.isHard === false) {
        const weight = patch.weight ?? existing.weight;
        if (!weight) {
          throw Object.assign(
            new Error("soft requires weight"),
            { response: jsonError("VALIDATION_ERROR", 400, [{ path: "weight", message: "Soft constraints require a weight (>= 1)" }]) },
          );
        }
      }
      const isHard = patch.isHard ?? existing.isHard;
      const updated = await tx.adminConstraint.update({
        where: { id },
        data: {
          ...(patch.nameAr !== undefined ? { nameAr: patch.nameAr } : {}),
          ...(patch.nameEn !== undefined ? { nameEn: patch.nameEn } : {}),
          ...(patch.target !== undefined ? { targetJson: patch.target ? JSON.stringify(patch.target) : null } : {}),
          ...(patch.params !== undefined ? { paramsJson: JSON.stringify(patch.params) } : {}),
          ...(patch.isHard !== undefined ? { isHard: patch.isHard } : {}),
          ...(patch.weight !== undefined ? { weight: patch.weight } : {}),
          ...(patch.active !== undefined ? { active: patch.active } : {}),
          ...(isHard ? { weight: null } : {}),
        },
      });
      await auditTx(tx, {
        action: "constraint.update",
        actorUserId: auth.user.id,
        actorRole: auth.user.role,
        entityType: "adminConstraint",
        entityId: id,
        before: constraintSnapshot(existing),
        after: constraintSnapshot(updated),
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
  const auth = await authorizeRequest(req, "constraints.manage");
  if (!auth.ok) return auth.response;

  const { id } = await ctx.params;

  const result = await db
    .$transaction(async (tx) => {
      const existing = await tx.adminConstraint.findUnique({ where: { id } });
      if (!existing) {
        throw Object.assign(new Error("not found"), { response: jsonError("NOT_FOUND", 404) });
      }
      const exceptions = await tx.constraintException.count({ where: { constraintId: id } });
      if (exceptions > 0) {
        throw Object.assign(
          new Error("constraint has exceptions"),
          {
            response: jsonError("CONSTRAINT_HAS_EXCEPTIONS", 409, {
              message: "This constraint has an exception trail — deactivate it (active=false) instead of deleting it.",
              exceptions,
            }),
          },
        );
      }
      await tx.adminConstraint.delete({ where: { id } });
      await auditTx(tx, {
        action: "constraint.delete",
        actorUserId: auth.user.id,
        actorRole: auth.user.role,
        entityType: "adminConstraint",
        entityId: id,
        before: constraintSnapshot(existing),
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
