// Wave 2 independent-audit regression tests (27 Nov 2026).
//
// Every test reproduces a defect confirmed by the audit and verifies the
// fix. Defect identifiers (D13..D28) reference docs/WAVE2_AUDIT_CHECKLIST.md.
//
// Covers: dataset-builder exception/room/JSON/params/integrity/capacity/
// baseline fixes (D13-D19), publishing determinism + idempotency +
// concurrency (D25-D26), editor optimistic-concurrency race (D28), the
// solver-client URL normalization (D21) against a REAL FastAPI service, and
// the CLI validate error shape (D24).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { SESSION_COOKIE, createSession, revokeSession } from "@/lib/auth/session";
import { buildSolverDataset } from "@/lib/scheduling/dataset";
import { effectivePublishedLessons } from "@/lib/scheduling/publishing";
import { solveTimetable, solveTransportValidate } from "@/lib/scheduling/solver-client";
import * as solverRunsRoute from "@/app/api/solver/runs/route";
import * as lessonsRoute from "@/app/api/timetables/[id]/lessons/route";
import * as previewRoute from "@/app/api/timetables/[id]/preview/route";
import * as validateRoute from "@/app/api/timetables/[id]/validate/route";
import * as publishRoute from "@/app/api/timetables/[id]/publish/route";
import * as restoreRoute from "@/app/api/timetables/[id]/restore/route";
import * as yearDetailRoute from "@/app/api/academic-years/[id]/route";

const BASE = "http://localhost:3000";
const SUFFIX = Math.random().toString(36).slice(2, 10);
const ROOT = import.meta.dir + "/../..";

function apiReq(
  path: string,
  method: string,
  opts: { token?: string; body?: unknown; query?: string } = {},
): NextRequest {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  if (opts.token) headers["cookie"] = `${SESSION_COOKIE}=${opts.token}`;
  return new NextRequest(`${BASE}${path}${opts.query ?? ""}`, {
    method,
    headers,
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  }) as NextRequest;
}

const fx = {
  adminId: "", adminToken: "",
  yearId: "", ttIds: [] as string[], runIds: [] as string[],
  originalTeacherAvailability: null as string | null,
  originalTeacherMaxWeekly: null as number | null,
  originalWeekdays: null as string | null,
  createdPeriodId: null as string | null,
  createdUserIds: [] as string[],
};

beforeAll(async () => {
  const year = await db.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
  fx.yearId = year.id;
  const admin = await db.user.create({
    data: {
      username: `w2a_admin_${SUFFIX}`, role: "ADMIN", status: "ACTIVE", locale: "ar",
      passwordHash: "scrypt$16384$8$1$00$00",
    },
  });
  fx.adminId = admin.id;
  fx.createdUserIds.push(admin.id);
  fx.adminToken = await createSession(admin.id, "127.0.0.1", "test");
}, 60_000);

afterAll(async () => {
  if (fx.adminToken) await revokeSession(fx.adminToken);
  // restore mutated shared rows
  if (fx.originalTeacherAvailability !== null || fx.originalTeacherMaxWeekly !== null) {
    const t = await db.teacher.findFirstOrThrow({ where: { code: "T02" } });
    await db.teacher.update({
      where: { id: t.id },
      data: {
        availabilityJson: fx.originalTeacherAvailability,
        maxWeeklyLessons: fx.originalTeacherMaxWeekly,
      },
    });
  }
  if (fx.originalWeekdays !== null) {
    const school = await db.school.findFirstOrThrow();
    await db.school.update({ where: { id: school.id }, data: { weekdaysJson: fx.originalWeekdays } });
  }
  if (fx.createdPeriodId) {
    await db.period.deleteMany({ where: { id: fx.createdPeriodId } });
  }
  // clean timetables + runs created by this suite (children first)
  await db.timetable.updateMany({
    where: { parentTimetableId: { in: fx.ttIds } },
    data: { parentTimetableId: null },
  });
  for (const id of fx.ttIds) {
    await db.timetableLesson.deleteMany({ where: { timetableId: id } });
    await db.solverRun.updateMany({ where: { timetableId: id }, data: { timetableId: null } });
    await db.timetable.deleteMany({ where: { id } });
  }
  await db.solverRun.deleteMany({ where: { requestedById: fx.adminId } });
  await db.auditLog.deleteMany({
    where: { actorUserId: fx.adminId, action: { in: ["solver.run", "timetable.publish", "timetable.validate", "timetable.lessons.save", "timetable.restore"] } },
  });
  await db.session.deleteMany({ where: { userId: { in: fx.createdUserIds } } });
  await db.user.deleteMany({ where: { id: { in: fx.createdUserIds } } });
}, 120_000);

// ── D13: grade-targeted exceptions exempt the classes of that grade ────────

describe("audit D13 — grade-level exceptions", () => {
  test("an exception targeting a GRADE exempts its classes from a GRADE-scoped constraint", async () => {
    const year = await db.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
    const grade = await db.grade.findFirstOrThrow({ where: { academicYearId: year.id } });
    const gradeClasses = await db.classGroup.findMany({
      where: { academicYearId: year.id, gradeId: grade.id },
    });
    expect(gradeClasses.length).toBeGreaterThanOrEqual(1);
    const constraint = await db.adminConstraint.create({
      data: {
        academicYearId: year.id, nameAr: `اختبار صف ${SUFFIX}`, nameEn: `audit grade ${SUFFIX}`,
        type: "MAX_DAILY_LESSONS", scope: "GRADE", isHard: true,
        targetJson: JSON.stringify({ grades: [grade.id] }),
        paramsJson: JSON.stringify({ maxLessons: 6 }),
        active: true,
      },
    });
    // exception targeting the whole GRADE
    const exception = await db.constraintException.create({
      data: {
        constraintId: constraint.id, approvedById: fx.adminId, status: "ACTIVE",
        reason: `audit ${SUFFIX}`,
        affectsJson: JSON.stringify({ gradeId: grade.id }),
      },
    });
    try {
      const { dataset, errors } = await buildSolverDataset({ academicYearId: year.id });
      expect(errors.filter((e) => e.code === "TEACHER_CAPACITY_INSUFFICIENT").length).toBe(0);
      const c = dataset.constraints.find((x) => x.id === constraint.id);
      expect(c).toBeDefined();
      // with the grade exemption, NO class of the grade remains applied
      for (const cls of gradeClasses) {
        expect(c!.appliesToClasses).not.toContain(cls.id);
      }
    } finally {
      await db.constraintException.delete({ where: { id: exception.id } });
      await db.adminConstraint.delete({ where: { id: constraint.id } });
    }
  });
});

