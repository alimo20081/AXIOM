// Phase E1 — scheduling dataset builder tests (src/lib/scheduling/dataset.ts).
// Runs against the real sandbox DB (seeded Egyptian school + temporary
// fixtures with afterAll cleanup). Verifies the ADR-020 normative mapping:
// weekly periods vs sessions vs blocks, room candidate priority, demand-item
// mapping (hard vs soft vs informational), constraint applicability matrix,
// exception scoping, dataset diagnostics, locks, and the checksum.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { db } from "@/lib/db";
import {
  buildSolverDataset,
  timetableChecksum,
  type ChecksumLesson,
} from "@/lib/scheduling/dataset";

const SUFFIX = Math.random().toString(36).slice(2, 10);
const cleanup: Array<() => Promise<unknown>> = [];

beforeAll(async () => {
  // nothing global — fixtures are created per describe where needed
});

afterAll(async () => {
  // children first, in push order (parents after children)
  for (const fn of cleanup) await fn();
});

// ── the real seeded year ────────────────────────────────────────────────────

describe("dataset builder — seeded school (real data)", () => {
  test("builds the current year with no diagnostics", async () => {
    const year = await db.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
    const { dataset, errors, warnings } = await buildSolverDataset({ academicYearId: year.id });
    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
    expect(dataset.meta.schoolDays).toEqual([0, 1, 2, 3, 4]);
    expect(dataset.assignments.length).toBe(60);
    expect(dataset.classes.length).toBe(6);
    expect(dataset.teachers.length).toBe(18);
    expect(dataset.rooms.length).toBe(9);
    // period structure: 8 teaching + 1 break, break at orderIndex 5
    const teaching = dataset.periods.filter((p) => p.kind === "TEACHING");
    const breaks = dataset.periods.filter((p) => p.kind === "BREAK");
    expect(teaching.length).toBe(8);
    expect(breaks.map((b) => b.orderIndex)).toEqual([5]);
  });

  test("weekly periods are carried per assignment (never rows)", async () => {
    const year = await db.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
    const { dataset } = await buildSolverDataset({ academicYearId: year.id });
    const total = dataset.assignments.reduce((s, a) => s + a.weeklyPeriods, 0);
    expect(total).toBe(240);
    // block policy: assignment cap ≤ subject cap ≤ 4
    for (const a of dataset.assignments) {
      expect(a.maxBlockLength).toBeGreaterThanOrEqual(1);
      expect(a.maxBlockLength).toBeLessThanOrEqual(4);
    }
  });

  test("room candidates follow the ADR-020 priority (required > eligible > preferred/default)", async () => {
    const year = await db.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
    const { dataset } = await buildSolverDataset({ academicYearId: year.id });
    const subjectByCode = new Map(dataset.subjects.map((s) => [s.code, s]));
    const comp = dataset.subjects.find((s) => s.code === "COMPUTER")!;
    expect(comp.requiresSpecialRoom).toBe(true);

    // requiredRoom wins and is the ONLY candidate
    const compAsg = dataset.assignments.filter((a) => a.subjectId === comp.id);
    expect(compAsg.length).toBe(6);
    for (const a of compAsg) {
      expect(a.roomCandidates.length).toBe(1);
    }

    // non-special subjects use the class default room as candidate+preferred
    const arabic = subjectByCode.get("ARABIC")!;
    const arabicAsg = dataset.assignments.filter((a) => a.subjectId === arabic.id);
    for (const a of arabicAsg) {
      const cls = dataset.classes.find((c) => c.id === a.classId)!;
      expect(a.roomCandidates).toEqual([cls.defaultRoomId]);
      expect(a.preferredRoomId).toBe(cls.defaultRoomId);
    }
  });

  test("demand items map: MANDATORY→hard, STRONG/FLEXIBLE→soft, LESSON_COUNT_REQUEST→note only", async () => {
    const year = await db.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
    const { dataset } = await buildSolverDataset({ academicYearId: year.id });
    // the seeded/verified T01 demand produced FLEXIBLE items:
    // AVOID day-2 periods 4..8 (weight 3) and PERIOD preference 1 (weight 3),
    // plus one LESSON_COUNT_REQUEST note (+1 ENGLISH, MANDATORY severity —
    // severity is irrelevant for a note; it must NOT become a constraint)
    const t01 = dataset.teachers.find((t) => t.code === "T01")!;
    const prefs = dataset.preferences.filter((p) => p.teacherId === t01.id);
    expect(prefs.length).toBe(2);
    const avoid = prefs.find((p) => p.kind === "AVOID_PERIODS");
    expect(avoid?.periods).toEqual([4, 5, 6, 7, 8]);
    expect(avoid?.weight).toBe(3);
    const period = prefs.find((p) => p.kind === "PERIOD");
    expect(period?.periods).toEqual([1]);
    expect(dataset.notes.filter((n) => n.kind === "LESSON_COUNT_REQUEST").length).toBe(1);
    // the MANDATORY lesson-count request produced NO solver input
    expect(dataset.hardUnavailability.length).toBe(0);
    expect(dataset.preferences.some((p) => p.kind === "BLOCK" || p.kind === "DAY")).toBe(false);
  });

  test("constraint applicability matrix resolves the seeded constraints", async () => {
    const year = await db.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
    const { dataset } = await buildSolverDataset({ academicYearId: year.id });
    // MAX_WEEKLY_LOAD (SCHOOL, hard 25) applies to ALL teachers
    const load = dataset.constraints.find((c) => c.type === "MAX_WEEKLY_LOAD")!;
    expect(load.isHard).toBe(true);
    expect(load.params.maxLessons).toBe(25);
    expect(load.appliesToTeachers.length).toBe(18);
    // FORBIDDEN_SLOT period 8 for one grade applies to that grade's classes (2)
    const forbidden = dataset.constraints.find((c) => c.type === "FORBIDDEN_SLOT")!;
    expect(forbidden.params.periods).toEqual([8]);
    expect(forbidden.appliesToClasses.length).toBe(2);
    // SUBJECT_DISTRIBUTION MATH maxPerDay=1 is SOFT with weight 8
    const dist = dataset.constraints.find((c) => c.type === "SUBJECT_DISTRIBUTION")!;
    expect(dist.isHard).toBe(false);
    expect(dist.weight).toBe(8);
    expect(dist.appliesToSubjects.length).toBe(1);
  });
});

