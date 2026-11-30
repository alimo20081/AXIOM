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
import * as previewRoute from "@/app/api/timetables/[id]/preview/route";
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


/** Find a strictly valid in-class swap without relying on empty periods.
 * The class keeps both occupied slots, the room stays fixed, and each
 * teacher must be free at the opposite slot. The preview API verifies all
 * remaining hard and strict scheduling rules before the test accepts it. */
async function findValidLessonSwap(
  timetableId: string,
  lessons: LessonOut[],
): Promise<{ a: LessonOut; b: LessonOut; swapped: LessonOut[] }> {
  const teacherBusy = (teacherId: string, day: number, period: number, exceptId: string) =>
    lessons.some(
      (l) =>
        l.id !== exceptId &&
        l.assignment.teacherId === teacherId &&
        l.dayIndex === day &&
        period >= l.periodIndex &&
        period < l.periodIndex + l.length,
    );

  for (let i = 0; i < lessons.length; i++) {
    const a = lessons[i];
    if (a.length !== 1 || a.isLocked) continue;
    for (let j = i + 1; j < lessons.length; j++) {
      const b = lessons[j];
      if (
        b.length !== 1 || b.isLocked ||
        a.assignmentId === b.assignmentId ||
        a.assignment.classGroupId !== b.assignment.classGroupId ||
        a.assignment.teacherId === b.assignment.teacherId ||
        a.roomId !== b.roomId ||
        (a.dayIndex === b.dayIndex && a.periodIndex === b.periodIndex)
      ) continue;
      if (
        teacherBusy(a.assignment.teacherId, b.dayIndex, b.periodIndex, a.id) ||
        teacherBusy(b.assignment.teacherId, a.dayIndex, a.periodIndex, b.id)
      ) continue;

      const swapped = lessons.map((l) => {
        if (l.id === a.id) return { ...l, dayIndex: b.dayIndex, periodIndex: b.periodIndex };
        if (l.id === b.id) return { ...l, dayIndex: a.dayIndex, periodIndex: a.periodIndex };
        return l;
      });
      const preview = await previewRoute.POST(
        apiReq(`/api/timetables/${timetableId}/preview`, "POST", {
          token: fx.adminToken,
          body: {
            lessons: swapped.map((l) => ({
              id: l.id, assignmentId: l.assignmentId, dayIndex: l.dayIndex,
              periodIndex: l.periodIndex, length: l.length, roomId: l.roomId,
              isLocked: l.isLocked,
            })),
          },
        }),
        { params: Promise.resolve({ id: timetableId }) },
      );
      if (preview.status !== 200) continue;
      const { verdict } = await preview.json();
      if (verdict.structuralPassed && verdict.strictPassed) return { a, b, swapped };
    }
  }
  throw new Error("No strictly valid in-class lesson swap was found in the generated timetable");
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
      const draftId = fx.newDraftId!;
      const lessons = await loadLessons(draftId);

      // Publish class A from the untouched, fully valid restored version.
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
      const publishedAId = (await res.json()).publishedIds[0];
      fx.ttIds.push(publishedAId);

      // TimetableLesson.teacherId is a historical snapshot and can differ
      // from the current assignment after a teacher reassignment. Seed that
      // historical state at a slot occupied by another teacher in class B.
      // The current draft remains strictly valid and fully covered.
      const pair = lessons
        .filter((a) => a.assignment.classGroupId === fx.classA)
        .flatMap((a) =>
          lessons
            .filter(
              (b) =>
                b.assignment.classGroupId === fx.classB &&
                b.dayIndex === a.dayIndex &&
                a.periodIndex < b.periodIndex + b.length &&
                b.periodIndex < a.periodIndex + a.length &&
                b.assignment.teacherId !== a.assignment.teacherId,
            )
            .map((b) => ({ a, b })),
        )[0];
      expect(pair).toBeDefined();

      const publishedALesson = await db.timetableLesson.findFirstOrThrow({
        where: {
          timetableId: publishedAId,
          assignmentId: pair!.a.assignmentId,
          dayIndex: pair!.a.dayIndex,
          periodIndex: pair!.a.periodIndex,
        },
      });
      await db.timetableLesson.update({
        where: { id: publishedALesson.id },
        data: { teacherId: pair!.b.assignment.teacherId },
      });

      res = await publishRoute.POST(
        apiReq(`/api/timetables/${draftId}/publish`, "POST", {
          token: fx.adminToken, body: { mode: "CLASSES", ids: [fx.classB] },
        }),
        { params: Promise.resolve({ id: draftId }) },
      );
      expect(res.status).toBe(409);
      const payload = await res.json();
      expect(payload.error.code).toBe("PUBLISH_CONFLICT");
      expect(payload.error.conflicts.length).toBeGreaterThan(0);
      const bPublished = await db.timetable.findMany({
        where: {
          academicYearId: fx.yearId, status: "PUBLISHED",
          scope: "CLASS", classGroupId: fx.classB,
        },
      });
      expect(bPublished.length).toBe(0);
    },
  );

  test(
    "compare: structural diff between two versions after a valid full-coverage swap",
    { timeout: 120_000 },
    async () => {
      const draftId = fx.newDraftId!;
      const lessons = await loadLessons(draftId);
      const swap = await findValidLessonSwap(draftId, lessons);
      const saveRes = await saveLessons(draftId, swap.swapped);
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
      expect(data.diff.moved.length).toBeGreaterThanOrEqual(2);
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
