// AXIOM — centralized lesson-set validation (Phase F; ADR-021).
//
// The ONE validation gate for every manual timetable mutation (preview and
// save use the same code path — the frontend can never bypass backend
// scheduling rules):
//   1. build a FRESH dataset from the database (no baseline locks — a draft
//      may unlock/move anything; locks are advisory pins for REGENERATION,
//      not manual-edit constraints);
//   2. run the TS canonical validator (src/lib/scheduling/semantics.ts —
//      weekly totals, block legality, class/teacher collisions);
//   3. run the PYTHON independent validator through the solver service
//      boundary (unavailability, room eligibility/availability/double
//      booking, hard admin constraints, exception scope);
//   4. merge the reports: errors = hard violations (refuse), warnings =
//      soft-constraint violations (visible, informational).
//
// DRAFT lessons may legitimately be INCOMPLETE while editing (an assignment
// not yet fully placed) — incomplete placements produce WEEKLY_TOTAL errors
// from the strict validators. For editor previews we therefore report both:
// the strict verdict (what stands between this draft and VALIDATED) and a
// structural verdict (collisions and illegal placements among the lessons
// that ARE placed). Saves accept structural validity only when explicitly
// allowed (drafts keep their unplaced work-in-progress; the VALIDATED
// transition requires the strict pass — see Phase G).

import { buildSolverDataset } from "@/lib/scheduling/dataset";
import { solveTransportValidate } from "@/lib/scheduling/solver-client";
import {
  findOverlaps,
  validateTimetableLessons,
  type LessonSpec,
} from "@/lib/scheduling/semantics";

export type LessonSetInput = {
  id?: string;
  assignmentId: string;
  dayIndex: number;
  periodIndex: number;
  length: number;
  roomId?: string | null;
  isLocked?: boolean;
  source?: string;
};

export type ValidationIssue = { code: string; message: string; entityIds?: string[] };

export type LessonSetVerdict = {
  /** strict: a complete, fully placed, collision-free, rule-compliant set */
  strictPassed: boolean;
  strictErrors: ValidationIssue[];
  /** structural: the PLACED lessons are individually legal + collision-free */
  structuralPassed: boolean;
  structuralErrors: ValidationIssue[];
  warnings: ValidationIssue[];
  /** dataset diagnostics that make the verdict moot (overloads etc.) */
  datasetErrors: ValidationIssue[];
  datasetWarnings: ValidationIssue[];
  /** assignment placement progress for the editor's unscheduled panel */
  placement: Array<{ assignmentId: string; required: number; placed: number }>;
};

function toSpec(l: LessonSetInput): LessonSpec {
  return {
    assignmentId: l.assignmentId,
    dayIndex: l.dayIndex,
    periodIndex: l.periodIndex,
    length: l.length,
    roomId: l.roomId,
    isLocked: l.isLocked,
  };
}

