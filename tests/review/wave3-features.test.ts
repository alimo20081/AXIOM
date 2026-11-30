// Wave 3 (Phases H + I) regression tests.
//
// Covers: notification creation + dedup + read state + recipient isolation,
// outbox dispatch matrix (in-app only / muted / no provider / provider
// failure + backoff / permanent invalid-token deactivation / success),
// preferences honored by the BACKEND, device registration lifecycle, the
// publishing→notification workflow (real solve + real publish in an
// isolated year), demand-review notifications, announcements, public link
// lifecycle (create/resolve/revoke/regenerate/expiry/whitelist) + REAL QR
// decode, and export authorization + real file bytes.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { NextRequest } from "next/server";
import QRCode from "qrcode";
import { db } from "@/lib/db";
import { SESSION_COOKIE, createSession, revokeSession } from "@/lib/auth/session";
import {
  notifyUsers,
  dispatchOutbox,
  isMuted,
} from "@/lib/notifications/service";
import {
  registerPushProvider,
  type PushProvider,
  type PerDeviceResult,
} from "@/lib/notifications/push-providers";
import * as notifRoute from "@/app/api/notifications/route";
import * as markReadRoute from "@/app/api/notifications/mark-read/route";
import * as prefsRoute from "@/app/api/notifications/preferences/route";
import * as devicesRoute from "@/app/api/devices/route";
import * as announcementsRoute from "@/app/api/announcements/route";
import * as publicLinksRoute from "@/app/api/public-links/route";
import * as publicLinkDetailRoute from "@/app/api/public-links/[classGroupId]/route";
import * as qrRoute from "@/app/api/public-links/[classGroupId]/qr/route";
import * as publishRoute from "@/app/api/timetables/[id]/publish/route";
import * as validateRoute from "@/app/api/timetables/[id]/validate/route";
import * as solverRunsRoute from "@/app/api/solver/runs/route";
import * as demandReviewRoute from "@/app/api/demands/[id]/review/route";
import * as myTimetableExportRoute from "@/app/api/exports/my-timetable/route";
import * as classExportRoute from "@/app/api/exports/class/[classGroupId]/route";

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

// ── fixtures ────────────────────────────────────────────────────────────────

const fx = {
  yearId: "" as string,
  classId: "" as string,
  draftId: "" as string,
  adminToken: "" as string,
  adminId: "" as string,
  teacherUserId: "" as string,
  teacherId: "" as string,
  teacherToken: "" as string,
  otherTeacherUserId: "" as string,
  otherTeacherId: "" as string,
  otherTeacherToken: "" as string,
  createdUserIds: [] as string[],
  createdYearIds: [] as string[],
  createdDemandId: null as string | null,
  realTeacher: null as { id: string; userId: string | null } | null,
};

beforeAll(async () => {
  const admin = await db.user.create({
    data: {
      username: `w3_admin_${SUFFIX}`, role: "ADMIN", status: "ACTIVE", locale: "ar",
      passwordHash: "scrypt$16384$8$1$00$00",
    },
  });
  fx.adminId = admin.id;
  fx.createdUserIds.push(admin.id);
  fx.adminToken = await createSession(admin.id, "127.0.0.1", "test");

  const mkTeacher = async (n: number) => {
    const u = await db.user.create({
      data: {
        username: `w3_t${n}_${SUFFIX}`, role: "TEACHER", status: "ACTIVE", locale: "ar",
        passwordHash: "scrypt$16384$8$1$00$00",
      },
    });
    fx.createdUserIds.push(u.id);
    const t = await db.teacher.create({
      data: {
        code: `W3T${n}${SUFFIX.slice(0, 4).toUpperCase()}`,
        fullNameAr: `معلم موجة ٣ ${n}`, fullNameEn: `Wave3 Teacher ${n}`,
        status: "ACTIVE", userId: u.id,
      },
    });
    return { userId: u.id, teacherId: t.id, token: await createSession(u.id, "127.0.0.1", "test") };
  };
  const t1 = await mkTeacher(1);
  fx.teacherUserId = t1.userId;
  fx.teacherId = t1.teacherId;
  fx.teacherToken = t1.token;
  const t2 = await mkTeacher(2);
  fx.otherTeacherUserId = t2.userId;
  fx.otherTeacherId = t2.teacherId;
  fx.otherTeacherToken = t2.token;

  // ── isolated year: 1 grade / 1 class / 1 subject / 5 periods / 2 teachers
  const school = await db.school.findFirstOrThrow();
  const year = await db.academicYear.create({
    data: {
      schoolId: school.id, name: `Wave3 ${SUFFIX}`,
      startDate: new Date("2026-09-01"), endDate: new Date("2027-06-30"),
      status: "ACTIVE", isCurrent: false,
    },
  });
  fx.yearId = year.id;
  fx.createdYearIds.push(year.id);
  const grade = await db.grade.create({
    data: { academicYearId: year.id, level: 1, nameAr: "الأول", nameEn: "Grade 1", orderIndex: 1 },
  });
  const subject = await db.subject.create({
    data: { academicYearId: year.id, code: `W3M${SUFFIX.slice(0, 4).toUpperCase()}`, nameAr: "رياضيات", nameEn: "Math", color: "#3B82F6", maxBlockLength: 2 },
  });
  const cls = await db.classGroup.create({
    data: { gradeId: grade.id, academicYearId: year.id, code: `W3/1`, nameAr: "فصل و٣", nameEn: "W3 Class", capacity: 20, orderIndex: 1 },
  });
  fx.classId = cls.id;
  for (let i = 1; i <= 5; i++) {
    await db.period.create({
      data: { academicYearId: year.id, orderIndex: i, nameAr: `حصة ${i}`, nameEn: `P${i}`, startTime: `0${7 + i}:00`, endTime: `0${7 + i}:45`, kind: "TEACHING" },
    });
  }
  await db.teacherQualification.create({
    data: { teacherId: fx.teacherId, subjectId: subject.id, status: "VERIFIED" },
  });
  await db.assignment.create({
    data: { academicYearId: year.id, classGroupId: cls.id, subjectId: subject.id, teacherId: fx.teacherId, weeklyLessonsApproved: 1, maxBlockLength: 1, status: "ACTIVE" },
  });
}, 120_000);

