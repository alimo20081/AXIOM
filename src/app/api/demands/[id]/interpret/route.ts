// AXIOM — POST /api/demands/[id]/interpret (Phase D): re-run AI interpretation.
// ADMIN only (demands.review). Updates ONLY the advisory AI fields — the
// original text, review status, and any already-approved items are untouched.
// Every run is audited (provider, item count, confidence).
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authorizeRequest, assertSameOrigin } from "@/lib/route-guards";
import { jsonError, auditTx } from "@/lib/api-helpers";
import { interpretDemand } from "@/lib/ai/adapter";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(req: NextRequest, ctx: Ctx) {
  const origin = assertSameOrigin(req);
  if (origin) return origin;
  const auth = await authorizeRequest(req, "demands.review");
  if (!auth.ok) return auth.response;

  const { id } = await ctx.params;

  const demand = await db.teacherDemand.findUnique({ where: { id } });
  if (!demand) {
    return jsonError("NOT_FOUND", 404);
  }

  try {
    const [school, periods] = await Promise.all([
      db.school.findFirst(),
      db.period.findMany({
        where: { academicYearId: demand.academicYearId, kind: "TEACHING" },
        orderBy: { orderIndex: "asc" },
      }),
    ]);
    const schoolDays: number[] = school ? JSON.parse(school.weekdaysJson) : [];
    const interpretation = await interpretDemand(demand.originalText, demand.language, {
      schoolDays,
      teachingPeriods: periods.map((p) => p.orderIndex),
    });
    const stored = await db.$transaction(async (tx) => {
      const updated = await tx.teacherDemand.update({
        where: { id },
        data: {
          aiInterpretationJson: JSON.stringify(interpretation),
          aiConfidence: interpretation.confidence,
          aiModel: `${interpretation.provider}:${interpretation.model}`,
          aiStatus: "PROCESSED",
        },
      });
      await auditTx(tx, {
        action: "demand.interpret",
        actorUserId: auth.user.id,
        actorRole: auth.user.role,
        entityType: "teacherDemand",
        entityId: id,
        after: { provider: interpretation.provider, items: interpretation.items.length, confidence: interpretation.confidence, rerun: true },
      });
      return updated;
    });
    return NextResponse.json({ demand: stored, interpretation });
  } catch (e) {
    await db.teacherDemand.update({ where: { id }, data: { aiStatus: "ERROR" } }).catch(() => undefined);
    return jsonError("AI_INTERPRETATION_FAILED", 502, { message: (e as Error).message });
  }
}
