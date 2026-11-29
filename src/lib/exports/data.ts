// AXIOM — export payload assembly (Wave 3, Phase I; ADR-027).
// Builds timetable-grid payloads for PDF/XLSX/ICS from PUBLISHED data only
// (drafts are never exported). Routes apply RBAC; these helpers never read
// beyond the requested scope.
import type { Prisma } from "@prisma/client";
import { weekdayNames } from "@/lib/weekdays";

export type ExportPeriod = {
  orderIndex: number;
  nameAr: string;
  nameEn: string;
  startTime: string;
  endTime: string;
  isBreak: boolean;
};

export type ExportLesson = {
  dayIndex: number;
  periodIndex: number;
  length: number;
  subjectAr: string;
  subjectEn: string;
  color: string;
  roomCode: string | null;
  classAr?: string;
  classEn?: string;
};

export type ExportGrid = {
  locale: "ar" | "en";
  title: string;
  subtitle: string;
  footer: string;
  weekdays: string[];
  periods: ExportPeriod[];
  lessons: ExportLesson[];
  generatedAt: string;
};

type LessonRow = {
  dayIndex: number;
  periodIndex: number;
  length: number;
  roomId: string | null;
  classGroupId: string;
  subjectId: string;
};

/** Effective PUBLISHED lessons per class (newest covering PUBLISHED row) —
 *  the same semantics as the teacher view and the public page. */
async function effectivePublishedByClass(
  tx: Prisma.TransactionClient,
  academicYearId: string,
): Promise<Map<string, { lessons: LessonRow[]; publishedAt: Date | null }>> {
  const classes = await tx.classGroup.findMany({
    where: { academicYearId, archived: false },
    select: { id: true, gradeId: true },
  });
  const published = await tx.timetable.findMany({
    where: { academicYearId, status: "PUBLISHED" },
    orderBy: [{ publishedAt: "desc" }, { createdAt: "desc" }, { id: "desc" }],
    include: {
      lessons: {
        // class identity is derived through the assignment (TimetableLesson
        // carries no classGroupId) — filtered in JS below
        include: { assignment: { select: { subjectId: true, classGroupId: true } } },
      },
    },
  });
  const out = new Map<string, { lessons: LessonRow[]; publishedAt: Date | null }>();
  for (const c of classes) {
    for (const tt of published) {
      const covered =
        tt.scope === "SCHOOL" ||
        (tt.scope === "GRADE" && tt.gradeId === c.gradeId) ||
        (tt.scope === "CLASS" && tt.classGroupId === c.id);
      if (!covered) continue;
      out.set(c.id, {
        lessons: tt.lessons
          .filter((l) => l.assignment.classGroupId === c.id)
          .map((l) => ({
            dayIndex: l.dayIndex, periodIndex: l.periodIndex, length: l.length,
            roomId: l.roomId, classGroupId: l.assignment.classGroupId,
            subjectId: l.assignment.subjectId,
          })),
        publishedAt: tt.publishedAt,
      });
      break;
    }
  }
  return out;
}

/** Resolve names/rooms/subjects into display-ready export lessons. */
async function decorateLessons(
  tx: Prisma.TransactionClient,
  rows: LessonRow[],
): Promise<ExportLesson[]> {
  if (rows.length === 0) return [];
  const subjectIds = [...new Set(rows.map((r) => r.subjectId))];
  const [subjects, rooms, classes] = await Promise.all([
    tx.subject.findMany({ where: { id: { in: subjectIds } }, select: { id: true, nameAr: true, nameEn: true, color: true } }),
    tx.room.findMany({ select: { id: true, code: true } }),
    tx.classGroup.findMany({ select: { id: true, nameAr: true, nameEn: true } }),
  ]);
  const subj = new Map(subjects.map((s) => [s.id, s]));
  const room = new Map(rooms.map((r) => [r.id, r.code]));
  const cls = new Map(classes.map((c) => [c.id, c]));
  return rows.map((r) => {
    const s = subj.get(r.subjectId);
    const c = cls.get(r.classGroupId);
    return {
      dayIndex: r.dayIndex,
      periodIndex: r.periodIndex,
      length: r.length,
      subjectAr: s?.nameAr ?? "",
      subjectEn: s?.nameEn ?? "",
      color: s?.color ?? "#64748b",
      roomCode: r.roomId ? room.get(r.roomId) ?? null : null,
      classAr: c?.nameAr,
      classEn: c?.nameEn,
    };
  });
}

