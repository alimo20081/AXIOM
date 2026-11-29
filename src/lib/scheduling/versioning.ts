// AXIOM — timetable versioning & lifecycle (Phase E6/G; ADR-010/011/015).
//
// One SCHOOL-scope draft per generation run is the working artifact; locked
// lessons reappear verbatim (isLocked from the baseline), partial
// regeneration records its baseline via parentTimetableId, and the checksum
// (dataset.ts) is the version content identity used for both comparison and
// optimistic concurrency on manual saves.
//
// Publishing (Phase G) is performed by routes: per-class (CLASS-scope) and
// per-grade (GRADE-scope) published versions carry exactly the lessons of
// their scope, superseding older published versions of the same scope
// (ARCHIVED, never deleted — published history is protected, ADR-015).

import type { Prisma, Timetable, TimetableLesson } from "@prisma/client";
import { timetableChecksum, type ChecksumLesson } from "@/lib/scheduling/dataset";
import type { SolverPlacement } from "@/lib/scheduling/solver-client";

export type DraftLessonInput = {
  assignmentId: string;
  academicYearId: string;
  dayIndex: number;
  periodIndex: number;
  length: number;
  roomId: string | null;
  teacherId: string | null;
  isLocked: boolean;
  source: "GENERATED" | "MANUAL" | "REGEN";
};

export type NextVersionLabel = (existing: { versionLabel: string }[]) => string;

/** Next "vN" label for a scope (max existing N + 1, starting at v1). */
export function nextVersionLabel(existing: { versionLabel: string }[]): string {
  let max = 0;
  for (const row of existing) {
    const m = /^v(\d+)$/.exec(row.versionLabel);
    if (m) max = Math.max(max, parseInt(m[1], 10));
  }
  return `v${max + 1}`;
}

/** Convert solver placements into draft lesson inputs for one timetable. */
export function placementsToLessons(
  placements: SolverPlacement[],
  assignments: Map<
    string,
    { id: string; academicYearId: string; teacherId: string }
  >,
  locks: Array<{
    assignmentId: string;
    dayIndex: number;
    periodIndex: number;
    length: number;
    roomId: string | null;
  }>,
  generatedBy: "SOLVER" | "PARTIAL_REGEN",
): DraftLessonInput[] {
  const lockKeys = new Set(
    locks.map((l) => `${l.assignmentId}|${l.dayIndex}|${l.periodIndex}|${l.length}|${l.roomId ?? ""}`),
  );
  const out: DraftLessonInput[] = [];
  for (const p of placements) {
    const a = assignments.get(p.assignmentId);
    if (!a) continue; // defensively skipped; the validator already rejected unknowns
    const key = `${p.assignmentId}|${p.dayIndex}|${p.periodIndex}|${p.length}|${p.roomId ?? ""}`;
    out.push({
      assignmentId: p.assignmentId,
      academicYearId: a.academicYearId,
      dayIndex: p.dayIndex,
      periodIndex: p.periodIndex,
      length: p.length,
      roomId: p.roomId,
      teacherId: a.teacherId,
      isLocked: lockKeys.has(key),
      source: lockKeys.has(key) ? "MANUAL" : generatedBy === "PARTIAL_REGEN" ? "REGEN" : "GENERATED",
    });
  }
  return out;
}

/** Create a SCHOOL-scope draft with all lessons inside the given
 *  transaction. Returns the created timetable (with lessons). */
export async function createDraftTimetable(
  tx: Prisma.TransactionClient,
  params: {
    academicYearId: string;
    lessons: DraftLessonInput[];
    generatedBy: "SOLVER" | "MANUAL" | "PARTIAL_REGEN";
    parentTimetableId?: string | null;
  },
): Promise<Timetable & { lessons: TimetableLesson[] }> {
  const existing = await tx.timetable.findMany({
    where: { academicYearId: params.academicYearId, scope: "SCHOOL" },
    select: { versionLabel: true },
  });
  const versionLabel = nextVersionLabel(existing);
  const checksum = timetableChecksum(
    params.lessons.map((l) => ({
      assignmentId: l.assignmentId,
      dayIndex: l.dayIndex,
      periodIndex: l.periodIndex,
      length: l.length,
      roomId: l.roomId,
      teacherId: l.teacherId,
    })),
  );
  const timetable = await tx.timetable.create({
    data: {
      academicYearId: params.academicYearId,
      scope: "SCHOOL",
      scopeKey: "SCHOOL",
      versionLabel,
      status: "DRAFT",
      generatedBy: params.generatedBy,
      parentTimetableId: params.parentTimetableId ?? null,
      checksum,
    },
  });
  // per-assignment seq numbering (lesson instance index within assignment)
  const seqByAssignment = new Map<string, number>();
  for (const lesson of params.lessons) {
    const seq = seqByAssignment.get(lesson.assignmentId) ?? 0;
    seqByAssignment.set(lesson.assignmentId, seq + 1);
    await tx.timetableLesson.create({
      data: {
        timetableId: timetable.id,
        assignmentId: lesson.assignmentId,
        academicYearId: lesson.academicYearId,
        dayIndex: lesson.dayIndex,
        periodIndex: lesson.periodIndex,
        length: lesson.length,
        roomId: lesson.roomId,
        teacherId: lesson.teacherId,
        isLocked: lesson.isLocked,
        source: lesson.source,
        seq,
      },
    });
  }
  return tx.timetable.findUniqueOrThrow({
    where: { id: timetable.id },
    include: { lessons: true },
  });
}

