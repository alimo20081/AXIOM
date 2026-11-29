// AXIOM — /api/demands (Phase D).
// GET  — demands list: TEACHER (demands.read.own) sees ONLY their own demands
//        (object-level authorization); ADMIN/SUPER_ADMIN (demands.review) sees
//        the full review queue with teacher, AI interpretation, items, reviewer.
// POST — teacher demand submission. The ORIGINAL TEXT is stored verbatim and
//        is NEVER editable by anyone (rule 17 — no teacher PATCH/DELETE route
//        exists for demands; admin edits apply to the STRUCTURED items during
//        review, never to the original text). Language is auto-detected
//        server-side. AI interpretation runs at submission time through the
//        provider-independent adapter (ADR-007) and is stored as an ADVISORY
//        structured candidate set with confidence indicators — it never becomes
//        an active scheduling rule without explicit administrative approval.
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authenticateRequest, authorizeUser, authorizeRequest, assertSameOrigin } from "@/lib/route-guards";
import { jsonError, parseJsonBody, prismaErrorResponse, auditTx } from "@/lib/api-helpers";
import { detectDemandLanguage, DemandSubmitSchema } from "@/lib/validation";
import { interpretDemand } from "@/lib/ai/adapter";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await authenticateRequest(req);
  if (!auth.ok) return auth.response;
  const { user } = auth;

  const isAdmin = user.role !== "TEACHER";
  const denied = authorizeUser(user, isAdmin ? "demands.review" : "demands.read.own");
  if (denied) return denied;

  const year = await db.academicYear.findFirst({ where: { isCurrent: true } });
  if (!year) return NextResponse.json({ demands: [] });

  if (isAdmin) {
    const demands = await db.teacherDemand.findMany({
      where: { academicYearId: year.id },
      orderBy: { submittedAt: "desc" },
      include: {
        teacher: { select: { id: true, code: true, fullNameAr: true, fullNameEn: true } },
        reviewer: { select: { username: true } },
        items: true,
      },
    });
    return NextResponse.json({ demands });
  }

  // teacher: own demands only (object-level authorization)
  const teacher = await db.teacher.findFirst({ where: { userId: user.id } });
  if (!teacher) return NextResponse.json({ demands: [] });
  const demands = await db.teacherDemand.findMany({
    where: { teacherId: teacher.id, academicYearId: year.id },
    orderBy: { submittedAt: "desc" },
    include: { items: true },
  });
  return NextResponse.json({ demands });
}

export async function POST(req: NextRequest) {
  const origin = assertSameOrigin(req);
  if (origin) return origin;
  const auth = await authorizeRequest(req, "demands.submit");
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(req, DemandSubmitSchema);
  if (!body.ok) return body.response;
  const { originalText } = body.data;

  const result = await db
    .$transaction(async (tx) => {
      const teacher = await tx.teacher.findFirst({ where: { userId: auth.user.id } });
      if (!teacher) {
        throw Object.assign(
          new Error("no teacher profile"),
          { response: jsonError("NO_TEACHER_PROFILE", 409, { message: "This account has no teacher profile." }) },
        );
      }
      const year = await tx.academicYear.findFirst({ where: { isCurrent: true } });
      if (!year) {
        throw Object.assign(
          new Error("no current year"),
          { response: jsonError("NO_CURRENT_YEAR", 409, { message: "No current academic year is set." }) },
        );
      }
      const demand = await tx.teacherDemand.create({
        data: {
          teacherId: teacher.id,
          academicYearId: year.id,
          originalText, // verbatim — never edited
          language: detectDemandLanguage(originalText),
          aiStatus: "NOT_PROCESSED",
          reviewStatus: "PENDING",
        },
      });
      await auditTx(tx, {
        action: "demand.submit",
        actorUserId: auth.user.id,
        actorRole: auth.user.role,
        entityType: "teacherDemand",
        entityId: demand.id,
        after: { length: originalText.length, language: demand.language, teacherCode: teacher.code },
      });
      return demand;
    })
    .catch((e: unknown) => {
      const mapped = prismaErrorResponse(e);
      return mapped ?? ((e as { response?: NextResponse }).response ?? null);
    });

  if (result instanceof NextResponse || result === null) {
    return result ?? jsonError("INTERNAL", 500);
  }

  // AI interpretation AFTER the demand row is durable (an AI outage must
  // never lose the teacher's original text; admin can re-run interpretation).
  let aiError: string | null = null;
  try {
    const [school, periods] = await Promise.all([
      db.school.findFirst(),
      db.period.findMany({
        where: { academicYearId: result.academicYearId, kind: "TEACHING" },
        orderBy: { orderIndex: "asc" },
      }),
    ]);
    const schoolDays: number[] = school ? JSON.parse(school.weekdaysJson) : [];
    const interpretation = await interpretDemand(result.originalText, result.language, {
      schoolDays,
      teachingPeriods: periods.map((p) => p.orderIndex),
    });
    await db.$transaction(async (tx) => {
      await tx.teacherDemand.update({
        where: { id: result.id },
        data: {
          aiInterpretationJson: JSON.stringify(interpretation),
          aiConfidence: interpretation.confidence,
          aiModel: `${interpretation.provider}:${interpretation.model}`,
          aiStatus: "PROCESSED",
        },
      });
      await auditTx(tx, {
        action: "demand.interpret",
        actorUserId: auth.user.id,
        actorRole: auth.user.role,
        entityType: "teacherDemand",
        entityId: result.id,
        after: { provider: interpretation.provider, items: interpretation.items.length, confidence: interpretation.confidence },
      });
    });
  } catch (e) {
    aiError = (e as Error).message;
    await db.teacherDemand
      .update({ where: { id: result.id }, data: { aiStatus: "ERROR" } })
      .catch(() => undefined);
    await db
      .$transaction(async (tx) => {
        await auditTx(tx, {
          action: "demand.interpret",
          actorUserId: auth.user.id,
          actorRole: auth.user.role,
          entityType: "teacherDemand",
          entityId: result.id,
          after: { status: "ERROR", error: aiError },
        });
      })
      .catch(() => undefined);
  }

  const stored = await db.teacherDemand.findUnique({ where: { id: result.id } });
  return NextResponse.json(
    {
      demand: stored,
      interpretation: stored?.aiInterpretationJson ? JSON.parse(stored.aiInterpretationJson) : null,
    },
    { status: 201 },
  );
}