// ── D14: hard MANDATORY_ROOM covers assignments with no room policy ───────

describe("audit D14 — MANDATORY_ROOM on roomless assignments", () => {
  test("a hard MANDATORY_ROOM switches an in-scope NONE-mode assignment to REQUIRED", async () => {
    const year = await db.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
    const grade = await db.grade.findFirstOrThrow({ where: { academicYearId: year.id } });
    // a class with NO default room; a plain subject; a fresh teacher + qualification
    const user = await db.user.create({
      data: {
        username: `w2a_t_${SUFFIX}`, role: "TEACHER", status: "ACTIVE", locale: "ar",
        passwordHash: "scrypt$16384$8$1$00$00",
      },
    });
    fx.createdUserIds.push(user.id);
    const teacher = await db.teacher.create({
      data: {
        code: `T9${SUFFIX.slice(0, 3)}`, fullNameAr: "مدقق", fullNameEn: "Auditor",
        status: "ACTIVE", userId: user.id, maxWeeklyLessons: null, maxConsecutivePeriods: null,
      },
    });
    const room = await db.room.findFirstOrThrow({ where: { isActive: true } });
    const cls = await db.classGroup.create({
      data: {
        academicYearId: year.id, gradeId: grade.id, code: `AUD${SUFFIX.slice(0, 4)}`,
        nameAr: "تدقيق", nameEn: "Audit", capacity: 20, defaultRoomId: null,
      },
    });
    const subject = await db.subject.create({
      data: {
        academicYearId: year.id, code: `AUD${SUFFIX.slice(0, 4)}`, nameAr: "تدقيق", nameEn: "Audit",
        maxBlockLength: 1, requiresSpecialRoom: false,
      },
    });
    await db.teacherQualification.create({
      data: { teacherId: teacher.id, subjectId: subject.id, status: "VERIFIED" },
    });
    const asg = await db.assignment.create({
      data: {
        academicYearId: year.id, classGroupId: cls.id, subjectId: subject.id, teacherId: teacher.id,
        weeklyLessonsApproved: 1, maxBlockLength: 1, status: "ACTIVE",
        requiredRoomId: null, preferredRoomId: null,
      },
    });
    const constraint = await db.adminConstraint.create({
      data: {
        academicYearId: year.id, nameAr: `قاعة إلزامية ${SUFFIX}`, nameEn: `audit room ${SUFFIX}`,
        type: "MANDATORY_ROOM", scope: "CLASS", isHard: true,
        targetJson: JSON.stringify({ classes: [cls.id] }),
        paramsJson: JSON.stringify({ roomIds: [room.id] }),
        active: true,
      },
    });
    try {
      const { dataset, errors } = await buildSolverDataset({ academicYearId: year.id });
      expect(errors.filter((e) => e.code.startsWith("MANDATORY_ROOM")).length).toBe(0);
      const a = dataset.assignments.find((x) => x.id === asg.id)!;
      // the previously-silently-skipped NONE-mode assignment is now REQUIRED
      expect(a.roomMode).toBe("REQUIRED");
      expect(a.roomCandidates).toEqual([room.id]);
    } finally {
      await db.adminConstraint.delete({ where: { id: constraint.id } });
      await db.assignment.delete({ where: { id: asg.id } });
      await db.teacherQualification.deleteMany({ where: { teacherId: teacher.id } });
      await db.subject.delete({ where: { id: subject.id } });
      await db.classGroup.delete({ where: { id: cls.id } });
      await db.teacher.delete({ where: { id: teacher.id } });
    }
  });
});

// ── D15/D16/D17/D18: malformed JSON, params, structure, capacity ───────────

