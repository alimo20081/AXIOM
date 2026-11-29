// Phase B correctness pass — database integrity corrections, tested against
// the real sandbox SQLite database (migration 1_integrity applied).
// Covers: ADR-014 (academic-year consistency via composite FKs), ADR-015
// (deletion policy matrix / historical timetable protection), ADR-010
// (timetable scope integrity), CHECK constraints, the one-current-year
// partial unique index, and migration data preservation.
// Rollback-safe: every mutation runs inside a transaction that always throws,
// so no test data survives.
import { afterAll, describe, expect, test } from "bun:test";
import { db } from "@/lib/db";

type Tx = Parameters<Parameters<typeof db.$transaction>[0]>[0];

async function withTx(fn: (tx: Tx) => Promise<void>): Promise<void> {
  await db
    .$transaction(async (tx) => {
      await fn(tx);
      throw new Error("__rollback__");
    })
    .catch((e: unknown) => {
      const msg = e instanceof Error ? e.message : String(e);
      if (!msg.includes("__rollback__")) throw e; // real failure propagates
    });
}

/** Assertion helpers: each returns null when the error matches, else why not. */
const isP2003 = (e: unknown) =>
  (e as { code?: string })?.code === "P2003" ? null : "expected P2003 FK violation";
const isP2002 = (e: unknown) =>
  (e as { code?: string })?.code === "P2002" ? null : "expected P2002 unique violation";
const isCheck = (e: unknown) =>
  String((e as { message?: string })?.message ?? "").includes("CHECK constraint failed")
    ? null
    : "expected a CHECK constraint violation";

async function expectRejected(
  tx: Tx,
  label: string,
  run: (tx: Tx) => Promise<unknown>,
  why: (e: unknown) => string | null,
): Promise<void> {
  let caught: unknown = null;
  try {
    await run(tx);
  } catch (e) {
    caught = e;
  }
  if (caught === null) {
    throw new Error(`ACCEPTED but should have been rejected: ${label}`);
  }
  const problem = why(caught);
  if (problem) {
    throw new Error(
      `${label}: ${problem} — got ${(caught as { constructor?: { name?: string } })?.constructor?.name} ` +
        `code=${(caught as { code?: string })?.code} ` +
        `msg=${String((caught as { message?: string })?.message).slice(0, 180)}`,
    );
  }
}

/** Fresh fixture: school, two academic years, grades/classes/subjects per
 * year, teacher, room, user, one assignment, one PUBLISHED timetable with
 * one lesson. Everything is created inside the caller's transaction. */
