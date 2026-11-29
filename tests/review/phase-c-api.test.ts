// Phase C — API test suite for the administrative write routes.
// Covers the DECISION-16 pipeline end-to-end against the real sandbox DB:
// RBAC matrix, same-origin (CSRF) guard, zod validation, year consistency,
// rule-13 qualification gate, block policy, delete protections (ADR-015),
// in-transaction audit rows, and the one-current-year invariant.
//
// Rollback safety: every created row is tracked and deleted in afterAll
// (including the audit rows the test's own mutations produced — matched by
// entityId; APPLICATION code never touches audit rows, ADR-012).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { createSession, revokeSession, SESSION_COOKIE } from "@/lib/auth/session";
import * as yearsRoute from "@/app/api/academic-years/route";
import * as yearIdRoute from "@/app/api/academic-years/[id]/route";
import * as periodsRoute from "@/app/api/periods/route";
import * as periodIdRoute from "@/app/api/periods/[id]/route";
import * as reorderRoute from "@/app/api/periods/reorder/route";
import * as gradesRoute from "@/app/api/grades/route";
import * as gradeIdRoute from "@/app/api/grades/[id]/route";
import * as classesRoute from "@/app/api/classes/route";
import * as classIdRoute from "@/app/api/classes/[id]/route";
import * as subjectsRoute from "@/app/api/subjects/route";
import * as subjectIdRoute from "@/app/api/subjects/[id]/route";
import * as teachersRoute from "@/app/api/teachers/route";
import * as teacherIdRoute from "@/app/api/teachers/[id]/route";
import * as qualsRoute from "@/app/api/teacher-qualifications/route";
import * as qualIdRoute from "@/app/api/teacher-qualifications/[id]/route";
import * as roomsRoute from "@/app/api/rooms/route";
import * as roomIdRoute from "@/app/api/rooms/[id]/route";
import * as assignmentsRoute from "@/app/api/assignments/route";
import * as assignmentIdRoute from "@/app/api/assignments/[id]/route";
import * as constraintsRoute from "@/app/api/constraints/route";
import * as constraintIdRoute from "@/app/api/constraints/[id]/route";
import * as exceptionsRoute from "@/app/api/constraint-exceptions/route";
import * as exceptionIdRoute from "@/app/api/constraint-exceptions/[id]/route";
import { timetableScopeKey } from "@/lib/validation";

const BASE = "http://localhost:3000";

function apiReq(
  path: string,
  method: string,
  opts: { token?: string; body?: unknown; origin?: string } = {},
): NextRequest {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  if (opts.token) headers["cookie"] = `${SESSION_COOKIE}=${opts.token}`;
  if (opts.origin !== undefined) headers["origin"] = opts.origin;
  return new NextRequest(`${BASE}${path}`, {
    method,
    headers,
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  }) as NextRequest;
}

async function bodyOf(res: Response) {
  return res.json() as Promise<{ error?: { code?: string; details?: unknown; message?: string } }>;
}

// ── fixtures ────────────────────────────────────────────────────────────────
const SUFFIX = Math.random().toString(36).slice(2, 10);
type Fixture = {
  adminToken: string; teacherToken: string;
  adminId: string; teacherUserId: string;
  schoolId: string; seededYearId: string; seededYearName: string;
  yearId: string; periodIds: string[]; gradeId: string; classId: string;
  subjectId: string; teacherId: string; qualId: string; roomId: string;
  assignmentId: string; constraintId: string; exceptionId: string;
  timetableId: string;
};
const fx: Fixture = {
  adminToken: "", teacherToken: "", adminId: "", teacherUserId: "",
  schoolId: "", seededYearId: "", seededYearName: "",
  yearId: "", periodIds: [], gradeId: "", classId: "", subjectId: "",
  teacherId: "", qualId: "", roomId: "", assignmentId: "", constraintId: "",
  exceptionId: "", timetableId: "",
};

beforeAll(async () => {
  const school = await db.school.findFirstOrThrow();
  const seededYear = await db.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
  fx.schoolId = school.id;
  fx.seededYearId = seededYear.id;
  fx.seededYearName = seededYear.name;

  const admin = await db.user.create({
    data: {
      username: `phc_admin_${SUFFIX}`, role: "ADMIN", status: "ACTIVE", locale: "ar",
      passwordHash: "scrypt$16384$8$1$00$00",
    },
  });
  const teacherUser = await db.user.create({
    data: {
      username: `phc_teacher_${SUFFIX}`, role: "TEACHER", status: "ACTIVE", locale: "ar",
      passwordHash: "scrypt$16384$8$1$00$00",
    },
  });
  fx.adminId = admin.id;
  fx.teacherUserId = teacherUser.id;
  fx.adminToken = await createSession(admin.id, "127.0.0.1", "phase-c-test");
  fx.teacherToken = await createSession(teacherUser.id, "127.0.0.1", "phase-c-test");
});

