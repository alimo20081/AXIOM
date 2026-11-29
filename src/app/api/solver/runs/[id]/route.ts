// AXIOM — GET /api/solver/runs/[id] (Phase E): solver run detail for admins —
// parameters (recorded reality), result status, objective values, phase
// statuses, and for INFEASIBLE runs the bilingual infeasibility explanation.
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authorizeRequest } from "@/lib/route-guards";
import { jsonError } from "@/lib/api-helpers";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, ctx: Ctx) {
  const auth = await authorizeRequest(req, "timetable.read");
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  const run = await db.solverRun.findUnique({
    where: { id },
    include: {
      timetable: { select: { id: true, versionLabel: true, status: true, checksum: true } },
    },
  });
  if (!run) return jsonError("NOT_FOUND", 404);
  return NextResponse.json({ run });
}
