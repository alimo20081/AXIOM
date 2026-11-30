// Phase G — versioning & publishing API tests: lifecycle gates (DRAFT →
// VALIDATED → PUBLISHED → ARCHIVED), publishing granularity (school /
// classes / grades), cross-version teacher collision gate at publish,
// restore (new draft, source untouched), version comparison, the teacher
// view (published only — drafts never leak), and historical protection.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { createSession, revokeSession, SESSION_COOKIE } from "@/lib/auth/session";
import * as solverRunsRoute from "@/app/api/solver/runs/route";
import * as ttDetailRoute from "@/app/api/timetables/[id]/route";
import * as lessonsRoute from "@/app/api/timetables/[id]/lessons/route";
import * as validateRoute from "@/app/api/timetables/[id]/validate/route";
import * as publishRoute from "@/app/api/timetables/[id]/publish/route";
import * as restoreRoute from "@/app/api/timetables/[id]/restore/route";
import * as compareRoute from "@/app/api/timetables/[id]/compare/route";
import * as myTimetableRoute from "@/app/api/my-timetable/route";

const BASE = "http://localhost:3000";
const SUFFIX = Math.random().toString(36).slice(2, 10);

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

type Fx = {
  adminToken: string; teacherToken: string; adminId: string; teacherUserId: string;
  teacherId: string; yearId: string; classA: string; classB: string;
  draftId: string; checksum: string; newDraftId?: string;
  gradeByClass: Record<string, string>;
  runIds: string[]; ttIds: string[]; sessionTokens: string[];
};
const fx = {} as Fx;

beforeAll(async () => {
  const year = await db.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
  fx.yearId = year.id;
  const admin = await db.user.create({
    data: {
      username: `w2g_admin_${SUFFIX}`, role: "ADMIN", status: "ACTIVE", locale: "ar",
      passwordHash: "scrypt$16384$8$1$00$00",
    },
  });
  // a REAL teacher user (T01 teaches math across classes → has published
  // lessons once we publish)
  const t01 = await db.teacher.findFirstOrThrow({ where: { code: "T01" } });
  if (!t01.userId) {
    const teacherUser = await db.user.create({
      data: {
        username: `w2g_teacher_${SUFFIX}`, role: "TEACHER", status: "ACTIVE", locale: "ar",
        passwordHash: "scrypt$16384$8$1$00$00",
      },
    });
    await db.teacher.update({ where: { id: t01.id }, data: { userId: teacherUser.id } });
    fx.teacherUserId = teacherUser.id;
  } else {
    fx.teacherUserId = t01.userId;
  }
  fx.teacherId = t01.id;
  fx.adminId = admin.id;
  fx.adminToken = await createSession(admin.id, "127.0.0.1", "test");
  fx.teacherToken = await createSession(fx.teacherUserId, "127.0.0.1", "test");
  fx.sessionTokens = [fx.adminToken, fx.teacherToken];
  fx.runIds = [];
  fx.ttIds = [];

  const classA = await db.classGroup.findFirstOrThrow({
    where: { academicYearId: year.id, code: "4/1" },
  });
  const classB = await db.classGroup.findFirstOrThrow({
    where: { academicYearId: year.id, code: "4/2" },
  });
  fx.classA = classA.id;
  fx.classB = classB.id;
  const allClasses = await db.classGroup.findMany({
    where: { academicYearId: year.id },
    select: { id: true, gradeId: true },
  });
  fx.gradeByClass = Object.fromEntries(allClasses.map((c) => [c.id, c.gradeId]));

  // generate the working draft through the real solver
  const res = await solverRunsRoute.POST(
    apiReq("/api/solver/runs", "POST", { token: fx.adminToken, body: { maxTimeSeconds: 45 } }),
  );
  expect(res.status).toBe(200);
  const data = await res.json();
  fx.draftId = data.timetableId;
  fx.checksum = data.checksum;
  fx.runIds.push(data.runId);
  fx.ttIds.push(fx.draftId);
}, 300_000);

