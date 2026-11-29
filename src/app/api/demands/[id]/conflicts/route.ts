// AXIOM — POST /api/demands/[id]/conflicts (Phase D): conflict PREVIEW.
// ADMIN only (demands.review). Runs the same server-side detection as the
// review approval path against the given (possibly admin-edited) item list —
// a pure computation endpoint (no writes, no audit row); the approval path
// re-runs this logic authoritatively. Keeps conflict logic server-side only
// (the UI never duplicates scheduling rules).
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authorizeRequest, assertSameOrigin } from "@/lib/route-guards";
import { jsonError, parseJsonBody } from "@/lib/api-helpers";
import { DemandItemPayloadSchemas, InterpretedItemSchema, type DemandItemCategory } from "@/lib/validation";
import { detectDemandConflicts } from "@/lib/demands/conflicts";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

const ItemsSchema = InterpretedItemSchema.array().max(30);

export async function POST(req: NextRequest, ctx: Ctx) {
  const origin = assertSameOrigin(req);
  if (origin) return origin;
  const auth = await authorizeRequest(req, "demands.review");
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(req, ItemsSchema);
  if (!body.ok) return body.response;
  const items = body.data;

  for (const [i, item] of items.entries()) {
    const schema = DemandItemPayloadSchemas[item.category as DemandItemCategory];
    if (!schema || !schema.safeParse(item.payload).success) {
      return jsonError("VALIDATION_ERROR", 400, [{ path: `items[${i}]`, message: `invalid payload for ${item.category}` }]);
    }
  }

  const { id } = await ctx.params;
  const demand = await db.teacherDemand.findUnique({ where: { id }, include: { teacher: true } });
  if (!demand) return jsonError("NOT_FOUND", 404);

  const [school, constraints, assignments] = await Promise.all([
    db.school.findFirst(),
    db.adminConstraint.findMany({
      where: { academicYearId: demand.academicYearId, active: true, isHard: true },
    }),
    db.assignment.findMany({
      where: { academicYearId: demand.academicYearId, teacherId: demand.teacherId, status: "ACTIVE" },
      select: { weeklyLessonsApproved: true },
    }),
  ]);
  const schoolDays: number[] = school ? JSON.parse(school.weekdaysJson) : [];
  const conflicts = detectDemandConflicts({
    teacherId: demand.teacherId,
    items,
    teacherWorkload: assignments.reduce((sum, a) => sum + a.weeklyLessonsApproved, 0),
    teacherMaxWeeklyLessons: demand.teacher.maxWeeklyLessons,
    schoolDays,
    constraints: constraints.map((c) => ({
      id: c.id, type: c.type, scope: c.scope, isHard: c.isHard, active: c.active,
      targetJson: c.targetJson, paramsJson: c.paramsJson,
    })),
  });
  return NextResponse.json({ conflicts });
}
