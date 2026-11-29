// Phase B review — reproduces scheduling semantics corrections (findings S1, S2, S3, C2, C4):
// weekly periods vs sessions vs blocks, break-crossing, collision detection,
// hard violations as errors (never penalties), and lock semantics.
import { describe, expect, test } from "bun:test";
import {
  blockPlacementIssues,
  coveredOrderIndexes,
  findOverlaps,
  lockInvariants,
  selectRegenerableLessons,
  teachingPeriods,
  validateTimetableLessons,
  weeklyPeriodsConsumed,
  type LessonSpec,
  type PeriodSpec,
} from "@/lib/scheduling/semantics";

// the exact seeded structure: 8 teaching periods + break as orderIndex 5
const SEED_PERIODS: PeriodSpec[] = [
  { orderIndex: 1, kind: "TEACHING" }, { orderIndex: 2, kind: "TEACHING" },
  { orderIndex: 3, kind: "TEACHING" }, { orderIndex: 4, kind: "TEACHING" },
  { orderIndex: 5, kind: "BREAK" },
  { orderIndex: 6, kind: "TEACHING" }, { orderIndex: 7, kind: "TEACHING" },
  { orderIndex: 8, kind: "TEACHING" }, { orderIndex: 9, kind: "TEACHING" },
];

describe("rule 2+4: weekly periods vs sessions vs block length (S1)", () => {
  test("a 4-period block is ONE session consuming FOUR weekly periods — counts can never be distorted", () => {
    // 5 weekly periods delivered as 4+1: two sessions, five periods
    const lessons: LessonSpec[] = [
      { assignmentId: "a1", dayIndex: 0, periodIndex: 1, length: 4 },
      { assignmentId: "a1", dayIndex: 1, periodIndex: 1, length: 1 },
    ];
    expect(weeklyPeriodsConsumed(lessons)).toBe(5);
    expect(lessons.length).toBe(2); // sessions ≠ periods
  });

  test("covered orderIndexes are contiguous from the start", () => {
    expect(coveredOrderIndexes(6, 2)).toEqual([6, 7]);
  });
});

describe("rule 5: blocks can never cross a break or unavailable period (S2)", () => {
  test("length-2 block starting at order 4 (before the break at 5) is REJECTED", () => {
    const issues = blockPlacementIssues(SEED_PERIODS, { periodIndex: 4, length: 2, maxBlockLength: 2 });
    expect(issues.some((i) => i.includes("BREAK"))).toBe(true);
  });

  test("block starting at the break itself is rejected", () => {
    const issues = blockPlacementIssues(SEED_PERIODS, { periodIndex: 5, length: 1, maxBlockLength: 1 });
    expect(issues.some((i) => i.includes("BREAK"))).toBe(true);
  });

  test("length-2 block spanning orders 6-7 (after the break) is legal", () => {
    expect(blockPlacementIssues(SEED_PERIODS, { periodIndex: 6, length: 2, maxBlockLength: 2 })).toEqual([]);
  });

  test("block running past the last period is rejected", () => {
    const issues = blockPlacementIssues(SEED_PERIODS, { periodIndex: 9, length: 2, maxBlockLength: 2 });
    expect(issues.some((i) => i.includes("does not exist"))).toBe(true);
  });

  test("length above 4 or above policy is rejected", () => {
    expect(blockPlacementIssues(SEED_PERIODS, { periodIndex: 1, length: 5, maxBlockLength: 4 }).length).toBeGreaterThan(0);
    expect(blockPlacementIssues(SEED_PERIODS, { periodIndex: 1, length: 2, maxBlockLength: 1 })
      .some((i) => i.includes("exceeds policy"))).toBe(true);
  });

  test("teaching periods exclude the break", () => {
    expect(teachingPeriods(SEED_PERIODS).map((p) => p.orderIndex)).toEqual([1, 2, 3, 4, 6, 7, 8, 9]);
  });
});

describe("rule 6: collision detection — the plain DB index never did this (S3)", () => {
  const sameDay = (a: Partial<LessonSpec>, b: Partial<LessonSpec>) => [
    { assignmentId: "a1", dayIndex: 1, periodIndex: 1, length: 1, ...a } as LessonSpec,
    { assignmentId: "a2", dayIndex: 1, periodIndex: 1, length: 1, ...b } as LessonSpec,
  ];

  test("two lessons on the same (day, order) overlap", () => {
    expect(findOverlaps(sameDay({}, {}))).toHaveLength(1);
  });

  test("overlapping BLOCKS are detected even with different starts (1@order2 len2 vs 1@order3 len1)", () => {
    expect(findOverlaps(sameDay({ periodIndex: 2, length: 2 }, { periodIndex: 3, length: 1 }))).toHaveLength(1);
  });

  test("adjacent blocks do NOT overlap (4-len2 then 6-len2 across the break)", () => {
    expect(findOverlaps(sameDay({ periodIndex: 3, length: 2 }, { periodIndex: 6, length: 2 }))).toHaveLength(0);
  });

  test("different days never overlap", () => {
    expect(findOverlaps(sameDay({ dayIndex: 0 }, { dayIndex: 2 }))).toHaveLength(0);
  });
});

