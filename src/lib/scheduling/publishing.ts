// AXIOM — publishing model helpers (Phase G; ADR-022).
//
// Canonical model:
//   * a SCHOOL-scope DRAFT is the only editable artifact (Phase F);
//   * PUBLISHING creates PUBLISHED rows at a chosen granularity:
//     SCHOOL (one row) / GRADES (one row per grade) / CLASSES (one row per
//     class), each carrying exactly the lessons of its scope's classes,
//     copied from the validated draft;
//   * the EFFECTIVE PUBLISHED STATE of a class = the lessons of the newest
//     (by publishedAt) PUBLISHED row covering that class;
//   * publishing ARCHIVES PUBLISHED rows fully covered by the new scope
//     (they are superseded); partially covered rows remain (their other
//     classes keep them) — recency resolves the effective state;
//   * publish-time integrity gate: the union of the OTHER classes'
//     effective published lessons and the newly published lessons must be
//     teacher- and room-collision-free (physical integrity across versions,
//     rule 28 — checked server-side, never bypassable);
//   * PUBLISHED/ARCHIVED rows are never mutated or deleted by application
//     routes (ADR-015 Restrict FKs are the final barrier).

import type { Prisma, Timetable, TimetableLesson } from "@prisma/client";
import { diffLessons, type LessonDiff } from "@/lib/scheduling/versioning";

export type PublishMode = "SCHOOL" | "GRADES" | "CLASSES";

export function classesCoveredByTimetable(
  tt: { scope: string; gradeId: string | null; classGroupId: string | null },
  allClasses: { id: string; gradeId: string }[],
): string[] {
  if (tt.scope === "SCHOOL") return allClasses.map((c) => c.id);
  if (tt.scope === "GRADE") return allClasses.filter((c) => c.gradeId === tt.gradeId).map((c) => c.id);
  if (tt.scope === "CLASS") return tt.classGroupId ? [tt.classGroupId] : [];
  return [];
}

/** Classes in the publish scope for a mode + ids (validated against the year). */
export function publishScopeClasses(
  mode: PublishMode,
  ids: string[],
  allClasses: { id: string; gradeId: string }[],
): string[] {
  if (mode === "SCHOOL") return allClasses.map((c) => c.id);
  if (mode === "GRADES") {
    const gradeSet = new Set(ids);
    return allClasses.filter((c) => gradeSet.has(c.gradeId)).map((c) => c.id);
  }
  const idSet = new Set(ids);
  return allClasses.filter((c) => idSet.has(c.id)).map((c) => c.id);
}

/** Effective published lessons per class: newest PUBLISHED row covering it.
 *
 * Determinism (audit D25): identical `publishedAt` values (same-millisecond
 * publishes) must not produce nondeterministic effective timetables — the
 * order adds `createdAt DESC, id DESC` tie-breakers so the winner is always
 * a total, deterministic order. */
export async function effectivePublishedLessons(
  tx: Prisma.TransactionClient,
  academicYearId: string,
): Promise<Map<string, TimetableLessonWithAssignment[]>> {
  const classes = await tx.classGroup.findMany({
    where: { academicYearId, archived: false },
    select: { id: true, gradeId: true },
  });
  const published = await tx.timetable.findMany({
    where: { academicYearId, status: "PUBLISHED" },
    orderBy: [
      { publishedAt: "desc" },
      { createdAt: "desc" },
      { id: "desc" },
    ],
    include: {
      lessons: {
        include: {
          assignment: { select: { classGroupId: true } },
        },
      },
    },
  });
  const effective = new Map<string, TimetableLessonWithAssignment[]>();
  for (const c of classes) {
    for (const tt of published) {
      const covered = classesCoveredByTimetable(tt, classes);
      if (covered.includes(c.id)) {
        effective.set(c.id, tt.lessons.filter((l) => l.assignment.classGroupId === c.id));
        break; // newest first (deterministic total order)
      }
    }
  }
  return effective;
}

export type TimetableLessonWithAssignment = TimetableLesson & {
  assignment: { classGroupId: string };
};

/** Teacher/room collision check between the newly published lessons and the
 *  OTHER classes' effective published lessons. Returns conflict messages. */
export function crossVersionConflicts(
  newByClass: Map<string, Array<{ teacherId: string | null; roomId: string | null; dayIndex: number; periodIndex: number; length: number; classId: string }>>,
  otherEffective: Map<string, Array<{ teacherId: string | null; roomId: string | null; dayIndex: number; periodIndex: number; length: number; classId: string }>>,
): string[] {
  type Item = { teacherId: string | null; roomId: string | null; dayIndex: number; periodIndex: number; length: number; classId: string };
  const others: Item[] = [...otherEffective.values()].flat();
  const news: Item[] = [...newByClass.values()].flat();
  const conflicts: string[] = [];
  for (const n of news) {
    for (const o of others) {
      if (n.dayIndex !== o.dayIndex) continue;
      const overlap =
        n.periodIndex < o.periodIndex + o.length && o.periodIndex < n.periodIndex + n.length;
      if (!overlap) continue;
      if (n.teacherId && n.teacherId === o.teacherId) {
        conflicts.push(
          `teacher ${n.teacherId} would teach two classes at day ${n.dayIndex} period ${n.periodIndex} (classes ${n.classId} and ${o.classId})`,
        );
      }
      if (n.roomId && n.roomId === o.roomId) {
        conflicts.push(
          `room ${n.roomId} would host two lessons at day ${n.dayIndex} period ${n.periodIndex} (classes ${n.classId} and ${o.classId})`,
        );
      }
    }
  }
  return conflicts;
}

/** PUBLISHED rows fully covered by the publish scope (to be ARCHIVED). */
export async function supersededRows(
  tx: Prisma.TransactionClient,
  academicYearId: string,
  scopeClassIds: string[],
): Promise<Timetable[]> {
  const classes = await tx.classGroup.findMany({
    where: { academicYearId, archived: false },
    select: { id: true, gradeId: true },
  });
  const published = await tx.timetable.findMany({
    where: { academicYearId, status: "PUBLISHED" },
  });
  const scopeSet = new Set(scopeClassIds);
  return published.filter((tt) => {
    const covered = classesCoveredByTimetable(tt, classes);
    return covered.length > 0 && covered.every((c) => scopeSet.has(c));
  });
}

/** Version diff between two stored versions. */
export async function compareVersions(
  aId: string,
  bId: string,
): Promise<{
  a: { id: string; versionLabel: string; status: string; scope: string } | null;
  b: { id: string; versionLabel: string; status: string; scope: string } | null;
  diff: LessonDiff | null;
} | null> {
  const { db } = await import("@/lib/db");
  const [a, b] = await Promise.all([
    db.timetable.findUnique({ where: { id: aId }, include: { lessons: true } }),
    db.timetable.findUnique({ where: { id: bId }, include: { lessons: true } }),
  ]);
  if (!a || !b) return null;
  const toLessonLike = (l: TimetableLesson) => ({
    assignmentId: l.assignmentId, dayIndex: l.dayIndex, periodIndex: l.periodIndex,
    length: l.length, roomId: l.roomId,
  });
  return {
    a: { id: a.id, versionLabel: a.versionLabel, status: a.status, scope: a.scope },
    b: { id: b.id, versionLabel: b.versionLabel, status: b.status, scope: b.scope },
    diff: diffLessons(a.lessons.map(toLessonLike), b.lessons.map(toLessonLike)),
  };
}