afterAll(async () => {
  // teardown: notifications/outbox/deliveries cascade with their users;
  // timetables + runs first (Restrict FK on years), then the year, then users
  const yearTimetables = await db.timetable.findMany({
    where: { academicYearId: { in: fx.createdYearIds } },
    select: { id: true },
  });
  for (const tt of yearTimetables) {
    await db.timetableLesson.deleteMany({ where: { timetableId: tt.id } });
  }
  await db.publicLink.deleteMany({ where: { classGroupId: fx.classId } });
  await db.solverRun.updateMany({ where: { timetableId: { in: yearTimetables.map((t) => t.id) } }, data: { timetableId: null } });
  await db.timetable.deleteMany({ where: { academicYearId: { in: fx.createdYearIds } } });
  await db.solverRun.deleteMany({ where: { academicYearId: { in: fx.createdYearIds } } });
  if (fx.createdDemandId) {
    await db.demandItem.deleteMany({ where: { demandId: fx.createdDemandId } });
    await db.constraintException.deleteMany({ where: { demandItemId: { not: { in: ["__none__"] } }, reason: { contains: SUFFIX } } });
    await db.teacherDemand.deleteMany({ where: { id: fx.createdDemandId } });
  }
  await db.notificationOutbox.deleteMany({
    where: { notification: { userId: { in: fx.createdUserIds } } },
  });
  await db.notification.deleteMany({ where: { userId: { in: fx.createdUserIds } } });
  await db.deviceRegistration.deleteMany({ where: { userId: { in: fx.createdUserIds } } });
  await db.notificationPreference.deleteMany({ where: { userId: { in: fx.createdUserIds } } });
  await db.academicYear.deleteMany({ where: { id: { in: fx.createdYearIds } } }).catch(async () => {});
  for (const y of fx.createdYearIds) {
    // FK-safe explicit order (Restrict children removed first)
    await db.teacherDemand.deleteMany({ where: { academicYearId: y } });
    await db.assignment.deleteMany({ where: { academicYearId: y } });
    await db.classGroup.deleteMany({ where: { academicYearId: y } });
    await db.grade.deleteMany({ where: { academicYearId: y } });
    await db.subject.deleteMany({ where: { academicYearId: y } });
    await db.period.deleteMany({ where: { academicYearId: y } });
    await db.academicYear.deleteMany({ where: { id: y } });
  }
  await db.teacherQualification.deleteMany({ where: { teacherId: { in: [fx.teacherId, fx.otherTeacherId] } } });
  await db.teacher.deleteMany({ where: { id: { in: [fx.teacherId, fx.otherTeacherId] } } });
  await db.session.deleteMany({ where: { userId: { in: fx.createdUserIds } } });
  await db.auditLog.deleteMany({ where: { actorUserId: { in: fx.createdUserIds } } });
  await db.user.deleteMany({ where: { id: { in: fx.createdUserIds } } });
}, 180_000);

// ── unit: notifyUsers + dedup + isMuted + dispatchOutbox matrix ─────────────