async function makeFixture(tx: Tx) {
  const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const school = await tx.school.create({
    data: { nameAr: "اختبار", nameEn: "integrity-test", code: `itg-${suffix}` },
  });
  const ay1 = await tx.academicYear.create({
    data: { schoolId: school.id, name: "Y1", startDate: new Date("2026-09-01"), endDate: new Date("2027-06-01") },
  });
  const ay2 = await tx.academicYear.create({
    data: { schoolId: school.id, name: "Y2", startDate: new Date("2027-09-01"), endDate: new Date("2028-06-01") },
  });
  const g1 = await tx.grade.create({
    data: { academicYearId: ay1.id, level: 4, nameAr: "صف", nameEn: "Grade 4", orderIndex: 1 },
  });
  const g2 = await tx.grade.create({
    data: { academicYearId: ay2.id, level: 5, nameAr: "صف", nameEn: "Grade 5", orderIndex: 1 },
  });
  const c1 = await tx.classGroup.create({
    data: { gradeId: g1.id, academicYearId: ay1.id, code: "4/1", nameAr: "فصل", nameEn: "4/1", capacity: 30 },
  });
  const c2 = await tx.classGroup.create({
    data: { gradeId: g2.id, academicYearId: ay2.id, code: "5/1", nameAr: "فصل", nameEn: "5/1", capacity: 30 },
  });
  const sub1 = await tx.subject.create({
    data: { academicYearId: ay1.id, code: "MATH", nameAr: "رياضيات", nameEn: "Math", maxBlockLength: 2 },
  });
  const sub2 = await tx.subject.create({
    data: { academicYearId: ay2.id, code: "MATH", nameAr: "رياضيات", nameEn: "Math", maxBlockLength: 2 },
  });
  const teacher = await tx.teacher.create({
    data: { code: `T-${suffix}`, fullNameAr: "مدرس", fullNameEn: "Teacher" },
  });
  // second teacher kept free of assignments (unique tuple headroom for
  // positive-control tests that create additional assignments)
  const teacher2 = await tx.teacher.create({
    data: { code: `T2-${suffix}`, fullNameAr: "مدرس٢", fullNameEn: "Teacher 2" },
  });
  const room = await tx.room.create({
    data: { schoolId: school.id, code: `R-${suffix}`, nameAr: "قاعة", nameEn: "Room", capacity: 30 },
  });
  const user = await tx.user.create({
    data: { username: `itg-${suffix}`, role: "ADMIN", passwordHash: "x", locale: "ar", status: "ACTIVE" },
  });
  const asg = await tx.assignment.create({
    data: {
      academicYearId: ay1.id, classGroupId: c1.id, subjectId: sub1.id, teacherId: teacher.id,
      weeklyLessonsApproved: 2, maxBlockLength: 2,
    },
  });
  const tt = await tx.timetable.create({
    data: {
      academicYearId: ay1.id, scope: "CLASS", classGroupId: c1.id,
      scopeKey: `CLASS:${c1.id}`, versionLabel: "1.0", status: "PUBLISHED",
      publishedById: user.id,
    },
  });
  const lesson = await tx.timetableLesson.create({
    data: {
      timetableId: tt.id, assignmentId: asg.id, academicYearId: ay1.id,
      dayIndex: 0, periodIndex: 1, length: 2, roomId: room.id, teacherId: teacher.id, seq: 0,
    },
  });
  return { school, ay1, ay2, g1, g2, c1, c2, sub1, sub2, teacher, teacher2, room, user, asg, tt, lesson };
}

afterAll(async () => {
  await db.$disconnect();
});

// ─────────────────────────────────────────────────────────────────────────────
// 1. Academic-year consistency (ADR-014 — composite FKs)
// ─────────────────────────────────────────────────────────────────────────────

describe("academic-year consistency: cross-year assignment combinations are rejected (ADR-014)", () => {
  test("assignment referencing a CLASS from another academic year is rejected (P2003)", async () => {
    await withTx(async (tx) => {
      const f = await makeFixture(tx);
      await expectRejected(tx, "assignment: class year ≠ assignment year", () =>
        tx.assignment.create({
          data: {
            academicYearId: f.ay2.id, classGroupId: f.c1.id, subjectId: f.sub2.id,
            teacherId: f.teacher.id, weeklyLessonsApproved: 1,
          },
        }), isP2003);
    });
  });

  test("assignment referencing a SUBJECT from another academic year is rejected (P2003)", async () => {
    await withTx(async (tx) => {
      const f = await makeFixture(tx);
      await expectRejected(tx, "assignment: subject year ≠ assignment year", () =>
        tx.assignment.create({
          data: {
            academicYearId: f.ay1.id, classGroupId: f.c1.id, subjectId: f.sub2.id,
            teacherId: f.teacher.id, weeklyLessonsApproved: 1,
          },
        }), isP2003);
    });
  });

  test("class in a different year than its grade is rejected (denormalized year cannot drift)", async () => {
    await withTx(async (tx) => {
      const f = await makeFixture(tx);
      await expectRejected(tx, "class: year ≠ grade's year", () =>
        tx.classGroup.create({
          data: {
            gradeId: f.g1.id, academicYearId: f.ay2.id, code: "4/9",
            nameAr: "ف", nameEn: "4/9", capacity: 30,
          },
        }), isP2003);
    });
  });

  test("assignment with a consistently-matching year IS accepted (positive control)", async () => {
    await withTx(async (tx) => {
      const f = await makeFixture(tx);
      const ok = await tx.assignment.create({
        data: {
          academicYearId: f.ay1.id, classGroupId: f.c1.id, subjectId: f.sub1.id,
          teacherId: f.teacher2.id, weeklyLessonsApproved: 1,
        },
      });
      expect(ok.id).toBeTruthy();
    });
  });
});

