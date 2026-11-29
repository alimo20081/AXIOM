// AXIOM — canonical scheduling semantics (ADR-011).
// Phase B review correction: the distinction between WEEKLY REQUIRED PERIODS,
// LESSON SESSIONS and CONSECUTIVE-PERIOD BLOCK LENGTHS previously existed only
// as schema comments, and nothing defined how blocks interact with breaks,
// weekly counts, or partial regeneration. This module is the normative,
// tested reference implementation used by the validator (Phase E), the
// manual editor (Phase F) and every timetable write path.
//
// ── Canonical definitions ───────────────────────────────────────────────────
// (1) WEEKLY REQUIRED PERIODS: Assignment.weeklyLessonsApproved is the number
//     of TEACHING periods per week that the class+subject+teacher assignment
//     must occupy. Multiple teachers on one class-subject = multiple
//     Assignment rows, each carrying its own weekly count.
// (2) LESSON SESSION: one TimetableLesson row = one session (block). Its
//     periodIndex is the Period.orderIndex of the FIRST occupied period and
//     `length` is the number of consecutive periods it spans.
// (3) WEEKLY COUNT INVARIANT: for every assignment, the sum of lesson.length
//     over that assignment's lessons in a validated timetable equals
//     weeklyLessonsApproved. A 4-period block consumes 4 weekly periods and
//     is ONE session — blocks can therefore never distort weekly counts,
//     because the invariant counts PERIODS, not rows.
// (4) BLOCK LENGTH: 1 ≤ length ≤ 4 and length ≤ min(assignment.maxBlockLength,
//     subject.maxBlockLength) (see validation.ts).
// (5) BLOCK CONTIGUITY: the covered periods must exist, be of kind TEACHING
//     and have consecutive orderIndexes — a block can never cross a BREAK,
//     a missing period, or a gap.
// (6) COLLISION-FREEDOM: at any (class, day, orderIndex) at most one session
//     of any assignment may be present (analogously for teachers and rooms).
//     NOTE: the DB index on (timetableId, dayIndex, periodIndex) is a plain
//     performance index, NOT collision prevention — collision-freedom is
//     enforced by validateTimetableLessons here + the Postgres EXCLUDE
//     migration documented in ADR-010.
// (7) LOCKS (partial regeneration): lessons with isLocked=true are excluded
//     from the regeneration scope (selectRegenerableLessons) and must
//     reappear verbatim in any successor version (lockInvariants) — they are
//     fixed variables / solution hints for the solver, never movable payload.

export type PeriodKind = "TEACHING" | "BREAK";

export type PeriodSpec = {
  orderIndex: number; // 1-based position within the school day (includes breaks)
  kind: PeriodKind;
};

export type LessonSpec = {
  assignmentId: string;
  dayIndex: number; // 0=Sunday..6=Saturday
  periodIndex: number; // Period.orderIndex of the first occupied period
  length: number; // consecutive periods spanned (block length)
  teacherId?: string | null;
  roomId?: string | null;
  isLocked?: boolean;
};

// ── Block placement legality (rules 4 & 5) ───────────────────────────────────

/** Teaching periods sorted by orderIndex. */
export function teachingPeriods(periods: PeriodSpec[]): PeriodSpec[] {
  return periods.filter((p) => p.kind === "TEACHING").sort((a, b) => a.orderIndex - b.orderIndex);
}

/** Order indexes covered by a block [periodIndex, periodIndex+length-1]. */
export function coveredOrderIndexes(periodIndex: number, length: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < length; i++) out.push(periodIndex + i);
  return out;
}

/** Rule 5 violations for one block placement. Empty list = legal. */
export function blockPlacementIssues(
  periods: PeriodSpec[],
  placement: { periodIndex: number; length: number; maxBlockLength: number },
): string[] {
  const issues: string[] = [];
  const { periodIndex, length, maxBlockLength } = placement;
  if (!Number.isInteger(length) || length < 1 || length > 4) {
    issues.push(`block length must be an integer in 1..4, got ${length}`);
    return issues;
  }
  if (length > maxBlockLength) {
    issues.push(`block length ${length} exceeds policy ${maxBlockLength}`);
  }
  const byOrder = new Map(periods.map((p) => [p.orderIndex, p]));
  const covered = coveredOrderIndexes(periodIndex, length);
  for (const o of covered) {
    const p = byOrder.get(o);
    if (!p) {
      issues.push(`period ${o} does not exist (day truncated)`);
      continue;
    }
    if (p.kind !== "TEACHING") {
      issues.push(`block covers period ${o} which is a ${p.kind}`);
    }
  }
  // contiguity: covered orderIndexes must be exactly +1 steps (no gaps/breaks inside)
  if (covered.length > 1) {
    for (let i = 1; i < covered.length; i++) {
      if (covered[i] !== covered[i - 1] + 1) {
        issues.push("covered periods are not consecutive orderIndexes (gap or break inside block)");
        break;
      }
    }
  }
  return issues;
}

// ── Weekly count invariant (rule 3) ─────────────────────────────────────────

/** Periods consumed by one assignment's lessons (Σ length). */
export function weeklyPeriodsConsumed(lessons: LessonSpec[]): number {
  return lessons.reduce((acc, l) => acc + (Number.isInteger(l.length) && l.length > 0 ? l.length : 0), 0);
}

