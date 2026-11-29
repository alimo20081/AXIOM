// AXIOM — POST /api/solver/runs (Phase E): generate a timetable through the
// REAL CP-SAT solver service boundary (ADR-003/020).
//
// Pipeline (ADR-016): authorizeRequest(timetable.generate) → assertSameOrigin
// → zod (SolverRunCreateSchema) → build the dataset (dataset.ts — the
// normative builder; dataset errors abort with 422 + explanations) →
// solveTimetable (HTTP service or python subprocess) → the solver's own
// independent validation must PASS before anything is persisted (E3) →
// persist a SCHOOL-scope DRAFT version + lessons + SolverRun row + audit
// inside ONE transaction. INFEASIBLE runs persist the SolverRun (result
// INFEASIBLE + bilingual explanation) with NO timetable.
//
// Partial regeneration (E6): scope CLASSES/GRADES + baselineTimetableId →
// out-of-scope and locked lessons are FIXED by the dataset builder; the
// successor draft records generatedBy=PARTIAL_REGEN + parentTimetableId +
// a server-side diff against the baseline in SolverRun.logJson.
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authorizeRequest, assertSameOrigin } from "@/lib/route-guards";
import { jsonError, parseJsonBody, auditTx } from "@/lib/api-helpers";
import { SolverRunCreateSchema } from "@/lib/validation";
import { buildSolverDataset } from "@/lib/scheduling/dataset";
import {
  solveTimetable,
  SolverUnavailableError,
  effectiveSolveBudget,
} from "@/lib/scheduling/solver-client";
import {
  placementsToLessons,
  createDraftTimetable,
  diffAgainstBaseline,
} from "@/lib/scheduling/versioning";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";
export const maxDuration = 900;