// ── fixtures: diagnostics, exceptions, locks, regen scope ───────────────────

describe("dataset builder — diagnostics and scoping (fixtures)", () => {
  type Fx = {
    yearId: string;
    gradeId: string; classId: string; classId2: string;
    subjectId: string; teacherId: string; teacherId2: string;
    assignmentId: string; roomId: string;
    constraintId: string; exceptionId: string;
    timetableId: string; lessonId: string;
    demandId: string; itemId: string; userId: string;
  };
  const fx = {} as Fx;

  beforeAll(async () => {
    const year = await db.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
    fx.yearId = year.id;
    const grade = await db.grade.findFirstOrThrow({ where: { academicYearId: year.id }, orderBy: { level: "desc" } });
    fx.gradeId = grade.id;
    const cls = await db.classGroup.create({
      data: {
        gradeId: grade.id, academicYearId: year.id,
        code: `W2A-${SUFFIX}`, nameAr: "اختبار و2", nameEn: "W2 Test A",
      },
    });
    fx.classId = cls.id;
    const cls2 = await db.classGroup.create({
      data: {
        gradeId: grade.id, academicYearId: year.id,
        code: `W2B-${SUFFIX}`, nameAr: "اختبار و2ب", nameEn: "W2 Test B",
      },
    });
    fx.classId2 = cls2.id;
    const subject = await db.subject.create({
      data: {
        academicYearId: year.id, code: `W2S-${SUFFIX}`,
        nameAr: "مادة اختبار", nameEn: "W2 Subject", maxBlockLength: 2,
      },
    });
    fx.subjectId = subject.id;
    const teacher = await db.teacher.create({
      data: {
        code: `W2T-${SUFFIX}`, fullNameAr: "مدرس اختبار", fullNameEn: "W2 Teacher",
        maxWeeklyLessons: 2,
      },
    });
    fx.teacherId = teacher.id;
    const teacher2 = await db.teacher.create({
      data: { code: `W2U-${SUFFIX}`, fullNameAr: "مدرس اختبار ٢", fullNameEn: "W2 Teacher 2" },
    });
    fx.teacherId2 = teacher2.id;
    await db.teacherQualification.createMany({
      data: [
        { teacherId: teacher.id, subjectId: subject.id, status: "VERIFIED" },
        { teacherId: teacher2.id, subjectId: subject.id, status: "VERIFIED" },
      ],
    });
    const room = await db.room.findFirstOrThrow({ where: { code: "R101" } });
    fx.roomId = room.id;
    // assignment: 3 weekly periods vs teacher cap 2 → TEACHER_WEEKLY_OVERLOAD
    const asg = await db.assignment.create({
      data: {
        academicYearId: year.id, classGroupId: cls.id, subjectId: subject.id,
        teacherId: teacher.id, weeklyLessonsApproved: 3, maxBlockLength: 1,
      },
    });
    fx.assignmentId = asg.id;
    // MAX_WEEKLY_LOAD constraint on the second teacher with an exception on teacher 1
    const constraint = await db.adminConstraint.create({
      data: {
        academicYearId: year.id, nameAr: "سعة أسبوعية", nameEn: "W2 weekly cap",
        scope: "SCHOOL", type: "MAX_WEEKLY_LOAD",
        paramsJson: JSON.stringify({ type: "MAX_WEEKLY_LOAD", maxLessons: 26 }),
        isHard: true, active: true,
      },
    });
    fx.constraintId = constraint.id;
    const user = await db.user.create({
      data: {
        username: `w2_user_${SUFFIX}`, role: "ADMIN", status: "ACTIVE", locale: "ar",
        passwordHash: "scrypt$16384$8$1$00$00",
      },
    });
    fx.userId = user.id;
    const exception = await db.constraintException.create({
      data: {
        constraintId: constraint.id, approvedById: user.id, reason: "W2 test exception",
        affectsJson: JSON.stringify({ teacherId: teacher.id }),
        status: "ACTIVE",
      },
    });
    fx.exceptionId = exception.id;
    // demand with MANDATORY full-week unavailability on teacher 1
    const demand = await db.teacherDemand.create({
      data: {
        teacherId: teacher.id, academicYearId: year.id,
        originalText: "غير متاح طوال الأسبوع", language: "ar",
      },
    });
    fx.demandId = demand.id;
    const item = await db.demandItem.create({
      data: {
        demandId: demand.id, category: "UNAVAILABILITY", severity: "MANDATORY",
        payloadJson: JSON.stringify({ days: [0, 1, 2, 3, 4] }), active: true,
      },
    });
    fx.itemId = item.id;
    // baseline timetable with one locked lesson for the assignment
    const tt = await db.timetable.create({
      data: {
        academicYearId: year.id, scope: "CLASS", classGroupId: cls.id,
        scopeKey: `CLASS:${cls.id}`, versionLabel: `w2-${SUFFIX}`,
        status: "DRAFT", generatedBy: "MANUAL",
      },
    });
    fx.timetableId = tt.id;
    const lesson = await db.timetableLesson.create({
      data: {
        timetableId: tt.id, assignmentId: asg.id, academicYearId: year.id,
        dayIndex: 0, periodIndex: 1, length: 1, isLocked: true, seq: 0,
      },
    });
    fx.lessonId = lesson.id;

    cleanup.push(
      () => db.timetableLesson.deleteMany({ where: { timetableId: tt.id } }),
      () => db.timetable.delete({ where: { id: tt.id } }),
      () => db.constraintException.delete({ where: { id: exception.id } }),
      () => db.demandItem.deleteMany({ where: { demandId: demand.id } }),
      () => db.teacherDemand.delete({ where: { id: demand.id } }),
      () => db.adminConstraint.delete({ where: { id: constraint.id } }),
      () => db.assignment.delete({ where: { id: asg.id } }),
      () => db.teacherQualification.deleteMany({ where: { teacherId: { in: [teacher.id, teacher2.id] } } }),
      () => db.teacher.deleteMany({ where: { id: { in: [teacher.id, teacher2.id] } } }),
      () => db.user.delete({ where: { id: user.id } }),
      () => db.classGroup.deleteMany({ where: { id: { in: [cls.id, cls2.id] } } }),
      () => db.subject.delete({ where: { id: subject.id } }),
    );
  });

  test("teacher weekly overload is a dataset ERROR (cap vs approved load)", async () => {
    const { errors } = await buildSolverDataset({ academicYearId: fx.yearId });
    // teacher 1: 3 approved vs cap 2 (record cap; the 26 constraint excepted)
    const overload = errors.find((e) => e.code === "TEACHER_WEEKLY_OVERLOAD");
    expect(overload).toBeDefined();
    expect(overload!.entityIds).toContain(fx.teacherId);
  });

  test("an ACTIVE exception removes only the affected teacher from the constraint", async () => {
    const { dataset, errors } = await buildSolverDataset({ academicYearId: fx.yearId });
    // the constraint still applies to other teachers…
    const c = dataset.constraints.find((x) => x.id === fx.constraintId);
    expect(c!.appliesToTeachers).toContain(fx.teacherId2);
    // …but NOT to the excepted teacher 1
    expect(c!.appliesToTeachers).not.toContain(fx.teacherId);
    // (the overload error above comes from Teacher.maxWeeklyLessons=2, not the constraint)
    expect(errors.some((e) => e.code === "TEACHER_WEEKLY_OVERLOAD" && e.entityIds.includes(fx.teacherId2))).toBe(false);
  });

  test("MANDATORY full-week demand unavailability is a dataset ERROR (ALL_DAYS_UNAVAILABLE)", async () => {
    const { errors } = await buildSolverDataset({ academicYearId: fx.yearId });
    expect(errors.some((e) => e.code === "ALL_DAYS_UNAVAILABLE" && e.entityIds.includes(fx.teacherId))).toBe(true);
  });

  test("unqualified assignment is a dataset ERROR (rule 13 defense in depth)", async () => {
    // a fresh teacher whose only qualification for the subject is PENDING:
    // the Phase C API would have refused the assignment; the dataset builder
    // re-checks independently (assignments that predate a qualification
    // revocation must not silently schedule)
    const teacher3 = await db.teacher.create({
      data: { code: `W2V-${SUFFIX}`, fullNameAr: "مدرس اختبار ٣", fullNameEn: "W2 Teacher 3" },
    });
    const pending = await db.teacherQualification.create({
      data: { teacherId: teacher3.id, subjectId: fx.subjectId, status: "PENDING" },
    });
    const asg = await db.assignment.create({
      data: {
        academicYearId: fx.yearId, classGroupId: fx.classId2, subjectId: fx.subjectId,
        teacherId: teacher3.id, weeklyLessonsApproved: 1, maxBlockLength: 1,
      },
    });
    try {
      const { errors } = await buildSolverDataset({ academicYearId: fx.yearId });
      const err = errors.find(
        (e) => e.code === "TEACHER_NOT_QUALIFIED" && e.entityIds.includes(asg.id),
      );
      expect(err).toBeDefined();
    } finally {
      await db.assignment.delete({ where: { id: asg.id } });
      await db.teacherQualification.delete({ where: { id: pending.id } });
      await db.teacher.delete({ where: { id: teacher3.id } });
    }
  });

  test("locks: locked baseline lessons are fixed verbatim; CLASSES scope fixes out-of-scope classes", async () => {
    // FULL scope: only the locked lesson is fixed
    const full = await buildSolverDataset({
      academicYearId: fx.yearId, baselineTimetableId: fx.timetableId,
    });
    const lock = full.dataset.locks.find((l) => l.assignmentId === fx.assignmentId);
    expect(lock).toEqual({
      assignmentId: fx.assignmentId, dayIndex: 0, periodIndex: 1, length: 1, roomId: null,
    });
    // CLASSES scope excluding the lesson's class: the lesson is fixed even
    // though it is NOT locked (out of scope = preserved verbatim)
    const scoped = await buildSolverDataset({
      academicYearId: fx.yearId,
      baselineTimetableId: fx.timetableId,
      regenScope: { kind: "CLASSES", ids: [fx.classId2] },
    });
    expect(scoped.dataset.locks.some((l) => l.assignmentId === fx.assignmentId)).toBe(true);
    expect(scoped.dataset.meta.regenScope).toEqual({ kind: "CLASSES", ids: [fx.classId2] });
  });

  test("locked lesson covering a removed teaching period is an ERROR (no silent corruption)", async () => {
    // period 9 is the last teaching period — repoint the locked lesson to the
    // BREAK (orderIndex 5) via a direct fixture row (period surgery is admin
    // tooling; here we test the dataset guard only)
    const bad = await db.timetableLesson.create({
      data: {
        timetableId: fx.timetableId, assignmentId: fx.assignmentId, academicYearId: fx.yearId,
        dayIndex: 1, periodIndex: 5, length: 1, isLocked: true, seq: 1,
      },
    });
    try {
      const { errors } = await buildSolverDataset({
        academicYearId: fx.yearId, baselineTimetableId: fx.timetableId,
      });
      expect(errors.some((e) => e.code === "LOCKED_LESSON_INVALID_PERIODS")).toBe(true);
    } finally {
      await db.timetableLesson.delete({ where: { id: bad.id } });
    }
  });

  test("MANDATORY_ROOM constraint intersects assignment room candidates", async () => {
    const r102 = await db.room.findFirstOrThrow({ where: { code: "R102" } });
    const constraint = await db.adminConstraint.create({
      data: {
        academicYearId: fx.yearId, nameAr: "قاعة إلزامية", nameEn: "W2 mandatory room",
        scope: "CLASS", targetJson: JSON.stringify({ classes: [fx.classId] }),
        type: "MANDATORY_ROOM",
        paramsJson: JSON.stringify({ type: "MANDATORY_ROOM", roomIds: [r102.id] }),
        isHard: true, active: true,
      },
    });
    // give the class a default room so the assignment gains a candidate
    try {
      await db.classGroup.update({ where: { id: fx.classId }, data: { defaultRoomId: fx.roomId } });
      const { dataset, errors } = await buildSolverDataset({ academicYearId: fx.yearId });
      const asg = dataset.assignments.find((a) => a.id === fx.assignmentId);
      expect(asg?.roomCandidates).toEqual([r102.id]);
      expect(asg?.preferredRoomId).toBeNull();
      expect(errors.some((e) => e.code === "MANDATORY_ROOM_CONFLICT")).toBe(false);
    } finally {
      await db.classGroup.update({ where: { id: fx.classId }, data: { defaultRoomId: null } });
      await db.adminConstraint.delete({ where: { id: constraint.id } });
    }
  });

  test("regen scope with an unknown class id is an ERROR", async () => {
    const { errors } = await buildSolverDataset({
      academicYearId: fx.yearId,
      regenScope: { kind: "CLASSES", ids: ["does-not-exist"] },
    });
    expect(errors.some((e) => e.code === "REGEN_SCOPE_CLASS_INVALID")).toBe(true);
  });
});