afterAll(async () => {
  // cleanup, FK-safe order (fixture-only rows created by this suite)
  try {
    if (fx.timetableId) await db.timetable.delete({ where: { id: fx.timetableId } }).catch(() => {});
    if (fx.assignmentId) await db.assignment.delete({ where: { id: fx.assignmentId } }).catch(() => {});
    if (fx.exceptionId) await db.constraintException.delete({ where: { id: fx.exceptionId } }).catch(() => {});
    if (fx.constraintId) await db.adminConstraint.delete({ where: { id: fx.constraintId } }).catch(() => {});
    if (fx.qualId) await db.teacherQualification.delete({ where: { id: fx.qualId } }).catch(() => {});
    if (fx.teacherId) await db.teacher.delete({ where: { id: fx.teacherId } }).catch(() => {});
    if (fx.classId) await db.classGroup.delete({ where: { id: fx.classId } }).catch(() => {});
    if (fx.gradeId) await db.grade.delete({ where: { id: fx.gradeId } }).catch(() => {});
    if (fx.subjectId) await db.subject.delete({ where: { id: fx.subjectId } }).catch(() => {});
    if (fx.roomId) await db.room.delete({ where: { id: fx.roomId } }).catch(() => {});
    for (const pid of fx.periodIds) {
      await db.period.delete({ where: { id: pid } }).catch(() => {});
    }
    // restore the seeded year as current REGARDLESS of what a failed switch
    // test left behind: clear all currents for the school, then set the seeded
    // year — inside one transaction so the partial unique index never fires
    await db
      .$transaction([
        db.academicYear.updateMany({
          where: { schoolId: fx.schoolId, isCurrent: true },
          data: { isCurrent: false },
        }),
        db.academicYear.update({ where: { id: fx.seededYearId }, data: { isCurrent: true } }),
      ])
      .catch(() => {});
    if (fx.yearId) await db.academicYear.delete({ where: { id: fx.yearId } }).catch(() => {});
    // remove ONLY the audit rows this suite's own mutations produced
    const entityIds = [
      fx.yearId, ...fx.periodIds, fx.gradeId, fx.classId, fx.subjectId,
      fx.teacherId, fx.qualId, fx.roomId, fx.assignmentId, fx.constraintId,
      fx.exceptionId, fx.timetableId,
    ].filter(Boolean);
    if (entityIds.length) {
      await db.auditLog.deleteMany({ where: { entityId: { in: entityIds as string[] } } });
    }
    await db.user.delete({ where: { id: fx.adminId } }).catch(() => {});
    await db.user.delete({ where: { id: fx.teacherUserId } }).catch(() => {});
  } finally {
    await db.$disconnect();
  }
});

// ── helpers ──────────────────────────────────────────────────────────────────
async function createFixtureYear() {
  const res = await yearsRoute.POST(
    apiReq("/api/academic-years", "POST", {
      token: fx.adminToken,
      body: { name: `TEST-YEAR-${SUFFIX}`, startDate: "2030-09-01", endDate: "2031-06-15" },
    }),
  );
  expect(res.status).toBe(201);
  const year = (await res.json()) as { id: string };
  fx.yearId = year.id;
}

describe("Phase C pipeline: CSRF origin guard (DECISION-17)", () => {
  test("same-origin POST passes; cross-origin POST is 403 CSRF_ORIGIN_MISMATCH", async () => {
    // deliberately INVALID payloads so no row is ever created by these tests —
    // the origin guard runs BEFORE validation, so 400 proves the guard passed
    const good = await subjectsRoute.POST(
      apiReq("/api/subjects", "POST", {
        token: fx.adminToken,
        origin: "http://localhost:3000",
        body: { academicYearId: fx.seededYearId, code: "XX_NEVER", nameAr: "لا يُستخدم", nameEn: "Never used" },
      }),
    );
    expect(good.status).not.toBe(403);
    expect(good.status).toBe(400); // zod rejected maxBlockLength — guard passed

    const bad = await subjectsRoute.POST(
      apiReq("/api/subjects", "POST", {
        token: fx.adminToken,
        origin: "https://evil.example",
        body: { academicYearId: fx.seededYearId, code: "XX_NEVER", nameAr: "لا", nameEn: "x", maxBlockLength: 1 },
      }),
    );
    expect(bad.status).toBe(403);
    expect((await bodyOf(bad)).error?.code).toBe("CSRF_ORIGIN_MISMATCH");
  });

  test("absent Origin is allowed (non-browser client)", async () => {
    const res = await subjectsRoute.POST(
      apiReq("/api/subjects", "POST", {
        token: fx.adminToken,
        body: { academicYearId: fx.seededYearId, code: "XX_NEVER", nameAr: "لا", nameEn: "x" },
      }),
    );
    expect(res.status).not.toBe(403);
  });
});