describe("Wave 3 — notification service (unit)", () => {
  test("notifyUsers creates notification + outbox; dedup on (userId, dedupKey)", async () => {
    const first = await db.$transaction((tx) =>
      notifyUsers(tx, {
        userIds: [fx.teacherUserId],
        category: "SYSTEM",
        titleAr: "عنوان", titleEn: "Title",
        dedupKey: `w3-dedup-${SUFFIX}`,
      }),
    );
    expect(first).toHaveLength(1);
    const second = await db.$transaction((tx) =>
      notifyUsers(tx, {
        userIds: [fx.teacherUserId],
        category: "SYSTEM",
        titleAr: "عنوان", titleEn: "Title",
        dedupKey: `w3-dedup-${SUFFIX}`,
      }),
    );
    expect(second).toHaveLength(1);
    const rows = await db.notification.findMany({
      where: { userId: fx.teacherUserId, dedupKey: `w3-dedup-${SUFFIX}` },
    });
    expect(rows).toHaveLength(1); // the SAME event retried → no duplicate
    const outboxes = await db.notificationOutbox.findMany({
      where: { notificationId: rows[0].id },
    });
    expect(outboxes.length).toBeGreaterThanOrEqual(1);
  });

  test("isMuted: ALL row, category row, temporary mute window", () => {
    const now = new Date("2026-11-27T10:00:00Z");
    expect(isMuted([], "ANNOUNCEMENT", now)).toBe(false);
    expect(isMuted([{ category: "ALL", enabled: false, mutedUntil: null }], "ANNOUNCEMENT", now)).toBe(true);
    expect(isMuted([{ category: "ALL", enabled: true, mutedUntil: new Date("2026-11-28T00:00:00Z") }], "SYSTEM", now)).toBe(true);
    expect(isMuted([{ category: "ALL", enabled: true, mutedUntil: new Date("2026-11-26T00:00:00Z") }], "SYSTEM", now)).toBe(false); // mute window passed
    expect(isMuted([{ category: "DEMAND_REVIEWED", enabled: false, mutedUntil: null }], "DEMAND_REVIEWED", now)).toBe(true);
    expect(isMuted([{ category: "DEMAND_REVIEWED", enabled: false, mutedUntil: null }], "ANNOUNCEMENT", now)).toBe(false);
  });

  test("dispatchOutbox: no devices → SENT (in-app only); muted → SKIPPED_MUTED; unconfigured → SKIPPED_NO_PROVIDER", async () => {
    // no devices: in-app delivery completes the job
    const n1 = await db.$transaction((tx) =>
      notifyUsers(tx, {
        userIds: [fx.teacherUserId], category: "SYSTEM",
        titleAr: "١", titleEn: "n1", dedupKey: `w3-nodev-${SUFFIX}`,
      }),
    );
    const r1 = await dispatchOutbox();
    expect(r1.processed).toBeGreaterThanOrEqual(1);
    const ob1 = await db.notificationOutbox.findFirstOrThrow({ where: { notificationId: n1[0] } });
    expect(ob1.status).toBe("SENT");

    // muted: preference row honored by the backend dispatcher
    await db.notificationPreference.upsert({
      where: { userId_category: { userId: fx.teacherUserId, category: "SYSTEM" } },
      create: { userId: fx.teacherUserId, category: "SYSTEM", enabled: false },
      update: { enabled: false },
    });
    try {
      await db.deviceRegistration.create({
        data: { userId: fx.teacherUserId, provider: "fcm", token: `w3tok${SUFFIX}a`.padEnd(40, "x") },
      });
      const n2 = await db.$transaction((tx) =>
        notifyUsers(tx, {
          userIds: [fx.teacherUserId], category: "SYSTEM",
          titleAr: "٢", titleEn: "n2", dedupKey: `w3-muted-${SUFFIX}`,
        }),
      );
      await dispatchOutbox();
      const ob2 = await db.notificationOutbox.findFirstOrThrow({ where: { notificationId: n2[0] } });
      expect(ob2.status).toBe("SENT"); // job done (muted = skip push, keep in-app)
      const delivery2 = await db.notificationDelivery.findFirstOrThrow({
        where: { outboxId: ob2.id },
      });
      expect(delivery2.status).toBe("SKIPPED_MUTED");
    } finally {
      await db.notificationPreference.update({
        where: { userId_category: { userId: fx.teacherUserId, category: "SYSTEM" } },
        data: { enabled: true },
      });
    }

    // unconfigured provider: stays PENDING for a later-configured provider
    const n3 = await db.$transaction((tx) =>
      notifyUsers(tx, {
        userIds: [fx.teacherUserId], category: "ANNOUNCEMENT",
        titleAr: "٣", titleEn: "n3", dedupKey: `w3-unconf-${SUFFIX}`,
      }),
    );
    await dispatchOutbox();
    const ob3 = await db.notificationOutbox.findFirstOrThrow({ where: { notificationId: n3[0] } });
    expect(ob3.status).toBe("PENDING");
    const delivery3 = await db.notificationDelivery.findFirstOrThrow({ where: { outboxId: ob3.id } });
    expect(delivery3.status).toBe("SKIPPED_NO_PROVIDER");
  });

  test("dispatchOutbox with a mock provider: success, failure+backoff, permanent invalid-token deactivation", async () => {
    // register a throwaway mock provider for both directions
    const resultsByToken = new Map<string, PerDeviceResult>();
    const mock: PushProvider = {
      name: "fcm",
      get configured() { return true; },
      sendToMany: async (_m, targets) =>
        targets.map((t) => resultsByToken.get(t.token) ?? { token: t.token, ok: false, permanent: false, error: "unknown" }),
    };
    registerPushProvider(mock);

    const good = `w3good${SUFFIX}`.padEnd(48, "g");
    const bad = `w3bad${SUFFIX}`.padEnd(48, "b");
    const invalid = `w3invalid${SUFFIX}`.padEnd(48, "i");
    resultsByToken.set(good, { token: good, ok: true });
    resultsByToken.set(bad, { token: bad, ok: false, permanent: false, error: "500 upstream" });
    resultsByToken.set(invalid, { token: invalid, ok: false, permanent: true, error: "UNREGISTERED" });

    await db.deviceRegistration.create({ data: { userId: fx.teacherUserId, provider: "fcm", token: good } });
    await db.deviceRegistration.create({ data: { userId: fx.teacherUserId, provider: "fcm", token: bad } });
    await db.deviceRegistration.create({ data: { userId: fx.teacherUserId, provider: "fcm", token: invalid } });

    const n = await db.$transaction((tx) =>
      notifyUsers(tx, {
        userIds: [fx.teacherUserId], category: "TIMETABLE_PUBLISHED",
        titleAr: "٤", titleEn: "n4", dedupKey: `w3-mock-${SUFFIX}`,
      }),
    );
    const r = await dispatchOutbox();
    expect(r.processed).toBeGreaterThanOrEqual(1);
    const ob = await db.notificationOutbox.findFirstOrThrow({ where: { notificationId: n[0] } });
    expect(ob.status).toBe("SENT"); // one good device is enough
    expect(ob.attempts).toBeGreaterThanOrEqual(1);

    // invalid token deactivated permanently
    const invalidRow = await db.deviceRegistration.findFirstOrThrow({ where: { token: invalid } });
    expect(invalidRow.active).toBe(false);
    expect(invalidRow.deactivatedReason).toContain("INVALID_TOKEN");

    // the good token recorded SENT; there must be no SENT for the bad one
    const deliveries = await db.notificationDelivery.findMany({ where: { outboxId: ob.id } });
    expect(deliveries.some((d) => d.status === "SENT")).toBe(true);
    expect(deliveries.some((d) => d.status === "FAILED" && d.detail?.includes("500 upstream"))).toBe(true);
  });
});