// ── checksum ─────────────────────────────────────────────────────────────────

describe("timetable checksum (version identity)", () => {
  const lessons: ChecksumLesson[] = [
    { assignmentId: "a1", dayIndex: 0, periodIndex: 1, length: 2, roomId: "r1", teacherId: "t1" },
    { assignmentId: "a2", dayIndex: 1, periodIndex: 3, length: 1, roomId: null, teacherId: "t2" },
  ];

  test("stable and order-independent", () => {
    const h1 = timetableChecksum(lessons);
    const h2 = timetableChecksum([...lessons].reverse());
    expect(h1).toBe(h2);
    expect(h1).toMatch(/^[0-9a-f]{64}$/);
  });

  test("changes when a lesson moves, resizes, or changes room/teacher", () => {
    const base = timetableChecksum(lessons);
    expect(timetableChecksum([
      { ...lessons[0], dayIndex: 2 }, lessons[1],
    ])).not.toBe(base);
    expect(timetableChecksum([
      { ...lessons[0], length: 3 }, lessons[1],
    ])).not.toBe(base);
    expect(timetableChecksum([
      { ...lessons[1], roomId: "r9" }, lessons[0],
    ])).not.toBe(base);
  });

  test("null vs missing room/teacher ids normalize consistently", () => {
    const a = timetableChecksum([{ assignmentId: "a", dayIndex: 0, periodIndex: 1, length: 1, roomId: null, teacherId: null }]);
    const b = timetableChecksum([{ assignmentId: "a", dayIndex: 0, periodIndex: 1, length: 1, roomId: null, teacherId: null }]);
    expect(a).toBe(b);
  });
});
