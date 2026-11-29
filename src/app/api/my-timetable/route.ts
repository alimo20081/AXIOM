// AXIOM — GET /api/my-timetable (Phase G): the requesting TEACHER's own
// lessons from the CURRENTLY PUBLISHED timetable (drafts never leak to
// teachers; published history is the only visible state). Object-level
// authorization: only lessons whose assignment belongs to this teacher.
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authorizeRequest } from "@/lib/route-guards";
import { jsonError } from "@/lib/api-helpers";
import { effectivePublishedLessons } from "@/lib/scheduling/publishing";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await authorizeRequest(req, "timetable.read.own");
  if (!auth.ok) return auth.response;

  const teacher = await db.teacher.findFirst({ where: { userId: auth.user.id } });
  if (!teacher) return jsonError("NO_TEACHER_PROFILE", 404);

  const year = await db.academicYear.findFirst({ where: { isCurrent: true } });
  if (!year) return jsonError("YEAR_NOT_FOUND", 404);

  const effective = await effectivePublishedLessons(db, year.id);
  const own = [...effective.values()]
    .flat()
    .filter((l) => l.teacherId === teacher.id);

  const assignmentIds = [...new Set(own.map((l) => l.assignmentId))];
  const assignments = assignmentIds.length
    ? await db.assignment.findMany({
        where: { id: { in: assignmentIds } },
        include: {
          subject: { select: { code: true, nameAr: true, nameEn: true, color: true } },
          classGroup: { select: { code: true, nameAr: true, nameEn: true, gradeId: true } },
        },
      })
    : [];
  const assignmentById = new Map(assignments.map((a) => [a.id, a]));

  const roomIds = [...new Set(own.map((l) => l.roomId).filter((r): r is string => !!r))];
  const rooms = roomIds.length
    ? await db.room.findMany({ where: { id: { in: roomIds } }, select: { id: true, code: true } })
    : [];
  const roomById = new Map(rooms.map((r) => [r.id, r.code]));

  return NextResponse.json({
    academicYear: { id: year.id, name: year.name },
    lessons: own
      .map((l) => {
        const a = assignmentById.get(l.assignmentId);
        if (!a) return null;
        return {
          dayIndex: l.dayIndex,
          periodIndex: l.periodIndex,
          length: l.length,
          subject: a.subject,
          classGroup: a.classGroup,
          room: l.roomId ? { code: roomById.get(l.roomId) ?? l.roomId } : null,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null)
      .sort((x, y) => x.dayIndex - y.dayIndex || x.periodIndex - y.periodIndex),
  });
}