describe("Phase C pipeline: RBAC still holds on write routes", () => {
  test("TEACHER token on POST /api/subjects → 403 FORBIDDEN", async () => {
    const res = await subjectsRoute.POST(
      apiReq("/api/subjects", "POST", {
        token: fx.teacherToken,
        body: { academicYearId: fx.seededYearId, code: "T", nameAr: "ت", nameEn: "T", maxBlockLength: 1 },
      }),
    );
    expect(res.status).toBe(403);
    expect((await bodyOf(res)).error?.code).toBe("FORBIDDEN");
  });

  test("TEACHER token on POST /api/constraints → 403", async () => {
    const res = await constraintsRoute.POST(
      apiReq("/api/constraints", "POST", {
        token: fx.teacherToken,
        body: {
          academicYearId: fx.seededYearId, nameAr: "ت", scope: "SCHOOL",
          params: { type: "MAX_WEEKLY_LOAD", maxLessons: 30 },
        },
      }),
    );
    expect(res.status).toBe(403);
  });

  test("unauthenticated POST → 401 UNAUTHENTICATED", async () => {
    const res = await subjectsRoute.POST(
      apiReq("/api/subjects", "POST", {
        body: { academicYearId: fx.seededYearId, code: "T", nameAr: "ت", nameEn: "T", maxBlockLength: 1 },
      }),
    );
    expect(res.status).toBe(401);
    expect((await bodyOf(res)).error?.code).toBe("UNAUTHENTICATED");
  });
});

describe("academic years (write APIs)", () => {
  test("create + audit row + duplicate name → 409", async () => {
    await createFixtureYear();
    const audit = await db.auditLog.findFirst({
      where: { action: "academicYear.create", entityId: fx.yearId },
    });
    expect(audit).not.toBeNull();
    expect(audit?.actorUserId).toBe(fx.adminId);

    const dup = await yearsRoute.POST(
      apiReq("/api/academic-years", "POST", {
        token: fx.adminToken,
        body: { name: fx.seededYearName, startDate: "2030-09-01", endDate: "2031-06-01" },
      }),
    );
    expect(dup.status).toBe(409);
    expect((await bodyOf(dup)).error?.code).toBe("DUPLICATE");
  });

  test("inverted date range → 400 VALIDATION_ERROR", async () => {
    const res = await yearsRoute.POST(
      apiReq("/api/academic-years", "POST", {
        token: fx.adminToken,
        body: { name: `BAD-${SUFFIX}`, startDate: "2031-06-01", endDate: "2030-09-01" },
      }),
    );
    expect(res.status).toBe(400);
    expect((await bodyOf(res)).error?.code).toBe("VALIDATION_ERROR");
  });

  test("isCurrent switch unsets the previous current year (one-current invariant)", async () => {
    const res = await yearIdRoute.PATCH(
      apiReq(`/api/academic-years/${fx.yearId}`, "PATCH", {
        token: fx.adminToken, body: { isCurrent: true },
      }),
      { params: Promise.resolve({ id: fx.yearId }) },
    );
    expect(res.status).toBe(200);
    const currents = await db.academicYear.count({ where: { schoolId: fx.schoolId, isCurrent: true } });
    expect(currents).toBe(1);
    const testYear = await db.academicYear.findUniqueOrThrow({ where: { id: fx.yearId } });
    expect(testYear.isCurrent).toBe(true);
    expect(testYear.status).toBe("ACTIVE"); // switching current activates the year

    // switch back to the seeded year (also restores the fixture state)
    const back = await yearIdRoute.PATCH(
      apiReq(`/api/academic-years/${fx.seededYearId}`, "PATCH", {
        token: fx.adminToken, body: { isCurrent: true },
      }),
      { params: Promise.resolve({ id: fx.seededYearId }) },
    );
    expect(back.status).toBe(200);
    const currentsAfter = await db.academicYear.count({ where: { schoolId: fx.schoolId, isCurrent: true } });
    expect(currentsAfter).toBe(1);
  });

  test("cannot unset current directly (switch instead) → 409", async () => {
    const res = await yearIdRoute.PATCH(
      apiReq(`/api/academic-years/${fx.seededYearId}`, "PATCH", {
        token: fx.adminToken, body: { isCurrent: false },
      }),
      { params: Promise.resolve({ id: fx.seededYearId }) },
    );
    expect(res.status).toBe(409);
    expect((await bodyOf(res)).error?.code).toBe("CANNOT_UNSET_CURRENT");
  });
});