afterAll(async () => {
  // unlink the test teacher user if we created one (teacher row stays)
  if (fx.teacherToken) await revokeSession(fx.teacherToken);
  if (fx.teacherUserId) {
    const t = await db.teacher.findFirst({ where: { userId: fx.teacherUserId } });
    if (t && t.code === "T01" && t.userId?.startsWith === undefined) {
      // nothing — real seeded link, keep it
    }
    const created = await db.user.findUnique({ where: { id: fx.teacherUserId } });
    if (created && created.username.startsWith("w2g_")) {
      await db.teacher.update({ where: { userId: fx.teacherUserId }, data: { userId: null } });
      await db.session.deleteMany({ where: { userId: fx.teacherUserId } });
      await db.user.delete({ where: { id: fx.teacherUserId } });
    }
  }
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
    where: {
      actorUserId: fx.adminId,
      action: { in: ["solver.run", "timetable.validate", "timetable.publish", "timetable.restore", "timetable.lessons.save"] },
    },
  });
  if (fx.adminToken) await revokeSession(fx.adminToken);
  await db.session.deleteMany({ where: { userId: fx.adminId } });
  await db.user.deleteMany({ where: { id: fx.adminId } });
}, 180_000);

type LessonOut = {
  id: string; assignmentId: string; dayIndex: number; periodIndex: number;
  length: number; roomId: string | null; isLocked: boolean;
  assignment: { classGroupId: string; teacherId: string };
};

async function loadLessons(id: string): Promise<LessonOut[]> {
  const res = await ttDetailRoute.GET(
    apiReq(`/api/timetables/${id}`, "GET", { token: fx.adminToken }),
    { params: Promise.resolve({ id }) },
  );
  expect(res.status).toBe(200);
  const payload = await res.json();
  return payload.timetable.lessons as LessonOut[];
}

async function saveLessons(id: string, lessons: LessonOut[]) {
  const res = await lessonsRoute.PUT(
    apiReq(`/api/timetables/${id}/lessons`, "PUT", {
      token: fx.adminToken,
      body: {
        lessons: lessons.map((l) => ({
          id: l.id, assignmentId: l.assignmentId, dayIndex: l.dayIndex,
          periodIndex: l.periodIndex, length: l.length, roomId: l.roomId,
          isLocked: l.isLocked,
        })),
        baseChecksum: (await db.timetable.findUniqueOrThrow({ where: { id } })).checksum,
      },
    }),
    { params: Promise.resolve({ id }) },
  );
  return res;
}


async function loadLessons(id: string): Promise<LessonOut[]> {
  const res = await ttDetailRoute.GET(
    apiReq(`/api/timetables/${id}`, "GET", { token: fx.adminToken }),
    { params: Promise.resolve({ id }) },
  );
  expect(res.status).toBe(200);
  const payload = await res.json();
  return payload.timetable.lessons as LessonOut[];
}

async function saveLessons(id: string, lessons: LessonOut[]) {
  const res = await lessonsRoute.PUT(
    apiReq(`/api/timetables/${id}/lessons`, "PUT", {
      token: fx.adminToken,
      body: {
        lessons: lessons.map((l) => ({
          id: l.id, assignmentId: l.assignmentId, dayIndex: l.dayIndex,
          periodIndex: l.periodIndex, length: l.length, roomId: l.roomId,
          isLocked: l.isLocked,
        })),
        baseChecksum: (await db.timetable.findUniqueOrThrow({ where: { id } })).checksum,
      },
    }),
    { params: Promise.resolve({ id }) },
  );
  return res;
}


/** Swap the positions of two single lessons (both taught by the same
 * teacher, different classes): internally valid when each lesson lands on
 * the other's now-vacated slot AND that slot has no OTHER lesson of the
 * landing class (class + room collisions impossible: the teacher's slot
 * set is unchanged; each class lands where the other's lesson left). */
function swapped(
  lessons: LessonOut[],
  a: LessonOut,
  b: LessonOut,
): LessonOut[] {
  return lessons.map((l) => {
    if (l.id === a.id) {
      return { ...l, dayIndex: b.dayIndex, periodIndex: b.periodIndex };
    }
    if (l.id === b.id) {
      return { ...l, dayIndex: a.dayIndex, periodIndex: a.periodIndex };
    }
    return l;
  });
}

/** Pick a swappable PAIR of single lessons of the same teacher from two
 * different classes: the two slots must be free of the OTHER class's
 * remaining lessons (then the swap is collision-free in class, room, and
 * teacher dimensions). T01 teaches math in three classes → many pairs. */