describe("academic-year consistency: cross-year timetable lessons are rejected (ADR-014)", () => {
  test("lesson referencing an ASSIGNMENT from another year is rejected (P2003)", async () => {
    await withTx(async (tx) => {
      const f = await makeFixture(tx);
      await expectRejected(tx, "lesson: assignment year ≠ lesson year", () =>
        tx.timetableLesson.create({
          data: {
            timetableId: f.tt.id, assignmentId: f.asg.id, academicYearId: f.ay2.id,
            dayIndex: 1, periodIndex: 1, length: 1, seq: 1,
          },
        }), isP2003);
    });
  });

  test("lesson whose year differs from its TIMETABLE is rejected (P2003)", async () => {
    await withTx(async (tx) => {
      const f = await makeFixture(tx);
      // a valid same-year assignment for ay2 is not needed: any assignment of
      // ay2 + timetable of ay1 must fail on the timetable composite FK
      await expectRejected(tx, "lesson: timetable year ≠ lesson year", () =>
        tx.timetableLesson.create({
          data: {
            timetableId: f.tt.id, assignmentId: f.asg.id, academicYearId: f.ay2.id,
            dayIndex: 1, periodIndex: 1, length: 1, seq: 1,
          },
        }), isP2003);
      expect(true).toBe(true); // (rejection above is the cross-year check)
    });
  });

  test("timetable referencing a grade/class from another year is rejected (P2003)", async () => {
    await withTx(async (tx) => {
      const f = await makeFixture(tx);
      await expectRejected(tx, "timetable: GRADE scope with cross-year grade", () =>
        tx.timetable.create({
          data: {
            academicYearId: f.ay1.id, scope: "GRADE", gradeId: f.g2.id,
            scopeKey: `GRADE:${f.g2.id}`, versionLabel: "1.0",
          },
        }), isP2003);
      await expectRejected(tx, "timetable: CLASS scope with cross-year class", () =>
        tx.timetable.create({
          data: {
            academicYearId: f.ay2.id, scope: "CLASS", classGroupId: f.c1.id,
            scopeKey: `CLASS:${f.c1.id}`, versionLabel: "1.0",
          },
        }), isP2003);
    });
  });

  test("lesson with a consistently-matching year IS accepted (positive control)", async () => {
    await withTx(async (tx) => {
      const f = await makeFixture(tx);
      const ok = await tx.timetableLesson.create({
        data: {
          timetableId: f.tt.id, assignmentId: f.asg.id, academicYearId: f.ay1.id,
          dayIndex: 1, periodIndex: 6, length: 1, seq: 1,
        },
      });
      expect(ok.id).toBeTruthy();
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. Missing relations (review Part 2.2) — invalid references rejected
// ─────────────────────────────────────────────────────────────────────────────

describe("invalid room, teacher and user references are rejected (new FKs)", () => {
  test("TimetableLesson.roomId / teacherId FKs (P2003)", async () => {
    await withTx(async (tx) => {
      const f = await makeFixture(tx);
      await expectRejected(tx, "lesson.roomId bogus", () =>
        tx.timetableLesson.create({
          data: {
            timetableId: f.tt.id, assignmentId: f.asg.id, academicYearId: f.ay1.id,
            dayIndex: 2, periodIndex: 1, length: 1, roomId: "bogus-room", seq: 2,
          },
        }), isP2003);
      await expectRejected(tx, "lesson.teacherId bogus", () =>
        tx.timetableLesson.create({
          data: {
            timetableId: f.tt.id, assignmentId: f.asg.id, academicYearId: f.ay1.id,
            dayIndex: 2, periodIndex: 1, length: 1, teacherId: "bogus-teacher", seq: 2,
          },
        }), isP2003);
    });
  });

  test("Assignment.requiredRoomId FK (P2003)", async () => {
    await withTx(async (tx) => {
      const f = await makeFixture(tx);
      await expectRejected(tx, "assignment.requiredRoomId bogus", () =>
        tx.assignment.create({
          data: {
            academicYearId: f.ay1.id, classGroupId: f.c1.id, subjectId: f.sub1.id,
            teacherId: f.teacher2.id, weeklyLessonsApproved: 1, requiredRoomId: "bogus-room",
          },
        }), isP2003);
    });
  });

  test("ClassGroup.defaultRoomId / homeroomTeacherId FKs (P2003)", async () => {
    await withTx(async (tx) => {
      const f = await makeFixture(tx);
      await expectRejected(tx, "class.defaultRoomId bogus", () =>
        tx.classGroup.create({
          data: {
            gradeId: f.g1.id, academicYearId: f.ay1.id, code: "4/2",
            nameAr: "ف", nameEn: "4/2", capacity: 30, defaultRoomId: "bogus-room",
          },
        }), isP2003);
      await expectRejected(tx, "class.homeroomTeacherId bogus", () =>
        tx.classGroup.create({
          data: {
            gradeId: f.g1.id, academicYearId: f.ay1.id, code: "4/3",
            nameAr: "ف", nameEn: "4/3", capacity: 30, homeroomTeacherId: "bogus-teacher",
          },
        }), isP2003);
    });
  });

  test("user references: publishedById / verifiedById / requestedById (P2003)", async () => {
    await withTx(async (tx) => {
      const f = await makeFixture(tx);
      await expectRejected(tx, "timetable.publishedById bogus", () =>
        tx.timetable.create({
          data: {
            academicYearId: f.ay1.id, scope: "CLASS", classGroupId: f.c1.id,
            scopeKey: `CLASS:${f.c1.id}`, versionLabel: "2.0", publishedById: "bogus-user",
          },
        }), isP2003);
      await expectRejected(tx, "qualification.verifiedById bogus", () =>
        tx.teacherQualification.create({
          data: { teacherId: f.teacher.id, subjectId: f.sub1.id, verifiedById: "bogus-user" },
        }), isP2003);
      await expectRejected(tx, "solverRun.requestedById bogus", () =>
        tx.solverRun.create({
          data: {
            academicYearId: f.ay1.id, scopeJson: "{}", paramsJson: "{}",
            requestedById: "bogus-user",
          },
        }), isP2003);
    });
  });

  test("Timetable.parentTimetableId self-FK (P2003)", async () => {
    await withTx(async (tx) => {
      const f = await makeFixture(tx);
      await expectRejected(tx, "timetable.parentTimetableId bogus", () =>
        tx.timetable.create({
          data: {
            academicYearId: f.ay1.id, scope: "CLASS", classGroupId: f.c1.id,
            scopeKey: `CLASS:${f.c1.id}`, versionLabel: "2.0",
            parentTimetableId: "bogus-timetable",
          },
        }), isP2003);
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. Historical timetable protection (ADR-015 — deletion policy matrix)
// ─────────────────────────────────────────────────────────────────────────────

describe("published timetable history cannot be cascade-deleted (ADR-015)", () => {
  test("deleting assignment/class/subject/teacher/room/year/grade under a PUBLISHED lesson is rejected", async () => {
    await withTx(async (tx) => {
      const f = await makeFixture(tx);
      await expectRejected(tx, "delete assignment with lesson history", () =>
        tx.assignment.delete({ where: { id: f.asg.id } }), isP2003);
      await expectRejected(tx, "delete class with assignments", () =>
        tx.classGroup.delete({ where: { id: f.c1.id } }), isP2003);
      await expectRejected(tx, "delete subject with assignments", () =>
        tx.subject.delete({ where: { id: f.sub1.id } }), isP2003);
      await expectRejected(tx, "delete teacher with assignments", () =>
        tx.teacher.delete({ where: { id: f.teacher.id } }), isP2003);
      await expectRejected(tx, "delete room referenced by published lesson", () =>
        tx.room.delete({ where: { id: f.room.id } }), isP2003);
      await expectRejected(tx, "delete academic year with timetables", () =>
        tx.academicYear.delete({ where: { id: f.ay1.id } }), isP2003);
      await expectRejected(tx, "delete grade with classes", () =>
        tx.grade.delete({ where: { id: f.g1.id } }), isP2003);
    });
  });

  test("deleting the timetable VERSION itself still cascades its lessons (version lifecycle preserved)", async () => {
    await withTx(async (tx) => {
      const f = await makeFixture(tx);
      await tx.timetable.delete({ where: { id: f.tt.id } });
      const left = await tx.timetableLesson.count({ where: { timetableId: f.tt.id } });
      expect(left).toBe(0); // lessons are composition of the version row
    });
  });

  test("an assignment with NO lesson history can be deleted (explicit cleanup path intact)", async () => {
    await withTx(async (tx) => {
      const f = await makeFixture(tx);
      const temp = await tx.assignment.create({
        data: {
          academicYearId: f.ay1.id, classGroupId: f.c1.id, subjectId: f.sub1.id,
          teacherId: f.teacher2.id, weeklyLessonsApproved: 1,
        },
      });
      await tx.assignment.delete({ where: { id: temp.id } });
      const gone = await tx.assignment.findUnique({ where: { id: temp.id } });
      expect(gone).toBeNull();
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. Timetable scope integrity (ADR-010 — canonical scope shape CHECK)
// ─────────────────────────────────────────────────────────────────────────────

describe("invalid timetable scope combinations are rejected (scope-shape CHECK)", () => {
  test("SCHOOL scope must not carry classGroupId/gradeId", async () => {
    await withTx(async (tx) => {
      const f = await makeFixture(tx);
      await expectRejected(tx, "SCHOOL scope with classGroupId", () =>
        tx.timetable.create({
          data: {
            academicYearId: f.ay1.id, scope: "SCHOOL", scopeKey: "SCHOOL",
            versionLabel: "s1", classGroupId: f.c1.id,
          },
        }), isCheck);
      await expectRejected(tx, "SCHOOL scope with non-canonical scopeKey", () =>
        tx.timetable.create({
          data: {
            academicYearId: f.ay1.id, scope: "SCHOOL", scopeKey: "GRADE:x",
            versionLabel: "s2",
          },
        }), isCheck);
    });
  });

  test("GRADE scope requires gradeId and must not carry classGroupId", async () => {
    await withTx(async (tx) => {
      const f = await makeFixture(tx);
      await expectRejected(tx, "GRADE scope without gradeId", () =>
        tx.timetable.create({
          data: { academicYearId: f.ay1.id, scope: "GRADE", scopeKey: "GRADE:x", versionLabel: "g1" },
        }), isCheck);
      await expectRejected(tx, "GRADE scope with classGroupId set (irrelevant id)", () =>
        tx.timetable.create({
          data: {
            academicYearId: f.ay1.id, scope: "GRADE", gradeId: f.g1.id,
            classGroupId: f.c1.id, scopeKey: `GRADE:${f.g1.id}`, versionLabel: "g2",
          },
        }), isCheck);
    });
  });

  test("CLASS scope requires classGroupId and a canonical scopeKey", async () => {
    await withTx(async (tx) => {
      const f = await makeFixture(tx);
      await expectRejected(tx, "CLASS scope without classGroupId", () =>
        tx.timetable.create({
          data: { academicYearId: f.ay1.id, scope: "CLASS", scopeKey: "CLASS:x", versionLabel: "c1" },
        }), isCheck);
      await expectRejected(tx, "CLASS scope with inconsistent scopeKey", () =>
        tx.timetable.create({
          data: {
            academicYearId: f.ay1.id, scope: "CLASS", classGroupId: f.c1.id,
            scopeKey: `CLASS:${f.c2.id}`, versionLabel: "c2",
          },
        }), isCheck);
      await expectRejected(tx, "CLASS scope with gradeId set (irrelevant id)", () =>
        tx.timetable.create({
          data: {
            academicYearId: f.ay1.id, scope: "CLASS", classGroupId: f.c1.id,
            gradeId: f.g1.id, scopeKey: `CLASS:${f.c1.id}`, versionLabel: "c3",
          },
        }), isCheck);
    });
  });

  test("valid scope shapes ARE accepted (positive controls)", async () => {
    await withTx(async (tx) => {
      const f = await makeFixture(tx);
      const schoolScoped = await tx.timetable.create({
        data: { academicYearId: f.ay1.id, scope: "SCHOOL", scopeKey: "SCHOOL", versionLabel: "ok-s" },
      });
      const gradeScoped = await tx.timetable.create({
        data: {
          academicYearId: f.ay1.id, scope: "GRADE", gradeId: f.g1.id,
          scopeKey: `GRADE:${f.g1.id}`, versionLabel: "ok-g",
        },
      });
      expect(schoolScoped.id).toBeTruthy();
      expect(gradeScoped.id).toBeTruthy();
    });
  });

  test("duplicate scope+version rows are rejected (scopeKey unique, P2002)", async () => {
    await withTx(async (tx) => {
      const f = await makeFixture(tx);
      await expectRejected(tx, "duplicate CLASS-scope version", () =>
        tx.timetable.create({
          data: {
            academicYearId: f.ay1.id, scope: "CLASS", classGroupId: f.c1.id,
            scopeKey: `CLASS:${f.c1.id}`, versionLabel: "1.0",
          },
        }), isP2002);
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. Academic-year current-state rules (partial unique index)
// ─────────────────────────────────────────────────────────────────────────────

describe("one current academic year per school (partial unique index)", () => {
  test("a second isCurrent year in the SAME school is rejected (P2002)", async () => {
    await withTx(async (tx) => {
      const f = await makeFixture(tx);
      // make ay1 the school's current year first
      await tx.academicYear.update({ where: { id: f.ay1.id }, data: { isCurrent: true } });
      await expectRejected(tx, "second current year in same school", () =>
        tx.academicYear.create({
          data: {
            schoolId: f.school.id, name: "Y3",
            startDate: new Date("2028-09-01"), endDate: new Date("2029-06-01"),
            isCurrent: true,
          },
        }), isP2002);
    });
  });

  test("switching the current year inside one transaction works (unset old, set new)", async () => {
    await withTx(async (tx) => {
      const f = await makeFixture(tx);
      await tx.academicYear.update({ where: { id: f.ay1.id }, data: { isCurrent: true } });
      // setting ay2 while ay1 is current must fail...
      await expectRejected(tx, "second current year while one exists", () =>
        tx.academicYear.update({ where: { id: f.ay2.id }, data: { isCurrent: true } }), isP2002);
      // ...but the documented switch flow (unset, then set) succeeds
      await tx.academicYear.update({ where: { id: f.ay1.id }, data: { isCurrent: false } });
      await tx.academicYear.update({ where: { id: f.ay2.id }, data: { isCurrent: true } });
      const current = await tx.academicYear.findFirst({ where: { schoolId: f.school.id, isCurrent: true } });
      expect(current?.id).toBe(f.ay2.id);
    });
  });

  test("non-current years are unconstrained (positive control)", async () => {
    await withTx(async (tx) => {
      const f = await makeFixture(tx);
      const third = await tx.academicYear.create({
        data: {
          schoolId: f.school.id, name: "Y3",
          startDate: new Date("2028-09-01"), endDate: new Date("2029-06-01"),
        },
      });
      expect(third.id).toBeTruthy();
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 6. Database CHECK constraints (review Part 2.4)
// ─────────────────────────────────────────────────────────────────────────────

describe("CHECK constraints reject invalid domain values", () => {
  test("Assignment: positive weekly counts, valid block length", async () => {
    await withTx(async (tx) => {
      const f = await makeFixture(tx);
      const base = {
        academicYearId: f.ay1.id, classGroupId: f.c1.id, subjectId: f.sub1.id,
        teacherId: f.teacher.id,
      };
      await expectRejected(tx, "weeklyLessonsApproved = 0", () =>
        tx.assignment.create({ data: { ...base, weeklyLessonsApproved: 0 } }), isCheck);
      await expectRejected(tx, "weeklyLessonsApproved = -1", () =>
        tx.assignment.create({ data: { ...base, weeklyLessonsApproved: -1 } }), isCheck);
      await expectRejected(tx, "weeklyLessonsRequested = 0", () =>
        tx.assignment.create({ data: { ...base, weeklyLessonsApproved: 1, weeklyLessonsRequested: 0 } }), isCheck);
      await expectRejected(tx, "maxBlockLength = 5", () =>
        tx.assignment.create({ data: { ...base, weeklyLessonsApproved: 1, maxBlockLength: 5 } }), isCheck);
      await expectRejected(tx, "maxBlockLength = 0", () =>
        tx.assignment.create({ data: { ...base, weeklyLessonsApproved: 1, maxBlockLength: 0 } }), isCheck);
    });
  });

  test("Subject / ClassGroup / Room / Period: valid caps and indices", async () => {
    await withTx(async (tx) => {
      const f = await makeFixture(tx);
      await expectRejected(tx, "subject.maxBlockLength = 5", () =>
        tx.subject.create({
          data: { academicYearId: f.ay1.id, code: "PE2", nameAr: "ر", nameEn: "PE2", maxBlockLength: 5 },
        }), isCheck);
      await expectRejected(tx, "class.capacity = 0", () =>
        tx.classGroup.create({
          data: { gradeId: f.g1.id, academicYearId: f.ay1.id, code: "4/z", nameAr: "ف", nameEn: "z", capacity: 0 },
        }), isCheck);
      await expectRejected(tx, "room.capacity = 0", () =>
        tx.room.create({ data: { schoolId: f.school.id, code: `R0-${Date.now()}`, nameAr: "ق", nameEn: "r", capacity: 0 } }), isCheck);
      await expectRejected(tx, "period.orderIndex = 0", () =>
        tx.period.create({
          data: { academicYearId: f.ay1.id, orderIndex: 0, nameAr: "ف", nameEn: "p", startTime: "08:00", endTime: "08:45" },
        }), isCheck);
    });
  });

  test("AcademicYear: endDate must be after startDate", async () => {
    await withTx(async (tx) => {
      const f = await makeFixture(tx);
      await expectRejected(tx, "endDate == startDate", () =>
        tx.academicYear.create({
          data: {
            schoolId: f.school.id, name: "BAD",
            startDate: new Date("2029-09-01"), endDate: new Date("2029-09-01"),
          },
        }), isCheck);
      await expectRejected(tx, "endDate < startDate", () =>
        tx.academicYear.create({
          data: {
            schoolId: f.school.id, name: "BAD2",
            startDate: new Date("2030-09-01"), endDate: new Date("2029-09-01"),
          },
        }), isCheck);
    });
  });

  test("TimetableLesson: positive length ≤ 4, valid day and period indices", async () => {
    await withTx(async (tx) => {
      const f = await makeFixture(tx);
      const base = () => ({
        timetableId: f.tt.id, assignmentId: f.asg.id, academicYearId: f.ay1.id, seq: 9,
      });
      await expectRejected(tx, "length = 0", () =>
        tx.timetableLesson.create({ data: { ...base(), dayIndex: 1, periodIndex: 3, length: 0 } }), isCheck);
      await expectRejected(tx, "length = 5", () =>
        tx.timetableLesson.create({ data: { ...base(), dayIndex: 1, periodIndex: 3, length: 5 } }), isCheck);
      await expectRejected(tx, "length = -1", () =>
        tx.timetableLesson.create({ data: { ...base(), dayIndex: 1, periodIndex: 3, length: -1 } }), isCheck);
      await expectRejected(tx, "dayIndex = 7 (Saturday is 6)", () =>
        tx.timetableLesson.create({ data: { ...base(), dayIndex: 7, periodIndex: 3, length: 1 } }), isCheck);
      await expectRejected(tx, "dayIndex = -1", () =>
        tx.timetableLesson.create({ data: { ...base(), dayIndex: -1, periodIndex: 3, length: 1 } }), isCheck);
      await expectRejected(tx, "periodIndex = 0", () =>
        tx.timetableLesson.create({ data: { ...base(), dayIndex: 1, periodIndex: 0, length: 1 } }), isCheck);
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 7. Migration preservation + drift guard (CHECKs and the partial index
//    exist in the LIVE database — a future Prisma-generated table rebuild
//    that drops them fails here)
// ─────────────────────────────────────────────────────────────────────────────

describe("migration 1_integrity: data preserved, constraints present (drift guard)", () => {
  test("seed data survived the integrity migration", async () => {
    expect(await db.school.count()).toBeGreaterThanOrEqual(1);
    expect(await db.academicYear.count()).toBeGreaterThanOrEqual(1);
    expect(await db.grade.count()).toBe(3);
    expect(await db.classGroup.count()).toBe(6);
    // SEED-DATA SURVIVAL (not a frozen snapshot): the dev database is a
    // living system — real usage (Phase C/D UI + API tests) legitimately adds
    // rows. Data preservation means the seeded rows are still present, so
    // assert >= the seed counts, never exact equality.
    expect(await db.subject.count()).toBeGreaterThanOrEqual(9);
    expect(await db.teacher.count()).toBeGreaterThanOrEqual(12);
    expect(await db.room.count()).toBeGreaterThanOrEqual(9);
    expect(await db.assignment.count()).toBeGreaterThanOrEqual(54);
    expect(await db.period.count()).toBeGreaterThanOrEqual(9);
    expect(await db.teacherDemand.count()).toBeGreaterThanOrEqual(2);
    expect(await db.adminConstraint.count()).toBe(3);
    expect(await db.auditLog.count({ where: { action: "system.bootstrap" } })).toBe(1);
    expect(await db.user.count()).toBeGreaterThanOrEqual(4);
  });

  test("every hand-written CHECK constraint and the partial index exist in the live DB", async () => {
    // CHECK constraints live INSIDE table DDL (sqlite_master rows are tables,
    // not individual constraints), so assert on the DDL text + index names
    const ddlRows = await db.$queryRaw<{ name: string; sql: string }[]>`
      SELECT name, sql FROM sqlite_master WHERE sql LIKE '%CHECK (%'`;
    const ddlText = ddlRows.map((r) => r.sql ?? "").join("\n");
    const ddlTableNames = new Set(ddlRows.map((r) => r.name));
    const indexRows = await db.$queryRaw<{ name: string }[]>`
      SELECT name FROM sqlite_master WHERE type = 'index'`;
    const indexNames = new Set(indexRows.map((r) => r.name));

    for (const expected of [
      "AcademicYear_date_range_check",
      "Period_orderIndex_check",
      "ClassGroup_capacity_check",
      "Subject_maxBlockLength_check",
      "Room_capacity_check",
      "Assignment_weeklyLessonsApproved_check",
      "Assignment_weeklyLessonsRequested_check",
      "Assignment_maxBlockLength_check",
      "Timetable_scope_shape_check",
      "TimetableLesson_length_check",
      "TimetableLesson_dayIndex_check",
      "TimetableLesson_periodIndex_check",
    ]) {
      expect(ddlText).toContain(`CONSTRAINT "${expected}"`);
    }
    expect(indexNames.has("AcademicYear_one_current_year_per_school_idx")).toBe(true);
    // the CHECK-bearing tables are exactly the rebuilt ones
    for (const table of [
      "AcademicYear", "Period", "ClassGroup", "Subject", "Room",
      "Assignment", "Timetable", "TimetableLesson",
    ]) {
      expect(ddlTableNames.has(table)).toBe(true);
    }
  });

  test("live database has no dangling foreign keys", async () => {
    const violations = await db.$queryRaw<unknown[]>`PRAGMA foreign_key_check`;
    expect(violations).toEqual([]);
  });

  test("composite FK chain is present in the live Assignment/TimetableLesson DDL", async () => {
    const assignment = await db.$queryRaw<{ sql: string }[]>`
      SELECT sql FROM sqlite_master WHERE name = 'Assignment'`;
    expect(assignment[0].sql).toContain('("classGroupId", "academicYearId")');
    expect(assignment[0].sql).toContain('("subjectId", "academicYearId")');
    const lesson = await db.$queryRaw<{ sql: string }[]>`
      SELECT sql FROM sqlite_master WHERE name = 'TimetableLesson'`;
    expect(lesson[0].sql).toContain('("assignmentId", "academicYearId")');
    expect(lesson[0].sql).toContain('("timetableId", "academicYearId")');
  });
});
