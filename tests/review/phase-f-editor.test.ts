// Phase F — manual editor API tests: the centralized mutation/validation
// pipeline (ADR-021). Real solver-generated draft, real python validator
// through the preview/save routes, real DB, real audit.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { createSession, revokeSession, SESSION_COOKIE } from "@/lib/auth/session";
import * as solverRunsRoute from "@/app/api/solver/runs/route";
import * as ttListRoute from "@/app/api/timetables/route";
import * as ttDetailRoute from "@/app/api/timetables/[id]/route";
import * as previewRoute from "@/app/api/timetables/[id]/preview/route";
import * as lessonsRoute from "@/app/api/timetables/[id]/lessons/route";

const BASE = "http://localhost:3000";
const SUFFIX = Math.random().toString(36).slice(2, 10);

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

const fx = {
  adminToken: "", teacherToken: "", adminId: "", teacherUserId: "",
  yearId: "", draftId: "", publishedId: "", checksum: "",
  runIds: [] as string[], ttIds: [] as string[], sessionTokens: [] as string[],
  existingLabels: new Set<string>(),
};

beforeAll(async () => {
  const year = await db.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
  fx.yearId = year.id;
  const admin = await db.user.create({
    data: {
      username: `w2f_admin_${SUFFIX}`, role: "ADMIN", status: "ACTIVE", locale: "ar",
      passwordHash: "scrypt$16384$8$1$00$00",
    },
  });
  const teacherUser = await db.user.create({
    data: {
      username: `w2f_teacher_${SUFFIX}`, role: "TEACHER", status: "ACTIVE", locale: "ar",
      passwordHash: "scrypt$16384$8$1$00$00",
    },
  });
  fx.adminId = admin.id;
  fx.teacherUserId = teacherUser.id;
  fx.adminToken = await createSession(admin.id, "127.0.0.1", "test");
  fx.teacherToken = await createSession(teacherUser.id, "127.0.0.1", "test");
  fx.sessionTokens.push(fx.adminToken, fx.teacherToken);

  // generate ONE real draft through the solver (small budget is plenty)
  const res = await solverRunsRoute.POST(
    apiReq("/api/solver/runs", "POST", {
      token: fx.adminToken, body: { maxTimeSeconds: 45 },
    }),
  );
  expect(res.status).toBe(200);
  const data = await res.json();
  expect(data.timetableId).toBeTruthy();
  fx.draftId = data.timetableId;
  fx.checksum = data.checksum;
  fx.runIds.push(data.runId);
  fx.ttIds.push(fx.draftId);
  // existing labels at generation time (label assertions must be robust
  // to pre-existing demo versions)
  const existing = await db.timetable.findMany({
    where: { academicYearId: fx.yearId, scope: "SCHOOL" },
    select: { versionLabel: true },
  });
  fx.existingLabels = new Set(existing.map((v) => v.versionLabel));
}, 300_000);

afterAll(async () => {
  // a PUBLISHED version created for the protection test is history: keep it?
  // No — it is a fixture; restore its status then delete normally.
  if (fx.publishedId) {
    await db.timetableLesson.deleteMany({ where: { timetableId: fx.publishedId } });
    await db.solverRun.updateMany({ where: { timetableId: fx.publishedId }, data: { timetableId: null } });
    await db.timetable.updateMany({ where: { parentTimetableId: fx.publishedId }, data: { parentTimetableId: null } });
    await db.timetable.deleteMany({ where: { id: fx.publishedId } });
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
    where: { actorUserId: fx.adminId, action: { in: ["solver.run", "timetable.lessons.save"] } },
  });
  for (const token of fx.sessionTokens) await revokeSession(token);
  await db.session.deleteMany({ where: { userId: { in: [fx.adminId, fx.teacherUserId] } } });
  await db.user.deleteMany({ where: { id: { in: [fx.adminId, fx.teacherUserId] } } });
}, 120_000);

type LessonIn = {
  id?: string;
  assignmentId: string;
  dayIndex: number;
  periodIndex: number;
  length: number;
  roomId: string | null;
  isLocked: boolean;
};