describe("periods (structure + reorder)", () => {
  test("create with bad time format → 400; duplicate orderIndex → 409; valid create → 201", async () => {
    const bad = await periodsRoute.POST(
      apiReq("/api/periods", "POST", {
        token: fx.adminToken,
        body: { academicYearId: fx.yearId, orderIndex: 1, nameAr: "الأولى", nameEn: "First", startTime: "9:00", endTime: "09:45", kind: "TEACHING" },
      }),
    );
    expect(bad.status).toBe(400);
    expect((await bodyOf(bad)).error?.code).toBe("VALIDATION_ERROR");

    const p1 = await periodsRoute.POST(
      apiReq("/api/periods", "POST", {
        token: fx.adminToken,
        body: { academicYearId: fx.yearId, orderIndex: 1, nameAr: "الأولى", nameEn: "First", startTime: "08:00", endTime: "08:45", kind: "TEACHING" },
      }),
    );
    expect(p1.status).toBe(201);
    fx.periodIds.push(((await p1.json()) as { id: string }).id);

    const dup = await periodsRoute.POST(
      apiReq("/api/periods", "POST", {
        token: fx.adminToken,
        body: { academicYearId: fx.yearId, orderIndex: 1, nameAr: "مكرر", nameEn: "Dup", startTime: "09:00", endTime: "09:45", kind: "TEACHING" },
      }),
    );
    expect(dup.status).toBe(409);

    const p2 = await periodsRoute.POST(
      apiReq("/api/periods", "POST", {
        token: fx.adminToken,
        body: { academicYearId: fx.yearId, orderIndex: 2, nameAr: "فسحة", nameEn: "Break", startTime: "08:45", endTime: "09:00", kind: "BREAK" },
      }),
    );
    expect(p2.status).toBe(201);
    fx.periodIds.push(((await p2.json()) as { id: string }).id);
    // sanity: period creation writes its audit row
    const audit = await db.auditLog.findFirst({ where: { action: "period.create", entityId: fx.periodIds[0] } });
    expect(audit).not.toBeNull();
  });

  test("reorder renormalizes to 1..N atomically", async () => {
    const res = await reorderRoute.POST(
      apiReq("/api/periods/reorder", "POST", {
        token: fx.adminToken,
        body: { academicYearId: fx.yearId, orderedIds: [fx.periodIds[1], fx.periodIds[0]] },
      }),
    );
    expect(res.status).toBe(200);
    const periods = await db.period.findMany({
      where: { academicYearId: fx.yearId },
      orderBy: { orderIndex: "asc" },
    });
    expect(periods.map((p) => p.id)).toEqual([fx.periodIds[1], fx.periodIds[0]]);
    expect(periods.map((p) => p.orderIndex)).toEqual([1, 2]);
  });

  test("reorder rejects a partial permutation → 400", async () => {
    const res = await reorderRoute.POST(
      apiReq("/api/periods/reorder", "POST", {
        token: fx.adminToken,
        body: { academicYearId: fx.yearId, orderedIds: [fx.periodIds[0]] },
      }),
    );
    expect(res.status).toBe(400);
  });

  test("deleting a period covered by a placed lesson → 409 PERIOD_IN_USE", async () => {
    // build grade/class/subject/teacher/assignment + a timetable lesson covering period 1
    const grade = await db.grade.create({
      data: { academicYearId: fx.yearId, level: 13, nameAr: "اختبار", nameEn: "Test grade", orderIndex: 90 },
    });
    fx.gradeId = grade.id;
    const cls = await db.classGroup.create({
      data: { gradeId: grade.id, academicYearId: fx.yearId, code: "13/1", nameAr: "فصل اختبار", nameEn: "Test class", capacity: 10 },
    });
    fx.classId = cls.id;
    const subject = await db.subject.create({
      data: { academicYearId: fx.yearId, code: `TSTC-${SUFFIX}`, nameAr: "مادة اختبار", nameEn: "Test subject", maxBlockLength: 2 },
    });
    fx.subjectId = subject.id;
    const teacher = await db.teacher.create({
      data: { code: `TT-${SUFFIX}`, fullNameAr: "معلم اختبار", fullNameEn: "Test teacher" },
    });
    fx.teacherId = teacher.id;
    const assignment = await db.assignment.create({
      data: {
        academicYearId: fx.yearId, classGroupId: cls.id, subjectId: subject.id,
        teacherId: teacher.id, weeklyLessonsApproved: 2, maxBlockLength: 1,
      },
    });
    fx.assignmentId = assignment.id;
    const timetable = await db.timetable.create({
      data: {
        academicYearId: fx.yearId, scope: "CLASS", classGroupId: cls.id,
        scopeKey: timetableScopeKey("CLASS", null, cls.id), versionLabel: "test-1",
      },
    });
    fx.timetableId = timetable.id;
    await db.timetableLesson.create({
      data: {
        timetableId: timetable.id, assignmentId: assignment.id, academicYearId: fx.yearId,
        dayIndex: 0, periodIndex: 1, length: 1, seq: 0,
      },
    });

    const p1 = await db.period.findFirstOrThrow({
      where: { academicYearId: fx.yearId, orderIndex: 1 },
    });
    const res = await periodIdRoute.DELETE(
      apiReq(`/api/periods/${p1.id}`, "DELETE", { token: fx.adminToken }),
      { params: Promise.resolve({ id: p1.id }) },
    );
    expect(res.status).toBe(409);
    expect((await bodyOf(res)).error?.code).toBe("PERIOD_IN_USE");
  });
});