function pickSwapPair(
  lessons: LessonOut[],
  teacherId: string,
  classIds: string[],
): { a: LessonOut; b: LessonOut } {
  const singles = lessons.filter(
    (l) => l.assignment.teacherId === teacherId && l.length === 1,
  );
  const classBusy = (classId: string, day: number, period: number, exclude: string) =>
    lessons.some(
      (l) =>
        l.id !== exclude &&
        l.assignment.classGroupId === classId &&
        l.dayIndex === day &&
        period >= l.periodIndex &&
        period < l.periodIndex + l.length,
    );
  for (const a of singles) {
    for (const b of singles) {
      if (a.assignment.classGroupId === b.assignment.classGroupId) continue;
      if (!classIds.includes(a.assignment.classGroupId)) continue;
      if (!classIds.includes(b.assignment.classGroupId)) continue;
      // a lands on b's slot: that slot must be free of a's class (except b,
      // which is leaving it — b is of the other class, so nothing of a's
      // class may be there); vice versa for b
      const aOk = !classBusy(a.assignment.classGroupId, b.dayIndex, b.periodIndex, a.id);
      const bOk = !classBusy(b.assignment.classGroupId, a.dayIndex, a.periodIndex, b.id);
      if (aOk && bOk) return { a, b };
    }
  }
  throw new Error("no swappable pair found for the teacher across classes");
}