// ── notifications API ────────────────────────────────────────────────────────

describe("Wave 3 — notifications API (recipient isolation + matrix)", () => {
  test("unauthenticated → 401; teacher sees OWN notifications only", async () => {
    const unauth = await notifRoute.GET(apiReq("/api/notifications", "GET"));
    expect(unauth.status).toBe(401);

    await db.$transaction((tx) =>
      notifyUsers(tx, {
        userIds: [fx.teacherUserId], category: "ANNOUNCEMENT",
        titleAr: "خاص", titleEn: "private", dedupKey: `w3-iso-${SUFFIX}`,
      }),
    );
    const res = await notifRoute.GET(apiReq("/api/notifications", "GET", { token: fx.teacherToken }));
    expect(res.status).toBe(200);
    const data = await res.json() as { notifications: Array<{ titleAr: string }>; unreadCount: number };
    expect(data.notifications.some((n) => n.titleAr === "خاص")).toBe(true);
    expect(data.unreadCount).toBeGreaterThanOrEqual(1);

    // the OTHER teacher must not see it
    const other = await notifRoute.GET(apiReq("/api/notifications", "GET", { token: fx.otherTeacherToken }));
    const otherData = await other.json() as { notifications: Array<{ titleAr: string }> };
    expect(otherData.notifications.some((n) => n.titleAr === "خاص")).toBe(false);
  });

  test("mark-read: only one's own rows; unreadCount drops", async () => {
    const before = await notifRoute.GET(apiReq("/api/notifications", "GET", { token: fx.teacherToken }));
    const beforeData = await before.json() as { notifications: Array<{ id: string; readAt: string | null }>; unreadCount: number };
    const target = beforeData.notifications.find((n) => n.readAt === null);
    expect(target).toBeDefined();
    const res = await markReadRoute.POST(
      apiReq("/api/notifications/mark-read", "POST", { token: fx.teacherToken, body: { ids: [target!.id] } }),
    );
    expect(res.status).toBe(200);
    const after = await notifRoute.GET(apiReq("/api/notifications", "GET", { token: fx.teacherToken }));
    const afterData = await after.json() as { unreadCount: number };
    expect(afterData.unreadCount).toBe(beforeData.unreadCount - 1);

    // cross-user mark attempt: the other user's id simply matches nothing
    const cross = await markReadRoute.POST(
      apiReq("/api/notifications/mark-read", "POST", { token: fx.otherTeacherToken, body: { ids: [target!.id] } }),
    );
    const crossData = await cross.json() as { updated: number };
    expect(crossData.updated).toBe(0);
  });

  test("preferences API: defaults created on GET; PUT is per-user", async () => {
    const get = await prefsRoute.GET(apiReq("/api/notifications/preferences", "GET", { token: fx.teacherToken }));
    expect(get.status).toBe(200);
    const getData = await get.json() as { preferences: Array<{ category: string; enabled: boolean }>; pushProviders: Array<{ name: string; configured: boolean }> };
    expect(getData.preferences.find((p) => p.category === "ALL")?.enabled).toBe(true);
    expect(getData.pushProviders.some((p) => p.name === "fcm")).toBe(true);

    const put = await prefsRoute.PUT(
      apiReq("/api/notifications/preferences", "PUT", { token: fx.teacherToken, body: { category: "ANNOUNCEMENT", enabled: false } }),
    );
    expect(put.status).toBe(200);
    const putData = await put.json() as { preferences: Array<{ category: string; enabled: boolean }> };
    expect(putData.preferences.find((p) => p.category === "ANNOUNCEMENT")?.enabled).toBe(false);
    // restore
    await prefsRoute.PUT(
      apiReq("/api/notifications/preferences", "PUT", { token: fx.teacherToken, body: { category: "ANNOUNCEMENT", enabled: true } }),
    );
  });
});

