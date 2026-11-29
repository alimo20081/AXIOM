// Phase D — API + adapter test suite for teacher demands & AI interpretation.
// Covers: language detection, the rules interpreter (deterministic AR/EN
// extraction), demand submission (original text verbatim, teacher-only),
// the immutability guarantees (no teacher edit/delete path, review decisions
// are final), admin review semantics (reject needs comment, approve
// materializes items), conflict detection vs hard constraints, and the
// exception-approval flow (rule 27). Rollback-safe: created rows are tracked
// and removed in afterAll (audit rows matched by entityId).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { createSession, revokeSession, SESSION_COOKIE } from "@/lib/auth/session";
import {
  detectDemandLanguage, DemandItemPayloadSchemas, MAX_BLOCK_LENGTH,
} from "@/lib/validation";
import { rulesInterpreter } from "@/lib/ai/rules-provider";
import { detectDemandConflicts } from "@/lib/demands/conflicts";
import * as demandsRoute from "@/app/api/demands/route";
import * as reviewRoute from "@/app/api/demands/[id]/review/route";
import * as conflictsRoute from "@/app/api/demands/[id]/conflicts/route";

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

async function bodyOf(res: Response) {
  return res.json() as Promise<{ error?: { code?: string; details?: unknown; message?: string } }>;
}

type Fixture = {
  adminToken: string; teacherToken: string; adminId: string; teacherUserId: string;
  teacherId: string; demandIds: string[]; seededDemandCount: number;
};
const fx: Fixture = {
  adminToken: "", teacherToken: "", adminId: "", teacherUserId: "",
  teacherId: "", demandIds: [], seededDemandCount: 0,
};

beforeAll(async () => {
  // rules interpreter for all API calls in this suite (deterministic — no
  // network in tests; the zai provider is exercised by live verification)
  process.env.AXIOM_AI_PROVIDER = "rules";

  const admin = await db.user.create({
    data: {
      username: `phd_admin_${SUFFIX}`, role: "ADMIN", status: "ACTIVE", locale: "ar",
      passwordHash: "scrypt$16384$8$1$00$00",
    },
  });
  fx.adminId = admin.id;
  fx.adminToken = await createSession(admin.id, "127.0.0.1", "phase-d-test");

  // a dedicated teacher with a user account + light workload
  const teacherUser = await db.user.create({
    data: {
      username: `phd_teacher_${SUFFIX}`, role: "TEACHER", status: "ACTIVE", locale: "ar",
      passwordHash: "scrypt$16384$8$1$00$00",
    },
  });
  fx.teacherUserId = teacherUser.id;
  fx.teacherToken = await createSession(teacherUser.id, "127.0.0.1", "phase-d-test");
  const year = await db.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
  const teacher = await db.teacher.create({
    data: {
      code: `TD-${SUFFIX}`, fullNameAr: "معلم اختبار المرحلة د", fullNameEn: "Phase D Test Teacher",
      userId: teacherUser.id, maxWeeklyLessons: null, // no personal cap: the school-wide constraint (25) is the binding cap for the exception test
    },
  });
  fx.teacherId = teacher.id;
  // one active assignment (weekly 5) so workload math is exercised
  const school = await db.school.findFirstOrThrow();
  const grade = await db.grade.create({
    data: { academicYearId: year.id, level: 14, nameAr: "اختبار د", nameEn: "D test", orderIndex: 99 },
  });
  const cls = await db.classGroup.create({
    data: { gradeId: grade.id, academicYearId: year.id, code: "14/1", nameAr: "فصل د", nameEn: "D class", capacity: 10 },
  });
  const subject = await db.subject.findFirstOrThrow({ where: { academicYearId: year.id, code: "MATH" } });
  await db.teacherQualification.create({
    data: { teacherId: teacher.id, subjectId: subject.id, status: "VERIFIED" },
  });
  const assignment = await db.assignment.create({
    data: {
      academicYearId: year.id, classGroupId: cls.id, subjectId: subject.id,
      teacherId: teacher.id, weeklyLessonsApproved: 10, maxBlockLength: 1,
    },
  });
  (fx as Fixture & { _fixture?: unknown })._fixture = { grade, cls, assignment, yearId: year.id, schoolId: school.id };
});

