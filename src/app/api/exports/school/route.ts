// AXIOM — GET /api/exports/school (Wave 3, Phase I).
// Administrative overview export (export.run): every published class of the
// current academic year — one page/sheet per class.
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authorizeRequest } from "@/lib/route-guards";
import { db } from "@/lib/db";
import { allClassExportGrids } from "@/lib/exports/data";
import { parseExportParams, exportResponse } from "@/lib/exports/response";

export const dynamic = "force-dynamic";
export const maxDuration = 600;

export async function GET(req: NextRequest) {
  const auth = await authorizeRequest(req, "export.run");
  if (!auth.ok) return auth.response;

  const params = parseExportParams(new URL(req.url));
  if (!params) {
    return NextResponse.json(
      { error: { code: "INVALID_FORMAT", message: "format must be pdf|xlsx|ics and locale ar|en" } },
      { status: 400 },
    );
  }

  const year = await db.academicYear.findFirst({ where: { isCurrent: true } });
  if (!year) return NextResponse.json({ error: { code: "YEAR_NOT_FOUND" } }, { status: 404 });

  const grids = await db.$transaction((tx) =>
    allClassExportGrids(tx, year.id, params.locale),
  );
  return exportResponse(grids, params.format, "school");
}
