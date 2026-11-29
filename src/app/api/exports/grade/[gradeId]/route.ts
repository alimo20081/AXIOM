// AXIOM — GET /api/exports/grade/[gradeId] (Wave 3, Phase I).
// Administrative export (export.run): every published class of ONE grade —
// one page per class (PDF) / one sheet per class (XLSX).
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authorizeRequest } from "@/lib/route-guards";
import { db } from "@/lib/db";
import { allClassExportGrids } from "@/lib/exports/data";
import { parseExportParams, exportResponse } from "@/lib/exports/response";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

type Ctx = { params: Promise<{ gradeId: string }> };

export async function GET(req: NextRequest, ctx: Ctx) {
  const auth = await authorizeRequest(req, "export.run");
  if (!auth.ok) return auth.response;
  const { gradeId } = await ctx.params;

  const params = parseExportParams(new URL(req.url));
  if (!params) {
    return NextResponse.json(
      { error: { code: "INVALID_FORMAT", message: "format must be pdf|xlsx|ics and locale ar|en" } },
      { status: 400 },
    );
  }

  const grade = await db.grade.findUnique({ where: { id: gradeId } });
  if (!grade) return NextResponse.json({ error: { code: "NOT_FOUND" } }, { status: 404 });

  const grids = await db.$transaction((tx) =>
    allClassExportGrids(tx, grade.academicYearId, params.locale, grade.id),
  );
  return exportResponse(grids, params.format, `grade-${grade.nameEn ?? grade.level}`);
}