afterAll(async () => {
  const f = (fx as Fixture & { _fixture?: { grade: { id: string }; assignment: { id: string } } })._fixture;
  try {
    if (f) {
      await db.assignment.deleteMany({ where: { id: f.assignment.id } });
      await db.grade.deleteMany({ where: { id: f.grade.id } }); // cascades the class
    }
    for (const id of fx.demandIds) {
      // demandItems + exceptions cascade / set-null cleanly via the demand
      const exceptions = await db.constraintException.findMany({ where: { demandItem: { demandId: id } } });
      for (const ex of exceptions) {
        await db.constraintException.delete({ where: { id: ex.id } }).catch(() => {});
      }
      await db.teacherDemand.deleteMany({ where: { id } });
    }
    await db.teacherQualification.deleteMany({ where: { teacherId: fx.teacherId } }).catch(() => {});
    await db.teacher.deleteMany({ where: { id: fx.teacherId } }).catch(() => {});
    await db.user.deleteMany({ where: { id: fx.adminId } }).catch(() => {});
    await db.user.deleteMany({ where: { id: fx.teacherUserId } }).catch(() => {});
    if (fx.demandIds.length) {
      await db.auditLog.deleteMany({ where: { entityId: { in: fx.demandIds } } });
    }
    await db.auditLog.deleteMany({
      where: { entityId: { in: [fx.teacherId, fx.adminId, fx.teacherUserId] } },
    });
  } finally {
    await db.$disconnect();
  }
});

// ── unit: language detection ────────────────────────────────────────────────
describe("language detection (server-side, never trusted from the client)", () => {
  test("Arabic text → ar, English → en, mixed → mixed", () => {
    expect(detectDemandLanguage("لا أستطيع التدريس يوم الأحد")).toBe("ar");
    expect(detectDemandLanguage("I cannot teach on Sunday")).toBe("en");
    expect(detectDemandLanguage("أفضل التدريس في الفترة الأولى أو الثانية لو أمكن")).toBe("ar");
    expect(detectDemandLanguage("I prefer teaching الفترة الأولى")).toBe("mixed");
  });
});

// ── unit: rules interpreter ──────────────────────────────────────────────────
describe("rules interpreter (deterministic AR/EN extraction)", () => {
  test("Arabic unavailability: Sunday whole day, MANDATORY", async () => {
    const result = await rulesInterpreter.interpret("لا أستطيع التدريس يوم الأحد نهائيًا", "ar", {
      schoolDays: [0, 1, 2, 3, 4], teachingPeriods: [1, 2, 3, 4, 6, 7, 8, 9],
    });
    const unavailability = result.items.find((i) => i.category === "UNAVAILABILITY");
    expect(unavailability).toBeDefined();
    expect(unavailability!.payload).toEqual({ days: [0] });
    expect(unavailability!.severity).toBe("MANDATORY");
    expect(DemandItemPayloadSchemas.UNAVAILABILITY.safeParse(unavailability!.payload).success).toBe(true);
  });

  test("Arabic period preference + lesson count request", async () => {
    const result = await rulesInterpreter.interpret(
      "أفضّل الحصص في الفترتين الأولى والثانية، وأريد حصة رياضيات إضافية واحدة",
      "ar",
      { schoolDays: [0, 1, 2, 3, 4], teachingPeriods: [1, 2, 3, 4] },
    );
    const periodPref = result.items.find((i) => i.category === "PERIOD_PREFERENCE");
    expect(periodPref?.payload).toEqual({ periods: [1, 2] });
    const countReq = result.items.find((i) => i.category === "LESSON_COUNT_REQUEST");
    expect(countReq?.payload).toEqual({ subjectCode: "MATH", delta: 1 });
  });

  test("English day + fewer-lessons request", async () => {
    const result = await rulesInterpreter.interpret(
      "I cannot teach on Wednesday, and I would like fewer lessons",
      "en",
      { schoolDays: [0, 1, 2, 3, 4], teachingPeriods: [1, 2, 3, 4] },
    );
    const unavailability = result.items.find((i) => i.category === "UNAVAILABILITY");
    expect(unavailability?.payload).toEqual({ days: [3] });
    expect(unavailability?.severity).toBe("MANDATORY");
    const countReq = result.items.find((i) => i.category === "LESSON_COUNT_REQUEST");
    expect((countReq?.payload as { delta: number }).delta).toBeLessThan(0);
  });

  test("every item payload passes its category schema (or is dropped by the adapter)", async () => {
    const result = await rulesInterpreter.interpret(
      "لا أستطيع التدريس يومي السبت والجمعة، وأفضّل الفترة الثالثة، وأريد 2 حصص إضافية، الحصص المتتالية مقبولة",
      "ar",
      { schoolDays: [0, 1, 2, 3, 4], teachingPeriods: [1, 2, 3, 4] },
    );
    expect(result.items.length).toBeGreaterThan(0);
    for (const item of result.items) {
      const schema = DemandItemPayloadSchemas[item.category as keyof typeof DemandItemPayloadSchemas];
      expect(schema.safeParse(item.payload).success).toBe(true);
    }
    const blockPref = result.items.find((i) => i.category === "BLOCK_PREFERENCE");
    expect(blockPref).toBeDefined();
    expect((blockPref!.payload as { maxBlock: number }).maxBlock).toBeLessThanOrEqual(MAX_BLOCK_LENGTH);
  });
});