describe("grades & classes", () => {
  test("grade create + duplicate level → 409; class create derives year from grade", async () => {
    const g = await gradesRoute.POST(
      apiReq("/api/grades", "POST", {
        token: fx.adminToken,
        body: { academicYearId: fx.yearId, level: 12, nameAr: "صف اختبار ٢", nameEn: "Test grade 2" },
      }),
    );
    expect(g.status).toBe(201);
    const dup = await gradesRoute.POST(
      apiReq("/api/grades", "POST", {
        token: fx.adminToken,
        body: { academicYearId: fx.yearId, level: 12, nameAr: "مكرر", nameEn: "Dup" },
      }),
    );
    expect(dup.status).toBe(409);

    const c = await classesRoute.POST(
      apiReq("/api/classes", "POST", {
        token: fx.adminToken,
        body: { gradeId: fx.gradeId, code: "13/2", nameAr: "فصل ثانٍ", nameEn: "Second class", capacity: 12 },
      }),
    );
    expect(c.status).toBe(201);
    const created = (await c.json()) as { id: string; academicYearId: string };
    expect(created.academicYearId).toBe(fx.yearId); // derived, not client-supplied
    await db.classGroup.delete({ where: { id: created.id } }); // fixture cleanup
  });

  test("deleting a grade whose classes have assignments → 409 GRADE_HAS_HISTORY", async () => {
    const res = await gradeIdRoute.DELETE(
      apiReq(`/api/grades/${fx.gradeId}`, "DELETE", { token: fx.adminToken }),
      { params: Promise.resolve({ id: fx.gradeId }) },
    );
    expect(res.status).toBe(409);
    expect((await bodyOf(res)).error?.code).toBe("GRADE_HAS_HISTORY");
  });

  test("class delete blocked while assignments exist → 409 CLASS_HAS_HISTORY", async () => {
    const res = await classIdRoute.DELETE(
      apiReq(`/api/classes/${fx.classId}`, "DELETE", { token: fx.adminToken }),
      { params: Promise.resolve({ id: fx.classId }) },
    );
    expect(res.status).toBe(409);
    expect((await bodyOf(res)).error?.code).toBe("CLASS_HAS_HISTORY");
  });
});

describe("subjects & rooms", () => {
  test("subject maxBlockLength=5 → 400 (zod) — the DB CHECK is the second gate", async () => {
    const res = await subjectsRoute.POST(
      apiReq("/api/subjects", "POST", {
        token: fx.adminToken,
        body: { academicYearId: fx.yearId, code: "BAD", nameAr: "سيء", nameEn: "Bad", maxBlockLength: 5 },
      }),
    );
    expect(res.status).toBe(400);
  });

  test("room create + duplicate code → 409 + structured availability", async () => {
    const r = await roomsRoute.POST(
      apiReq("/api/rooms", "POST", {
        token: fx.adminToken,
        body: {
          code: `RR-${SUFFIX}`, nameAr: "قاعة اختبار", nameEn: "Test room", capacity: 20,
          availability: { unavailableDays: [5], unavailablePeriods: [{ day: 0, periods: [1, 2] }] },
        },
      }),
    );
    expect(r.status).toBe(201);
    const room = (await r.json()) as { id: string; availabilityJson: string };
    fx.roomId = room.id;
    const stored = JSON.parse(room.availabilityJson);
    expect(stored.unavailableDays).toEqual([5]);
    expect(stored.unavailablePeriods).toEqual([{ day: 0, periods: [1, 2] }]);

    const dup = await roomsRoute.POST(
      apiReq("/api/rooms", "POST", {
        token: fx.adminToken,
        body: { code: `RR-${SUFFIX}`, nameAr: "مكرر", nameEn: "Dup", capacity: 20 },
      }),
    );
    expect(dup.status).toBe(409);
  });
});

