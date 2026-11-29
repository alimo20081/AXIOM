// AXIOM — GET /api/timetables/[id] (Phase F): one version with its lessons
// (placements + locks + sources + assignment context for the editor grid).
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
  const tt = await db.timetable.findUnique({
    where: { id },
    include: {
      grade: { select: { id: true, level: true } },
      classGroup: { select: { id: true, code: true } },
      parentTimetable: { select: { id: true, versionLabel: true, status: true } },
      lessons: {
        orderBy: [{ assignmentId: "asc" }, { dayIndex: "asc" }, { periodIndex: "asc" }],
        include: {
          assignment: {
            select: {
              id: true,
              classGroupId: true,
              subjectId: true,
              teacherId: true,
              subject: { select: { id: true, code: true, nameAr: true, nameEn: true, color: true } },
              teacher: { select: { id: true, code: true, fullNameAr: true, fullNameEn: true } },
              classGroup: { select: { id: true, code: true, nameAr: true, nameEn: true } },
            },
          },
          room: { select: { id: true, code: true, nameAr: true, nameEn: true } },
        },
      },
    },
  });
  if (!tt) return jsonError("NOT_FOUND", 404);
  return NextResponse.json({ timetable: tt });
}