describe("audit D15-D18 — stored configuration integrity", () => {
  test("D15: malformed teacher availabilityJson is a dataset ERROR (never silent)", async () => {
    const t = await db.teacher.findFirstOrThrow({ where: { code: "T02" } });
    fx.originalTeacherAvailability = t.availabilityJson;
    fx.originalTeacherMaxWeekly = t.maxWeeklyLessons;
    await db.teacher.update({
      where: { id: t.id },
      data: { availabilityJson: "{invalid json" },
    });
    try {
      const { errors } = await buildSolverDataset({ academicYearId: fx.yearId });
      const malformed = errors.find((e) => e.code === "AVAILABILITY_JSON_MALFORMED");
      expect(malformed).toBeDefined();
    } finally {
      await db.teacher.update({
        where: { id: t.id },
        data: { availabilityJson: fx.originalTeacherAvailability, maxWeeklyLessons: fx.originalTeacherMaxWeekly },
      });
      fx.originalTeacherAvailability = null;
      fx.originalTeacherMaxWeekly = null;
    }
  });

  test("D15: malformed constraint target/params JSON are dataset ERRORS", async () => {
    const constraint = await db.adminConstraint.create({
      data: {
        academicYearId: fx.yearId, nameAr: `تالف ${SUFFIX}`, nameEn: `broken ${SUFFIX}`,
        type: "MAX_DAILY_LESSONS", scope: "CLASS", isHard: true,
        targetJson: "{broken", paramsJson: "{also-broken",
        active: true,
      },
    });
    try {
      const { errors } = await buildSolverDataset({ academicYearId: fx.yearId });
      expect(errors.some((e) => e.code === "TARGET_JSON_MALFORMED")).toBe(true);
      expect(errors.some((e) => e.code === "CONSTRAINT_PARAMS_JSON_MALFORMED")).toBe(true);
    } finally {
      await db.adminConstraint.delete({ where: { id: constraint.id } });
    }
  });

  test("D16: invalid constraint parameters are dataset ERRORS (never silently dropped)", async () => {
    const bad1 = await db.adminConstraint.create({
      data: {
        academicYearId: fx.yearId, nameAr: `بارام ${SUFFIX}-1`, nameEn: `params ${SUFFIX}-1`,
        type: "MAX_WEEKLY_LOAD", scope: "TEACHER", isHard: true,
        targetJson: JSON.stringify({ teachers: [] }),
        paramsJson: JSON.stringify({ maxLessons: "thirty" }),
        active: true,
      },
    });
    const bad2 = await db.adminConstraint.create({
      data: {
        academicYearId: fx.yearId, nameAr: `بارام ${SUFFIX}-2`, nameEn: `params ${SUFFIX}-2`,
        type: "MAX_CONSECUTIVE_PERIODS", scope: "TEACHER", isHard: true,
        targetJson: JSON.stringify({ teachers: [] }),
        paramsJson: JSON.stringify({}),
        active: true,
      },
    });
    try {
      const { errors } = await buildSolverDataset({ academicYearId: fx.yearId });
      const invalid = errors.filter((e) => e.code === "CONSTRAINT_PARAM_INVALID");
      expect(invalid.length).toBeGreaterThanOrEqual(2);
      expect(invalid.some((e) => e.entityIds.includes(bad1.id))).toBe(true);
      expect(invalid.some((e) => e.entityIds.includes(bad2.id))).toBe(true);
    } finally {
      await db.adminConstraint.deleteMany({ where: { id: { in: [bad1.id, bad2.id] } } });
    }
  });

  test("D17: bad school weekdays are dataset ERRORS (duplicate orderIndex is DB-blocked)", async () => {
    // NOTE: duplicate period orderIndex cannot be created through the
    // database — the (academicYearId, orderIndex) UNIQUE constraint blocks
    // it. The dataset-level PERIOD_ORDER_INDEX_DUPLICATE check is second-line
    // defense (exercised at the Python-contract level in
    // solver/tests/test_audit.py); here we verify the weekdays integrity,
    // which has no DB constraint.
    const school = await db.school.findFirstOrThrow();
    fx.originalWeekdays = school.weekdaysJson;
    await db.school.update({
      where: { id: school.id },
      data: { weekdaysJson: JSON.stringify([0, 0, 1, 2, 3, 9]) },
    });
    try {
      const { errors } = await buildSolverDataset({ academicYearId: fx.yearId });
      expect(errors.some((e) => e.code === "WEEKDAYS_DUPLICATE")).toBe(true);
      expect(errors.some((e) => e.code === "WEEKDAYS_OUT_OF_RANGE")).toBe(true);
    } finally {
      await db.school.update({
        where: { id: school.id },
        data: { weekdaysJson: fx.originalWeekdays },
      });
      fx.originalWeekdays = null;
    }
  });

  test("D18: teacher capacity below approved load is a dataset ERROR", async () => {
    // T01 carries a real approved load; block four of five school days
    const t = await db.teacher.findFirstOrThrow({ where: { code: "T01" } });
    fx.originalTeacherAvailability = t.availabilityJson;
    fx.originalTeacherMaxWeekly = t.maxWeeklyLessons;
    const load = await db.assignment.findMany({
      where: { academicYearId: fx.yearId, status: "ACTIVE", teacherId: t.id },
      select: { weeklyLessonsApproved: true },
    });
    const total = load.reduce((s, a) => s + a.weeklyLessonsApproved, 0);
    expect(total).toBeGreaterThan(8); // the scenario needs load > 8 slots
    await db.teacher.update({
      where: { id: t.id },
      data: {
        availabilityJson: JSON.stringify({ unavailableDays: [1, 2, 3, 4], unavailablePeriods: [] }),
        maxWeeklyLessons: null,
      },
    });
    try {
      const { errors } = await buildSolverDataset({ academicYearId: fx.yearId });
      const capacity = errors.find(
        (e) => e.code === "TEACHER_CAPACITY_INSUFFICIENT" && e.entityIds.includes(t.id),
      );
      expect(capacity).toBeDefined();
    } finally {
      await db.teacher.update({
        where: { id: t.id },
        data: { availabilityJson: fx.originalTeacherAvailability, maxWeeklyLessons: fx.originalTeacherMaxWeekly },
      });
      fx.originalTeacherAvailability = null;
      fx.originalTeacherMaxWeekly = null;
    }
  });
});

// ── D19: baseline lessons of dissolved assignments are never dropped ──────