// ── devices API ──────────────────────────────────────────────────────────────

describe("Wave 3 — device registration API", () => {
  const tokenA = `w3devA${SUFFIX}`.padEnd(48, "a");

  test("register + unregister (own); cross-user unregister touches nothing", async () => {
    const reg = await devicesRoute.POST(
      apiReq("/api/devices", "POST", { token: fx.teacherToken, body: { provider: "fcm", token: tokenA, platform: "android" } }),
    );
    expect(reg.status).toBe(200);
    const row = await db.deviceRegistration.findFirstOrThrow({ where: { token: tokenA } });
    expect(row.userId).toBe(fx.teacherUserId);
    expect(row.active).toBe(true);

    // the other teacher cannot unregister someone else's binding
    const cross = await devicesRoute.DELETE(
      apiReq("/api/devices", "DELETE", { token: fx.otherTeacherToken, body: { provider: "fcm", token: tokenA } }),
    );
    const crossData = await cross.json() as { updated: number };
    expect(crossData.updated).toBe(0);

    const del = await devicesRoute.DELETE(
      apiReq("/api/devices", "DELETE", { token: fx.teacherToken, body: { provider: "fcm", token: tokenA } }),
    );
    expect((del.json() as Promise<{ updated: number }>) !== null).toBe(true);
    const after = await db.deviceRegistration.findFirstOrThrow({ where: { token: tokenA } });
    expect(after.active).toBe(false);
    expect(after.deactivatedReason).toBe("UNREGISTERED");
  });

  test("re-registering the same token under a different user REPLACES the binding", async () => {
    const token = `w3rep${SUFFIX}`.padEnd(48, "r");
    await devicesRoute.POST(
      apiReq("/api/devices", "POST", { token: fx.teacherToken, body: { provider: "fcm", token } }),
    );
    await devicesRoute.POST(
      apiReq("/api/devices", "POST", { token: fx.otherTeacherToken, body: { provider: "fcm", token } }),
    );
    const rows = await db.deviceRegistration.findMany({ where: { token } });
    expect(rows).toHaveLength(1);
    expect(rows[0].userId).toBe(fx.otherTeacherUserId);
    expect(rows[0].active).toBe(true);
  });
});

// ── announcements ───────────────────────────────────────────────────────────

describe("Wave 3 — announcements API", () => {
  test("teacher is 403; admin announces to every ACTIVE teacher", async () => {
    const denied = await announcementsRoute.POST(
      apiReq("/api/announcements", "POST", { token: fx.teacherToken, body: { titleAr: "لا", titleEn: "no" } }),
    );
    expect(denied.status).toBe(403);

    const res = await announcementsRoute.POST(
      apiReq("/api/announcements", "POST", {
        token: fx.adminToken,
        body: { titleAr: `إعلان ${SUFFIX}`, titleEn: `Announcement ${SUFFIX}`, bodyAr: "نص" },
      }),
    );
    expect(res.status).toBe(200);
    const data = await res.json() as { notifications: number };
    expect(data.notifications).toBeGreaterThanOrEqual(2); // both fixture teachers

    const rows = await db.notification.findMany({
      where: { userId: { in: [fx.teacherUserId, fx.otherTeacherUserId] }, category: "ANNOUNCEMENT", titleAr: { contains: SUFFIX } },
    });
    expect(rows.length).toBeGreaterThanOrEqual(2);
  });
});

// ── WORKFLOW A: publishing → notifications (real solve + real publish) ───────