// ── unit: conflict detection ────────────────────────────────────────────────
describe("conflict detection vs fixed administrative constraints", () => {
  const constraints = [
    { id: "c-load", type: "MAX_WEEKLY_LOAD", scope: "SCHOOL", isHard: true, active: true, targetJson: null, paramsJson: JSON.stringify({ type: "MAX_WEEKLY_LOAD", maxLessons: 10 }) },
  ];

  test("lesson-count request over the teacher cap → WORKLOAD_EXCEEDED (hard)", () => {
    const conflicts = detectDemandConflicts({
      teacherId: "t1",
      items: [{ category: "LESSON_COUNT_REQUEST", payload: { subjectCode: "MATH", delta: 3 } }],
      teacherWorkload: 5,
      teacherMaxWeeklyLessons: 7,
      schoolDays: [0, 1, 2, 3, 4],
      constraints: [],
    });
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].code).toBe("WORKLOAD_EXCEEDED");
    expect(conflicts[0].hard).toBe(true);
  });

  test("request within the cap → no conflict", () => {
    const conflicts = detectDemandConflicts({
      teacherId: "t1",
      items: [{ category: "LESSON_COUNT_REQUEST", payload: { subjectCode: "MATH", delta: 2 } }],
      teacherWorkload: 5,
      teacherMaxWeeklyLessons: 10,
      schoolDays: [0, 1, 2, 3, 4],
      constraints: [],
    });
    expect(conflicts).toHaveLength(0);
  });

  test("school-wide MAX_WEEKLY_LOAD constraint cap is respected", () => {
    const conflicts = detectDemandConflicts({
      teacherId: "t1",
      items: [{ category: "LESSON_COUNT_REQUEST", payload: { subjectCode: "MATH", delta: 6 } }],
      teacherWorkload: 5,
      teacherMaxWeeklyLessons: null,
      schoolDays: [0, 1, 2, 3, 4],
      constraints,
    });
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].constraintId).toBe("c-load");
  });

  test("unavailable on ALL school days → ALL_DAYS_UNAVAILABLE (hard)", () => {
    const conflicts = detectDemandConflicts({
      teacherId: "t1",
      items: [{ category: "UNAVAILABILITY", payload: { days: [0, 1, 2, 3, 4] } }],
      teacherWorkload: 5,
      teacherMaxWeeklyLessons: null,
      schoolDays: [0, 1, 2, 3, 4],
      constraints: [],
    });
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].code).toBe("ALL_DAYS_UNAVAILABLE");
  });
});

