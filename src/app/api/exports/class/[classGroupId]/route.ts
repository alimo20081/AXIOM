// AXIOM — GET /api/exports/class/[classGroupId] (Wave 3, Phase I).
// Administrative export (export.run) of a class's PUBLISHED timetable.
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authorizeRequest } from "@/lib/route-guards";
import { db } from "@/lib/db";
import { classExportGrid } from "@/lib/exports/data";
import { parseExportParams, exportResponse } from "@/lib/exports/response";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

type Ctx = { params: Promise<{ classGroupId: string }> };

export async function GET(req: NextRequest, ctx: Ctx) {
  const auth = await authorizeRequest(req, "export.run");
  if (!auth.ok) return auth.response;
  const { classGroupId } = await ctx.params;

  const params = parseExportParams(new URL(req.url));
  if (!params) {
    return NextResponse.json(
      { error: { code: "INVALID_FORMAT", message: "format must be pdf|xlsx|ics and locale ar|en" } },
      { status: 400 },
    );
  }

  const grid = await db.$transaction((tx) => classExportGrid(tx, classGroupId, params.locale));
  if (!grid) {
    return NextResponse.json(
      { error: { code: "NOTHING_PUBLISHED", message: "No published timetable for this class (or the class does not exist)." } },
      { status: 404 },
    );
  }
  return exportResponse([grid], params.format, `class-${grid.title.slice(0, 20)}`);
}
