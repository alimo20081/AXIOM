// AXIOM — PATCH /api/constraint-exceptions/[id] — revoke an exception (Phase C).
// There is deliberately NO delete: an exception is an audited historical
// decision; revocation (status REVOKED + revoker + reason + timestamp) is the
// only removal flow (rule 27, ADR-015).
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authorizeRequest, assertSameOrigin } from "@/lib/route-guards";
import { jsonError, parseJsonBody, prismaErrorResponse, auditTx } from "@/lib/api-helpers";
import { ConstraintExceptionRevokeSchema } from "@/lib/validation";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(req: NextRequest, ctx: Ctx) {
  const origin = assertSameOrigin(req);
  if (origin) return origin;
  const auth = await authorizeRequest(req, "constraints.manage");
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(req, ConstraintExceptionRevokeSchema);
  if (!body.ok) return body.response;
  const { reason } = body.data;
  const { id } = await ctx.params;

  const result = await db
    .$transaction(async (tx) => {
      const existing = await tx.constraintException.findUnique({ where: { id } });
      if (!existing) {
        throw Object.assign(new Error("not found"), { response: jsonError("NOT_FOUND", 404) });
      }
      if (existing.status === "REVOKED") {
        throw Object.assign(
          new Error("already revoked"),
          { response: jsonError("ALREADY_REVOKED", 409, { message: "This exception is already revoked." }) },
        );
      }
      const updated = await tx.constraintException.update({
        where: { id },
        data: {
          status: "REVOKED",
          revokedAt: new Date(),
          revokedById: auth.user.id,
        },
      });
      await auditTx(tx, {
        action: "exception.revoke",
        actorUserId: auth.user.id,
        actorRole: auth.user.role,
        entityType: "constraintException",
        entityId: id,
        before: { status: existing.status },
        after: { status: updated.status, revokedById: updated.revokedById, revokedAt: updated.revokedAt },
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