describe("teachers, availability & qualifications", () => {
  test("teacher create with structured availability; contradictory availability → 400", async () => {
    const good = await teachersRoute.POST(
      apiReq("/api/teachers", "POST", {
        token: fx.adminToken,
        body: {
          code: `TX-${SUFFIX}`, fullNameAr: "مدرّس متاح", fullNameEn: "Available Teacher",
          maxWeeklyLessons: 20,
          availability: { unavailableDays: [6], unavailablePeriods: [{ day: 3, periods: [7] }] },
          qualifications: [{ degree: "بكالوريوس", field: "رياضيات" }],
        },
      }),
    );
    expect(good.status).toBe(201);
    const created = (await good.json()) as { id: string; availabilityJson: string };
    expect(created.id).not.toBe(fx.teacherId);
    // the fixture teacher (TT-) gets availability via PATCH later; this one is separate
    const parsed = JSON.parse(created.availabilityJson);
    expect(parsed.unavailableDays).toEqual([6]);
    await db.teacher.delete({ where: { id: created.id } }).catch(() => {});

    const bad = await teachersRoute.POST(
      apiReq("/api/teachers", "POST", {
        token: fx.adminToken,
        body: {
          code: `TY-${SUFFIX}`, fullNameAr: "تناقض", fullNameEn: "Contradiction",
          availability: { unavailableDays: [2], unavailablePeriods: [{ day: 2, periods: [3] }] },
        },
      }),
    );
    expect(bad.status).toBe(400);
    expect((await bodyOf(bad)).error?.code).toBe("VALIDATION_ERROR");
  });

  test("day out of range (9) → 400", async () => {
    const res = await teacherIdRoute.PATCH(
      apiReq(`/api/teachers/${fx.teacherId}`, "PATCH", {
        token: fx.adminToken,
        body: { availability: { unavailableDays: [9], unavailablePeriods: [] } },
      }),
      { params: Promise.resolve({ id: fx.teacherId }) },
    );
    expect(res.status).toBe(400);
  });

  test("qualifications: un-verified → assignment blocked; VERIFIED → assignment allowed (rule 13)", async () => {
    // qualification PENDING
    const qPending = await qualsRoute.POST(
      apiReq("/api/teacher-qualifications", "POST", {
        token: fx.adminToken, body: { teacherId: fx.teacherId, subjectId: fx.subjectId },
      }),
    );
    expect(qPending.status).toBe(201);
    const pending = (await qPending.json()) as { id: string };
    fx.qualId = pending.id;

    const blocked = await assignmentsRoute.POST(
      apiReq("/api/assignments", "POST", {
        token: fx.adminToken,
        body: {
          academicYearId: fx.yearId, classGroupId: fx.classId, subjectId: fx.subjectId,
          teacherId: fx.teacherId, weeklyLessonsApproved: 3,
        },
      }),
    );
    expect(blocked.status).toBe(400);
    expect((await bodyOf(blocked)).error?.code).toBe("TEACHER_NOT_QUALIFIED");

    // verify the qualification (records verifier + timestamp)
    const verified = await qualIdRoute.PATCH(
      apiReq(`/api/teacher-qualifications/${pending.id}`, "PATCH", {
        token: fx.adminToken, body: { status: "VERIFIED" },
      }),
      { params: Promise.resolve({ id: pending.id }) },
    );
    expect(verified.status).toBe(200);
    const qRow = await db.teacherQualification.findUniqueOrThrow({ where: { id: pending.id } });
    expect(qRow.verifiedById).toBe(fx.adminId);
    expect(qRow.verifiedAt).not.toBeNull();
  });
});