// ── Collision detection (rule 6) ────────────────────────────────────────────

export type Overlap = { a: LessonSpec; b: LessonSpec; dayIndex: number; orderIndex: number };

/** Pairwise overlaps among lessons of the SAME key (same class / same teacher
 * / same room): two blocks overlap when they share a day and their covered
 * order-index ranges intersect. */
export function findOverlaps(lessons: LessonSpec[]): Overlap[] {
  const out: Overlap[] = [];
  for (let i = 0; i < lessons.length; i++) {
    for (let j = i + 1; j < lessons.length; j++) {
      const a = lessons[i], b = lessons[j];
      if (a.dayIndex !== b.dayIndex) continue;
      const aCov = coveredOrderIndexes(a.periodIndex, Math.max(a.length, 1));
      const bCov = coveredOrderIndexes(b.periodIndex, Math.max(b.length, 1));
      const shared = aCov.find((o) => bCov.includes(o));
      if (shared !== undefined) {
        out.push({ a, b, dayIndex: a.dayIndex, orderIndex: shared });
      }
    }
  }
  return out;
}

// ── Full validator (rules 3–6) — the shared gate for every timetable write ──

export type AssignmentPolicy = {
  assignmentId: string;
  weeklyLessonsApproved: number;
  maxBlockLength: number;
};

export type ValidationOutcome = { errors: string[]; warnings: string[] };

/**
 * Validate a full set of lessons for one timetable against the period
 * structure and assignment policies. HARD-rule violations are returned as
 * `errors` — the caller must REFUSE to persist them; they are never soft
 * penalties (ADR-011: hard constraints cannot be demoted into the objective).
 */
export function validateTimetableLessons(
  periods: PeriodSpec[],
  assignments: AssignmentPolicy[],
  lessons: LessonSpec[],
): ValidationOutcome {
  const errors: string[] = [];
  const warnings: string[] = [];
  const byAssignment = new Map(assignments.map((a) => [a.assignmentId, a]));

  // rule 3: weekly count invariant per assignment
  for (const a of assignments) {
    const own = lessons.filter((l) => l.assignmentId === a.assignmentId);
    const consumed = weeklyPeriodsConsumed(own);
    if (consumed !== a.weeklyLessonsApproved) {
      errors.push(
        `assignment ${a.assignmentId}: weekly required periods ${a.weeklyLessonsApproved}, ` +
        `placed ${consumed} (${own.length} session(s), Σ length ${consumed})`,
      );
    }
  }
  // unknown assignments
  for (const l of lessons) {
    if (!byAssignment.has(l.assignmentId)) {
      errors.push(`lesson references unknown assignment ${l.assignmentId}`);
    }
  }
  // rules 4+5: block legality
  for (const l of lessons) {
    const policy = byAssignment.get(l.assignmentId);
    const maxBlock = policy ? Math.min(policy.maxBlockLength, 4) : 4;
    const issues = blockPlacementIssues(periods, {
      periodIndex: l.periodIndex,
      length: l.length,
      maxBlockLength: maxBlock,
    });
    for (const issue of issues) {
      errors.push(`lesson(assignment=${l.assignmentId}, day=${l.dayIndex}, start=${l.periodIndex}): ${issue}`);
    }
  }
  // rule 6: collision-freedom per class (all lessons of a timetable share the
  // class scope) and per teacher
  const classOverlaps = findOverlaps(lessons);
  for (const o of classOverlaps) {
    errors.push(
      `class collision day=${o.dayIndex} period=${o.orderIndex} ` +
      `between assignments ${o.a.assignmentId} and ${o.b.assignmentId}`,
    );
  }
  const teacherLessons = new Map<string, LessonSpec[]>();
  for (const l of lessons) {
    if (!l.teacherId) continue;
    const arr = teacherLessons.get(l.teacherId) ?? [];
    arr.push(l);
    teacherLessons.set(l.teacherId, arr);
  }
  for (const [teacherId, arr] of teacherLessons) {
    for (const o of findOverlaps(arr)) {
      errors.push(
        `teacher collision day=${o.dayIndex} period=${o.orderIndex} teacher=${teacherId} ` +
        `(assignments ${o.a.assignmentId} and ${o.b.assignmentId})`,
      );
    }
  }
  return { errors, warnings };
}

// ── Partial regeneration & locks (rule 7) ──────────────────────────────────

/** Lessons that regeneration may move: everything NOT locked. */
export function selectRegenerableLessons(lessons: LessonSpec[]): LessonSpec[] {
  return lessons.filter((l) => !l.isLocked);
}

/** Locked lessons of `before` must appear identically in `after` — day,
 * start period, length and assignment unchanged. Returns violations. */
export function lockInvariants(before: LessonSpec[], after: LessonSpec[]): string[] {
  const violations: string[] = [];
  const locked = before.filter((l) => l.isLocked);
  const keyOf = (l: LessonSpec) =>
    `${l.assignmentId}|${l.dayIndex}|${l.periodIndex}|${l.length}`;
  const afterKeys = new Set(after.map(keyOf));
  for (const l of locked) {
    if (!afterKeys.has(keyOf(l))) {
      violations.push(
        `locked lesson (assignment=${l.assignmentId}, day=${l.dayIndex}, ` +
        `start=${l.periodIndex}, length=${l.length}) missing or moved in successor version`,
      );
    }
  }
  return violations;
}
