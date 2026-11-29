// AXIOM — GET /api/exports/teacher/[teacherId] (Wave 3, Phase I).
// Administrative export (export.run) of any teacher's PUBLISHED timetable.
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authorizeRequest } from "@/lib/route-guards";
import { db } from "@/lib/db";
import { teacherExportGrid } from "@/lib/exports/data";
import { parseExportParams, exportResponse } from "@/lib/exports/response";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

type Ctx = { params: Promise<{ teacherId: string }> };

export async function GET(req: NextRequest, ctx: Ctx) {
  const auth = await authorizeRequest(req, "export.run");
  if (!auth.ok) return auth.response;
  const { teacherId } = await ctx.params;

  const params = parseExportParams(new URL(req.url));
  if (!params) {
    return NextResponse.json(
      { error: { code: "INVALID_FORMAT", message: "format must be pdf|xlsx|ics and locale ar|en" } },
      { status: 400 },
    );
  }

  const teacher = await db.teacher.findUnique({ where: { id: teacherId } });
  const year = await db.academicYear.findFirst({ where: { isCurrent: true } });
  if (!teacher || !year) {
    return NextResponse.json({ error: { code: "NOT_FOUND" } }, { status: 404 });
  }
  const grid = await db.$transaction((tx) =>
    teacherExportGrid(tx, teacher.id, year.id, params.locale),
  );
  if (!grid) {
    return NextResponse.json(
      { error: { code: "NOTHING_PUBLISHED", message: "No published timetable for this teacher." } },
      { status: 404 },
    );
  }
  return exportResponse([grid], params.format, `teacher-${teacher.code}`);
}
