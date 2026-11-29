// AXIOM — POST /api/constraint-exceptions — grant an explicit, audited
// exception to an administrative constraint (Phase C, rules 27–28).
// An exception NEVER bypasses physical constraints (teacher/room collisions) —
// those are enforced by the solver's hard model, not by this record; this row
// only relieves a POLICY constraint, with mandatory reason + approver.
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authorizeRequest, assertSameOrigin } from "@/lib/route-guards";
import { jsonError, parseJsonBody, prismaErrorResponse, auditTx } from "@/lib/api-helpers";
import { ConstraintExceptionCreateSchema } from "@/lib/validation";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const origin = assertSameOrigin(req);
  if (origin) return origin;
  const auth = await authorizeRequest(req, "constraints.manage");
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(req, ConstraintExceptionCreateSchema);
  if (!body.ok) return body.response;
  const d = body.data;

  const created = await db
    .$transaction(async (tx) => {
      const constraint = await tx.adminConstraint.findUnique({ where: { id: d.constraintId } });
      if (!constraint) {
        throw Object.assign(
          new Error("constraint not found"),
          { response: jsonError("NOT_FOUND", 404, { message: "constraintId does not exist" }) },
        );
      }
      if (d.demandItemId) {
        const item = await tx.demandItem.findUnique({ where: { id: d.demandItemId } });
        if (!item) {
          throw Object.assign(
            new Error("demand item not found"),
            { response: jsonError("FK_INVALID", 409, { message: "demandItemId does not exist" }) },
          );
        }
      }
      const exception = await tx.constraintException.create({
        data: {
          constraintId: d.constraintId,
          demandItemId: d.demandItemId ?? null,
          approvedById: auth.user.id,
          reason: d.reason,
          affectsJson: JSON.stringify(d.affects),
          status: "ACTIVE",
        },
      });
      await auditTx(tx, {
        action: "exception.create",
        actorUserId: auth.user.id,
        actorRole: auth.user.role,
        entityType: "constraintException",
        entityId: exception.id,
        after: {
          constraintId: d.constraintId, constraintName: constraint.nameAr,
          reason: d.reason, affects: d.affects, demandItemId: d.demandItemId ?? null,
          approvedById: auth.user.id,
        },
      });
      return exception;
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