describe("audit D19 — baseline lesson with dissolved assignment", () => {
  test("partial regeneration with a dissolved-assignment baseline is an ERROR", async () => {
    const year = await db.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
    const grade = await db.grade.findFirstOrThrow({ where: { academicYearId: year.id } });
    const user = await db.user.create({
      data: {
        username: `w2a_t2_${SUFFIX}`, role: "TEACHER", status: "ACTIVE", locale: "ar",
        passwordHash: "scrypt$16384$8$1$00$00",
      },
    });
    fx.createdUserIds.push(user.id);
    const teacher = await db.teacher.create({
      data: {
        code: `T8${SUFFIX.slice(0, 3)}`, fullNameAr: "أساس", fullNameEn: "Baseline",
        status: "ACTIVE", userId: user.id, maxWeeklyLessons: null, maxConsecutivePeriods: null,
      },
    });
    const cls = await db.classGroup.create({
      data: {
        academicYearId: year.id, gradeId: grade.id, code: `BAS${SUFFIX.slice(0, 4)}`,
        nameAr: "أساس", nameEn: "Baseline", capacity: 20, defaultRoomId: null,
      },
    });
    const subject = await db.subject.create({
      data: {
        academicYearId: year.id, code: `BAS${SUFFIX.slice(0, 4)}`, nameAr: "أساس", nameEn: "Baseline",
        maxBlockLength: 1, requiresSpecialRoom: false,
      },
    });
    await db.teacherQualification.create({
      data: { teacherId: teacher.id, subjectId: subject.id, status: "VERIFIED" },
    });
    const asg = await db.assignment.create({
      data: {
        academicYearId: year.id, classGroupId: cls.id, subjectId: subject.id, teacherId: teacher.id,
        weeklyLessonsApproved: 1, maxBlockLength: 1, status: "ACTIVE",
        requiredRoomId: null, preferredRoomId: null,
      },
    });
    // baseline with one out-of-scope lesson for that assignment…
    const baseline = await db.timetable.create({
      data: {
        academicYearId: year.id, scope: "SCHOOL", scopeKey: "SCHOOL",
        versionLabel: `aud-base-${SUFFIX}`, status: "DRAFT", generatedBy: "MANUAL",
      },
    });
    const otherCls = (await db.classGroup.findMany({
      where: { academicYearId: year.id, NOT: { id: cls.id } },
      take: 1,
    }))[0];
    await db.timetableLesson.create({
      data: {
        timetableId: baseline.id, assignmentId: asg.id, academicYearId: year.id,
        dayIndex: 0, periodIndex: 1, length: 1, isLocked: false, seq: 0,
      },
    });
    // …then the assignment is dissolved BEFORE the partial regen
    await db.assignment.update({ where: { id: asg.id }, data: { status: "DISSOLVED" } });
    try {
      const { errors } = await buildSolverDataset({
        academicYearId: year.id,
        regenScope: { kind: "CLASSES", ids: [otherCls.id] },
        baselineTimetableId: baseline.id,
      });
      const dropped = errors.find((e) => e.code === "BASELINE_LESSON_ASSIGNMENT_MISSING");
      expect(dropped).toBeDefined();
      expect(dropped!.entityIds).toContain(asg.id);
    } finally {
      await db.timetableLesson.deleteMany({ where: { timetableId: baseline.id } });
      await db.timetable.delete({ where: { id: baseline.id } });
      await db.assignment.delete({ where: { id: asg.id } });
      await db.teacherQualification.deleteMany({ where: { teacherId: teacher.id } });
      await db.subject.delete({ where: { id: subject.id } });
      await db.classGroup.delete({ where: { id: cls.id } });
      await db.teacher.delete({ where: { id: teacher.id } });
    }
  });
});

// ── D25/D26/D28: publishing determinism, idempotency, concurrency, races ─

describe("audit D25 — effective published state determinism", () => {
  test("identical publishedAt timestamps resolve deterministically (id tiebreak)", async () => {
    const year = await db.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
    const grade = await db.grade.findFirstOrThrow({ where: { academicYearId: year.id } });
    const cls = (await db.classGroup.findFirstOrThrow({
      where: { academicYearId: year.id, gradeId: grade.id },
    }))!;
    const asgs = await db.assignment.findMany({
      where: { academicYearId: year.id, status: "ACTIVE", classGroup: { id: cls.id } },
      take: 1,
    });
    expect(asgs.length).toBe(1);
    const stamp = new Date();
    const mk = async (versionLabel: string, dayIndex: number) => {
      const tt = await db.timetable.create({
        data: {
          academicYearId: year.id, scope: "CLASS", classGroupId: cls.id,
          scopeKey: `CLASS:${cls.id}`, versionLabel, status: "PUBLISHED",
          publishedAt: stamp, generatedBy: "MANUAL",
        },
      });
      fx.ttIds.push(tt.id);
      await db.timetableLesson.create({
        data: {
          timetableId: tt.id, assignmentId: asgs[0].id, academicYearId: year.id,
          dayIndex, periodIndex: 1, length: 1, isLocked: false, seq: 0,
        },
      });
      return tt;
    };
    const first = await mk(`aud-det-1-${SUFFIX}`, 0);
    const second = await mk(`aud-det-2-${SUFFIX}`, 3);
    const effective = await effectivePublishedLessons(db as never, year.id);
    const lessons = effective.get(cls.id)!;
    // the SAME query must always pick the same winner among identical
    // publishedAt rows: createdAt/id DESC tiebreak → run twice
    const winner = lessons[0]?.dayIndex;
    const effective2 = await effectivePublishedLessons(db as never, year.id);
    const winner2 = effective2.get(cls.id)![0]?.dayIndex;
    expect(winner).toBeDefined();
    expect(winner).toBe(winner2);
    // deterministic = the row that sorts first by (publishedAt, createdAt, id)
    // DESC — assert it is one of the two rows and stable
    expect([0, 3]).toContain(winner);
    // and specifically the tiebreak order: the greater id wins
    const expected = first.id > second.id ? 0 : 3;
    expect(winner).toBe(expected);
  });
});