describe("full validator: hard violations are ERRORS, never penalties (C2 + rules 3–6)", () => {
  const assignments = [
    { assignmentId: "a1", weeklyLessonsApproved: 4, maxBlockLength: 2 },
    { assignmentId: "a2", weeklyLessonsApproved: 2, maxBlockLength: 1 },
  ];

  test("valid timetable passes", () => {
    const lessons: LessonSpec[] = [
      { assignmentId: "a1", dayIndex: 0, periodIndex: 1, length: 2, teacherId: "t1" },
      { assignmentId: "a1", dayIndex: 1, periodIndex: 6, length: 2, teacherId: "t1" },
      { assignmentId: "a2", dayIndex: 2, periodIndex: 1, length: 1, teacherId: "t2" },
      { assignmentId: "a2", dayIndex: 3, periodIndex: 1, length: 1, teacherId: "t2" },
    ];
    expect(validateTimetableLessons(SEED_PERIODS, assignments, lessons).errors).toEqual([]);
  });

  test("weekly count mismatch (block distortion attempt) is a hard error", () => {
    const lessons: LessonSpec[] = [
      { assignmentId: "a1", dayIndex: 0, periodIndex: 1, length: 2 },
      { assignmentId: "a1", dayIndex: 1, periodIndex: 6, length: 2 }, // 4 periods, two sessions
      { assignmentId: "a2", dayIndex: 1, periodIndex: 1, length: 1 },
      { assignmentId: "a2", dayIndex: 2, periodIndex: 1, length: 1 },
    ];
    expect(validateTimetableLessons(SEED_PERIODS, assignments, lessons).errors).toEqual([]);
    // drop one a2 session → the weekly-periods invariant breaks for a2:
    const bad = lessons.slice(0, 3);
    const res = validateTimetableLessons(SEED_PERIODS, assignments, bad);
    expect(res.errors.some((e) => e.includes("a2") && e.includes("weekly required periods"))).toBe(true);
  });

  test("class collision is a hard error", () => {
    const lessons: LessonSpec[] = [
      { assignmentId: "a1", dayIndex: 0, periodIndex: 1, length: 2 },
      { assignmentId: "a2", dayIndex: 0, periodIndex: 2, length: 1 }, // overlaps order 2
      { assignmentId: "a1", dayIndex: 1, periodIndex: 6, length: 2 },
      { assignmentId: "a2", dayIndex: 2, periodIndex: 1, length: 1 },
      { assignmentId: "a2", dayIndex: 3, periodIndex: 1, length: 1 },
    ];
    expect(validateTimetableLessons(SEED_PERIODS, assignments, lessons)
      .errors.some((e) => e.includes("class collision"))).toBe(true);
  });

  test("TEACHER collision across different assignments is a hard error", () => {
    const lessons: LessonSpec[] = [
      { assignmentId: "a1", dayIndex: 0, periodIndex: 1, length: 1, teacherId: "t1" },
      { assignmentId: "a2", dayIndex: 0, periodIndex: 1, length: 1, teacherId: "t1" },
      { assignmentId: "a1", dayIndex: 1, periodIndex: 1, length: 1, teacherId: "t1" },
      { assignmentId: "a1", dayIndex: 2, periodIndex: 1, length: 1, teacherId: "t1" },
      { assignmentId: "a1", dayIndex: 3, periodIndex: 1, length: 1, teacherId: "t1" },
      { assignmentId: "a2", dayIndex: 1, periodIndex: 1, length: 1, teacherId: "t1" },
      { assignmentId: "a2", dayIndex: 2, periodIndex: 1, length: 1, teacherId: "t1" },
    ];
    const res = validateTimetableLessons(SEED_PERIODS, assignments, lessons);
    expect(res.errors.some((e) => e.includes("teacher collision"))).toBe(true);
  });

  test("lesson referencing an unknown assignment is a hard error", () => {
    const res = validateTimetableLessons(SEED_PERIODS, assignments, [
      { assignmentId: "ghost", dayIndex: 0, periodIndex: 1, length: 1 },
    ]);
    expect(res.errors.some((e) => e.includes("unknown assignment"))).toBe(true);
  });
});

describe("rule 7: partial regeneration & locked lessons (C4)", () => {
  const before: LessonSpec[] = [
    { assignmentId: "a1", dayIndex: 0, periodIndex: 1, length: 2, isLocked: true },
    { assignmentId: "a1", dayIndex: 1, periodIndex: 1, length: 1 },
    { assignmentId: "a1", dayIndex: 2, periodIndex: 6, length: 1 },
  ];

  test("regenerable scope excludes locked lessons", () => {
    const scope = selectRegenerableLessons(before);
    expect(scope).toHaveLength(2);
    expect(scope.every((l) => !l.isLocked)).toBe(true);
  });

  test("locked lessons must survive regeneration VERBATIM", () => {
    expect(lockInvariants(before, before)).toEqual([]);
    expect(lockInvariants(before, [
      ...before,
    ])).toEqual([]);
    // locked lesson moved to another day → violation
    expect(lockInvariants(before, [
      { assignmentId: "a1", dayIndex: 4, periodIndex: 1, length: 2, isLocked: true },
      before[1], before[2],
    ])).toHaveLength(1);
    // locked lesson dropped entirely → violation
    expect(lockInvariants(before, [before[1], before[2]])).toHaveLength(1);
  });
});