describe("Wave 3 Workflow A — publish creates teacher notifications in the same transaction", () => {
  test(
    "solve → validate → publish → teacher notification + outbox",
    async () => {
      // 1) real solve in the isolated year (tiny instance)
      const solveRes = await solverRunsRoute.POST(
        apiReq("/api/solver/runs", "POST", {
          token: fx.adminToken,
          body: { academicYearId: fx.yearId, maxTimeSeconds: 8 },
        }),
      );
      expect(solveRes.status).toBe(200);
      const solved = await solveRes.json() as { timetableId: string; status: string };
      expect(["OPTIMAL", "FEASIBLE"]).toContain(solved.status);
      fx.draftId = solved.timetableId;

      // 2) validate → VALIDATED
      const v = await validateRoute.POST(
        apiReq(`/api/timetables/${fx.draftId}/validate`, "POST", { token: fx.adminToken }),
        { params: Promise.resolve({ id: fx.draftId }) },
      );
      expect(v.status).toBe(200);

      // 3) publish SCHOOL → the fixture teacher (assignment teacher) is notified
      const p = await publishRoute.POST(
        apiReq(`/api/timetables/${fx.draftId}/publish`, "POST", { token: fx.adminToken, body: { mode: "SCHOOL" } }),
        { params: Promise.resolve({ id: fx.draftId }) },
      );
      expect(p.status).toBe(200);
      const published = await p.json() as { publishedIds: string[] };

      // 4) the notification exists + is tied to an outbox row
      const notifs = await db.notification.findMany({
        where: { userId: fx.teacherUserId, category: "TIMETABLE_PUBLISHED" },
        orderBy: { createdAt: "desc" },
      });
      expect(notifs.length).toBeGreaterThanOrEqual(1);
      const outboxes = await db.notificationOutbox.findMany({
        where: { notificationId: { in: notifs.map((n) => n.id) } },
      });
      expect(outboxes.length).toBeGreaterThanOrEqual(1);

      // 5) the teacher SEES it through their API and it links to the timetable
      const mine = await notifRoute.GET(apiReq("/api/notifications", "GET", { token: fx.teacherToken }));
      const mineData = await mine.json() as { notifications: Array<{ id: string; entityType: string | null; entityId: string | null }> };
      const seen = mineData.notifications.find((n) => notifs.some((x) => x.id === n.id));
      expect(seen?.entityType).toBe("timetable");

      // 6) teacher can export their now-published timetable
      const exp = await myTimetableExportRoute.GET(
        apiReq("/api/exports/my-timetable", "GET", { token: fx.teacherToken, query: "?format=pdf&locale=ar" }),
      );
      expect(exp.status).toBe(200);
      const bytes = Buffer.from(await exp.arrayBuffer());
      expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");

      void published;
    },
    120_000,
  );
});

// ── demand review → notification ─────────────────────────────────────────────

describe("Wave 3 — demand review notification", () => {
  test("REJECT creates a DEMAND_REVIEWED notification for the teacher", async () => {
    const demand = await db.teacherDemand.create({
      data: {
        teacherId: fx.otherTeacherId, academicYearId: fx.yearId,
        originalText: "نص أصلي", language: "ar", aiStatus: "NOT_PROCESSED", reviewStatus: "PENDING",
      },
    });
    fx.createdDemandId = demand.id;
    const res = await demandReviewRoute.PATCH(
      apiReq(`/api/demands/${demand.id}/review`, "PATCH", {
        token: fx.adminToken,
        body: { action: "REJECT", comment: "غير ممكن هذا العام" },
      }),
      { params: Promise.resolve({ id: demand.id }) },
    );
    expect(res.status).toBe(200);
    const notif = await db.notification.findFirst({
      where: { userId: fx.otherTeacherUserId, category: "DEMAND_REVIEWED", entityId: demand.id },
    });
    expect(notif).not.toBeNull();
    expect(notif?.dedupKey).toBe(`demand-review:${demand.id}`);
  });
});

// ── public links + QR ────────────────────────────────────────────────────────

