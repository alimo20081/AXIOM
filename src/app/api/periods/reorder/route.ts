// AXIOM — POST /api/periods/reorder — renormalize a year's period order (Phase C).
// orderedIds must be a permutation of ALL periods of the year; orderIndex is
// renormalized to 1..N in two passes (100000+i then final) inside ONE
// transaction so the unique(academicYearId, orderIndex) constraint is never
// transiently violated.
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authorizeRequest, assertSameOrigin } from "@/lib/route-guards";
import { jsonError, parseJsonBody, auditTx } from "@/lib/api-helpers";
import { PeriodReorderSchema } from "@/lib/validation";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const origin = assertSameOrigin(req);
  if (origin) return origin;
  const auth = await authorizeRequest(req, "academic.write");
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(req, PeriodReorderSchema);
  if (!body.ok) return body.response;
  const { academicYearId, orderedIds } = body.data;

  const result = await db
    .$transaction(async (tx) => {
      const periods = await tx.period.findMany({
        where: { academicYearId },
        orderBy: { orderIndex: "asc" },
      });
      const existingIds = new Set(periods.map((p) => p.id));
      const given = new Set(orderedIds);
      if (orderedIds.length !== periods.length || [...given].some((id) => !existingIds.has(id))) {
        throw Object.assign(
          new Error("bad permutation"),
          { response: jsonError("VALIDATION_ERROR", 400, [{ message: "orderedIds must be a permutation of ALL periods of the academic year" }]) },
        );
      }
      const before = periods.map((p) => ({ id: p.id, orderIndex: p.orderIndex, name: p.nameAr }));
      // pass 1: park on a non-colliding offset; pass 2: final 1..N
      for (let i = 0; i < orderedIds.length; i++) {
        await tx.period.update({ where: { id: orderedIds[i] }, data: { orderIndex: 100000 + i } });
      }
      for (let i = 0; i < orderedIds.length; i++) {
        await tx.period.update({ where: { id: orderedIds[i] }, data: { orderIndex: i + 1 } });
      }
      await auditTx(tx, {
        action: "period.reorder",
        actorUserId: auth.user.id,
        actorRole: auth.user.role,
        entityType: "period",
        entityId: academicYearId,
        before,
        after: orderedIds.map((id, i) => ({ id, orderIndex: i + 1 })),
      });
      return NextResponse.json({ ok: true });
    })
    .catch((e: unknown) => (e as { response?: NextResponse }).response ?? null);

  return result ?? jsonError("INTERNAL", 500);
}