describe("audit D26/D28 — publish & save concurrency (isolated year)", () => {
  let draftId = "";
  let fixtureYearId = "";
  let fixtureTeacherIds: string[] = [];
  let fixtureRoomIds: string[] = [];
  let fixtureUserIds: string[] = [];

  beforeAll(async () => {
    // isolated academic year: publishing is year-scoped, so cross-version
    // checks here never see the shared year's leftover published rows
    const school = await db.school.findFirstOrThrow();
    const year = await db.academicYear.create({
      data: {
        schoolId: school.id, name: `Audit ${SUFFIX}`,
        startDate: new Date("2026-09-01"), endDate: new Date("2027-06-30"),
        status: "ACTIVE", isCurrent: false,
      },
    });
    fixtureYearId = year.id;
    const grade = await db.grade.create({
      data: {
        academicYearId: year.id, level: 9, nameAr: "تدقيق", nameEn: "Audit",
        orderIndex: 9,
      },
    });
    // 8 teaching periods + a break (mirror the seeded structure, tiny school)
    for (let i = 1; i <= 9; i++) {
      await db.period.create({
        data: {
          academicYearId: year.id, orderIndex: i, kind: i === 5 ? "BREAK" : "TEACHING",
          nameAr: `فترة ${i}`, nameEn: `Period ${i}`,
          startTime: `${String(7 + i).padStart(2, "0")}:00`, endTime: `${String(7 + i).padStart(2, "0")}:45`,
        },
      });
    }
    const math = await db.subject.create({
      data: {
        academicYearId: year.id, code: "MATH", nameAr: "رياضيات", nameEn: "Math",
        maxBlockLength: 1, requiresSpecialRoom: false,
      },
    });
    const arabic = await db.subject.create({
      data: {
        academicYearId: year.id, code: "ARABIC", nameAr: "لغة عربية", nameEn: "Arabic",
        maxBlockLength: 1, requiresSpecialRoom: false,
      },
    });
    const classes: string[] = [];
    for (let i = 1; i <= 2; i++) {
      const cls = await db.classGroup.create({
        data: {
          academicYearId: year.id, gradeId: grade.id, code: `AUD${i}-${SUFFIX.slice(0, 4)}`,
          nameAr: `تدقيق ${i}`, nameEn: `Audit ${i}`, capacity: 20,
        },
      });
      classes.push(cls.id);
    }
    const roomIds: string[] = [];
    for (let i = 1; i <= 2; i++) {
      const room = await db.room.create({
        data: {
          schoolId: school.id, code: `AUD${i}-${SUFFIX.slice(0, 4)}`,
          nameAr: `قاعة ${i}`, nameEn: `Audit Room ${i}`, isActive: true,
        },
      });
      roomIds.push(room.id);
    }
    fixtureRoomIds = roomIds;
    const teacherIds: string[] = [];
    for (let i = 1; i <= 2; i++) {
      const user = await db.user.create({
        data: {
          username: `w2a_fxt${i}_${SUFFIX}`, role: "TEACHER", status: "ACTIVE", locale: "ar",
          passwordHash: "scrypt$16384$8$1$00$00",
        },
      });
      fixtureUserIds.push(user.id);
      const teacher = await db.teacher.create({
        data: {
          code: `TA${i}${SUFFIX.slice(0, 3)}`, fullNameAr: `معلم ${i}`, fullNameEn: `Audit Teacher ${i}`,
          status: "ACTIVE", userId: user.id, maxWeeklyLessons: null, maxConsecutivePeriods: null,
        },
      });
      teacherIds.push(teacher.id);
    }
    fixtureTeacherIds = teacherIds;
    await db.teacherQualification.create({
      data: { teacherId: teacherIds[0], subjectId: math.id, status: "VERIFIED" },
    });
    await db.teacherQualification.create({
      data: { teacherId: teacherIds[1], subjectId: arabic.id, status: "VERIFIED" },
    });
    // math (shared teacher) in both classes + arabic per class
    for (let i = 0; i < 2; i++) {
      await db.assignment.create({
        data: {
          academicYearId: year.id, classGroupId: classes[i], subjectId: math.id,
          teacherId: teacherIds[0], weeklyLessonsApproved: 5, maxBlockLength: 1, status: "ACTIVE",
        },
      });
      await db.assignment.create({
        data: {
          academicYearId: year.id, classGroupId: classes[i], subjectId: arabic.id,
          teacherId: teacherIds[1], weeklyLessonsApproved: 5, maxBlockLength: 1, status: "ACTIVE",
        },
      });
    }

    // one generated, validated working draft IN THE ISOLATED YEAR
    const res = await solverRunsRoute.POST(
      apiReq("/api/solver/runs", "POST", {
        token: fx.adminToken,
        body: { academicYearId: year.id, maxTimeSeconds: 15 },
      }),
    );
    expect(res.status).toBe(200);
    const data = await res.json();
    draftId = data.timetableId;
    fx.ttIds.push(draftId);
    fx.runIds.push(data.runId);
    const v = await validateRoute.POST(
      apiReq(`/api/timetables/${draftId}/validate`, "POST", { token: fx.adminToken }),
      { params: Promise.resolve({ id: draftId }) },
    );
    expect(v.status).toBe(200);
  }, 300_000);

  afterAll(async () => {
    // tear down the isolated year: timetables first (published rows included),
    // then solver runs (Restrict FK on the year), then the year itself
    // (cascades grades/subjects/classes/assignments/periods), then the
    // global entities (teachers/users/rooms)
    if (!fixtureYearId) return;
    await db.timetable.updateMany({
      where: { academicYearId: fixtureYearId, parentTimetableId: { not: null } },
      data: { parentTimetableId: null },
    });
    await db.timetable.deleteMany({ where: { academicYearId: fixtureYearId } });
    await db.solverRun.deleteMany({ where: { academicYearId: fixtureYearId } });
    // FK-safe child deletion order (audit D29 — cascades alone are unreliable)
    await db.assignment.deleteMany({ where: { academicYearId: fixtureYearId } });
    await db.classGroup.deleteMany({ where: { academicYearId: fixtureYearId } });
    await db.grade.deleteMany({ where: { academicYearId: fixtureYearId } });
    await db.subject.deleteMany({ where: { academicYearId: fixtureYearId } });
    await db.period.deleteMany({ where: { academicYearId: fixtureYearId } });
    await db.academicYear.delete({ where: { id: fixtureYearId } }).catch(() => {});
    if (fixtureTeacherIds.length) {
      await db.teacherQualification.deleteMany({
        where: { teacherId: { in: fixtureTeacherIds } },
      });
      await db.teacher.deleteMany({ where: { id: { in: fixtureTeacherIds } } });
    }
    if (fixtureUserIds.length) {
      await db.session.deleteMany({ where: { userId: { in: fixtureUserIds } } });
      await db.user.deleteMany({ where: { id: { in: fixtureUserIds } } });
    }
    if (fixtureRoomIds.length) {
      await db.room.deleteMany({ where: { id: { in: fixtureRoomIds } } });
    }
  }, 120_000);

  test(
    "D26: re-publishing the same validated draft in the same scope is refused (idempotency)",
    { timeout: 120_000 },
    async () => {
      // GRADES mode over the whole fixture grade (the concurrency test
      // below publishes per-CLASS from the same draft; grade-scope rows do
      // not trigger its class-scope dupe check)
      const grade = await db.grade.findFirstOrThrow({
        where: { academicYearId: fixtureYearId },
      });
      const first = await publishRoute.POST(
        apiReq(`/api/timetables/${draftId}/publish`, "POST", {
          token: fx.adminToken, body: { mode: "GRADES", ids: [grade.id] },
        }),
        { params: Promise.resolve({ id: draftId }) },
      );
      expect(first.status).toBe(200);
      const second = await publishRoute.POST(
        apiReq(`/api/timetables/${draftId}/publish`, "POST", {
          token: fx.adminToken, body: { mode: "GRADES", ids: [grade.id] },
        }),
        { params: Promise.resolve({ id: draftId }) },
      );
      expect(second.status).toBe(409);
      const payload = await second.json();
      expect(payload.error.code).toBe("ALREADY_PUBLISHED");
    },
  );

  test(
    "D28: two concurrent saves from the same base — exactly one wins",
    { timeout: 180_000 },
    async () => {
      const tt = await db.timetable.findUniqueOrThrow({
        where: { id: draftId },
        include: {
          lessons: {
            include: {
              assignment: { select: { classGroupId: true, teacherId: true } },
            },
          },
        },
      });
      const base = tt.lessons.map((l) => ({
        assignmentId: l.assignmentId, dayIndex: l.dayIndex, periodIndex: l.periodIndex,
        length: l.length, roomId: l.roomId, isLocked: l.isLocked,
      }));
      // competing content: move ONE single-period lesson to a free slot
      // (legal single move like the version-compare test) — the two saves
      // produce DIFFERENT checksums from the same base, so the loser is
      // detected by the in-transaction recheck
      const busy = (classId: string, teacherId: string, d: number, o: number, exclude: string) =>
        tt.lessons.some(
          (l) =>
            l.id !== exclude &&
            (l.assignment.classGroupId === classId || l.assignment.teacherId === teacherId) &&
            l.dayIndex === d && o >= l.periodIndex && o < l.periodIndex + l.length,
        );
      const teachingOrders = (await db.period.findMany({
        where: { academicYearId: fixtureYearId, kind: "TEACHING" },
      })).map((p) => p.orderIndex);
      const preview = async (lessons: typeof base) => {
        const res = await previewRoute.POST(
          apiReq(`/api/timetables/${draftId}/preview`, "POST", {
            token: fx.adminToken,
            body: { lessons },
          }),
          { params: Promise.resolve({ id: draftId }) },
        );
        return (await res.json()).verdict as { structuralPassed: boolean };
      };
      let competingA: typeof base | null = null;
      let competingB: typeof base | null = null;
      const tryMove = async (victim: (typeof tt.lessons)[number], d: number, o: number, skip: string[]) => {
        if (d === victim.dayIndex && o === victim.periodIndex) return null;
        if (busy(victim.assignment.classGroupId, victim.assignment.teacherId, d, o, victim.id)) return null;
        const candidate = base.map((l) =>
          l.assignmentId === victim.assignmentId && l.dayIndex === victim.dayIndex
          && l.periodIndex === victim.periodIndex
            ? { ...l, dayIndex: d, periodIndex: o }
            : l,
        );
        // the move must be structurally LEGAL (hard constraints like daily
        // limits apply too — the real preview decides)
        const verdict = await preview(candidate);
        return verdict.structuralPassed ? candidate : null;
      };
      // two DIFFERENT competing edits from the same base — a no-op payload
      // would leave the checksum unchanged and be invisible to the
      // recheck (and would lose nothing); two real edits must race
      outer: for (const victim of tt.lessons.filter((l) => l.length === 1)) {
        for (const d of [0, 1, 2, 3, 4]) {
          for (const o of teachingOrders) {
            const cand = await tryMove(victim, d, o, []);
            if (cand) { competingA = cand; break outer; }
          }
        }
      }
      expect(competingA).not.toBeNull();
      outer2: for (const victim of tt.lessons.filter((l) => l.length === 1)) {
        for (const d of [0, 1, 2, 3, 4]) {
          for (const o of teachingOrders) {
            if (d === victim.dayIndex && o === victim.periodIndex) continue;
            if (d === competingA!.find((l) => l.assignmentId === victim.assignmentId)?.dayIndex
              && o === competingA!.find((l) => l.assignmentId === victim.assignmentId)?.periodIndex) continue;
            const cand = await tryMove(victim, d, o, []);
            // a SECOND distinct edit (different content from competingA)
            if (cand && JSON.stringify(cand) !== JSON.stringify(competingA)) {
              competingB = cand;
              break outer2;
            }
          }
        }
      }
      expect(competingB).not.toBeNull();

      const fire = (lessons: typeof base) =>
        lessonsRoute.PUT(
          apiReq(`/api/timetables/${draftId}/lessons`, "PUT", {
            token: fx.adminToken,
            body: { lessons, baseChecksum: tt.checksum },
          }),
          { params: Promise.resolve({ id: draftId }) },
        );
      const [a, b] = await Promise.all([fire(competingA!), fire(competingB!)]);
      const codes = [a.status, b.status].sort();
      // one succeeds, the concurrent second gets 409 CONCURRENT_MODIFICATION
      expect(codes).toEqual([200, 409]);
      const loser = a.status === 409 ? a : b;
      const err = await loser.json();
      expect(err.error.code).toBe("CONCURRENT_MODIFICATION");
    },
  );

  test(
    "D26: two concurrent conflicting partial publishes — exactly one wins",
    { timeout: 240_000 },
    async () => {
      // build the conflicting pair: draft1 (validated) and draft2 (its swap
      // edit, validated). The swap moves class X's T01 lesson onto the slot
      // class Y's T01 lesson occupies in draft1 (and vice versa), so both
      // are individually valid but X(draft2) collides with Y(draft1).
      const lessons = (await db.timetable.findUniqueOrThrow({
        where: { id: draftId },
        include: {
          lessons: {
            include: {
              assignment: {
                select: { classGroupId: true, teacherId: true },
              },
            },
          },
        },
      })).lessons;
      // the isolated year's shared math teacher (teaches BOTH fixture classes)
      const sharedTeacherId = fixtureTeacherIds[0];
      const own = lessons.filter((l) => l.assignment.teacherId === sharedTeacherId);
      const byClass = new Map<string, typeof own>();
      for (const l of own) {
        const arr = byClass.get(l.assignment.classGroupId) ?? [];
        arr.push(l);
        byClass.set(l.assignment.classGroupId, arr);
      }
      const classes = [...byClass.entries()].filter(([, ls]) => ls.length > 0);
      expect(classes.length).toBeGreaterThanOrEqual(2);

      const busyBy = (classId: string, teacherId: string, d: number, o: number, exclude: string[]) =>
        lessons.some(
          (l) =>
            !exclude.includes(l.id) &&
            (l.assignment.classGroupId === classId || l.assignment.teacherId === teacherId) &&
            l.dayIndex === d && o >= l.periodIndex && o < l.periodIndex + l.length,
        );

      type Plan = { x: string; y: string; lx: typeof own[0]; ly: typeof own[0] };
      let plan: Plan | null = null;
      outer: for (const [x, ls] of classes) {
        for (const [y, ls2] of classes) {
          if (x === y) continue;
          for (const lx of ls) {
            for (const ly of ls2) {
              if (lx.dayIndex === ly.dayIndex && lx.periodIndex === ly.periodIndex) continue;
              if (busyBy(y, sharedTeacherId, lx.dayIndex, lx.periodIndex, [lx.id, ly.id])) continue;
              if (busyBy(x, sharedTeacherId, ly.dayIndex, ly.periodIndex, [lx.id, ly.id])) continue;
              plan = { x, y, lx, ly };
              break outer;
            }
          }
        }
      }
      expect(plan).not.toBeNull();

      // draft2 = restore(draft1) then apply the swap
      const restoreRes = await restoreRoute.POST(
        apiReq(`/api/timetables/${draftId}/restore`, "POST", { token: fx.adminToken }),
        { params: Promise.resolve({ id: draftId }) },
      );
      expect(restoreRes.status).toBe(200);
      const { timetable: draft2 } = await restoreRes.json();
      fx.ttIds.push(draft2.id);
      const draft2Lessons = (await db.timetable.findUniqueOrThrow({
        where: { id: draft2.id },
        include: { lessons: true },
      })).lessons;
      const draft2Checksum = (await db.timetable.findUniqueOrThrow({ where: { id: draft2.id } })).checksum;
      const edited = draft2Lessons.map((l) => {
        if (l.id === plan!.lx.id) {
          return {
            ...l, dayIndex: plan!.ly.dayIndex, periodIndex: plan!.ly.periodIndex,
          };
        }
        if (l.id === plan!.ly.id) {
          return {
            ...l, dayIndex: plan!.lx.dayIndex, periodIndex: plan!.lx.periodIndex,
          };
        }
        return l;
      });
      const saveRes = await lessonsRoute.PUT(
        apiReq(`/api/timetables/${draft2.id}/lessons`, "PUT", {
          token: fx.adminToken,
          body: {
            lessons: edited.map((l) => ({
              assignmentId: l.assignmentId, dayIndex: l.dayIndex, periodIndex: l.periodIndex,
              length: l.length, roomId: l.roomId, isLocked: l.isLocked,
            })),
            baseChecksum: draft2Checksum,
          },
        }),
        { params: Promise.resolve({ id: draft2.id }) },
      );
      expect(saveRes.status).toBe(200);
      const v2 = await validateRoute.POST(
        apiReq(`/api/timetables/${draft2.id}/validate`, "POST", { token: fx.adminToken }),
        { params: Promise.resolve({ id: draft2.id }) },
      );
      expect(v2.status).toBe(200);

      // fire both partial publishes CONCURRENTLY:
      //   draft1 → CLASSES [Y]   (T01-Y at ly slot)
      //   draft2 → CLASSES [X]   (T01-X moved onto ly slot)
      // X(draft2) collides with Y(draft1) across versions → exactly one 2xx
      const fire = (tt: string, cls: string) =>
        publishRoute.POST(
          apiReq(`/api/timetables/${tt}/publish`, "POST", {
            token: fx.adminToken, body: { mode: "CLASSES", ids: [cls] },
          }),
          { params: Promise.resolve({ id: tt }) },
        );
      const [p1, p2] = await Promise.all([
        fire(draftId, plan!.y),
        fire(draft2.id, plan!.x),
      ]);
      const codes = [p1.status, p2.status].sort();
      expect([200, 409]).toEqual(codes);
      const loser = p1.status === 409 ? p1 : p2;
      const err = await loser.json();
      expect(["PUBLISH_CONFLICT", "ALREADY_PUBLISHED", "PROTECTED_VERSION", "NOT_VALIDATED"])
        .toContain(err.error.code);
      // when the conflict fired (the normal case) it names the collision
      if (err.error.code === "PUBLISH_CONFLICT") {
        expect(err.error.conflicts.length).toBeGreaterThan(0);
      }
    },
  );
});