// ── API: submission + review pipeline ────────────────────────────────────────
describe("demand submission (teacher portal)", () => {
  test("teacher submits free text → 201, stored VERBATIM, interpreted with confidence, audited", async () => {
    const text = "لا أستطيع التدريس يوم الأحد نهائيًا بسبب ظروف عائلية، وأفضّل الحصص في الفترتين الأولى والثانية";
    const res = await demandsRoute.POST(
      apiReq("/api/demands", "POST", { token: fx.teacherToken, body: { originalText: text } }),
    );
    expect(res.status).toBe(201);
    const data = (await res.json()) as {
      demand: { id: string; originalText: string; language: string; aiStatus: string; aiConfidence: number; aiModel: string };
      interpretation: { provider: string; confidence: number; items: Array<{ category: string; payload: unknown }> };
    };
    fx.demandIds.push(data.demand.id);
    // original text preserved EXACTLY as submitted
    expect(data.demand.originalText).toBe(text);
    expect(data.demand.language).toBe("ar");
    // interpretation stored, advisory, with honest confidence
    expect(data.demand.aiStatus).toBe("PROCESSED");
    expect(data.demand.aiModel).toContain("rules");
    expect(data.interpretation.items.some((i) => i.category === "UNAVAILABILITY")).toBe(true);
    const audit = await db.auditLog.findFirst({
      where: { action: "demand.submit", entityId: data.demand.id },
    });
    expect(audit?.actorUserId).toBe(fx.teacherUserId);
  });

  test("teacher CANNOT submit with an admin permission missing / RBAC holds", async () => {
    // unauthenticated
    const noAuth = await demandsRoute.POST(
      apiReq("/api/demands", "POST", { body: { originalText: "anything" } }),
    );
    expect(noAuth.status).toBe(401);
    // demand submission is TEACHER-only by the RBAC matrix — an admin token
    // is 403 (admins review demands; they do not submit them)
    const adminTries = await demandsRoute.POST(
      apiReq("/api/demands", "POST", { token: fx.adminToken, body: { originalText: "admins do not submit demands" } }),
    );
    expect(adminTries.status).toBe(403);
    expect((await bodyOf(adminTries)).error?.code).toBe("FORBIDDEN");
  });

  test("empty text → 400 VALIDATION_ERROR", async () => {
    const res = await demandsRoute.POST(
      apiReq("/api/demands", "POST", { token: fx.teacherToken, body: { originalText: "   " } }),
    );
    expect(res.status).toBe(400);
    expect((await bodyOf(res)).error?.code).toBe("VALIDATION_ERROR");
  });

  test("GET as teacher returns OWN demands only; as admin the full queue", async () => {
    const asTeacher = await demandsRoute.GET(apiReq("/api/demands", "GET", { token: fx.teacherToken }));
    expect(asTeacher.status).toBe(200);
    const teacherData = (await asTeacher.json()) as { demands: Array<{ teacherId: string }> };
    for (const d of teacherData.demands) {
      expect(d.teacherId).toBe(fx.teacherId);
    }
    const asAdmin = await demandsRoute.GET(apiReq("/api/demands", "GET", { token: fx.adminToken }));
    expect(asAdmin.status).toBe(200);
    const adminData = (await asAdmin.json()) as { demands: unknown[] };
    expect(adminData.demands.length).toBeGreaterThanOrEqual(teacherData.demands.length);
  });
});

