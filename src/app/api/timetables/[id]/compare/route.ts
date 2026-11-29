// AXIOM — GET /api/timetables/[id]/compare?otherId=... (Phase G): structural
// version diff (added / removed / moved / unchanged lessons) between two
// versions of the same academic year.
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authorizeRequest } from "@/lib/route-guards";
import { jsonError } from "@/lib/api-helpers";
import { compareVersions } from "@/lib/scheduling/publishing";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, ctx: Ctx) {
  const auth = await authorizeRequest(req, "timetable.read");
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  const otherId = new URL(req.url).searchParams.get("otherId");
  if (!otherId) return jsonError("OTHER_ID_REQUIRED", 400);

  const [a, b] = await Promise.all([
    db.timetable.findUnique({ where: { id } }),
    db.timetable.findUnique({ where: { id: otherId } }),
  ]);
  if (!a || !b) return jsonError("NOT_FOUND", 404);
  if (a.academicYearId !== b.academicYearId) {
    return jsonError("CROSS_YEAR_COMPARE", 400, {
      message: "Versions of different academic years cannot be compared.",
    });
  }

  const result = await compareVersions(id, otherId);
  if (!result) return jsonError("NOT_FOUND", 404);
  return NextResponse.json(result);
}