/** Validate a hypothetical lesson set for one academic year. Read-only. */
export async function validateLessonSet(
  academicYearId: string,
  lessons: LessonSetInput[],
): Promise<LessonSetVerdict> {
  const { dataset, errors: datasetErrors, warnings: datasetWarnings } =
    await buildSolverDataset({ academicYearId });

  const dsErrors: ValidationIssue[] = datasetErrors.map((e) => ({
    code: e.code, message: e.message, entityIds: e.entityIds,
  }));
  const dsWarnings: ValidationIssue[] = datasetWarnings.map((w) => ({
    code: w.code, message: w.message, entityIds: w.entityIds,
  }));

  const placement = dataset.assignments.map((a) => ({
    assignmentId: a.id,
    required: a.weeklyPeriods,
    placed: lessons
      .filter((l) => l.assignmentId === a.id)
      .reduce((s, l) => s + l.length, 0),
  }));

  if (dsErrors.length > 0) {
    return {
      strictPassed: false,
      strictErrors: dsErrors,
      structuralPassed: false,
      structuralErrors: [],
      warnings: [],
      datasetErrors: dsErrors,
      datasetWarnings: dsWarnings,
      placement,
    };
  }

  // teacher consistency: lessons inherit their teacher from the assignment
  // (swapping teachers = swapping the assignmentId — rule 13 stays airtight)
  const assignmentTeacher = new Map(dataset.assignments.map((a) => [a.id, a.teacherId]));

  // ── TS canonical validator (semantics.ts) ───────────────────────────────
  // ADR-011: validateTimetableLessons is defined per CLASS timetable — the
  // school-wide set is validated per class group (weekly totals, block
  // legality, class-internal collisions), then teacher and room collisions
  // are checked across the whole set with findOverlaps (the same canonical
  // overlap primitive the per-class validator uses).
  const assignmentClass = new Map(dataset.assignments.map((a) => [a.id, a.classId]));
  const tsErrors: ValidationIssue[] = [];

  const byClass = new Map<string, LessonSpec[]>();
  for (const l of lessons) {
    const cid = assignmentClass.get(l.assignmentId) ?? "unknown";
    const arr = byClass.get(cid) ?? [];
    arr.push(toSpec(l));
    byClass.set(cid, arr);
  }
  for (const [cid, classLessons] of byClass) {
    const classAssignments = dataset.assignments.filter(
      (a) => a.classId === cid || classLessons.some((l) => l.assignmentId === a.id),
    );
    const outcome = validateTimetableLessons(
      dataset.periods,
      classAssignments.map((a) => ({
        assignmentId: a.id,
        weeklyLessonsApproved: a.weeklyPeriods,
        maxBlockLength: a.maxBlockLength,
      })),
      classLessons,
    );
    for (const message of outcome.errors) {
      tsErrors.push({ code: "TS_VALIDATION", message });
    }
  }

  // teacher collisions across classes (and rooms) — canonical findOverlaps
  const byTeacher = new Map<string, LessonSpec[]>();
  for (const l of lessons) {
    const t = assignmentTeacher.get(l.assignmentId);
    if (!t) continue;
    const arr = byTeacher.get(t) ?? [];
    arr.push(toSpec(l));
    byTeacher.set(t, arr);
  }
  for (const [tid, arr] of byTeacher) {
    for (const o of findOverlaps(arr)) {
      tsErrors.push({
        code: "TS_TEACHER_COLLISION",
        message: `teacher collision day=${o.dayIndex} period=${o.orderIndex} teacher=${tid} (assignments ${o.a.assignmentId} and ${o.b.assignmentId})`,
        entityIds: [tid],
      });
    }
  }
  const byRoom = new Map<string, LessonSpec[]>();
  for (const l of lessons) {
    if (!l.roomId) continue;
    const arr = byRoom.get(l.roomId) ?? [];
    arr.push(toSpec(l));
    byRoom.set(l.roomId, arr);
  }
  for (const [rid, arr] of byRoom) {
    for (const o of findOverlaps(arr)) {
      tsErrors.push({
        code: "TS_ROOM_COLLISION",
        message: `room collision day=${o.dayIndex} period=${o.orderIndex} room=${rid} (assignments ${o.a.assignmentId} and ${o.b.assignmentId})`,
        entityIds: [rid],
      });
    }
  }

  // ── Python independent validator (full rule set) ───────────────────────
  const pyResult = await solveTransportValidate(dataset, lessons);
  const pyErrors: ValidationIssue[] =
    pyResult?.errors.map((e) => ({
      code: e.code,
      message: e.message,
      entityIds: (e as { entityIds?: string[] }).entityIds,
    })) ?? [];
  const pyWarnings: ValidationIssue[] =
    pyResult?.warnings.map((w) => ({
      code: w.code,
      message: w.message,
      entityIds: (w as { entityIds?: string[] }).entityIds,
    })) ?? [];

  const strictErrors = [...tsErrors, ...pyErrors];

  // structural verdict: among placed lessons — block legality + collisions.
  // The TS validator reports weekly-total errors separately; strip them for
  // the structural verdict but keep per-lesson placement errors.
  const structuralRelevant = strictErrors.filter(
    (e) =>
      !e.message.includes("weekly required periods") &&
      !e.code.startsWith("TS_WEEKLY") &&
      !(e.code === "WEEKLY_TOTAL"),
  );
  const teacherConsistency: ValidationIssue[] = [];
  for (const l of lessons) {
    const expected = assignmentTeacher.get(l.assignmentId);
    if (expected === undefined) {
      teacherConsistency.push({
        code: "UNKNOWN_ASSIGNMENT",
        message: `lesson references unknown assignment ${l.assignmentId}`,
      });
    }
  }

  return {
    strictPassed: strictErrors.length === 0 && teacherConsistency.length === 0,
    strictErrors: [...teacherConsistency, ...strictErrors],
    structuralPassed: structuralRelevant.length === 0 && teacherConsistency.length === 0,
    structuralErrors: [...teacherConsistency, ...structuralRelevant],
    warnings: pyWarnings,
    datasetErrors: dsErrors,
    datasetWarnings: dsWarnings,
    placement,
  };
}