describe("assignments (weekly lesson requirements)", () => {
  test("create succeeds with VERIFIED qualification; duplicate (class,subject,teacher) → 409; block > subject cap → 400", async () => {
    const ok = await assignmentsRoute.POST(
      apiReq("/api/assignments", "POST", {
        token: fx.adminToken,
        body: {
          academicYearId: fx.yearId, classGroupId: fx.classId, subjectId: fx.subjectId,
          teacherId: fx.teacherId, weeklyLessonsApproved: 3, maxBlockLength: 1,
          preferredRoomId: fx.roomId,
        },
      }),
    );
    // a timetable lesson already references an assignment for this class-subject?
    // no — the fixture assignment (created directly via db) uses the same triple;
    // the unique (class,subject,teacher) fires:
    expect(ok.status).toBe(409);
    expect((await bodyOf(ok)).error?.code).toBe("DUPLICATE");

    // delete the fixture assignment (created directly via db) so the API create can win
    await db.timetableLesson.deleteMany({ where: { assignmentId: fx.assignmentId } });
    await db.assignment.delete({ where: { id: fx.assignmentId } });
    fx.assignmentId = "";

    const ok2 = await assignmentsRoute.POST(
      apiReq("/api/assignments", "POST", {
        token: fx.adminToken,
        body: {
          academicYearId: fx.yearId, classGroupId: fx.classId, subjectId: fx.subjectId,
          teacherId: fx.teacherId, weeklyLessonsApproved: 3, maxBlockLength: 1,
          preferredRoomId: fx.roomId,
        },
      }),
    );
    expect(ok2.status).toBe(201);
    const created = (await ok2.json()) as { id: string };
    fx.assignmentId = created.id;

    const dup = await assignmentsRoute.POST(
      apiReq("/api/assignments", "POST", {
        token: fx.adminToken,
        body: {
          academicYearId: fx.yearId, classGroupId: fx.classId, subjectId: fx.subjectId,
          teacherId: fx.teacherId, weeklyLessonsApproved: 1,
        },
      }),
    );
    expect(dup.status).toBe(409);

    // block policy: subject cap is 2; requesting 3 → 400
    const policyBlocked = await assignmentIdRoute.PATCH(
      apiReq(`/api/assignments/${fx.assignmentId}`, "PATCH", {
        token: fx.adminToken, body: { maxBlockLength: 3 },
      }),
      { params: Promise.resolve({ id: fx.assignmentId }) },
    );
    expect(policyBlocked.status).toBe(400);

    const audit = await db.auditLog.findFirst({ where: { action: "assignment.create", entityId: fx.assignmentId } });
    expect(audit).not.toBeNull();
  });

  test("weekly requirement change blocked while lessons placed (weekly invariant) → 409", async () => {
    // place a lesson on the fixture assignment via db (API create for lessons is Phase F)
    await db.timetableLesson.create({
      data: {
        timetableId: fx.timetableId, assignmentId: fx.assignmentId, academicYearId: fx.yearId,
        dayIndex: 0, periodIndex: 1, length: 1, seq: 99,
      },
    });
    const res = await assignmentIdRoute.PATCH(
      apiReq(`/api/assignments/${fx.assignmentId}`, "PATCH", {
        token: fx.adminToken, body: { weeklyLessonsApproved: 5 },
      }),
      { params: Promise.resolve({ id: fx.assignmentId }) },
    );
    expect(res.status).toBe(409);
    expect((await bodyOf(res)).error?.code).toBe("ASSIGNMENT_IN_USE");
    // notes-only PATCH is still allowed
    const notesPatch = await assignmentIdRoute.PATCH(
      apiReq(`/api/assignments/${fx.assignmentId}`, "PATCH", {
        token: fx.adminToken, body: { notes: "phase-c test note" },
      }),
      { params: Promise.resolve({ id: fx.assignmentId }) },
    );
    expect(notesPatch.status).toBe(200);
    await db.timetableLesson.deleteMany({ where: { assignmentId: fx.assignmentId, seq: 99 } });
  });

  test("deleting subject/teacher with assignments → 409 (history preserved)", async () => {
    const subj = await subjectIdRoute.DELETE(
      apiReq(`/api/subjects/${fx.subjectId}`, "DELETE", { token: fx.adminToken }),
      { params: Promise.resolve({ id: fx.subjectId }) },
    );
    expect(subj.status).toBe(409);
    expect((await bodyOf(subj)).error?.code).toBe("SUBJECT_HAS_HISTORY");

    const teach = await teacherIdRoute.DELETE(
      apiReq(`/api/teachers/${fx.teacherId}`, "DELETE", { token: fx.adminToken }),
      { params: Promise.resolve({ id: fx.teacherId }) },
    );
    expect(teach.status).toBe(409);
    expect((await bodyOf(teach)).error?.code).toBe("TEACHER_HAS_HISTORY");
  });
});