export async function POST(req: NextRequest) {
  const origin = assertSameOrigin(req);
  if (origin) return origin;
  const auth = await authorizeRequest(req, "timetable.generate");
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(req, SolverRunCreateSchema);
  if (!body.ok) return body.response;
  const input = body.data;

  // resolve the academic year
  const year = input.academicYearId
    ? await db.academicYear.findUnique({ where: { id: input.academicYearId } })
    : await db.academicYear.findFirst({ where: { isCurrent: true } });
  if (!year) return jsonError("YEAR_NOT_FOUND", 404);

  const regenScope = input.scope ?? { kind: "FULL" as const };

  // Deployment-aware solve budget (2026-11-28 incident fix): behind a proxy
  // with a ~60s request timeout (AXIOM_TRUSTED_ORIGINS deployments like the
  // preview gateway), a budget the gateway cannot deliver must be clamped
  // BEFORE solving, never accepted and then 502'd. The effective value is
  // recorded in paramsJson and returned in meta.
  const maxTimeSeconds = effectiveSolveBudget(input.maxTimeSeconds);

  // baseline validation (must exist when given)
  if (input.baselineTimetableId) {
    const baseline = await db.timetable.findUnique({
      where: { id: input.baselineTimetableId },
      select: { id: true, academicYearId: true },
    });
    if (!baseline || baseline.academicYearId !== year.id) {
      return jsonError("BASELINE_NOT_FOUND", 404);
    }
  }

  // 1) build the dataset (normative; carries locks + regen scope)
  const { dataset, errors: datasetErrors, warnings: datasetWarnings } =
    await buildSolverDataset({
      academicYearId: year.id,
      regenScope,
      baselineTimetableId: input.baselineTimetableId ?? null,
    });

  if (datasetErrors.length > 0) {
    // record the failed attempt honestly (audited), explain, refuse
    const run = await db.$transaction(async (tx) => {
      const created = await tx.solverRun.create({
        data: {
          academicYearId: year.id,
          scopeJson: JSON.stringify(regenScope),
          paramsJson: JSON.stringify({ requested: input, transport: null }),
          status: "FAILED",
          resultStatus: null,
          logJson: JSON.stringify({ datasetErrors, datasetWarnings }),
          requestedById: auth.user.id,
        },
      });
      await auditTx(tx, {
        action: "solver.run",
        actorUserId: auth.user.id,
        actorRole: auth.user.role,
        entityType: "solverRun",
        entityId: created.id,
        after: {
          outcome: "DATASET_ERRORS",
          scope: regenScope,
          datasetErrors: datasetErrors.map((e) => e.code),
        },
      });
      return created;
    });
    return NextResponse.json(
      {
        error: {
          code: "DATASET_ERRORS",
          message: "Scheduling is impossible with the current configuration — fix these first.",
          runId: run.id,
          datasetErrors,
          datasetWarnings,
        },
      },
      { status: 422 },
    );
  }

  // 2) warm-start hints: in-scope unlocked lessons of the baseline
  let hints: Array<{
    assignmentId: string;
    dayIndex: number;
    periodIndex: number;
    length: number;
    roomId: string | null;
  }> = [];
  if (input.baselineTimetableId) {
    const baselineLessons = await db.timetableLesson.findMany({
      where: { timetableId: input.baselineTimetableId, isLocked: false },
    });
    hints = baselineLessons.map((l) => ({
      assignmentId: l.assignmentId,
      dayIndex: l.dayIndex,
      periodIndex: l.periodIndex,
      length: l.length,
      roomId: l.roomId,
    }));
  }

  // 3) solve through the service boundary
  const t0 = Date.now();
  let solveResult: Awaited<ReturnType<typeof solveTimetable>>["result"];
  let transport: "http" | "subprocess" = "subprocess";
  try {
    const call = await solveTimetable(dataset, {
      workers: input.workers,
      seed: input.seed,
      maxTimeSeconds,
      hints,
    });
    solveResult = call.result;
    transport = call.transport;
  } catch (e) {
    if (e instanceof SolverUnavailableError) {
      await db.$transaction(async (tx) => {
        const created = await tx.solverRun.create({
          data: {
            academicYearId: year.id,
            scopeJson: JSON.stringify(regenScope),
            paramsJson: JSON.stringify({ requested: input, transport: null }),
            status: "FAILED",
            logJson: JSON.stringify({ transportError: e.message }),
            requestedById: auth.user.id,
          },
        });
        await auditTx(tx, {
          action: "solver.run",
          actorUserId: auth.user.id,
          actorRole: auth.user.role,
          entityType: "solverRun",
          entityId: created.id,
          after: { outcome: "SOLVER_UNAVAILABLE", message: e.message },
        });
      });
      return jsonError("SOLVER_UNAVAILABLE", 503, { message: e.message });
    }
    throw e;
  }
  const durationMs = Date.now() - t0;

  const paramsJson = JSON.stringify({
    requested: input,
    transport,
    ortoolsVersion: solveResult.meta.ortoolsVersion,
    workers: solveResult.meta.workers,
    seed: solveResult.meta.seed,
    maxTimeSeconds: solveResult.meta.maxTimeSeconds,
    phaseLimits: solveResult.meta.phaseLimits ?? {},
  });

  // 4) outcome handling
  if (solveResult.status === "INFEASIBLE") {
    const run = await db.$transaction(async (tx) => {
      const created = await tx.solverRun.create({
        data: {
          academicYearId: year.id,
          scopeJson: JSON.stringify(regenScope),
          paramsJson,
          status: "COMPLETED",
          resultStatus: "INFEASIBLE",
          durationMs,
          logJson: JSON.stringify({
            explanation: solveResult.explanation,
            datasetWarnings: solveResult.datasetWarnings,
          }),
          requestedById: auth.user.id,
        },
      });
      await auditTx(tx, {
        action: "solver.run",
        actorUserId: auth.user.id,
        actorRole: auth.user.role,
        entityType: "solverRun",
        entityId: created.id,
        after: { outcome: "INFEASIBLE", scope: regenScope },
      });
      return created;
    });
    return NextResponse.json({
      runId: run.id,
      status: "INFEASIBLE",
      explanation: solveResult.explanation,
      datasetWarnings: solveResult.datasetWarnings,
      meta: solveResult.meta,
    });
  }

  if (solveResult.status === "ERROR" || solveResult.status === "UNKNOWN") {
    const run = await db.$transaction(async (tx) => {
      const created = await tx.solverRun.create({
        data: {
          academicYearId: year.id,
          scopeJson: JSON.stringify(regenScope),
          paramsJson,
          status: solveResult.status === "ERROR" ? "FAILED" : "TIMEOUT",
          resultStatus: solveResult.status === "ERROR" ? null : "UNKNOWN",
          durationMs,
          logJson: JSON.stringify({
            validation: solveResult.validation,
            explanation: solveResult.explanation,
            datasetWarnings: solveResult.datasetWarnings,
          }),
          requestedById: auth.user.id,
        },
      });
      await auditTx(tx, {
        action: "solver.run",
        actorUserId: auth.user.id,
        actorRole: auth.user.role,
        entityType: "solverRun",
        entityId: created.id,
        after: { outcome: solveResult.status },
      });
      return created;
    });
    return NextResponse.json(
      {
        error: {
          code: solveResult.status === "ERROR" ? "SOLVER_ERROR" : "SOLVER_UNKNOWN",
          message:
            solveResult.status === "ERROR"
              ? "The solver reported an error — nothing was persisted."
              : "The solver hit its time limit without proving a solution — nothing was persisted.",
          runId: run.id,
          validation: solveResult.validation,
          explanation: solveResult.explanation,
        },
      },
      { status: 422 },
    );
  }

  // OPTIMAL / FEASIBLE — the E3 gate: the solver's own independent
  // validation must have PASSED (solveTimetable refuses to report otherwise,
  // but we check rather than trust: defense in depth).
  if (!solveResult.validation.passed) {
    const run = await db.$transaction(async (tx) => {
      const created = await tx.solverRun.create({
        data: {
          academicYearId: year.id,
          scopeJson: JSON.stringify(regenScope),
          paramsJson,
          status: "FAILED",
          durationMs,
          logJson: JSON.stringify({
            validation: solveResult.validation,
            note: "solver returned a solution that failed its own independent validator",
          }),
          requestedById: auth.user.id,
        },
      });
      await auditTx(tx, {
        action: "solver.run",
        actorUserId: auth.user.id,
        actorRole: auth.user.role,
        entityType: "solverRun",
        entityId: created.id,
        after: { outcome: "VALIDATION_FAILED" },
      });
      return created;
    });
    return NextResponse.json(
      {
        error: {
          code: "SOLVER_VALIDATION_FAILED",
          message: "The solver's solution failed independent validation — nothing was persisted.",
          runId: run.id,
          validation: solveResult.validation,
        },
      },
      { status: 500 },
    );
  }

  // persist: draft version + lessons + SolverRun + audit in ONE transaction
  const generatedBy = regenScope.kind === "FULL" ? "SOLVER" : "PARTIAL_REGEN";
  const assignments = await db.assignment.findMany({
    where: { academicYearId: year.id, status: "ACTIVE" },
    select: { id: true, academicYearId: true, teacherId: true },
  });
  const assignmentMap = new Map(assignments.map((a) => [a.id, a]));

  const { run, timetable } = await db.$transaction(async (tx) => {
    const lessons = placementsToLessons(
      solveResult.placements,
      assignmentMap,
      dataset.locks,
      generatedBy,
    );
    const draft = await createDraftTimetable(tx, {
      academicYearId: year.id,
      lessons,
      generatedBy,
      parentTimetableId: input.baselineTimetableId ?? null,
    });
    const diff = input.baselineTimetableId
      ? await diffAgainstBaseline(tx, input.baselineTimetableId, lessons)
      : null;
    const created = await tx.solverRun.create({
      data: {
        academicYearId: year.id,
        scopeJson: JSON.stringify(regenScope),
        paramsJson,
        status: "COMPLETED",
        resultStatus: solveResult.status,
        objectiveValue: solveResult.objective?.totalPenalty ?? null,
        softPenalty: solveResult.objective?.totalPenalty ?? null,
        durationMs,
        logJson: JSON.stringify({
          objective: solveResult.objective,
          validation: solveResult.validation,
          datasetWarnings: solveResult.datasetWarnings,
          baselineDiff: diff,
          solverMeta: solveResult.meta,
        }),
        timetableId: draft.id,
        requestedById: auth.user.id,
      },
    });
    await auditTx(tx, {
      action: "solver.run",
      actorUserId: auth.user.id,
      actorRole: auth.user.role,
      entityType: "solverRun",
      entityId: created.id,
      after: {
        outcome: solveResult.status,
        scope: regenScope,
        timetableId: draft.id,
        versionLabel: draft.versionLabel,
        lessons: lessons.length,
        fairnessM: solveResult.objective?.fairnessM ?? null,
        totalPenalty: solveResult.objective?.totalPenalty ?? null,
        diff: diff
          ? { added: diff.added.length, removed: diff.removed.length, moved: diff.moved.length, unchanged: diff.unchanged }
          : null,
      },
    });
    return { run: created, timetable: draft };
  });

  return NextResponse.json({
    runId: run.id,
    status: solveResult.status,
    timetableId: timetable.id,
    versionLabel: timetable.versionLabel,
    checksum: timetable.checksum,
    meta: solveResult.meta,
    objective: solveResult.objective,
    validation: solveResult.validation,
    datasetWarnings: solveResult.datasetWarnings,
  });
}

// GET /api/solver/runs?academicYearId=... — run history (admin)
export async function GET(req: NextRequest) {
  const auth = await authorizeRequest(req, "timetable.read");
  if (!auth.ok) return auth.response;
  const url = new URL(req.url);
  const yearId = url.searchParams.get("academicYearId");
  const year = yearId
    ? await db.academicYear.findUnique({ where: { id: yearId } })
    : await db.academicYear.findFirst({ where: { isCurrent: true } });
  if (!year) return jsonError("YEAR_NOT_FOUND", 404);
  const runs = await db.solverRun.findMany({
    where: { academicYearId: year.id },
    orderBy: { createdAt: "desc" },
    include: { timetable: { select: { id: true, versionLabel: true, status: true } } },
  });
  return NextResponse.json({ runs });
}