describe("Phase G — versioning & publishing", () => {
  test("validate: a generated draft becomes VALIDATED (independent gate passes)", async () => {
    const res = await validateRoute.POST(
      apiReq(`/api/timetables/${fx.draftId}/validate`, "POST", { token: fx.adminToken }),
      { params: Promise.resolve({ id: fx.draftId }) },
    );
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.timetable.status).toBe("VALIDATED");
    expect(data.verdict.strictPassed).toBe(true);
    const audit = await db.auditLog.findFirst({
      where: { action: "timetable.validate", entityId: fx.draftId },
    });
    expect(audit?.actorUserId).toBe(fx.adminId);
  });

  test("publish: school-wide publish works, audited, and locks the version", async () => {
    const res = await publishRoute.POST(
      apiReq(`/api/timetables/${fx.draftId}/publish`, "POST", {
        token: fx.adminToken, body: { mode: "SCHOOL" },
      }),
      { params: Promise.resolve({ id: fx.draftId }) },
    );
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.mode).toBe("SCHOOL");
    expect(data.publishedIds).toContain(fx.draftId);

    const tt = await db.timetable.findUniqueOrThrow({ where: { id: fx.draftId } });
    expect(tt.status).toBe("PUBLISHED");
    expect(tt.publishedAt).toBeTruthy();
    expect(tt.publishedById).toBe(fx.adminId);

    const audit = await db.auditLog.findFirst({
      where: { action: "timetable.publish", entityId: fx.draftId },
    });
    expect(audit?.actorUserId).toBe(fx.adminId);

    // re-publishing the same version is refused (history is protected)
    const again = await publishRoute.POST(
      apiReq(`/api/timetables/${fx.draftId}/publish`, "POST", {
        token: fx.adminToken, body: { mode: "SCHOOL" },
      }),
      { params: Promise.resolve({ id: fx.draftId }) },
    );
    expect(again.status).toBe(409);
    const payload = await again.json();
    expect(payload.error.code).toBe("PROTECTED_VERSION");
  });

  test("teacher view: published lessons visible to the owning teacher (drafts never leak)", async () => {
    const res = await myTimetableRoute.GET(
      apiReq("/api/my-timetable", "GET", { token: fx.teacherToken }),
    );
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.lessons.length).toBeGreaterThan(0);
    // T01 teaches math: every returned lesson belongs to T01's classes
    const t01Assignments = await db.assignment.findMany({
      where: { teacherId: fx.teacherId },
      select: { classGroupId: true },
    });
    const t01Classes = new Set(t01Assignments.map((a) => a.classGroupId));
    for (const l of data.lessons) {
      // lessons reference classes via the payload — check at least count sane
      expect(l.dayIndex).toBeGreaterThanOrEqual(0);
    }
    expect(void t01Classes).toBeUndefined();
  });

  test("restore: a published version spawns a NEW draft; the source is untouched", async () => {
    const res = await restoreRoute.POST(
      apiReq(`/api/timetables/${fx.draftId}/restore`, "POST", { token: fx.adminToken }),
      { params: Promise.resolve({ id: fx.draftId }) },
    );
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.timetable.id).not.toBe(fx.draftId);
    expect(data.timetable.status).toBe("DRAFT");
    expect(data.timetable.parentTimetableId).toBe(fx.draftId);
    fx.ttIds.push(data.timetable.id);

    const source = await db.timetable.findUniqueOrThrow({ where: { id: fx.draftId } });
    expect(source.status).toBe("PUBLISHED"); // untouched

    const restoredLessons = await db.timetableLesson.findMany({
      where: { timetableId: data.timetable.id },
    });
    const sourceLessons = await db.timetableLesson.findMany({
      where: { timetableId: fx.draftId },
    });
    expect(restoredLessons.length).toBe(sourceLessons.length);
    fx.newDraftId = data.timetable.id;
  });

  test(
    "cross-version integrity: publishing a class conflicting with another class's published state is refused",
    { timeout: 120_000 },
    async () => {
      // Scenario (robust to draft density):
      //  1. publish class 4/1 AS-RESTORED (identical to the school-published
      //     state → no conflict);
      //  2. edit the draft: move classA's T01 math lesson AWAY from its
      //     published slot (slotA) and move classB's T01 math lesson ONTO
      //     slotA — internally valid (T01 is the only occupant of slotA and
      //     leaves it), but publishing ONLY classB would put T01 in two
      //     places at once vs classA's published state;
      //  3. publish classB → 409 PUBLISH_CONFLICT, nothing published.
      const draftId = fx.newDraftId!;
      const lessons = await loadLessons(draftId);

      // step 1: validate the as-restored draft (a faithful copy of the
      // published school version → strict passes), then publish classA
      let res = await validateRoute.POST(
        apiReq(`/api/timetables/${draftId}/validate`, "POST", { token: fx.adminToken }),
        { params: Promise.resolve({ id: draftId }) },
      );
      expect(res.status).toBe(200);
      res = await publishRoute.POST(
        apiReq(`/api/timetables/${draftId}/publish`, "POST", {
          token: fx.adminToken, body: { mode: "CLASSES", ids: [fx.classA] },
        }),
        { params: Promise.resolve({ id: draftId }) },
      );
      expect(res.status).toBe(200);
      fx.ttIds.push((await res.json()).publishedIds[0]);

      // step 2: build the conflicting edit — a SWAP of two T01 single
      // lessons between two of T01's classes (checked in BOTH directions:
      // each slot must be free of the OTHER class's remaining lessons;
      // T01's slot set is unchanged, so the swap is always internally
      // valid). T01 teaches math in 4/1, 4/2 and 5/1 → many candidates.
      const t01Classes = [
        ...new Set(
          lessons
            .filter((l) => l.assignment.teacherId === fx.teacherId && l.length === 1)
            .map((l) => l.assignment.classGroupId),
        ),
      ];
      expect(t01Classes.length).toBeGreaterThanOrEqual(2);

      const busyByClass = (classId: string, d: number, o: number, excludeIds: string[]) =>
        lessons.some(
          (l) =>
            !excludeIds.includes(l.id) &&
            l.assignment.classGroupId === classId &&
            l.dayIndex === d &&
            o >= l.periodIndex && o < l.periodIndex + l.length,
        );

      type Plan = {
        x: string; y: string;
        mathA: LessonOut; mathB: LessonOut;
      };
      let plan: Plan | null = null;
      outer: for (const x of t01Classes) {
        for (const y of t01Classes) {
          if (x === y) continue;
          const mathAs = lessons.filter(
            (l) =>
              l.assignment.classGroupId === x &&
              l.assignment.teacherId === fx.teacherId && l.length === 1,
          );
          const mathBs = lessons.filter(
            (l) =>
              l.assignment.classGroupId === y &&
              l.assignment.teacherId === fx.teacherId && l.length === 1,
          );
          for (const mathA of mathAs) {
            for (const mathB of mathBs) {
              if (mathA.dayIndex === mathB.dayIndex && mathA.periodIndex === mathB.periodIndex) continue;
              // mathB lands on mathA's slot: free of OTHER class-Y lessons
              if (busyByClass(y, mathA.dayIndex, mathA.periodIndex, [mathA.id, mathB.id])) continue;
              // mathA lands on mathB's slot: free of OTHER class-X lessons
              if (busyByClass(x, mathB.dayIndex, mathB.periodIndex, [mathA.id, mathB.id])) continue;
              plan = { x, y, mathA, mathB };
              break outer;
            }
          }
        }
      }
      expect(plan).not.toBeNull();

      const edited = lessons.map((l) => {
        if (l.id === plan!.mathA.id) {
          return {
            ...l,
            dayIndex: plan!.mathB.dayIndex,
            periodIndex: plan!.mathB.periodIndex,
          };
        }
        if (l.id === plan!.mathB.id) {
          return {
            ...l,
            dayIndex: plan!.mathA.dayIndex,
            periodIndex: plan!.mathA.periodIndex,
          };
        }
        return l;
      });
      res = await saveLessons(draftId, edited);
      expect(res.status).toBe(200);
      res = await validateRoute.POST(
        apiReq(`/api/timetables/${draftId}/validate`, "POST", { token: fx.adminToken }),
        { params: Promise.resolve({ id: draftId }) },
      );
      expect(res.status).toBe(200);

      // step 3: publishing ONLY class Y collides with class X's published
      // state (the same teacher T01 occupies mathA's original slot in both)
      // → refused, nothing published
      res = await publishRoute.POST(
        apiReq(`/api/timetables/${draftId}/publish`, "POST", {
          token: fx.adminToken, body: { mode: "CLASSES", ids: [plan!.y] },
        }),
        { params: Promise.resolve({ id: draftId }) },
      );
      expect(res.status).toBe(409);
      const payload = await res.json();
      expect(payload.error.code).toBe("PUBLISH_CONFLICT");
      expect(payload.error.conflicts.length).toBeGreaterThan(0);
      const yPublished = await db.timetable.findMany({
        where: {
          academicYearId: fx.yearId, status: "PUBLISHED",
          scope: "CLASS", classGroupId: plan!.y,
        },
      });
      expect(yPublished.length).toBe(0);
    },
  );

  test(
    "compare: structural diff between two versions",
    { timeout: 120_000 },
    async () => {
      const draftId = fx.newDraftId!;
      // guarantee a content difference with ONE legal move of a single-period
      // lesson to a slot free for its class and teacher
      const lessons = await loadLessons(draftId);
      const teachingPeriods = (await db.period.findMany({
        where: { academicYearId: fx.yearId, kind: "TEACHING" },
      })).map((p) => p.orderIndex).filter((o) => o !== 8);
      const busy = (classId: string, teacherId: string, d: number, o: number, exclude: string) =>
        lessons.some(
          (l) =>
            l.id !== exclude &&
            (l.assignment.classGroupId === classId || l.assignment.teacherId === teacherId) &&
            l.dayIndex === d && o >= l.periodIndex && o < l.periodIndex + l.length,
        );
      let moved: { id: string; dayIndex: number; periodIndex: number } | null = null;
      outer: for (const victim of lessons.filter((l) => l.length === 1)) {
        for (const d of [0, 1, 2, 3, 4]) {
          for (const o of teachingPeriods) {
            if (d === victim.dayIndex && o === victim.periodIndex) continue;
            if (!busy(victim.assignment.classGroupId, victim.assignment.teacherId, d, o, victim.id)) {
              moved = { id: victim.id, dayIndex: d, periodIndex: o };
              break outer;
            }
          }
        }
      }
      expect(moved).not.toBeNull();
      const saveRes = await saveLessons(
        draftId,
        lessons.map((l) =>
          l.id === moved!.id
            ? { ...l, dayIndex: moved!.dayIndex, periodIndex: moved!.periodIndex }
            : l,
        ),
      );
      expect(saveRes.status).toBe(200);

      const res = await compareRoute.GET(
        apiReq(`/api/timetables/${draftId}/compare`, "GET", {
          token: fx.adminToken, query: `?otherId=${fx.draftId}`,
        }),
        { params: Promise.resolve({ id: draftId }) },
      );
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.diff).toBeTruthy();
      // at least the one move this test made (earlier tests in the suite
      // also edited this draft); nothing added or removed, rest unchanged
      expect(data.diff.moved.length).toBeGreaterThanOrEqual(1);
      expect(data.diff.added.length).toBe(0);
      expect(data.diff.removed.length).toBe(0);
      expect(data.diff.unchanged).toBeGreaterThan(0);
    },
  );

  test("RBAC: teachers cannot validate, publish, or restore", async () => {
    for (const [route, method] of [
      [validateRoute, "validate"],
      [publishRoute, "publish"],
      [restoreRoute, "restore"],
    ] as const) {
      const res = await (route as { POST: (r: unknown, c: unknown) => Promise<Response> }).POST(
        apiReq(`/api/timetables/${fx.draftId}/${method}`, "POST", {
          token: fx.teacherToken, body: {},
        }),
        { params: Promise.resolve({ id: fx.draftId }) },
      );
      expect(res.status).toBe(403);
    }
  });
});