// ── D21/D24: solver-client transport behavior against a REAL service ──────

describe("audit D21 — solver-client URL normalization (real FastAPI service)", () => {
  let serviceProc: ReturnType<typeof spawn> | null = null;
  const PORT = 8919;

  beforeAll(async () => {
    serviceProc = spawn(".venv/bin/python", ["-m", "solver.service", "--port", String(PORT)], {
      cwd: ROOT,
      stdio: ["ignore", "pipe", "pipe"],
    });
    // wait for readiness (max 30 s)
    const t0 = Date.now();
    while (Date.now() - t0 < 30_000) {
      const probe = spawnSync("curl", ["-s", "-f", `http://127.0.0.1:${PORT}/health`]);
      if (probe.status === 0) break;
      await new Promise((r) => setTimeout(r, 400));
    }
  }, 60_000);

  afterAll(() => {
    if (serviceProc) serviceProc.kill("SIGKILL");
  });

  test(
    "AXIOM_SOLVER_URL base URL serves BOTH /solve and /validate over HTTP",
    { timeout: 180_000 },
    async () => {
      // point the client at the BASE url (no /solve path) — the old code
      // posted solve to the raw URL and appended /validate to it, so one of
      // the two always 404'd into the subprocess fallback
      process.env.AXIOM_SOLVER_URL = `http://127.0.0.1:${PORT}`;
      try {
        const { dataset } = await buildSolverDataset({ academicYearId: fx.yearId });
        expect(dataset.assignments.length).toBeGreaterThan(0);

        const solveRes = await solveTimetable(dataset, { maxTimeSeconds: 15 });
        expect(solveRes.transport).toBe("http"); // D21: solve used HTTP
        expect(["OPTIMAL", "FEASIBLE"]).toContain(solveRes.result.status);
        expect(solveRes.result.validation.passed).toBe(true);

        const validateRes = await solveTransportValidate(
          dataset,
          solveRes.result.placements.map((p) => ({
            assignmentId: p.assignmentId, dayIndex: p.dayIndex,
            periodIndex: p.periodIndex, length: p.length, roomId: p.roomId,
          })),
        );
        expect(validateRes).not.toBeNull();
        expect(validateRes!.passed).toBe(true); // D21: validate used HTTP too
      } finally {
        delete process.env.AXIOM_SOLVER_URL;
      }
    },
  );

  test(
    "AXIOM_SOLVER_URL with a trailing /solve path is normalized for both endpoints",
    { timeout: 180_000 },
    async () => {
      process.env.AXIOM_SOLVER_URL = `http://127.0.0.1:${PORT}/solve`;
      try {
        const { dataset } = await buildSolverDataset({ academicYearId: fx.yearId });
        const solveRes = await solveTimetable(dataset, { maxTimeSeconds: 15 });
        expect(solveRes.transport).toBe("http");
        const validateRes = await solveTransportValidate(dataset, []);
        expect(validateRes).not.toBeNull();
        expect(validateRes!.passed).toBe(false); // empty placement set fails weekly totals
      } finally {
        delete process.env.AXIOM_SOLVER_URL;
      }
    },
  );

  test(
    "D24: CLI validate-mode contract errors carry passed:false (subprocess transport)",
    { timeout: 60_000 },
    async () => {
      const payload = JSON.stringify({
        dataset: { meta: { datasetVersion: 99, academicYearId: "x", schoolDays: [] }, periods: [], classes: [], subjects: [], teachers: [], rooms: [], assignments: [], hardUnavailability: [], preferences: [], constraints: [], locks: [], notes: [] },
        placements: [{ assignmentId: "a", dayIndex: 0, periodIndex: 1, length: 1 }],
      });
      const out = spawnSync(".venv/bin/python", ["-m", "solver.cli", "validate"], {
        cwd: ROOT,
        input: payload,
        encoding: "utf8",
        timeout: 45_000,
      });
      expect(out.status).toBe(1);
      const parsed = JSON.parse(out.stdout) as {
        passed?: boolean; status?: string;
      };
      expect(parsed.passed).toBe(false); // D24: present in the error shape
      expect(parsed.status).toBe("ERROR");
    },
  );
});