async function loadLessons(id: string) {
  const res = await ttDetailRoute.GET(
    apiReq(`/api/timetables/${id}`, "GET", { token: fx.adminToken }),
    { params: Promise.resolve({ id }) },
  );
  expect(res.status).toBe(200);
  const payload = await res.json();
  return payload.timetable.lessons as Array<{
    id: string; assignmentId: string; dayIndex: number; periodIndex: number;
    length: number; roomId: string | null; isLocked: boolean;
    assignment: { classGroupId: string; teacherId: string };
  }>;
}

type EditorLesson = Awaited<ReturnType<typeof loadLessons>>[number];

async function findValidLessonSwap(
  timetableId: string,
  lessons: EditorLesson[],
): Promise<{ a: EditorLesson; b: EditorLesson; swapped: EditorLesson[] }> {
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

      // The class remains occupied at exactly the same two slots. Keeping
      // the room fixed preserves room occupancy; teachers must be free at
      // the opposite slot. The preview endpoint verifies every remaining
      // hard and strict scheduling rule before the test accepts the swap.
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

describe("Phase F — editor APIs (centralized mutation pipeline)", () => {
  test("RBAC: teachers cannot preview or save; unauthenticated refused", async () => {
    const deniedPreview = await previewRoute.POST(
      apiReq(`/api/timetables/${fx.draftId}/preview`, "POST", {
        token: fx.teacherToken, body: { lessons: [] },
      }),
      { params: Promise.resolve({ id: fx.draftId }) },
    );
    expect(deniedPreview.status).toBe(403);

    const deniedSave = await lessonsRoute.PUT(
      apiReq(`/api/timetables/${fx.draftId}/lessons`, "PUT", {
        token: fx.teacherToken, body: { lessons: [], baseChecksum: fx.checksum },
      }),
      { params: Promise.resolve({ id: fx.draftId }) },
    );
    expect(deniedSave.status).toBe(403);

    const unauth = await ttListRoute.GET(apiReq("/api/timetables", "GET"));
    expect(unauth.status).toBe(401);
  });

  test(
    "preview: the solver-generated draft passes strict validation",
    { timeout: 120_000 },
    async () => {
      const lessons = await loadLessons(fx.draftId);
      const res = await previewRoute.POST(
        apiReq(`/api/timetables/${fx.draftId}/preview`, "POST", {
          token: fx.adminToken,
          body: {
            lessons: lessons.map((l) => ({
              id: l.id, assignmentId: l.assignmentId, dayIndex: l.dayIndex,
              periodIndex: l.periodIndex, length: l.length, roomId: l.roomId,
              isLocked: l.isLocked,
            })),
          },
        }),
        { params: Promise.resolve({ id: fx.draftId }) },
      );
      expect(res.status).toBe(200);
      const { verdict } = await res.json();
      expect(verdict.structuralPassed).toBe(true);
      expect(verdict.strictPassed).toBe(true);
      expect(verdict.datasetErrors).toEqual([]);
    },
  );

  test(
    "preview: an overlapping move produces structural errors (both validators)",
    { timeout: 120_000 },
    async () => {
      const lessons = await loadLessons(fx.draftId);
      // move the first lesson of class 4/1 onto another lesson of 4/1
      const cls = (await db.classGroup.findFirstOrThrow({
        where: { academicYearId: fx.yearId, code: "4/1" },
      })).id;
      const own = lessons.filter((l) =>
        (l as unknown as { assignment: { classGroupId: string } }).assignment?.classGroupId === cls,
      );
      // fall back to overlap across any two lessons of the same class via assignments
      const assignments = await db.assignment.findMany({
        where: { academicYearId: fx.yearId, classGroupId: cls },
        select: { id: true },
      });
      const ownIds = new Set(assignments.map((a) => a.id));
      const ownLessons = lessons.filter((l) => ownIds.has(l.assignmentId));
      expect(ownLessons.length).toBeGreaterThan(1);
      const target = ownLessons[0];
      const victim = ownLessons[1];
      const moved = lessons.map((l) =>
        l.id === victim.id
          ? { ...l, dayIndex: target.dayIndex, periodIndex: target.periodIndex }
          : l,
      );
      const res = await previewRoute.POST(
        apiReq(`/api/timetables/${fx.draftId}/preview`, "POST", {
          token: fx.adminToken,
          body: {
            lessons: moved.map((l) => ({
              id: l.id, assignmentId: l.assignmentId, dayIndex: l.dayIndex,
              periodIndex: l.periodIndex, length: l.length, roomId: l.roomId,
              isLocked: l.isLocked,
            })),
          },
        }),
        { params: Promise.resolve({ id: fx.draftId }) },
      );
      expect(res.status).toBe(200);
      const { verdict } = await res.json();
      expect(verdict.structuralPassed).toBe(false);
      expect(
        verdict.structuralErrors.some((e: { code: string }) =>
          e.code.includes("COLLISION")),
      ).toBe(true);
      expect(void own).toBeUndefined();
    },
  );

  test(
    "save: a legal full-coverage lesson swap persists; checksum rotates; audit written",
    { timeout: 120_000 },
    async () => {
      const lessons = await loadLessons(fx.draftId);
      const swap = await findValidLessonSwap(fx.draftId, lessons);
      const res = await lessonsRoute.PUT(
        apiReq(`/api/timetables/${fx.draftId}/lessons`, "PUT", {
          token: fx.adminToken,
          body: {
            lessons: swap.swapped.map((l) => ({
              id: l.id, assignmentId: l.assignmentId, dayIndex: l.dayIndex,
              periodIndex: l.periodIndex, length: l.length, roomId: l.roomId,
              isLocked: l.isLocked,
            })),
            baseChecksum: fx.checksum,
          },
        }),
        { params: Promise.resolve({ id: fx.draftId }) },
      );
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.timetable.id).toBe(fx.draftId);
      expect(data.verdict.structuralPassed).toBe(true);
      expect(data.verdict.strictPassed).toBe(true);
      expect(data.timetable.checksum).not.toBe(fx.checksum);

      const dbLessons = await db.timetableLesson.findMany({
        where: { timetableId: fx.draftId },
      });
      const movedA = dbLessons.find((l) => l.id === swap.a.id)!;
      const movedB = dbLessons.find((l) => l.id === swap.b.id)!;
      expect([movedA.dayIndex, movedA.periodIndex]).toEqual([swap.b.dayIndex, swap.b.periodIndex]);
      expect([movedB.dayIndex, movedB.periodIndex]).toEqual([swap.a.dayIndex, swap.a.periodIndex]);

      const tt = await db.timetable.findUniqueOrThrow({ where: { id: fx.draftId } });
      expect(tt.generatedBy).toBe("MANUAL");
      const audit = await db.auditLog.findFirst({
        where: { action: "timetable.lessons.save", entityId: fx.draftId },
      });
      expect(audit?.actorUserId).toBe(fx.adminId);
      fx.checksum = data.timetable.checksum;
    },
  );

  test("save: stale checksum → 409 CONCURRENT_MODIFICATION", async () => {
    const lessons = await loadLessons(fx.draftId);
    const res = await lessonsRoute.PUT(
      apiReq(`/api/timetables/${fx.draftId}/lessons`, "PUT", {
        token: fx.adminToken,
        body: {
          lessons: lessons.map((l) => ({
            id: l.id, assignmentId: l.assignmentId, dayIndex: l.dayIndex,
            periodIndex: l.periodIndex, length: l.length, roomId: l.roomId,
            isLocked: l.isLocked,
          })),
          baseChecksum: "stale-checksum",
        },
      }),
      { params: Promise.resolve({ id: fx.draftId }) },
    );
    expect(res.status).toBe(409);
    const data = await res.json();
    expect(data.error.code).toBe("CONCURRENT_MODIFICATION");
  });

  test(
    "save: structural violations are REFUSED (nothing persisted)",
    { timeout: 120_000 },
    async () => {
      const lessons = await loadLessons(fx.draftId);
      const assignments = await db.assignment.findMany({
        where: { academicYearId: fx.yearId, classGroupId: (await db.classGroup.findFirstOrThrow({ where: { academicYearId: fx.yearId, code: "4/1" } })).id },
        select: { id: true },
      });
      const ownIds = new Set(assignments.map((a) => a.id));
      const ownLessons = lessons.filter((l) => ownIds.has(l.assignmentId));
      // pick a target whose slot differs from the victim's (moving the victim
      // ONTO it must produce a real overlap)
      const victim = ownLessons[1];
      const target =
        ownLessons.find(
          (l) => l.id !== victim.id &&
            (l.dayIndex !== victim.dayIndex || l.periodIndex !== victim.periodIndex),
        ) ?? ownLessons[0];
      const res = await lessonsRoute.PUT(
        apiReq(`/api/timetables/${fx.draftId}/lessons`, "PUT", {
          token: fx.adminToken,
          body: {
            baseChecksum: fx.checksum,
            lessons: lessons.map((l) => {
              const isMoved = l.id === victim.id;
              return {
                id: l.id, assignmentId: l.assignmentId,
                dayIndex: isMoved ? target.dayIndex : l.dayIndex,
                periodIndex: isMoved ? target.periodIndex : l.periodIndex,
                length: l.length, roomId: l.roomId, isLocked: l.isLocked,
              };
            }),
          },
        }),
        { params: Promise.resolve({ id: fx.draftId }) },
      );
      expect(res.status).toBe(422);
      const data = await res.json();
      expect(data.error.code).toBe("VALIDATION_FAILED");
      // nothing persisted: the victim keeps its EXACT position
      const movedLesson = await db.timetableLesson.findFirstOrThrow({
        where: { id: victim.id },
      });
      expect(movedLesson.dayIndex).toBe(victim.dayIndex);
      expect(movedLesson.periodIndex).toBe(victim.periodIndex);
      expect(movedLesson.length).toBe(victim.length);
    },
  );

  test(
    "save: incomplete drafts allowed (strict errors reported, structural passes)",
    { timeout: 120_000 },
    async () => {
      const lessons = await loadLessons(fx.draftId);
      const res = await lessonsRoute.PUT(
        apiReq(`/api/timetables/${fx.draftId}/lessons`, "PUT", {
          token: fx.adminToken,
          body: {
            baseChecksum: fx.checksum,
            lessons: lessons.slice(0, lessons.length - 2).map((l) => ({
              id: l.id, assignmentId: l.assignmentId, dayIndex: l.dayIndex,
              periodIndex: l.periodIndex, length: l.length, roomId: l.roomId,
              isLocked: l.isLocked,
            })),
          },
        }),
        { params: Promise.resolve({ id: fx.draftId }) },
      );
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.verdict.structuralPassed).toBe(true);
      expect(data.verdict.strictPassed).toBe(false);
      expect(
        data.verdict.placement.filter(
          (p: { placed: number; required: number }) => p.placed < p.required,
        ).length,
      ).toBeGreaterThan(0);
      fx.checksum = data.timetable.checksum;
    },
  );

  test(
    "save: PUBLISHED history is protected (409, nothing mutated)",
    { timeout: 120_000 },
    async () => {
      // create a second draft, publish it directly via DB (publishing API is
      // Phase G — the protection itself is testable now), then attempt a save
      const res = await solverRunsRoute.POST(
        apiReq("/api/solver/runs", "POST", {
          token: fx.adminToken, body: { maxTimeSeconds: 45 },
        }),
      );
      expect(res.status).toBe(200);
      const data = await res.json();
      fx.publishedId = data.timetableId;
      fx.runIds.push(data.runId);
      await db.timetable.update({
        where: { id: fx.publishedId },
        data: { status: "PUBLISHED", publishedAt: new Date() },
      });
      const lessons = await loadLessons(fx.publishedId);
      const saveRes = await lessonsRoute.PUT(
        apiReq(`/api/timetables/${fx.publishedId}/lessons`, "PUT", {
          token: fx.adminToken,
          body: {
            baseChecksum: data.checksum,
            lessons: lessons.map((l) => ({
              id: l.id, assignmentId: l.assignmentId, dayIndex: l.dayIndex,
              periodIndex: l.periodIndex, length: l.length, roomId: l.roomId,
              isLocked: l.isLocked,
            })),
          },
        }),
        { params: Promise.resolve({ id: fx.publishedId }) },
      );
      expect(saveRes.status).toBe(409);
      const payload = await saveRes.json();
      expect(payload.error.code).toBe("PROTECTED_VERSION");
      // checksum unchanged — nothing was mutated
      const tt = await db.timetable.findUniqueOrThrow({ where: { id: fx.publishedId } });
      expect(tt.checksum).toBe(data.checksum);
    },
  );
});