describe("administrative constraints & exceptions", () => {
  test("soft constraint without weight → 400; valid hard + soft constraints → 201", async () => {
    const softNoWeight = await constraintsRoute.POST(
      apiReq("/api/constraints", "POST", {
        token: fx.adminToken,
        body: {
          academicYearId: fx.yearId, nameAr: "بدون وزن", scope: "SCHOOL",
          params: { type: "MAX_WEEKLY_LOAD", maxLessons: 30 }, isHard: false,
        },
      }),
    );
    expect(softNoWeight.status).toBe(400);

    const c1 = await constraintsRoute.POST(
      apiReq("/api/constraints", "POST", {
        token: fx.adminToken,
        body: {
          academicYearId: fx.yearId, nameAr: "حد الحمل", nameEn: "Load cap",
          scope: "TEACHER", target: { teachers: [fx.teacherId] },
          params: { type: "MAX_WEEKLY_LOAD", maxLessons: 24 }, isHard: true,
        },
      }),
    );
    expect(c1.status).toBe(201);
    fx.constraintId = ((await c1.json()) as { id: string }).id;

    const c2 = await constraintsRoute.POST(
      apiReq("/api/constraints", "POST", {
        token: fx.adminToken,
        body: {
          academicYearId: fx.yearId, nameAr: "توزيع", scope: "SCHOOL",
          params: { type: "SUBJECT_DISTRIBUTION", maxPerDay: 2 },
          isHard: false, weight: 5,
        },
      }),
    );
    expect(c2.status).toBe(201);
    await db.adminConstraint.delete({ where: { id: ((await c2.json()) as { id: string }).id } });

    // SCHOOL scope must not carry a target
    const badTarget = await constraintsRoute.POST(
      apiReq("/api/constraints", "POST", {
        token: fx.adminToken,
        body: {
          academicYearId: fx.yearId, nameAr: "هدف خاطئ", scope: "SCHOOL",
          target: { teachers: [fx.teacherId] },
          params: { type: "MAX_WEEKLY_LOAD", maxLessons: 30 },
        },
      }),
    );
    expect(badTarget.status).toBe(400);
  });

  test("exception requires a reason; revoke requires a reason; double revoke → 409", async () => {
    const noReason = await exceptionsRoute.POST(
      apiReq("/api/constraint-exceptions", "POST", {
        token: fx.adminToken,
        body: { constraintId: fx.constraintId, reason: "", affects: { teacherId: fx.teacherId } },
      }),
    );
    expect(noReason.status).toBe(400);

    const created = await exceptionsRoute.POST(
      apiReq("/api/constraint-exceptions", "POST", {
        token: fx.adminToken,
        body: {
          constraintId: fx.constraintId,
          reason: "استثناء موثق لأغراض الاختبار",
          affects: { teacherId: fx.teacherId, scope: "weekly-load:26" },
        },
      }),
    );
    expect(created.status).toBe(201);
    fx.exceptionId = ((await created.json()) as { id: string }).id;
    const row = await db.constraintException.findUniqueOrThrow({ where: { id: fx.exceptionId } });
    expect(row.approvedById).toBe(fx.adminId);
    expect(row.status).toBe("ACTIVE");

    const revoked = await exceptionIdRoute.PATCH(
      apiReq(`/api/constraint-exceptions/${fx.exceptionId}`, "PATCH", {
        token: fx.adminToken, body: { reason: "انتهى المبرر" },
      }),
      { params: Promise.resolve({ id: fx.exceptionId }) },
    );
    expect(revoked.status).toBe(200);
    const revokedRow = await db.constraintException.findUniqueOrThrow({ where: { id: fx.exceptionId } });
    expect(revokedRow.status).toBe("REVOKED");
    expect(revokedRow.revokedById).toBe(fx.adminId);

    const doubleRevoke = await exceptionIdRoute.PATCH(
      apiReq(`/api/constraint-exceptions/${fx.exceptionId}`, "PATCH", {
        token: fx.adminToken, body: { reason: "مرة أخرى" },
      }),
      { params: Promise.resolve({ id: fx.exceptionId }) },
    );
    expect(doubleRevoke.status).toBe(409);
    expect((await bodyOf(doubleRevoke)).error?.code).toBe("ALREADY_REVOKED");
  });

  test("constraint delete blocked while exceptions exist → 409; deactivate instead", async () => {
    const blocked = await constraintIdRoute.DELETE(
      apiReq(`/api/constraints/${fx.constraintId}`, "DELETE", { token: fx.adminToken }),
      { params: Promise.resolve({ id: fx.constraintId }) },
    );
    expect(blocked.status).toBe(409);
    expect((await bodyOf(blocked)).error?.code).toBe("CONSTRAINT_HAS_EXCEPTIONS");

    const deactivate = await constraintIdRoute.PATCH(
      apiReq(`/api/constraints/${fx.constraintId}`, "PATCH", {
        token: fx.adminToken, body: { active: false },
      }),
      { params: Promise.resolve({ id: fx.constraintId }) },
    );
    expect(deactivate.status).toBe(200);
    const row = await db.adminConstraint.findUniqueOrThrow({ where: { id: fx.constraintId } });
    expect(row.active).toBe(false);
  });
});