// ── D29: deleting a populated academic year (FK-safe child order) ──────────

describe("audit D29 — populated academic year deletion", () => {
  test(
    "D29: deleting a POPULATED academic year works (FK-safe child order)",
    { timeout: 60_000 },
    async () => {
      // a fresh populated year (grade + classes + subjects + assignments,
      // no history) must be deletable through the API — the old cascade-only
      // path failed with a raw FK error (SQLite cascade ordering)
      const school = await db.school.findFirstOrThrow();
      const year = await db.academicYear.create({
        data: {
          schoolId: school.id, name: `Audit D29 ${SUFFIX}`,
          startDate: new Date("2027-09-01"), endDate: new Date("2028-06-30"),
          status: "ACTIVE", isCurrent: false,
        },
      });
      const grade = await db.grade.create({
        data: {
          academicYearId: year.id, level: 10, nameAr: "تدقيق", nameEn: "Audit",
          orderIndex: 10,
        },
      });
      await db.period.create({
        data: {
          academicYearId: year.id, orderIndex: 1, kind: "TEACHING",
          nameAr: "فترة", nameEn: "Period", startTime: "08:00", endTime: "08:45",
        },
      });
      const subject = await db.subject.create({
        data: {
          academicYearId: year.id, code: `D29-${SUFFIX.slice(0, 4)}`, nameAr: "مادة",
          nameEn: "Subject", maxBlockLength: 1, requiresSpecialRoom: false,
        },
      });
      const cls = await db.classGroup.create({
        data: {
          academicYearId: year.id, gradeId: grade.id, code: `D29-${SUFFIX.slice(0, 4)}`,
          nameAr: "صف", nameEn: "Class", capacity: 20,
        },
      });
      // a fresh teacher for the populated year (with a qualification on the
      // new subject)
      const user = await db.user.create({
        data: {
          username: `w2a_d29_${SUFFIX}`, role: "TEACHER", status: "ACTIVE", locale: "ar",
          passwordHash: "scrypt$16384$8$1$00$00",
        },
      });
      fx.createdUserIds.push(user.id);
      const teacher = await db.teacher.create({
        data: {
          code: `TD${SUFFIX.slice(0, 4)}`, fullNameAr: "حذف", fullNameEn: "Delete Test",
          status: "ACTIVE", userId: user.id, maxWeeklyLessons: null, maxConsecutivePeriods: null,
        },
      });
      await db.teacherQualification.create({
        data: { teacherId: teacher.id, subjectId: subject.id, status: "VERIFIED" },
      });
      await db.assignment.create({
        data: {
          academicYearId: year.id, classGroupId: cls.id, subjectId: subject.id,
          teacherId: teacher.id, weeklyLessonsApproved: 1,
          maxBlockLength: 1, status: "ACTIVE",
        },
      });
      const res = await yearDetailRoute.DELETE(
        apiReq(`/api/academic-years/${year.id}`, "DELETE", { token: fx.adminToken }),
        { params: Promise.resolve({ id: year.id }) },
      );
      expect(res.status).toBe(200);
      const gone = await db.academicYear.findUnique({ where: { id: year.id } });
      expect(gone).toBeNull();
      expect(await db.assignment.count({ where: { academicYearId: year.id } })).toBe(0);
      expect(await db.classGroup.count({ where: { academicYearId: year.id } })).toBe(0);
      // clean up the fixture teacher + user (global entities, not year-scoped)
      await db.teacherQualification.deleteMany({ where: { teacherId: teacher.id } });
      await db.teacher.delete({ where: { id: teacher.id } });
      await db.session.deleteMany({ where: { userId: user.id } });
      await db.user.delete({ where: { id: user.id } });
      fx.createdUserIds = fx.createdUserIds.filter((x) => x !== user.id);
    },
  );
});