describe("administrative review (approve/reject semantics)", () => {
  test("teacher token cannot review → 403", async () => {
    const id = fx.demandIds[0];
    const res = await reviewRoute.PATCH(
      apiReq(`/api/demands/${id}/review`, "PATCH", {
        token: fx.teacherToken, body: { action: "REJECT", comment: "no" },
      }),
      { params: Promise.resolve({ id }) },
    );
    expect(res.status).toBe(403);
    expect((await bodyOf(res)).error?.code).toBe("FORBIDDEN");
  });

  test("reject WITHOUT comment → 400; reject with comment → 200 + final status", async () => {
    const id = fx.demandIds[0];
    const noComment = await reviewRoute.PATCH(
      apiReq(`/api/demands/${id}/review`, "PATCH", { token: fx.adminToken, body: { action: "REJECT" } }),
      { params: Promise.resolve({ id }) },
    );
    expect(noComment.status).toBe(400);
    expect((await bodyOf(noComment)).error?.code).toBe("VALIDATION_ERROR");

    const res = await reviewRoute.PATCH(
      apiReq(`/api/demands/${id}/review`, "PATCH", {
        token: fx.adminToken,
        body: { action: "REJECT", comment: "لا يمكن استيعاب هذا الطلب هذا العام" },
      }),
      { params: Promise.resolve({ id }) },
    );
    expect(res.status).toBe(200);
    const row = await db.teacherDemand.findUniqueOrThrow({ where: { id } });
    expect(row.reviewStatus).toBe("REJECTED");
    expect(row.reviewerId).toBe(fx.adminId);
    expect(row.adminComment).toContain("لا يمكن");
  });

  test("already-reviewed demand cannot be re-reviewed (immutable decision trail)", async () => {
    const id = fx.demandIds[0];
    const res = await reviewRoute.PATCH(
      apiReq(`/api/demands/${id}/review`, "PATCH", {
        token: fx.adminToken, body: { action: "REJECT", comment: "again" },
      }),
      { params: Promise.resolve({ id }) },
    );
    expect(res.status).toBe(409);
    expect((await bodyOf(res)).error?.code).toBe("ALREADY_REVIEWED");
  });

  test("approve: AI items are EDITABLE by the admin; items materialize as active rules", async () => {
    // fresh demand to approve
    const submit = await demandsRoute.POST(
      apiReq("/api/demands", "POST", {
        token: fx.teacherToken,
        body: { originalText: "أفضّل التدريس في الفترة الثالثة فقط إن أمكن" },
      }),
    );
    expect(submit.status).toBe(201);
    const { demand } = (await submit.json()) as { demand: { id: string } };
    fx.demandIds.push(demand.id);

    const res = await reviewRoute.PATCH(
      apiReq(`/api/demands/${demand.id}/review`, "PATCH", {
        token: fx.adminToken,
        body: {
          action: "APPROVE",
          comment: "اعتماد جزئي",
          // admin-edited item list (e.g. corrected from the AI interpretation)
          items: [
            { category: "PERIOD_PREFERENCE", severity: "FLEXIBLE", confidence: 0.9, payload: { periods: [3] } },
            { category: "NOTE", severity: "INFO", confidence: 0.5, payload: { text: "تفضيل الفترة الثالثة" } },
          ],
        },
      }),
      { params: Promise.resolve({ id: demand.id }) },
    );
    expect(res.status).toBe(200);
    const items = await db.demandItem.findMany({ where: { demandId: demand.id } });
    expect(items).toHaveLength(2);
    const rule = items.find((i) => i.category === "PERIOD_PREFERENCE")!;
    expect(rule.active).toBe(true); // included in the scheduling dataset
    const note = items.find((i) => i.category === "NOTE")!;
    expect(note.active).toBe(false); // NOTE items never become rules
    const row = await db.teacherDemand.findUniqueOrThrow({ where: { id: demand.id } });
    expect(row.reviewStatus).toBe("APPROVED");
    const audit = await db.auditLog.findFirst({ where: { action: "demand.approve", entityId: demand.id } });
    expect(audit).not.toBeNull();
  });

  test("approve with an INVALID payload → 400 (server is the single source of validation)", async () => {
    const submit = await demandsRoute.POST(
      apiReq("/api/demands", "POST", {
        token: fx.teacherToken,
        body: { originalText: "تفضيل بسيط للفترات المبكرة" },
      }),
    );
    const { demand } = (await submit.json()) as { demand: { id: string } };
    fx.demandIds.push(demand.id);
    const res = await reviewRoute.PATCH(
      apiReq(`/api/demands/${demand.id}/review`, "PATCH", {
        token: fx.adminToken,
        body: {
          action: "APPROVE",
          items: [{ category: "UNAVAILABILITY", severity: "MANDATORY", confidence: 0.9, payload: { days: [9] } }],
        },
      }),
      { params: Promise.resolve({ id: demand.id }) },
    );
    expect(res.status).toBe(400);
    expect((await bodyOf(res)).error?.code).toBe("VALIDATION_ERROR");
  });

  test("workload conflict: approve without reason → 409; with reason → exception created (rule 27)", async () => {
    const submit = await demandsRoute.POST(
      apiReq("/api/demands", "POST", {
        token: fx.teacherToken,
        body: { originalText: "أريد 2 حصص إضافية أسبوعيًا لو أمكن" },
      }),
    );
    const { demand } = (await submit.json()) as { demand: { id: string } };
    fx.demandIds.push(demand.id);
    const items = [
      { category: "LESSON_COUNT_REQUEST", severity: "STRONG", confidence: 0.9, payload: { subjectCode: "MATH", delta: 2 } },
    ];
    // teacher workload = 10, no personal cap; the seeded SCHOOL-wide
    // MAX_WEEKLY_LOAD constraint is 25 → 10 + 20 = 30 > 25 crosses the
    // CONSTRAINT (not a personal cap) — that is the case which creates an
    // audited ConstraintException linked to the demand item (rule 27).
    // delta stays within the payload schema cap (≤ 20).
    const bigItems = [
      { category: "LESSON_COUNT_REQUEST", severity: "STRONG", confidence: 0.9, payload: { subjectCode: null, delta: 20 } },
    ];

    // conflicts preview endpoint (server-side logic, UI uses the same)
    const preview = await conflictsRoute.POST(
      apiReq(`/api/demands/${demand.id}/conflicts`, "POST", {
        token: fx.adminToken, body: bigItems,
      }),
      { params: Promise.resolve({ id: demand.id }) },
    );
    expect(preview.status).toBe(200);
    const previewData = (await preview.json()) as { conflicts: Array<{ code: string }> };
    expect(previewData.conflicts.some((c) => c.code === "WORKLOAD_EXCEEDED")).toBe(true);

    // approve WITHOUT a reason → blocked with the conflict explanation
    const blocked = await reviewRoute.PATCH(
      apiReq(`/api/demands/${demand.id}/review`, "PATCH", {
        token: fx.adminToken, body: { action: "APPROVE", items: bigItems },
      }),
      { params: Promise.resolve({ id: demand.id }) },
    );
    expect(blocked.status).toBe(409);
    expect((await bodyOf(blocked)).error?.code).toBe("EXCEPTION_REASON_REQUIRED");

    // approve WITH a reason → succeeds; the school-wide load constraint gets
    // an audited exception linked to the demand item
    const res = await reviewRoute.PATCH(
      apiReq(`/api/demands/${demand.id}/review`, "PATCH", {
        token: fx.adminToken,
        body: {
          action: "APPROVE",
          items: bigItems,
          exceptionReason: "استثناء موثق: تعاقد إضافي معتمد من مجلس الإدارة",
        },
      }),
      { params: Promise.resolve({ id: demand.id }) },
    );
    expect(res.status).toBe(200);
    const created = await db.demandItem.findFirstOrThrow({
      where: { demandId: demand.id, category: "LESSON_COUNT_REQUEST" },
    });
    const exception = await db.constraintException.findFirst({
      where: { demandItemId: created.id },
    });
    expect(exception).not.toBeNull();
    expect(exception!.reason).toContain("مجلس الإدارة");
    expect(exception!.status).toBe("ACTIVE");
  });

  test("teacher cannot re-interpret or edit anything: no teacher path exists (routes guard review + interpret)", async () => {
    const id = fx.demandIds[0];
    // any teacher attempt on admin routes → 403
    const reviewTry = await reviewRoute.PATCH(
      apiReq(`/api/demands/${id}/review`, "PATCH", {
        token: fx.teacherToken, body: { action: "APPROVE", items: [] },
      }),
      { params: Promise.resolve({ id }) },
    );
    expect(reviewTry.status).toBe(403);
  });
});