// ── version diff (comparison + partial-regeneration reports) ─────────────

export type LessonDiff = {
  added: Array<{
    assignmentId: string;
    dayIndex: number;
    periodIndex: number;
    length: number;
    roomId: string | null;
  }>;
  removed: Array<{
    assignmentId: string;
    dayIndex: number;
    periodIndex: number;
    length: number;
    roomId: string | null;
  }>;
  moved: Array<{
    assignmentId: string;
    from: { dayIndex: number; periodIndex: number; length: number; roomId: string | null };
    to: { dayIndex: number; periodIndex: number; length: number; roomId: string | null };
  }>;
  unchanged: number;
};

type LessonLike = {
  assignmentId: string;
  dayIndex: number;
  periodIndex: number;
  length: number;
  roomId: string | null;
};

function lessonKey(l: LessonLike): string {
  return `${l.assignmentId}|${l.dayIndex}|${l.periodIndex}|${l.length}|${l.roomId ?? ""}`;
}

/** Structural diff between two lesson sets (added / removed / moved / unchanged). */
export function diffLessons(before: LessonLike[], after: LessonLike[]): LessonDiff {
  const beforeKeys = new Set(before.map(lessonKey));
  const afterKeys = new Set(after.map(lessonKey));
  const added: LessonDiff["added"] = [];
  const removed: LessonDiff["removed"] = [];
  const moved: LessonDiff["moved"] = [];
  let unchanged = 0;

  // exact matches first
  const afterUnmatched: LessonLike[] = [];
  for (const l of after) {
    if (beforeKeys.has(lessonKey(l))) {
      unchanged += 1;
    } else {
      afterUnmatched.push(l);
    }
  }

  // pair moves: for each assignment, unmatched before-lessons vs after-lessons
  const beforeUnmatchedByAssignment = new Map<string, LessonLike[]>();
  for (const l of before) {
    if (afterKeys.has(lessonKey(l))) continue;
    const arr = beforeUnmatchedByAssignment.get(l.assignmentId) ?? [];
    arr.push(l);
    beforeUnmatchedByAssignment.set(l.assignmentId, arr);
  }

  for (const l of afterUnmatched) {
    const candidates = beforeUnmatchedByAssignment.get(l.assignmentId);
    if (candidates && candidates.length > 0) {
      const partner = candidates.shift()!;
      moved.push({
        assignmentId: l.assignmentId,
        from: {
          dayIndex: partner.dayIndex, periodIndex: partner.periodIndex,
          length: partner.length, roomId: partner.roomId,
        },
        to: {
          dayIndex: l.dayIndex, periodIndex: l.periodIndex,
          length: l.length, roomId: l.roomId,
        },
      });
    } else {
      added.push({
        assignmentId: l.assignmentId, dayIndex: l.dayIndex,
        periodIndex: l.periodIndex, length: l.length, roomId: l.roomId,
      });
    }
  }
  // whatever remained unmatched before-side is removed
  for (const candidates of beforeUnmatchedByAssignment.values()) {
    for (const l of candidates) {
      removed.push({
        assignmentId: l.assignmentId, dayIndex: l.dayIndex,
        periodIndex: l.periodIndex, length: l.length, roomId: l.roomId,
      });
    }
  }
  return { added, removed, moved, unchanged };
}

/** Compute a diff report vs the baseline for solver runs (E6 requirement:
 *  comparing the proposed changes against the previous version). */
export async function diffAgainstBaseline(
  tx: Prisma.TransactionClient,
  baselineId: string,
  after: LessonLike[],
): Promise<LessonDiff | null> {
  const baseline = await tx.timetable.findUnique({
    where: { id: baselineId },
    include: { lessons: true },
  });
  if (!baseline) return null;
  return diffLessons(
    baseline.lessons.map((l) => ({
      assignmentId: l.assignmentId, dayIndex: l.dayIndex, periodIndex: l.periodIndex,
      length: l.length, roomId: l.roomId,
    })),
    after,
  );
}

export function checksumOf(lessons: ChecksumLesson[]): string {
  return timetableChecksum(lessons);
}