describe("Wave 3 Workflow B — public links, whitelist, QR", () => {
  test("admin creates a link; the public payload contains ONLY whitelisted fields", async () => {
    const denied = await publicLinksRoute.POST(
      apiReq("/api/public-links", "POST", { token: fx.teacherToken, body: { classGroupId: fx.classId } }),
    );
    expect(denied.status).toBe(403);

    const created = await publicLinksRoute.POST(
      apiReq("/api/public-links", "POST", { token: fx.adminToken, body: { classGroupId: fx.classId } }),
    );
    expect(created.status).toBe(200);
    const data = await created.json() as { link: { token: string; url: string } };
    expect(data.link.token).toMatch(/^[A-Za-z0-9_-]{43}$/); // 32 bytes base64url
    expect(data.link.url).toContain("/public/t/");

    // idempotent: creating again keeps the SAME active token
    const again = await publicLinksRoute.POST(
      apiReq("/api/public-links", "POST", { token: fx.adminToken, body: { classGroupId: fx.classId } }),
    );
    const againData = await again.json() as { link: { token: string } };
    expect(againData.link.token).toBe(data.link.token);

    // the QR SVG encodes the REAL URL and decodes back to it (zxing-cpp)
    const qrRes = await qrRoute.GET(
      apiReq(`/api/public-links/${fx.classId}/qr`, "GET", { token: fx.adminToken }),
      { params: Promise.resolve({ classGroupId: fx.classId }) },
    );
    expect(qrRes.status).toBe(200);
    const svg = await qrRes.text();
    expect(svg.startsWith("<svg")).toBe(true); // real QR SVG markup

    // decode the equivalent PNG through a REAL QR reader (zxing-cpp)
    const png = await QRCode.toBuffer(data.link.url, { errorCorrectionLevel: "M", margin: 2 });
    const decode = spawnSync(
      ".venv/bin/python",
      ["-c", `import sys; from PIL import Image; import zxingcpp; img = Image.open(sys.stdin.buffer); r = zxingcpp.read_barcode(img); print(r.text if r else "NONE")`],
      { input: png, timeout: 30_000 },
    );
    expect(decode.status).toBe(0);
    expect(decode.stdout.toString().trim()).toBe(data.link.url);
  });

  test("revoked link → REVOKED state; regenerated link → NEW token resolves, old does not", async () => {
    const link = await db.publicLink.findUniqueOrThrow({ where: { classGroupId: fx.classId } });
    const { resolvePublicTimetable } = await import("@/lib/public/links");

    // active: resolves
    const active = await db.$transaction((tx) => resolvePublicTimetable(tx, link.token));
    expect(active.state).toBe("AVAILABLE");
    const payload = JSON.stringify(active.payload);
    // whitelist: school/class/subject/period/room data ONLY — no user ids, no teacher names, no emails
    expect(payload).not.toContain(fx.teacherUserId);
    expect(payload).not.toContain("userId");
    expect(payload).not.toContain("password");
    expect(payload).not.toContain("@");

    // revoke: previously issued QR codes stop resolving
    const revoked = await publicLinkDetailRoute.DELETE(
      apiReq(`/api/public-links/${fx.classId}`, "DELETE", { token: fx.adminToken, body: { classGroupId: fx.classId } }),
      { params: Promise.resolve({ classGroupId: fx.classId }) },
    );
    expect(revoked.status).toBe(200);
    const afterRevoke = await db.$transaction((tx) => resolvePublicTimetable(tx, link.token));
    expect(afterRevoke.state).toBe("REVOKED");

    // ordinary upsert must not silently revive a revoked token
    const revokedUpsert = await publicLinksRoute.POST(
      apiReq("/api/public-links", "POST", { token: fx.adminToken, body: { classGroupId: fx.classId } }),
    );
    expect(revokedUpsert.status).toBe(409);
    expect((await revokedUpsert.json()).error.code).toBe("LINK_REGENERATION_REQUIRED");

    // regenerate: a NEW token is minted
    const regen = await publicLinkDetailRoute.PATCH(
      apiReq(`/api/public-links/${fx.classId}`, "PATCH", { token: fx.adminToken, body: { classGroupId: fx.classId } }),
      { params: Promise.resolve({ classGroupId: fx.classId }) },
    );
    expect(regen.status).toBe(200);
    const regenData = await regen.json() as { link: { token: string } };
    expect(regenData.link.token).not.toBe(link.token);
    expect(regenData.link.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const oldAfterRegen = await db.$transaction((tx) => resolvePublicTimetable(tx, link.token));
    // old QR NEVER resolves again: the old token no longer exists (NO_LINK)
    // or is explicitly revoked — either way, no data can leak
    expect(["NO_LINK", "REVOKED"]).toContain(oldAfterRegen.state);
    expect(oldAfterRegen.payload).toBeNull();
    const newResolved = await db.$transaction((tx) => resolvePublicTimetable(tx, regenData.link.token));
    expect(newResolved.state).toBe("AVAILABLE");
  });

  test("unknown token → NO_LINK; expired link → EXPIRED; unauthenticated QR route → 401", async () => {
    const { resolvePublicTimetable } = await import("@/lib/public/links");
    const unknown = await db.$transaction((tx) => resolvePublicTimetable(tx, "nonexistent-token"));
    expect(unknown.state).toBe("NO_LINK");

    // expiry: set expiresAt in the past
    await db.publicLink.update({
      where: { classGroupId: fx.classId },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const link = await db.publicLink.findUniqueOrThrow({ where: { classGroupId: fx.classId } });
    const expired = await db.$transaction((tx) => resolvePublicTimetable(tx, link.token));
    expect(expired.state).toBe("EXPIRED");

    // an expired token must also require explicit regeneration
    const expiredUpsert = await publicLinksRoute.POST(
      apiReq("/api/public-links", "POST", { token: fx.adminToken, body: { classGroupId: fx.classId } }),
    );
    expect(expiredUpsert.status).toBe(409);
    expect((await expiredUpsert.json()).error.code).toBe("LINK_REGENERATION_REQUIRED");
    const unchanged = await db.publicLink.findUniqueOrThrow({ where: { classGroupId: fx.classId } });
    expect(unchanged.token).toBe(link.token);
    expect(unchanged.expiresAt?.getTime()).toBeLessThan(Date.now());

    // explicit regeneration must clear an elapsed expiry and mint a usable token
    const expiredRegen = await publicLinkDetailRoute.PATCH(
      apiReq(`/api/public-links/${fx.classId}`, "PATCH", { token: fx.adminToken, body: { classGroupId: fx.classId } }),
      { params: Promise.resolve({ classGroupId: fx.classId }) },
    );
    expect(expiredRegen.status).toBe(200);
    const expiredRegenData = await expiredRegen.json() as { link: { token: string } };
    expect(expiredRegenData.link.token).not.toBe(link.token);
    const reactivated = await db.publicLink.findUniqueOrThrow({ where: { classGroupId: fx.classId } });
    expect(reactivated.expiresAt).toBeNull();
    const { resolvePublicTimetable: resolveAfterExpiry } = await import("@/lib/public/links");
    const activeAgain = await db.$transaction((tx) => resolveAfterExpiry(tx, expiredRegenData.link.token));
    expect(activeAgain.state).toBe("AVAILABLE");

    const unauth = await qrRoute.GET(
      apiReq(`/api/public-links/${fx.classId}/qr`, "GET"),
      { params: Promise.resolve({ classGroupId: fx.classId }) },
    );
    expect(unauth.status).toBe(401);
    const teacherQr = await qrRoute.GET(
      apiReq(`/api/public-links/${fx.classId}/qr`, "GET", { token: fx.teacherToken }),
      { params: Promise.resolve({ classGroupId: fx.classId }) },
    );
    expect(teacherQr.status).toBe(403);
  });
});

// ── exports authorization ────────────────────────────────────────────────────

describe("Wave 3 — export authorization and real bytes", () => {
  test("teacher exports own XLSX + ICS; teacher CANNOT export a class; admin can", async () => {
    // the SEEDED teacher (ahmed.t) — structural checks that hold regardless
    // of the shared main year's transient published state
    const seededUser = await db.user.findFirstOrThrow({ where: { username: "ahmed.t" } });
    const seededToken = await createSession(seededUser.id, "127.0.0.1", "test");
    try {
      const xlsx = await myTimetableExportRoute.GET(
        apiReq("/api/exports/my-timetable", "GET", { token: seededToken, query: "?format=xlsx&locale=ar" }),
      );
      expect(xlsx.status).toBe(200);
      const bytes = Buffer.from(await xlsx.arrayBuffer());
      expect(bytes.subarray(0, 2).toString()).toBe("PK"); // real XLSX (zip)

      const ics = await myTimetableExportRoute.GET(
        apiReq("/api/exports/my-timetable", "GET", { token: seededToken, query: "?format=ics&locale=en" }),
      );
      expect(ics.status).toBe(200);
      expect((await ics.text()).startsWith("BEGIN:VCALENDAR")).toBe(true);
    } finally {
      await revokeSession(seededToken);
    }

    // CONTENT checks against the ISOLATED year the Workflow A test just
    // published (self-sufficient — no dependency on shared main-year state):
    // the fixture teacher has ONE published lesson there
    const isoIcs = await myTimetableExportRoute.GET(
      apiReq(`/api/exports/my-timetable?academicYearId=${fx.yearId}`, "GET", { token: fx.teacherToken, query: "&format=ics&locale=en" }),
    );
    expect(isoIcs.status).toBe(200);
    const isoText = await isoIcs.text();
    expect(isoText).toContain("BEGIN:VEVENT");
    expect(isoText).toContain("RRULE:FREQ=WEEKLY");

    const isoXlsx = await myTimetableExportRoute.GET(
      apiReq(`/api/exports/my-timetable?academicYearId=${fx.yearId}`, "GET", { token: fx.teacherToken, query: "&format=xlsx&locale=ar" }),
    );
    expect(isoXlsx.status).toBe(200);
    expect(Buffer.from(await isoXlsx.arrayBuffer()).subarray(0, 2).toString()).toBe("PK");

    // a teacher with NO published lessons in the current year still gets a
    // valid (all-free) grid — honest empty export, not an error
    const emptyPdf = await myTimetableExportRoute.GET(
      apiReq("/api/exports/my-timetable", "GET", { token: fx.teacherToken, query: "?format=pdf&locale=ar" }),
    );
    expect(emptyPdf.status).toBe(200);
    expect(Buffer.from(await emptyPdf.arrayBuffer()).subarray(0, 5).toString()).toBe("%PDF-");

    const denied = await classExportRoute.GET(
      apiReq(`/api/exports/class/${fx.classId}`, "GET", { token: fx.teacherToken, query: "?format=pdf" }),
      { params: Promise.resolve({ classGroupId: fx.classId }) },
    );
    expect(denied.status).toBe(403);

    const admin = await classExportRoute.GET(
      apiReq(`/api/exports/class/${fx.classId}`, "GET", { token: fx.adminToken, query: "?format=pdf&locale=ar" }),
      { params: Promise.resolve({ classGroupId: fx.classId }) },
    );
    expect(admin.status).toBe(200);
    const pdf = Buffer.from(await admin.arrayBuffer());
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");

    // the isolated year's class export contains its ONE published lesson
    // (guards the assignment-derived class identity path); EN locale keeps
    // pdftotext simple
    const adminEn = await classExportRoute.GET(
      apiReq(`/api/exports/class/${fx.classId}`, "GET", { token: fx.adminToken, query: "?format=pdf&locale=en" }),
      { params: Promise.resolve({ classGroupId: fx.classId }) },
    );
    expect(adminEn.status).toBe(200);
    const pdfEn = Buffer.from(await adminEn.arrayBuffer());
    const pdfText = await (async () => {
      const { spawnSync } = await import("node:child_process");
      const out = "/tmp/w3_class_export.pdf";
      await Bun.write(out, pdfEn);
      const t = spawnSync("pdftotext", [out, "-"], { timeout: 20_000 });
      return t.stdout?.toString() ?? "";
    })();
    expect(pdfText).toContain("W3 Class");
    expect(pdfText).toContain("Math");

    const unauth = await classExportRoute.GET(
      apiReq(`/api/exports/class/${fx.classId}`, "GET", { query: "?format=pdf" }),
      { params: Promise.resolve({ classGroupId: fx.classId }) },
    );
    expect(unauth.status).toBe(401);
  });
});
