// AXIOM — GET /api/timetables (Phase F/G): version list for one academic
// year (admin read model for the editor + publishing UI). Write routes are
// separate (DECISION-16 pattern).
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authorizeRequest } from "@/lib/route-guards";
import { jsonError } from "@/lib/api-helpers";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await authorizeRequest(req, "timetable.read");
  if (!auth.ok) return auth.response;
  const url = new URL(req.url);
  const yearId = url.searchParams.get("academicYearId");
  const year = yearId
    ? await db.academicYear.findUnique({ where: { id: yearId } })
    : await db.academicYear.findFirst({ where: { isCurrent: true } });
  if (!year) return jsonError("YEAR_NOT_FOUND", 404);
  const timetables = await db.timetable.findMany({
    where: { academicYearId: year.id },
    orderBy: { createdAt: "desc" },
    include: {
      grade: { select: { id: true, level: true, nameEn: true, nameAr: true } },
      classGroup: { select: { id: true, code: true, nameEn: true, nameAr: true } },
      _count: { select: { lessons: true } },
      parentTimetable: { select: { id: true, versionLabel: true } },
    },
  });
  return NextResponse.json({
    timetables: timetables.map((t) => ({
      id: t.id,
      scope: t.scope,
      scopeKey: t.scopeKey,
      versionLabel: t.versionLabel,
      status: t.status,
      generatedBy: t.generatedBy,
      checksum: t.checksum,
      publishedAt: t.publishedAt,
      createdAt: t.createdAt,
      lessonCount: t._count.lessons,
      grade: t.grade,
      classGroup: t.classGroup,
      parentTimetable: t.parentTimetable,
    })),
  });
}