async function baseData(
  tx: Prisma.TransactionClient,
  academicYearId: string,
  locale: "ar" | "en",
) {
  const [school, year, periods] = await Promise.all([
    tx.school.findFirst(),
    tx.academicYear.findUnique({ where: { id: academicYearId } }),
    tx.period.findMany({ where: { academicYearId }, orderBy: { orderIndex: "asc" } }),
  ]);
  return {
    school,
    year,
    periods: (periods ?? []).map((p) => ({
      orderIndex: p.orderIndex,
      nameAr: p.nameAr,
      nameEn: p.nameEn,
      startTime: p.startTime,
      endTime: p.endTime,
      isBreak: p.kind === "BREAK",
    })),
    weekdays: weekdayNames(school?.weekdaysJson ?? null, locale),
  };
}

/** Teacher's own PUBLISHED weekly grid (own data only — never another teacher's). */
export async function teacherExportGrid(
  tx: Prisma.TransactionClient,
  teacherId: string,
  academicYearId: string,
  locale: "ar" | "en",
): Promise<ExportGrid | null> {
  const [teacher, base] = await Promise.all([
    tx.teacher.findUnique({
      where: { id: teacherId },
      select: { fullNameAr: true, fullNameEn: true, userId: true },
    }),
    baseData(tx, academicYearId, locale),
  ]);
  if (!teacher) return null;
  const schoolName = base.school ? (locale === "ar" ? base.school.nameAr : base.school.nameEn) : "";
  const teacherName = locale === "ar" ? teacher.fullNameAr : teacher.fullNameEn;

  // this teacher's lessons across all PUBLISHED rows (union; a teacher can
  // teach classes published by different versions)
  const publishedRows = await tx.timetable.findMany({
    where: { academicYearId, status: "PUBLISHED" },
    orderBy: [{ publishedAt: "desc" }, { createdAt: "desc" }, { id: "desc" }],
    select: { id: true },
  });
  const lessonsRaw: LessonRow[] = [];
  const seen = new Set<string>();
  for (const tt of publishedRows) {
    const rows = await tx.timetableLesson.findMany({
      where: { timetableId: tt.id, teacherId },
      include: { assignment: { select: { subjectId: true, classGroupId: true } } },
    });
    for (const r of rows) {
      const key = `${r.assignment.classGroupId}:${r.dayIndex}:${r.periodIndex}`;
      if (seen.has(key)) continue; // newest row wins (deterministic order)
      seen.add(key);
      lessonsRaw.push({
        dayIndex: r.dayIndex, periodIndex: r.periodIndex, length: r.length,
        roomId: r.roomId, classGroupId: r.assignment.classGroupId,
        subjectId: r.assignment.subjectId,
      });
    }
  }
  const lessons = await decorateLessons(tx, lessonsRaw);
  return {
    locale,
    title: locale === "ar" ? `جدول المعلم — ${teacherName}` : `Teacher timetable — ${teacherName}`,
    subtitle: `${schoolName} · ${base.year?.name ?? ""}`,
    footer: locale === "ar" ? `تم الإنشاء بواسطة AXIOM` : `Generated by AXIOM`,
    weekdays: base.weekdays,
    periods: base.periods,
    lessons,
    generatedAt: new Date().toISOString(),
  };
}

/** One class's PUBLISHED grid. */
export async function classExportGrid(
  tx: Prisma.TransactionClient,
  classGroupId: string,
  locale: "ar" | "en",
): Promise<ExportGrid | null> {
  const cls = await tx.classGroup.findUnique({
    where: { id: classGroupId },
    include: { grade: true },
  });
  if (!cls || cls.archived) return null;
  const base = await baseData(tx, cls.academicYearId, locale);
  const effective = await effectivePublishedByClass(tx, cls.academicYearId);
  const entry = effective.get(cls.id);
  if (!entry || entry.publishedAt === null) return null;
  const lessons = await decorateLessons(tx, entry.lessons);
  const schoolName = base.school ? (locale === "ar" ? base.school.nameAr : base.school.nameEn) : "";
  return {
    locale,
    title: locale === "ar" ? `جدول ${cls.nameAr}` : `Timetable — ${cls.nameEn}`,
    subtitle: `${schoolName} · ${base.year?.name ?? ""}`,
    footer: locale === "ar" ? `تم الإنشاء بواسطة AXIOM` : `Generated by AXIOM`,
    weekdays: base.weekdays,
    periods: base.periods,
    lessons,
    generatedAt: new Date().toISOString(),
  };
}

/** All non-archived classes of an academic year (grade/school exports). */
export async function allClassExportGrids(
  tx: Prisma.TransactionClient,
  academicYearId: string,
  locale: "ar" | "en",
  gradeId?: string,
): Promise<ExportGrid[]> {
  const classes = await tx.classGroup.findMany({
    where: { academicYearId, archived: false, ...(gradeId ? { gradeId } : {}) },
    include: { grade: true },
    orderBy: [{ gradeId: "asc" }, { orderIndex: "asc" }],
  });
  const grids: ExportGrid[] = [];
  for (const cls of classes) {
    const grid = await classExportGrid(tx, cls.id, locale);
    if (grid) grids.push(grid);
  }
  return grids;
}
