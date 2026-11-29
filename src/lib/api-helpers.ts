// AXIOM — shared API plumbing for Phase C+ mutation routes (DECISION-16).
// Every write route follows the same pipeline:
//   authorizeRequest (RBAC matrix, ADR-013)
//   → assertSameOrigin (CSRF, DECISION-17)
//   → parseJsonBody (zod, single source of truth in validation.ts)
//   → db.$transaction { mutation + audit row }  (atomic — fail-closed audit)
//   → Prisma error mapping below
// Read endpoints for the admin console are served by /api/overview (single
// round trip); the mutation routes below are write-only.
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import type { z } from "zod";
import type { Prisma } from "@prisma/client";

export function jsonError(
  code: string,
  status: number,
  details?: unknown,
): NextResponse {
  return NextResponse.json(
    { error: { code, ...(details !== undefined ? { details } : {}) } },
    { status },
  );
}

/** Parse + zod-validate a JSON request body. 400 with issue details on failure. */
export async function parseJsonBody<T>(
  req: NextRequest,
  schema: z.ZodType<T>,
): Promise<{ ok: true; data: T } | { ok: false; response: NextResponse }> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return { ok: false, response: jsonError("INVALID_JSON", 400) };
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      response: jsonError(
        "VALIDATION_ERROR",
        400,
        parsed.error.issues.map((i) => ({
          path: i.path.join("."),
          message: i.message,
        })),
      ),
    };
  }
  return { ok: true, data: parsed.data };
}

/** Map known Prisma errors to stable HTTP error codes; null = not a Prisma error.
 *  P2002 unique violation → 409 DUPLICATE
 *  P2003 FK violation (invalid target OR restrict-blocked delete) → 409
 *  P2025 record not found for update/delete → 404 NOT_FOUND */
export function prismaErrorResponse(e: unknown): NextResponse | null {
  const err = e as { code?: string; meta?: unknown };
  switch (err?.code) {
    case "P2002":
      return jsonError("DUPLICATE", 409);
    case "P2003":
      return jsonError("FK_INVALID", 409);
    case "P2025":
      return jsonError("NOT_FOUND", 404);
    default:
      return null;
  }
}

/** In-transaction audit write (DECISION-16): the row commits with the mutation
 *  or not at all — unlike the fire-and-forget audit() helper, this is
 *  fail-closed by construction (a failed audit write aborts the transaction).
 *  Application code NEVER updates/deletes audit rows (ADR-012). */
export async function auditTx(
  tx: Prisma.TransactionClient,
  ev: {
    action: string;
    actorUserId?: string | null;
    actorRole?: string | null;
    entityType?: string;
    entityId?: string;
    before?: unknown;
    after?: unknown;
    ip?: string | null;
    userAgent?: string | null;
  },
): Promise<void> {
  await tx.auditLog.create({
    data: {
      action: ev.action,
      actorUserId: ev.actorUserId ?? null,
      actorRole: ev.actorRole ?? null,
      entityType: ev.entityType ?? null,
      entityId: ev.entityId ?? null,
      beforeJson: ev.before === undefined ? null : JSON.stringify(ev.before),
      afterJson: ev.after === undefined ? null : JSON.stringify(ev.after),
      ip: ev.ip ?? null,
      userAgent: ev.userAgent ?? null,
    },
  });
}
