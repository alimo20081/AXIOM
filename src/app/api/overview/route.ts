// AXIOM — GET /api/overview — role-aware real data for the app shell
// (Phase C: the admin console's single read endpoint — one round trip).
// ADMIN/SUPER_ADMIN receive the full configuration snapshot needed by the
// management screens; TEACHER receives their own data only. Authorization
// goes through src/lib/route-guards.ts which applies the src/lib/rbac.ts
// matrix (ADR-013): TEACHER needs demands.read.own (their own portal data),
// ADMIN/SUPER_ADMIN need academic.read (the configuration snapshot).
// Mutation routes are separate (DECISION-16); this route is read-only.
import { NextRequest, NextResponse } from "next/server";
import { authenticateRequest, authorizeUser } from "@/lib/route-guards";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await authenticateRequest(req);
  if (!auth.ok) return auth.response;
  const { user } = auth;

  const permission = user.role === "TEACHER" ? ("demands.read.own" as const) : ("academic.read" as const);
  const denied = authorizeUser(user, permission);
  if (denied) return denied;

  const school = await db.school.findFirst();
  const academicYear = await db.academicYear.findFirst({
    where: { isCurrent: true },
    orderBy: { createdAt: "desc" },
  });

  const base: Record<string, unknown> = { user, school, academicYear };

  if (user.role === "TEACHER") {
    // teachers see only their own demands (object-level authorization) plus
    // the period structure (needed by the my-timetable grid; read-only)
    const teacher = await db.teacher.findFirst({ where: { userId: user.id } });
    if (academicYear) {
      const [demands, periods] = await Promise.all([
        teacher
          ? db.teacherDemand.findMany({
              where: { teacherId: teacher.id, academicYearId: academicYear.id },
              orderBy: { submittedAt: "desc" },
              select: {
                id: true, originalText: true, language: true, submittedAt: true,
                reviewStatus: true, adminComment: true,
              },
            })
          : Promise.resolve([]),
        db.period.findMany({
          where: { academicYearId: academicYear.id },
          orderBy: { orderIndex: "asc" },
        }),
      ]);
      base.myDemands = demands;
      base.periods = periods;
    } else {
      base.myDemands = [];
    }
    return NextResponse.json(base);
  }

  // ADMIN / SUPER_ADMIN: full configuration snapshot for the management UI

  // all academic years (management list), current first
  const academicYears = await db.academicYear.findMany({
    orderBy: [{ isCurrent: "desc" }, { startDate: "desc" }],
    include: {
      _count: { select: { grades: true, assignments: true, timetables: true, demands: true } },
    },
  });
  base.academicYears = academicYears.map((y) => ({
    id: y.id, name: y.name, status: y.status, isCurrent: y.isCurrent,
    startDate: y.startDate, endDate: y.endDate,
    counts: { grades: y._count.grades, assignments: y._count.assignments, timetables: y._count.timetables, demands: y._count.demands },
  }));

  const ayId = academicYear?.id;
  if (ayId) {
    const [periods, grades, subjects, teachers, rooms, assignments, constraints, exceptions, demandsCount, demandsSample] =
      await Promise.all([
        db.period.findMany({ where: { academicYearId: ayId }, orderBy: { orderIndex: "asc" } }),
        db.grade.findMany({
          where: { academicYearId: ayId },
          orderBy: { level: "asc" },
          include: { classes: { orderBy: { orderIndex: "asc" }, include: { homeroomTeacher: true, defaultRoom: true } } },
        }),
        db.subject.findMany({ where: { academicYearId: ayId }, orderBy: { code: "asc" } }),
        db.teacher.findMany({
          orderBy: { code: "asc" },
          include: {
            qualifications: { include: { subject: { select: { id: true, code: true, nameAr: true, nameEn: true } } } },
            user: { select: { username: true } },
          },
        }),
        db.room.findMany({ orderBy: { code: "asc" } }),
        db.assignment.findMany({
          where: { academicYearId: ayId },
          include: {
            subject: true, teacher: true, classGroup: true,
            requiredRoom: true, preferredRoom: true,
          },
        }),
        db.adminConstraint.findMany({
          where: { academicYearId: ayId },
          orderBy: { createdAt: "desc" },
        }),
        db.constraintException.findMany({
          include: {
            constraint: { select: { id: true, nameAr: true, nameEn: true, type: true, isHard: true } },
            approvedBy: { select: { username: true } },
            revokedBy: { select: { username: true } },
            demandItem: { select: { id: true, category: true } },
          },
          orderBy: { approvedAt: "desc" },
        }),
        db.teacherDemand.count({ where: { academicYearId: ayId } }),
        db.teacherDemand.findMany({
          where: { academicYearId: ayId },
          orderBy: { submittedAt: "desc" },
          take: 3,
          include: { teacher: true },
        }),
      ]);
    Object.assign(base, {
      periods, grades, subjects, teachers, rooms, assignments,
      constraints, exceptions, demandsCount, demandsSample,
    });
  }

  if (user.role === "SUPER_ADMIN") {
    base.recentAudit = await db.auditLog.findMany({
      orderBy: { createdAt: "desc" },
      take: 12,
    });
  }

  return NextResponse.json(base);
}
