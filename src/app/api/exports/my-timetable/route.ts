// AXIOM — GET /api/exports/my-timetable?format=pdf|xlsx|ics (Wave 3, Phase I).
// The signed-in user's OWN published weekly timetable (timetable.read.own).
// Teachers export their own data; admins without a teacher profile get an
// honest NOTHING_PUBLISHED (they have no personal timetable).
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authorizeRequest } from "@/lib/route-guards";
import { db } from "@/lib/db";
import { teacherExportGrid } from "@/lib/exports/data";
import { parseExportParams, exportResponse } from "@/lib/exports/response";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function GET(req: NextRequest) {
  const auth = await authorizeRequest(req, "timetable.read.own");
  if (!auth.ok) return auth.response;

  const params = parseExportParams(new URL(req.url));
  if (!params) {
    return NextResponse.json(
      { error: { code: "INVALID_FORMAT", message: "format must be pdf|xlsx|ics and locale ar|en" } },
      { status: 400 },
    );
  }

  // year: explicitly requested (validated) or the current one; the teacher's
  // OWN published lessons only — either way no other user's data is touched.
  const url = new URL(req.url);
  const yearId = url.searchParams.get("academicYearId");
  const year = yearId
    ? await db.academicYear.findUnique({ where: { id: yearId } })
    : await db.academicYear.findFirst({ where: { isCurrent: true } });

  const teacher = await db.teacher.findFirst({ where: { userId: auth.user.id } });
  if (!teacher || !year) {
    return NextResponse.json(
      { error: { code: "NOTHING_PUBLISHED", message: "No teacher profile or academic year for this account." } },
      { status: 404 },
    );
  }

  const grid = await db.$transaction((tx) =>
    teacherExportGrid(tx, teacher.id, year.id, params.locale),
  );
  if (!grid) {
    return NextResponse.json(
      { error: { code: "NOTHING_PUBLISHED", message: "No published timetable for this teacher yet." } },
      { status: 404 },
    );
  }
  return exportResponse([grid], params.format, `my-timetable-${teacher.code}`);
}
