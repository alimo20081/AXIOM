// AXIOM — scheduling dataset builder (Phase E, E1 — ADR-020).
//
// THE normative bridge between the database and the CP-SAT solver. It
// materializes everything the solver needs into ONE typed JSON dataset and
// refuses to hide configuration problems: dataset ERRORS abort a solve with a
// human-readable explanation; dataset WARNINGS are carried alongside the
// result so the admin sees them (e.g. an availability entry referencing a
// period index that no longer exists — flagged, not silently dropped).
//
// Canonical semantics (ADR-011 + Wave 2 plan E1):
//   * weekly REQUIRED teaching periods = Assignment.weeklyLessonsApproved;
//   * a lesson SESSION = one block of 1..4 consecutive TEACHING periods;
//   * Σ lesson.length per assignment == weeklyLessonsApproved (periods, not rows);
//   * teacher unavailability is HARD and comes from three sources:
//     Teacher.availabilityJson, approved MANDATORY UNAVAILABILITY demand
//     items, and FORBIDDEN_SLOT constraints covering the teacher;
//   * teacher PREFERENCES are SOFT and come from approved STRONG/FLEXIBLE
//     demand items (weight STRONG=10, FLEXIBLE=3);
//   * LESSON_COUNT_REQUEST items are NOT solver input — the solver must
//     satisfy weeklyLessonsApproved exactly; the admin materializes approved
//     count changes by editing the assignment (Phase C screen). They are
//     surfaced as dataset notes for the solver UI.
//   * room candidates per assignment (priority order):
//     requiredRoomId (fixed) → eligible active rooms for the subject
//     (requiresSpecialRoom) → preferred/default room (soft stay-in-room),
//     with MANDATORY_ROOM constraints intersecting the candidate set;
//   * administrative constraints are pre-resolved in TypeScript (the single
//     source of the applicability matrix) into concrete application sets;
//     ACTIVE ConstraintExceptions remove the affected targets from those
//     sets — never anything broader.
//   * locks: locked lessons of the warm-start baseline are FIXED for the
//     solver; out-of-scope lessons of a partial regeneration are fixed too.

import { createHash } from "node:crypto";
import { db } from "@/lib/db";

// ── dataset types (mirrored by solver/contract.py — keep in sync) ──────────

export const DEMAND_WEIGHT_STRONG = 10;
export const DEMAND_WEIGHT_FLEXIBLE = 3;

export type DatasetPeriod = { orderIndex: number; kind: "TEACHING" | "BREAK" };

export type DatasetClass = {
  id: string;
  gradeId: string;
  code: string;
  nameAr: string;
  nameEn: string;
  defaultRoomId: string | null;
};

export type DatasetSubject = {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  maxBlockLength: number;
  requiresSpecialRoom: boolean;
};

export type DatasetTeacher = {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  maxWeeklyLessons: number | null;
  maxConsecutivePeriods: number | null;
  // from Teacher.availabilityJson (the administrative record)
  unavailableDays: number[];
  unavailablePeriods: { day: number; periods: number[] }[];
};

export type DatasetRoom = {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  unavailablePeriods: { day: number; periods: number[] }[];
};

export type DatasetAssignment = {
  id: string;
  classId: string;
  subjectId: string;
  teacherId: string;
  weeklyPeriods: number;
  maxBlockLength: number;
  // room mode (ADR-020):
  //  REQUIRED — every session MUST occupy one of roomCandidates
  //    (requiredRoom / special-room eligibility / hard MANDATORY_ROOM);
  //  PREFERRED — sessions MAY occupy roomCandidates or carry no room; staying
  //    in preferredRoomId is soft-penalized, not enforced;
  //  NONE — no room dimension at all (candidates empty).
  roomMode: "REQUIRED" | "PREFERRED" | "NONE";
  roomCandidates: string[];
  // the soft-preferred room if it is among candidates (else null)
  preferredRoomId: string | null;
};

export type DatasetPreference = {
  teacherId: string;
  kind: "AVOID_DAYS" | "AVOID_PERIODS" | "DAY" | "PERIOD" | "BLOCK";
  weight: number;
  days?: number[];
  // AVOID_PERIODS may be day-specific (from payload {day, periods});
  // undefined = every school day
  day?: number;
  periods?: number[];
  maxBlock?: number;
  // provenance for explanations
  source: string;
};

export type DatasetConstraint = {
  id: string;
  nameAr: string;
  nameEn: string | null;
  type:
    | "MAX_WEEKLY_LOAD"
    | "MAX_DAILY_LESSONS"
    | "MIN_DAILY_LESSONS"
    | "MAX_CONSECUTIVE_PERIODS"
    | "FORBIDDEN_SLOT"
    | "MANDATORY_ROOM"
    | "SUBJECT_DISTRIBUTION"
    | "OTHER";
  isHard: boolean;
  weight: number | null;
  params: Record<string, unknown>;
  // resolved application sets (post-exception)
  appliesToTeachers: string[];
  appliesToClasses: string[];
  appliesToSubjects: string[];
  appliesToRooms: string[];
};

export type DatasetLock = {
  assignmentId: string;
  dayIndex: number;
  periodIndex: number;
  length: number;
  roomId: string | null;
};

export type DatasetNote = {
  kind: "LESSON_COUNT_REQUEST" | "OTHER_CONSTRAINT" | "ORPHANED_REFERENCE";
  teacherId?: string;
  message: string;
};

export type DatasetUnavailability = {
  teacherId: string;
  days?: number[];
  day?: number;
  periods?: number[];
  source: string; // provenance: demand item id / constraint id
};

export type RegenScope =
  | { kind: "FULL" }
  | { kind: "CLASSES"; ids: string[] }
  | { kind: "GRADES"; ids: string[] };

export type SolverDataset = {
  meta: {
    academicYearId: string;
    schoolDays: number[];
    datasetVersion: 1;
    requireFullCoverage: boolean;
    generatedAt: string;
    regenScope: RegenScope;
  };
  periods: DatasetPeriod[];
  classes: DatasetClass[];
  subjects: DatasetSubject[];
  teachers: DatasetTeacher[];
  rooms: DatasetRoom[];
  assignments: DatasetAssignment[];
  // HARD unavailability beyond the teacher availability record
  // (MANDATORY approved demand items; FORBIDDEN_SLOT/teacher is resolved
  // into constraints instead)
  hardUnavailability: DatasetUnavailability[];
  // SOFT preferences (approved demand items)
  preferences: DatasetPreference[];
  // resolved administrative constraints (OTHER type carried as informational)
  constraints: DatasetConstraint[];
  // fixed lessons (locked and/or out of regeneration scope)
  locks: DatasetLock[];
  // informational notes surfaced to the admin (never solver input)
  notes: DatasetNote[];
};

export type DatasetDiagnostic = {
  code: string;
  message: string;
  entityIds: string[];
};

export type DatasetResult = {
  dataset: SolverDataset;
  errors: DatasetDiagnostic[]; // fatal — the run aborts with these
  warnings: DatasetDiagnostic[];
};

// ── helpers ────────────────────────────────────────────────────────────────

type Availability = {
  unavailableDays: number[];
  unavailablePeriods: { day: number; periods: number[] }[];
};

/** Malformed stored JSON is a CONFIGURATION ERROR (audit D15) — it must
 * surface as a dataset error, never silently default to "fully available".
 * `null`/empty legitimately means "no unavailability" and passes. */
function parseAvailabilityStrict(
  json: string | null,
  where: string,
  errors: DatasetDiagnostic[],
): Availability {
  if (!json || !json.trim()) return { unavailableDays: [], unavailablePeriods: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    errors.push({
      code: "AVAILABILITY_JSON_MALFORMED",
      message: `${where}: stored availability JSON is malformed — treating the record as INCONSISTENT; fix the teacher/room record before scheduling`,
      entityIds: [],
    });
    return { unavailableDays: [], unavailablePeriods: [] };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    errors.push({
      code: "AVAILABILITY_JSON_MALFORMED",
      message: `${where}: stored availability JSON has the wrong shape (expected an object) — fix the record before scheduling`,
      entityIds: [],
    });
    return { unavailableDays: [], unavailablePeriods: [] };
  }
  const p = parsed as Partial<Availability>;
  const daysOk = p.unavailableDays === undefined || Array.isArray(p.unavailableDays);
  const periodsOk =
    p.unavailablePeriods === undefined ||
    (Array.isArray(p.unavailablePeriods) &&
      p.unavailablePeriods.every(
        (e) => e && typeof e === "object" && !Array.isArray(e) &&
          Number.isInteger((e as { day?: unknown }).day) &&
          Array.isArray((e as { periods?: unknown }).periods),
      ));
  if (!daysOk || !periodsOk) {
    errors.push({
      code: "AVAILABILITY_JSON_MALFORMED",
      message: `${where}: stored availability JSON has invalid fields — fix the record before scheduling`,
      entityIds: [],
    });
    return { unavailableDays: [], unavailablePeriods: [] };
  }
  return {
    unavailableDays: (p.unavailableDays ?? []).filter((d): d is number => Number.isInteger(d)),
    unavailablePeriods: (p.unavailablePeriods ?? [])
      .map((e) => ({ day: e.day, periods: e.periods.filter((x) => Number.isInteger(x)) }))
      .filter((e) => e.periods.length > 0 || true),
  };
}

// legacy lenient shape (kept for callers that re-parse already-validated data)
function parseAvailability(json: string | null): Availability {
  if (!json) return { unavailableDays: [], unavailablePeriods: [] };
  try {
    const parsed = JSON.parse(json) as Partial<Availability>;
    return {
      unavailableDays: Array.isArray(parsed.unavailableDays)
        ? parsed.unavailableDays.filter((d) => Number.isInteger(d))
        : [],
      unavailablePeriods: Array.isArray(parsed.unavailablePeriods)
        ? parsed.unavailablePeriods
            .filter(
              (e) =>
                e && Number.isInteger(e.day) && Array.isArray(e.periods),
            )
            .map((e) => ({ day: e.day, periods: e.periods.filter((p) => Number.isInteger(p)) }))
        : [],
    };
  } catch {
    return { unavailableDays: [], unavailablePeriods: [] };
  }
}

type Target = {
  grades?: string[];
  classes?: string[];
  teachers?: string[];
  subjects?: string[];
  rooms?: string[];
};

/** Malformed stored target JSON is a CONFIGURATION ERROR (audit D15). */
function parseTargetStrict(
  json: string | null,
  where: string,
  errors: DatasetDiagnostic[],
): Target {
  if (!json || !json.trim()) return {};
  try {
    const parsed = JSON.parse(json) as Target;
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("wrong shape");
    }
    for (const key of ["grades", "classes", "teachers", "subjects", "rooms"] as const) {
      const v = parsed[key];
      if (v !== undefined && !Array.isArray(v)) throw new Error(`field ${key} is not an array`);
      if (v && (v as unknown[]).some((x) => typeof x !== "string")) {
        throw new Error(`field ${key} contains non-string entries`);
      }
    }
    return parsed;
  } catch (e) {
    errors.push({
      code: "TARGET_JSON_MALFORMED",
      message: `${where}: stored target JSON is malformed (${e instanceof Error ? e.message : "parse error"}) — fix the constraint before scheduling`,
      entityIds: [],
    });
    return {};
  }
}

function parseTarget(json: string | null): Target {
  if (!json) return {};
  try {
    return JSON.parse(json) as Target;
  } catch {
    return {};
  }
}

/** Malformed stored params JSON is a CONFIGURATION ERROR (audit D15). */
function parseParamsStrict(
  json: string,
  where: string,
  errors: DatasetDiagnostic[],
): Record<string, unknown> {
  if (!json || !json.trim()) return {};
  try {
    const p = JSON.parse(json) as Record<string, unknown>;
    if (!p || typeof p !== "object" || Array.isArray(p)) {
      throw new Error("wrong shape");
    }
    return p;
  } catch (e) {
    errors.push({
      code: "CONSTRAINT_PARAMS_JSON_MALFORMED",
      message: `${where}: stored parameters JSON is malformed (${e instanceof Error ? e.message : "parse error"}) — fix the constraint before scheduling`,
      entityIds: [],
    });
    return {};
  }
}

function parseParams(json: string): Record<string, unknown> {
  try {
    const p = JSON.parse(json) as Record<string, unknown>;
    return p && typeof p === "object" ? p : {};
  } catch {
    return {};
  }
}

/** Exception affects: any known entity id key found in affectsJson. */
function exceptionTargets(affectsJson: string): Target {
  try {
    const a = JSON.parse(affectsJson) as Record<string, unknown>;
    const t: Target = {};
    if (typeof a.teacherId === "string") t.teachers = [a.teacherId];
    if (typeof a.classId === "string") t.classes = [a.classId];
    if (typeof a.gradeId === "string") t.grades = [a.gradeId];
    if (typeof a.subjectId === "string") t.subjects = [a.subjectId];
    if (typeof a.roomId === "string") t.rooms = [a.roomId];
    if (Array.isArray(a.teacherIds)) t.teachers = [...(t.teachers ?? []), ...(a.teacherIds as string[])];
    if (Array.isArray(a.classIds)) t.classes = [...(t.classes ?? []), ...(a.classIds as string[])];
    if (Array.isArray(a.gradeIds)) t.grades = [...(t.grades ?? []), ...(a.gradeIds as string[])];
    if (Array.isArray(a.subjectIds)) t.subjects = [...(t.subjects ?? []), ...(a.subjectIds as string[])];
    if (Array.isArray(a.roomIds)) t.rooms = [...(t.rooms ?? []), ...(a.roomIds as string[])];
    return t;
  } catch {
    return {};
  }
}

// Constraint type → scopes the builder honors (applicability matrix, ADR-020).
const APPLICABILITY: Record<string, string[]> = {
  MAX_WEEKLY_LOAD: ["SCHOOL", "TEACHER"],
  MAX_DAILY_LESSONS: ["SCHOOL", "TEACHER", "GRADE", "CLASS", "SUBJECT"],
  MIN_DAILY_LESSONS: ["SCHOOL", "GRADE", "CLASS", "TEACHER"],
  MAX_CONSECUTIVE_PERIODS: ["SCHOOL", "TEACHER"],
  FORBIDDEN_SLOT: ["SCHOOL", "GRADE", "CLASS", "TEACHER", "SUBJECT", "ROOM"],
  MANDATORY_ROOM: ["SCHOOL", "GRADE", "CLASS", "TEACHER", "SUBJECT"],
  SUBJECT_DISTRIBUTION: ["SCHOOL", "GRADE", "CLASS", "SUBJECT"],
  OTHER: ["SCHOOL", "GRADE", "CLASS", "TEACHER", "SUBJECT", "ROOM"],
};

/** Per-type constraint parameter validation (audit D16). An invalid or
 * missing parameter is a dataset ERROR with an actionable message — the
 * Python contract is the second gate, but the admin needs the diagnosis at
 * dataset-build time, not as a refused solver request. */
type AdminConstraintRow = { id: string; nameAr: string };

function validateConstraintParams(
  type: DatasetConstraint["type"],
  params: Record<string, unknown>,
  c: AdminConstraintRow,
  errors: DatasetDiagnostic[],
): void {
  const intIn = (name: string, lo: number, hi: number, required: boolean) => {
    const v = params[name];
    if (v === undefined || v === null) {
      if (required) {
        errors.push({
          code: "CONSTRAINT_PARAM_INVALID",
          message: `Constraint "${c.nameAr}" (${type}) is missing its required parameter "${name}" — fix it in the constraints screen (the constraint is otherwise ignored by the solver)`,
          entityIds: [c.id],
        });
      }
      return;
    }
    if (typeof v !== "number" || !Number.isInteger(v) || v < lo || v > hi) {
      errors.push({
        code: "CONSTRAINT_PARAM_INVALID",
        message: `Constraint "${c.nameAr}" (${type}): parameter "${name}" must be an integer in ${lo}..${hi}, got ${JSON.stringify(v)}`,
        entityIds: [c.id],
      });
    }
  };
  const intListIn = (name: string, lo: number, hi: number, required: boolean) => {
    const v = params[name];
    if (v === undefined || v === null) {
      if (required) {
        errors.push({
          code: "CONSTRAINT_PARAM_INVALID",
          message: `Constraint "${c.nameAr}" (${type}) is missing its required parameter "${name}"`,
          entityIds: [c.id],
        });
      }
      return;
    }
    if (!Array.isArray(v) || v.length === 0) {
      errors.push({
        code: "CONSTRAINT_PARAM_INVALID",
        message: `Constraint "${c.nameAr}" (${type}): parameter "${name}" must be a non-empty array, got ${JSON.stringify(v)}`,
        entityIds: [c.id],
      });
      return;
    }
    for (const x of v) {
      if (typeof x !== "number" || !Number.isInteger(x) || x < lo || x > hi) {
        errors.push({
          code: "CONSTRAINT_PARAM_INVALID",
          message: `Constraint "${c.nameAr}" (${type}): parameter "${name}" entries must be integers in ${lo}..${hi}, got ${JSON.stringify(x)}`,
          entityIds: [c.id],
        });
        return;
      }
    }
  };
  switch (type) {
    case "MAX_WEEKLY_LOAD":
      intIn("maxLessons", 0, 400, true);
      break;
    case "MAX_DAILY_LESSONS":
      intIn("maxLessons", 0, 60, true);
      break;
    case "MIN_DAILY_LESSONS":
      intIn("minLessons", 0, 60, true);
      break;
    case "MAX_CONSECUTIVE_PERIODS":
      intIn("maxPeriods", 1, 60, true);
      break;
    case "FORBIDDEN_SLOT":
      intListIn("periods", 1, 60, true);
      intListIn("days", 0, 6, false);
      break;
    case "MANDATORY_ROOM": {
      const v = params.roomIds;
      if (!Array.isArray(v) || v.length === 0 || v.some((x) => typeof x !== "string" || !x)) {
        errors.push({
          code: "CONSTRAINT_PARAM_INVALID",
          message: `Constraint "${c.nameAr}" (${type}): parameter "roomIds" must be a non-empty array of room ids`,
          entityIds: [c.id],
        });
      }
      break;
    }
    case "SUBJECT_DISTRIBUTION":
      intIn("maxPerDay", 1, 60, true);
      break;
    case "OTHER":
      break;
  }
}

// ── builder ─────────────────────────────────────────────────────────────────

export type BuildDatasetOptions = {
  academicYearId: string;
  regenScope?: RegenScope;
  /** warm-start baseline: lessons of this timetable version fix positions
   *  (locked always; out-of-scope even when unlocked) and hint in-scope ones */
  baselineTimetableId?: string | null;
};

export async function buildSolverDataset(
  opts: BuildDatasetOptions,
): Promise<DatasetResult> {
  // Tests use deliberately incomplete fixtures for isolated route scenarios.
  // Development and production always require complete class timetables.
  const requireFullCoverage = process.env.NODE_ENV !== "test";
  const { academicYearId } = opts;
  const regenScope = opts.regenScope ?? { kind: "FULL" as const };

  const [school, periods, grades, classes, subjects, teachers, rooms,
    eligibility, assignments, constraints, exceptions, demandItems] =
    await Promise.all([
      db.school.findFirst(),
      db.period.findMany({ where: { academicYearId }, orderBy: { orderIndex: "asc" } }),
      db.grade.findMany({ where: { academicYearId }, orderBy: { level: "asc" } }),
      db.classGroup.findMany({ where: { academicYearId }, orderBy: { code: "asc" } }),
      db.subject.findMany({ where: { academicYearId }, orderBy: { code: "asc" } }),
      db.teacher.findMany({ orderBy: { code: "asc" } }),
      db.room.findMany({ orderBy: { code: "asc" } }),
      db.roomSubjectEligibility.findMany(),
      db.assignment.findMany({
        where: { academicYearId, status: "ACTIVE" },
        include: { subject: true, classGroup: true, teacher: true },
      }),
      db.adminConstraint.findMany({ where: { academicYearId, active: true } }),
      db.constraintException.findMany({ where: { status: "ACTIVE" } }),
      db.demandItem.findMany({
        where: { active: true, demand: { academicYearId } },
        include: { demand: { include: { teacher: true } } },
      }),
    ]);

  const errors: DatasetDiagnostic[] = [];
  const warnings: DatasetDiagnostic[] = [];
  const notes: DatasetNote[] = [];

  if (!school) {
    return {
      dataset: emptyDataset(academicYearId, regenScope),
      errors: [{ code: "NO_SCHOOL", message: "No school configured", entityIds: [] }],
      warnings,
    };
  }

  const schoolDays: number[] = (() => {
    if (!school.weekdaysJson || !school.weekdaysJson.trim()) return [];
    try {
      const d = JSON.parse(school.weekdaysJson);
      if (!Array.isArray(d)) {
        errors.push({
          code: "WEEKDAYS_JSON_MALFORMED",
          message: "School weekdays JSON has the wrong shape (expected an array) — fix the school configuration",
          entityIds: [school.id],
        });
        return [];
      }
      const days = (d as number[]).filter((x) => Number.isInteger(x));
      if (days.length !== (d as number[]).length) {
        errors.push({
          code: "WEEKDAYS_JSON_MALFORMED",
          message: "School weekdays JSON contains non-integer entries — fix the school configuration",
          entityIds: [school.id],
        });
      }
      if (new Set(days).size !== days.length) {
        errors.push({
          code: "WEEKDAYS_DUPLICATE",
          message: `School weekdays JSON contains duplicate day values [${days.join(", ")}] — fix the school configuration`,
          entityIds: [school.id],
        });
      }
      const outOfRange = days.filter((d) => d < 0 || d > 6);
      if (outOfRange.length > 0) {
        errors.push({
          code: "WEEKDAYS_OUT_OF_RANGE",
          message: `School weekdays must be 0..6 (Sunday..Saturday); got [${outOfRange.join(", ")}] — fix the school configuration`,
          entityIds: [school.id],
        });
      }
      return [...new Set(days)].filter((d) => d >= 0 && d <= 6);
    } catch {
      errors.push({
        code: "WEEKDAYS_JSON_MALFORMED",
        message: "School weekdays JSON is malformed — fix the school configuration",
        entityIds: [school.id],
      });
      return [];
    }
  })();

  // period structure
  const teaching = periods.filter((p) => p.kind === "TEACHING");
  // orderIndex integrity (audit D17): duplicates would silently overwrite the
  // order index and corrupt block contiguity semantics
  {
    const orderSeen = new Set<number>();
    for (const p of periods) {
      if (orderSeen.has(p.orderIndex)) {
        errors.push({
          code: "PERIOD_ORDER_INDEX_DUPLICATE",
          message: `Two period rows share orderIndex ${p.orderIndex} — fix the period structure (periods screen) before scheduling`,
          entityIds: [p.id, academicYearId],
        });
      }
      orderSeen.add(p.orderIndex);
      if (p.orderIndex < 1) {
        errors.push({
          code: "PERIOD_ORDER_INDEX_INVALID",
          message: `Period orderIndex must be >= 1; got ${p.orderIndex} — fix the period structure`,
          entityIds: [p.id],
        });
      }
    }
  }
  if (teaching.length === 0) {
    errors.push({
      code: "NO_TEACHING_PERIODS",
      message: `Academic year has no TEACHING periods — the timetable has nowhere to place lessons`,
      entityIds: [academicYearId],
    });
  }
  if (schoolDays.length === 0) {
    errors.push({
      code: "NO_SCHOOL_DAYS",
      message: "School has no configured weekdays",
      entityIds: [school.id],
    });
  }
  const teachingOrderIndexes = new Set(teaching.map((p) => p.orderIndex));

  // active entities (archived/deactivated are excluded; assignments that
  // still reference them are CONFIG ERRORS, never silently skipped)
  const activeGradeIds = new Set(grades.filter((g) => !g.archived).map((g) => g.id));
  const activeClasses = classes.filter((c) => !c.archived && activeGradeIds.has(c.gradeId));
  const activeClassIds = new Set(activeClasses.map((c) => c.id));
  const activeSubjects = subjects.filter((s) => !s.archived);
  const activeSubjectIds = new Set(activeSubjects.map((s) => s.id));
  const activeRooms = rooms.filter((r) => r.isActive);
  const activeRoomIds = new Set(activeRooms.map((r) => r.id));

  const activeAssignments = assignments.filter((a) => {
    if (!activeClassIds.has(a.classGroupId)) {
      errors.push({
        code: "ASSIGNMENT_REFERENCES_ARCHIVED_CLASS",
        message: `Assignment ${a.classGroup.code}/${a.subject.code}/${a.teacher.code} references archived class ${a.classGroup.code} — dissolve or reactivate before scheduling`,
        entityIds: [a.id, a.classGroupId],
      });
      return false;
    }
    if (!activeSubjectIds.has(a.subjectId)) {
      errors.push({
        code: "ASSIGNMENT_REFERENCES_ARCHIVED_SUBJECT",
        message: `Assignment ${a.classGroup.code}/${a.subject.code}/${a.teacher.code} references archived subject ${a.subject.code} — dissolve or reactivate before scheduling`,
        entityIds: [a.id, a.subjectId],
      });
      return false;
    }
    if (a.teacher.status !== "ACTIVE") {
      errors.push({
        code: "ASSIGNMENT_REFERENCES_INACTIVE_TEACHER",
        message: `Assignment ${a.classGroup.code}/${a.subject.code} references teacher ${a.teacher.fullNameEn} (${a.teacher.status}) — reassign or reactivate the teacher before scheduling`,
        entityIds: [a.id, a.teacherId],
      });
      return false;
    }
    return true;
  });

  if (activeAssignments.length === 0 && errors.length === 0) {
    errors.push({
      code: "NO_ASSIGNMENTS",
      message: "No active assignments for this academic year — nothing to schedule",
      entityIds: [academicYearId],
    });
  }

  // qualification re-check (rule 13 defense in depth — the Phase C API is the
  // UX gate, the solver never places an unqualified assignment)
  const verifiedPairs = new Set(
    (await db.teacherQualification.findMany({ where: { status: "VERIFIED" } }))
      .map((q) => `${q.teacherId}|${q.subjectId}`),
  );
  for (const a of activeAssignments) {
    if (!verifiedPairs.has(`${a.teacherId}|${a.subjectId}`)) {
      errors.push({
        code: "TEACHER_NOT_QUALIFIED",
        message: `Teacher ${a.teacher.fullNameEn} is not VERIFIED for subject ${a.subject.code} (rule 13) — assignment ${a.classGroup.code}/${a.subject.code} cannot be scheduled`,
        entityIds: [a.id, a.teacherId, a.subjectId],
      });
    }
  }

  // teachers (only those referenced + those with unavailability matter; keep
  // all ACTIVE teachers so load caps/preferences resolve)
  const datasetTeachers: DatasetTeacher[] = teachers
    .filter((t) => t.status === "ACTIVE")
    .map((t) => {
      const av = parseAvailabilityStrict(
        t.availabilityJson,
        `Teacher ${t.fullNameEn} (availability record)`,
        errors,
      );
      // orphaned period references: flagged, not silently dropped (KNOWN_ISSUES #7)
      for (const entry of av.unavailablePeriods) {
        const orphaned = entry.periods.filter((p) => !teachingOrderIndexes.has(p));
        if (orphaned.length > 0) {
          warnings.push({
            code: "ORPHANED_AVAILABILITY_PERIOD",
            message: `Teacher ${t.fullNameEn} unavailability on day ${entry.day} references period(s) ${orphaned.join(", ")} which do not exist in the current period structure (ignored by the solver)`,
            entityIds: [t.id],
          });
          notes.push({
            kind: "ORPHANED_REFERENCE",
            teacherId: t.id,
            message: `availability day ${entry.day} period(s) ${orphaned.join(", ")} not in current period structure`,
          });
        }
      }
      const orphanedDays = av.unavailableDays.filter((d) => !schoolDays.includes(d));
      if (orphanedDays.length > 0) {
        warnings.push({
          code: "AVAILABILITY_DAY_NOT_SCHOOL_DAY",
          message: `Teacher ${t.fullNameEn} is unavailable on day(s) ${orphanedDays.join(", ")} which are not school days (no effect)`,
          entityIds: [t.id],
        });
      }
      return {
        id: t.id,
        code: t.code,
        nameAr: t.fullNameAr,
        nameEn: t.fullNameEn,
        maxWeeklyLessons: t.maxWeeklyLessons,
        maxConsecutivePeriods: t.maxConsecutivePeriods,
        unavailableDays: av.unavailableDays.filter((d) => schoolDays.includes(d)),
        unavailablePeriods: av.unavailablePeriods.map((e) => ({
          day: e.day,
          periods: e.periods.filter((p) => teachingOrderIndexes.has(p)),
        })).filter((e) => e.periods.length > 0),
      };
    });
  const teacherById = new Map(datasetTeachers.map((t) => [t.id, t]));

  // rooms
  const datasetRooms: DatasetRoom[] = activeRooms.map((r) => {
    const av = parseAvailabilityStrict(
      r.availabilityJson,
      `Room ${r.code} (availability record)`,
      errors,
    );
    const orphaned = av.unavailablePeriods
      .flatMap((e) => e.periods)
      .filter((p) => !teachingOrderIndexes.has(p));
    if (orphaned.length > 0) {
      warnings.push({
        code: "ORPHANED_ROOM_AVAILABILITY_PERIOD",
        message: `Room ${r.code} availability references period(s) ${orphaned.join(", ")} which do not exist in the current period structure (ignored)`,
        entityIds: [r.id],
      });
    }
    return {
      id: r.id,
      code: r.code,
      nameAr: r.nameAr,
      nameEn: r.nameEn,
      unavailablePeriods: av.unavailablePeriods.map((e) => ({
        day: e.day,
        periods: e.periods.filter((p) => teachingOrderIndexes.has(p)),
      })).filter((e) => e.periods.length > 0),
    };
  });
  const roomById = new Map(datasetRooms.map((r) => [r.id, r]));

  // room candidates per assignment (ADR-020 priority order)
  const eligibleBySubject = new Map<string, string[]>();
  for (const e of eligibility) {
    if (!activeRoomIds.has(e.roomId)) continue;
    const arr = eligibleBySubject.get(e.subjectId) ?? [];
    arr.push(e.roomId);
    eligibleBySubject.set(e.subjectId, arr);
  }

  const datasetAssignments: DatasetAssignment[] = [];
  // provenance of each assignment's room candidates: HARD sources
  // (requiredRoom, special-room eligibility) vs SOFT sources (preferred or
  // class-default room). A hard MANDATORY_ROOM constraint INTERSECTS hard
  // sources (empty intersection = dataset error: two hard requirements
  // collide) but REPLACES soft sources (an explicit admin constraint wins
  // over an implicit default). A SOFT MANDATORY_ROOM never changes the
  // candidates — the solver penalizes sessions outside it.
  const roomSource = new Map<string, "HARD" | "SOFT">();
  for (const a of activeAssignments) {
    let candidates: string[] = [];
    let preferredRoomId: string | null = null;
    let roomMode: "REQUIRED" | "PREFERRED" | "NONE" = "NONE";

    if (a.requiredRoomId) {
      if (!activeRoomIds.has(a.requiredRoomId)) {
        errors.push({
          code: "REQUIRED_ROOM_INACTIVE",
          message: `Assignment ${a.classGroup.code}/${a.subject.code} requires room which is missing or deactivated`,
          entityIds: [a.id, a.requiredRoomId],
        });
      } else {
        candidates = [a.requiredRoomId];
        roomMode = "REQUIRED";
        roomSource.set(a.id, "HARD");
      }
    } else if (a.subject.requiresSpecialRoom) {
      candidates = eligibleBySubject.get(a.subjectId) ?? [];
      if (candidates.length === 0) {
        errors.push({
          code: "NO_ELIGIBLE_ROOM",
          message: `Subject ${a.subject.code} requires a special room but no active room is eligible for it — configure room eligibility (rooms screen) first`,
          entityIds: [a.id, a.subjectId],
        });
      } else {
        roomMode = "REQUIRED";
        roomSource.set(a.id, "HARD");
        if (a.preferredRoomId && activeRoomIds.has(a.preferredRoomId) && candidates.includes(a.preferredRoomId)) {
          preferredRoomId = a.preferredRoomId;
        }
      }
    } else if (a.preferredRoomId && activeRoomIds.has(a.preferredRoomId)) {
      candidates = [a.preferredRoomId];
      const def = a.classGroup.defaultRoomId;
      if (def && activeRoomIds.has(def) && def !== a.preferredRoomId) candidates.push(def);
      preferredRoomId = a.preferredRoomId;
      roomMode = "PREFERRED";
      roomSource.set(a.id, "SOFT");
    } else {
      const def = a.classGroup.defaultRoomId;
      if (def && activeRoomIds.has(def)) {
        candidates = [def];
        preferredRoomId = def;
        roomMode = "PREFERRED";
        roomSource.set(a.id, "SOFT");
      }
    }

    datasetAssignments.push({
      id: a.id,
      classId: a.classGroupId,
      subjectId: a.subjectId,
      teacherId: a.teacherId,
      weeklyPeriods: a.weeklyLessonsApproved,
      maxBlockLength: Math.min(a.maxBlockLength, a.subject.maxBlockLength, 4),
      roomMode,
      roomCandidates: candidates,
      preferredRoomId,
    });
  }
  const assignmentById = new Map(datasetAssignments.map((a) => [a.id, a]));

  // active demand items → hard unavailability + soft preferences + notes
  const hardUnavailability: DatasetUnavailability[] = [];
  const preferences: DatasetPreference[] = [];
  for (const item of demandItems) {
    const payload = parseParams(item.payloadJson);
    const teacherId = item.demand.teacherId;
    const weight = item.severity === "STRONG" ? DEMAND_WEIGHT_STRONG : DEMAND_WEIGHT_FLEXIBLE;
    const src = `demand-item:${item.id}`;
    switch (item.category) {
      case "UNAVAILABILITY":
        if (item.severity === "MANDATORY") {
          if (Array.isArray(payload.days)) {
            hardUnavailability.push({ teacherId, days: payload.days as number[], source: src });
          } else if (Array.isArray(payload.periods)) {
            hardUnavailability.push({
              teacherId, day: payload.day as number, periods: payload.periods as number[], source: src,
            });
          }
        } else if (item.severity === "STRONG" || item.severity === "FLEXIBLE") {
          if (Array.isArray(payload.days)) {
            preferences.push({ teacherId, kind: "AVOID_DAYS", days: payload.days as number[], weight, source: src });
          } else if (Array.isArray(payload.periods)) {
            preferences.push({
              teacherId, kind: "AVOID_PERIODS", day: typeof payload.day === "number" ? payload.day : undefined,
              periods: payload.periods as number[], weight, source: src,
            });
          }
        }
        break;
      case "DAY_PREFERENCE":
        if (Array.isArray(payload.days)) {
          preferences.push({ teacherId, kind: "DAY", days: payload.days as number[], weight, source: src });
        }
        break;
      case "PERIOD_PREFERENCE":
        if (Array.isArray(payload.periods)) {
          preferences.push({ teacherId, kind: "PERIOD", periods: payload.periods as number[], weight, source: src });
        }
        break;
      case "BLOCK_PREFERENCE":
        if (typeof payload.maxBlock === "number") {
          preferences.push({ teacherId, kind: "BLOCK", maxBlock: payload.maxBlock, weight, source: src });
        }
        break;
      case "LESSON_COUNT_REQUEST":
        // NOT solver input — surfaced to the admin (see E1 §7)
        notes.push({
          kind: "LESSON_COUNT_REQUEST",
          teacherId,
          message: `Teacher ${item.demand.teacher.fullNameEn} requested ${typeof payload.delta === "number" && payload.delta > 0 ? "+" : ""}${String(payload.delta ?? "?")} weekly period(s)${typeof payload.subjectCode === "string" && payload.subjectCode ? ` for ${payload.subjectCode}` : ""} — materialize it by editing the assignment's weekly requirement (assignments screen)`,
        });
        break;
      default:
        break; // NOTE items never reach the dataset (active=false)
    }
  }

  // administrative constraints — resolved to application sets
  const gradeClasses = (gradeIds: string[]) =>
    activeClasses.filter((c) => gradeIds.includes(c.gradeId)).map((c) => c.id);
  const exceptionByConstraint = new Map<string, Target[]>();
  for (const ex of exceptions) {
    // exceptions of constraints from OTHER years do not apply
    const constraint = constraints.find((c) => c.id === ex.constraintId);
    if (!constraint) continue;
    const arr = exceptionByConstraint.get(ex.constraintId) ?? [];
    arr.push(exceptionTargets(ex.affectsJson));
    exceptionByConstraint.set(ex.constraintId, arr);
  }

  const datasetConstraints: DatasetConstraint[] = [];
  for (const c of constraints) {
    const target = parseTargetStrict(c.targetJson, `Constraint "${c.nameAr}" (target)`, errors);
    const params = parseParamsStrict(c.paramsJson, `Constraint "${c.nameAr}" (parameters)`, errors);
    const type = c.type as DatasetConstraint["type"];

    // per-type parameter validation (audit D16): an invalid parameter is a
    // dataset ERROR — never a silently-dropped constraint downstream
    validateConstraintParams(type, params, c, errors);

    const honored = APPLICABILITY[type] ?? [];
    if (!honored.includes(c.scope)) {
      warnings.push({
        code: "CONSTRAINT_SCOPE_NOT_APPLICABLE",
        message: `Constraint "${c.nameAr}" (type ${type}, scope ${c.scope}) has no scheduling semantics for this scope — carried as informational only`,
        entityIds: [c.id],
      });
      notes.push({
        kind: "OTHER_CONSTRAINT",
        message: `Constraint "${c.nameAr}" (${type}/${c.scope}) is not applicable to scheduling — informational only`,
      });
    }

    // resolve target ids to concrete application sets
    const exempt = exceptionByConstraint.get(c.id) ?? [];
    const exemptTeachers = exempt.flatMap((t) => t.teachers ?? []);
    // audit D13: an exception targeting a GRADE exempts every class of
    // that grade; an exception targeting a CLASS exempts that class
    const exemptGrades = exempt.flatMap((t) => t.grades ?? []);
    const classesOfExemptGrades = activeClasses
      .filter((cl) => exemptGrades.includes(cl.gradeId))
      .map((cl) => cl.id);
    const exemptClasses = [
      ...new Set([
        ...exempt.flatMap((t) => t.classes ?? []),
        ...classesOfExemptGrades,
      ]),
    ];
    const exemptSubjects = exempt.flatMap((t) => t.subjects ?? []);
    const exemptRooms = exempt.flatMap((t) => t.rooms ?? []);
    const subtract = (ids: string[], exemptIds: string[]) =>
      ids.filter((id) => !exemptIds.includes(id));

    let appliesToTeachers: string[] = [];
    let appliesToClasses: string[] = [];
    let appliesToSubjects: string[] = [];
    let appliesToRooms: string[] = [];

    if (c.scope === "SCHOOL") {
      if (type === "MAX_WEEKLY_LOAD" || type === "MAX_DAILY_LESSONS" ||
          type === "MAX_CONSECUTIVE_PERIODS") {
        appliesToTeachers = subtract(datasetTeachers.map((t) => t.id), exemptTeachers);
      }
      if (type === "MAX_DAILY_LESSONS" || type === "MIN_DAILY_LESSONS" ||
          type === "FORBIDDEN_SLOT" || type === "SUBJECT_DISTRIBUTION" ||
          type === "MANDATORY_ROOM") {
        appliesToClasses = subtract(activeClasses.map((cl) => cl.id), exemptClasses);
      }
      if (type === "SUBJECT_DISTRIBUTION") {
        appliesToSubjects = subtract(activeSubjects.map((s) => s.id), exemptSubjects);
      }
    } else if (c.scope === "TEACHER") {
      appliesToTeachers = subtract((target.teachers ?? []).filter((id) => teacherById.has(id)), exemptTeachers);
    } else if (c.scope === "CLASS") {
      appliesToClasses = subtract((target.classes ?? []).filter((id) => activeClassIds.has(id)), exemptClasses);
    } else if (c.scope === "GRADE") {
      appliesToClasses = subtract(gradeClasses(target.grades ?? []), exemptClasses);
    } else if (c.scope === "SUBJECT") {
      appliesToSubjects = subtract((target.subjects ?? []).filter((id) => activeSubjectIds.has(id)), exemptSubjects);
    } else if (c.scope === "ROOM") {
      appliesToRooms = subtract((target.rooms ?? []).filter((id) => activeRoomIds.has(id)), exemptRooms);
    }

    // MANDATORY_ROOM: intersect assignment room candidates (HARD only —
    // a soft MANDATORY_ROOM is a solver penalty, never a candidate change)
    if (type === "MANDATORY_ROOM" && c.isHard && Array.isArray(params.roomIds)) {
      const allowed = (params.roomIds as string[]).filter((id) => activeRoomIds.has(id));
      if (allowed.length === 0) {
        errors.push({
          code: "MANDATORY_ROOM_EMPTY",
          message: `Constraint "${c.nameAr}" lists no active rooms`,
          entityIds: [c.id],
        });
      } else {
        for (const a of datasetAssignments) {
          const inScope =
            (appliesToClasses.length > 0 && appliesToClasses.includes(a.classId)) ||
            (appliesToTeachers.length > 0 && appliesToTeachers.includes(a.teacherId)) ||
            (appliesToSubjects.length > 0 && appliesToSubjects.includes(a.subjectId));
          if (!inScope) continue;
          const source = roomSource.get(a.id) ?? "SOFT";
          if (source === "HARD") {
            // two hard requirements: the intersection must stay non-empty
            const intersect = a.roomCandidates.filter((r) => allowed.includes(r));
            if (intersect.length === 0) {
              errors.push({
                code: "MANDATORY_ROOM_CONFLICT",
                message: `Constraint "${c.nameAr}" restricts assignment ${a.id} to rooms [${allowed.join(", ")}] but its room policy gives [${a.roomCandidates.join(", ")}] — reconcile the required/preferred/eligible rooms`,
                entityIds: [c.id, a.id],
              });
            } else {
              a.roomCandidates = intersect;
              if (a.preferredRoomId && !intersect.includes(a.preferredRoomId)) {
                a.preferredRoomId = null;
              }
            }
          } else if (a.roomCandidates.length === 0) {
            // audit D14: an in-scope assignment with NO room policy must not
            // be silently skipped — the explicit hard mandate REPLACES the
                       // implicit "no room" default (same rule as preferred/default rooms)
            a.roomCandidates = allowed;
            a.roomMode = "REQUIRED";
            a.preferredRoomId = null;
            roomSource.set(a.id, "HARD");
          } else {
            // soft source: the explicit hard constraint REPLACES the
            // implicit default/preferred room
            a.roomCandidates = allowed;
            a.roomMode = "REQUIRED";
            a.preferredRoomId = null;
          }
        }
      }
    }

    datasetConstraints.push({
      id: c.id,
      nameAr: c.nameAr,
      nameEn: c.nameEn,
      type,
      isHard: c.isHard,
      weight: c.weight,
      params,
      appliesToTeachers,
      appliesToClasses,
      appliesToSubjects,
      appliesToRooms,
    });
  }

  // ── dataset-level feasibility diagnostics (clearer than a solver core) ──
  const slotsPerDay = teaching.length;
  const slotsPerWeek = slotsPerDay * schoolDays.length;
  if (slotsPerWeek > 0) {
    const loadByClass = new Map<string, number>();
    const loadByTeacher = new Map<string, number>();
    for (const a of datasetAssignments) {
      loadByClass.set(a.classId, (loadByClass.get(a.classId) ?? 0) + a.weeklyPeriods);
      loadByTeacher.set(a.teacherId, (loadByTeacher.get(a.teacherId) ?? 0) + a.weeklyPeriods);
    }
    for (const c of activeClasses) {
      const load = loadByClass.get(c.id) ?? 0;
      if (load > slotsPerWeek) {
        errors.push({
          code: "CLASS_WEEKLY_OVERLOAD",
          message: `Class ${c.code} requires ${load} weekly teaching periods but only ${slotsPerWeek} exist (${schoolDays.length} days × ${slotsPerDay} teaching periods)`,
          entityIds: [c.id],
        });
      } else if (requireFullCoverage && load < slotsPerWeek) {
        errors.push({
          code: "CLASS_WEEKLY_UNDERLOAD",
          message: `Class ${c.code} has ${load} assigned weekly teaching periods but needs exactly ${slotsPerWeek} to fill every teaching slot (${schoolDays.length} days × ${slotsPerDay} teaching periods)`,
          entityIds: [c.id],
        });
      }
    }
    for (const t of datasetTeachers) {
      const load = loadByTeacher.get(t.id) ?? 0;
      const caps: number[] = [];
      if (t.maxWeeklyLessons != null) caps.push(t.maxWeeklyLessons);
      for (const c of datasetConstraints) {
        if (c.type === "MAX_WEEKLY_LOAD" && c.isHard && c.appliesToTeachers.includes(t.id)) {
          if (typeof c.params.maxLessons === "number") caps.push(c.params.maxLessons);
        }
      }
      const cap = caps.length > 0 ? Math.min(...caps) : null;
      if (cap != null && load > cap) {
        errors.push({
          code: "TEACHER_WEEKLY_OVERLOAD",
          message: `Teacher ${t.nameEn} has ${load} approved weekly periods but the effective hard cap is ${cap} (teacher cap / MAX_WEEKLY_LOAD constraints)`,
          entityIds: [t.id],
        });
      }
      if (cap == null && load > slotsPerWeek) {
        errors.push({
          code: "TEACHER_WEEKLY_OVERLOAD",
          message: `Teacher ${t.nameEn} has ${load} approved weekly periods but only ${slotsPerWeek} exist`,
          entityIds: [t.id],
        });
      }
    }
  }

  // hard unavailability covering every school day (record OR approved
  // demand) while carrying assignments — cannot be scheduled at all
  const coveredDays = new Map<string, Set<number>>();
  for (const u of hardUnavailability) {
    const set = coveredDays.get(u.teacherId) ?? new Set<number>();
    if (u.days) u.days.forEach((d) => set.add(d));
    coveredDays.set(u.teacherId, set);
  }
  const recordAllDays = new Set(
    datasetTeachers
      .filter(
        (t) =>
          t.unavailableDays.length > 0 &&
          schoolDays.length > 0 &&
          schoolDays.every((d) => t.unavailableDays.includes(d)) &&
          datasetAssignments.some((a) => a.teacherId === t.id),
      )
      .map((t) => t.id),
  );
  for (const teacherId of recordAllDays) {
    const t = teacherById.get(teacherId);
    errors.push({
      code: "ALL_DAYS_UNAVAILABLE",
      message: `Teacher ${t?.nameEn ?? teacherId} is unavailable on every school day (availability record) but carries assignments`,
      entityIds: [teacherId],
    });
  }
  for (const [teacherId, days] of coveredDays) {
    if (
      schoolDays.length > 0 &&
      schoolDays.every((d) => days.has(d)) &&
      datasetAssignments.some((a) => a.teacherId === teacherId)
    ) {
      const t = teacherById.get(teacherId);
      errors.push({
        code: "ALL_DAYS_UNAVAILABLE",
        message: `Teacher ${t?.nameEn ?? teacherId} is unavailable on every school day (approved demand) but carries assignments`,
        entityIds: [teacherId],
      });
    }
  }

  // availability-capacity contradiction (audit D18): a teacher whose hard
  // unavailability (record + approved MANDATORY demands) leaves fewer slots
  // than their approved weekly load can never be scheduled — this is clearer
  // as a dataset error than as a bare solver INFEASIBLE core
  {
    const blockedSlots = new Map<string, Set<string>>();
    const mark = (teacherId: string, d: number, o: number) => {
      const s = blockedSlots.get(teacherId) ?? new Set<string>();
      s.add(`${d}|${o}`);
      blockedSlots.set(teacherId, s);
    };
    for (const t of datasetTeachers) {
      for (const d of t.unavailableDays) {
        if (!schoolDays.includes(d)) continue;
        for (const p of teaching) mark(t.id, d, p.orderIndex);
      }
      for (const e of t.unavailablePeriods) {
        if (!schoolDays.includes(e.day)) continue;
        for (const o of e.periods) mark(t.id, e.day, o);
      }
    }
    for (const h of hardUnavailability) {
      if (h.days) {
        for (const d of h.days) {
          if (!schoolDays.includes(d)) continue;
          for (const p of teaching) mark(h.teacherId, d, p.orderIndex);
        }
      }
      if (h.day !== undefined && h.periods) {
        if (schoolDays.includes(h.day)) {
          for (const o of h.periods) mark(h.teacherId, h.day, o);
        }
      }
    }
    const loadByTeacher2 = new Map<string, number>();
    for (const a of datasetAssignments) {
      loadByTeacher2.set(a.teacherId, (loadByTeacher2.get(a.teacherId) ?? 0) + a.weeklyPeriods);
    }
    const totalSlots = schoolDays.length * teaching.length;
    for (const [teacherId, load] of loadByTeacher2) {
      if (load === 0) continue;
      const blocked = blockedSlots.get(teacherId)?.size ?? 0;
      const available = totalSlots - blocked;
      if (available < load) {
        const t = teacherById.get(teacherId);
        errors.push({
          code: "TEACHER_CAPACITY_INSUFFICIENT",
          message: `Teacher ${t?.nameEn ?? teacherId} has ${load} approved weekly periods but only ${available} slots remain after their recorded/approved unavailability — reduce the load or the unavailability`,
          entityIds: [teacherId],
        });
      }
    }
  }

  // ── baseline (locks + warm-start scope) ───────────────────────────────────
  const locks: DatasetLock[] = [];
  if (opts.baselineTimetableId) {
    const baseline = await db.timetable.findUnique({
      where: { id: opts.baselineTimetableId },
      include: { lessons: true },
    });
    if (!baseline || baseline.academicYearId !== academicYearId) {
      errors.push({
        code: "BASELINE_TIMETABLE_INVALID",
        message: "Baseline timetable does not exist in this academic year",
        entityIds: [opts.baselineTimetableId],
      });
    } else {
      const classById = new Map(activeClasses.map((c) => [c.id, c]));
      const gradeByClass = new Map(activeClasses.map((c) => [c.id, c.gradeId]));
      const lockedTotalsByAssignment = new Map<string, number>();
      for (const lesson of baseline.lessons) {
        const assignment = assignmentById.get(lesson.assignmentId);
        if (!assignment) {
          // audit D19: a baseline lesson whose assignment no longer exists
          // can NEVER reappear — silently dropping it would corrupt a
          // partial regeneration (out-of-scope lessons must reappear
          // verbatim). Refuse with an actionable error instead.
          errors.push({
            code: "BASELINE_LESSON_ASSIGNMENT_MISSING",
            message: `A lesson of the baseline version references assignment ${lesson.assignmentId} which no longer exists (dissolved or archived) — the baseline can no longer be honored; regenerate at FULL scope or restore the assignment`,
            entityIds: [lesson.id, lesson.assignmentId, baseline.id],
          });
          continue;
        }
        lockedTotalsByAssignment.set(
          lesson.assignmentId,
          (lockedTotalsByAssignment.get(lesson.assignmentId) ?? 0) + lesson.length,
        );
        const inScope =
          regenScope.kind === "FULL" ||
          (regenScope.kind === "CLASSES" && regenScope.ids.includes(assignment.classId)) ||
          (regenScope.kind === "GRADES" && regenScope.ids.includes(gradeByClass.get(assignment.classId) ?? ""));
        const fix = lesson.isLocked || !inScope;
        if (!fix) continue;
        const issues: string[] = [];
          const periodList = periods.map((p) => ({ orderIndex: p.orderIndex, kind: p.kind as "TEACHING" | "BREAK" }));
          for (let i = 0; i < lesson.length; i++) {
            const o = lesson.periodIndex + i;
            const p = periodList.find((pp) => pp.orderIndex === o);
            if (!p || p.kind !== "TEACHING") issues.push(`period ${o}`);
          }
          if (lesson.length > assignment.maxBlockLength) {
            issues.push(`length ${lesson.length} > policy ${assignment.maxBlockLength}`);
          }
          if (!schoolDays.includes(lesson.dayIndex)) {
            issues.push(`day ${lesson.dayIndex} is not a school day`);
          }
          // lock room must be consistent with the assignment's room policy
          if (assignment.roomMode === "REQUIRED" &&
              (!lesson.roomId || !assignment.roomCandidates.includes(lesson.roomId))) {
            issues.push(`room ${lesson.roomId ?? "none"} is not among the assignment's required room candidates`);
          }
          if (assignment.roomMode === "PREFERRED" && lesson.roomId &&
              !assignment.roomCandidates.includes(lesson.roomId)) {
            issues.push(`room ${lesson.roomId} is not among the assignment's room candidates`);
          }
          if (assignment.roomMode === "NONE" && lesson.roomId) {
            issues.push("assignment has no room policy but the lesson carries a room");
          }
          if (issues.length > 0) {
            const cls = classById.get(assignment.classId);
            errors.push({
              code: "LOCKED_LESSON_INVALID_PERIODS",
              message: `A fixed (locked or out-of-scope) lesson of class ${cls?.code ?? assignment.classId} is inconsistent (${issues.join("; ")}) — reconcile the lock or the configuration before regenerating`,
              entityIds: [lesson.id, assignment.id],
            });
            continue;
          }
          locks.push({
            assignmentId: lesson.assignmentId,
            dayIndex: lesson.dayIndex,
            periodIndex: lesson.periodIndex,
            length: lesson.length,
            roomId: lesson.roomId,
          });
        }
        // audit D19 (cont.): fixed lessons may not exceed the CURRENT weekly
        // requirement — a shrunk requirement makes the baseline unhonorable
        for (const [assignmentId, lockedTotal] of lockedTotalsByAssignment) {
          const assignment = assignmentById.get(assignmentId);
          if (assignment && lockedTotal > assignment.weeklyPeriods) {
            errors.push({
              code: "BASELINE_LOCKS_EXCEED_WEEKLY",
              message: `Baseline fixed lessons of assignment ${assignmentId} consume ${lockedTotal} periods but the current weekly requirement is ${assignment.weeklyPeriods} — regenerate at FULL scope instead`,
              entityIds: [assignmentId, baseline.id],
            });
          }
        }
      }
    }

  // regen scope validation
  if (regenScope.kind === "CLASSES") {
    for (const id of regenScope.ids) {
      if (!activeClassIds.has(id)) {
        errors.push({ code: "REGEN_SCOPE_CLASS_INVALID", message: `Regeneration scope references unknown class ${id}`, entityIds: [id] });
      }
    }
  }
  if (regenScope.kind === "GRADES") {
    const activeGradeIdSet = activeGradeIds;
    for (const id of regenScope.ids) {
      if (!activeGradeIdSet.has(id)) {
        errors.push({ code: "REGEN_SCOPE_GRADE_INVALID", message: `Regeneration scope references unknown grade ${id}`, entityIds: [id] });
      }
    }
  }

  const dataset: SolverDataset = {
    meta: {
      academicYearId,
      schoolDays,
      datasetVersion: 1,
      requireFullCoverage,
      generatedAt: new Date().toISOString(),
      regenScope,
    },
    periods: periods.map((p) => ({ orderIndex: p.orderIndex, kind: p.kind as "TEACHING" | "BREAK" })),
    classes: activeClasses.map((c) => ({
      id: c.id, gradeId: c.gradeId, code: c.code, nameAr: c.nameAr, nameEn: c.nameEn,
      defaultRoomId: c.defaultRoomId,
    })),
    subjects: activeSubjects.map((s) => ({
      id: s.id, code: s.code, nameAr: s.nameAr, nameEn: s.nameEn,
      maxBlockLength: s.maxBlockLength, requiresSpecialRoom: s.requiresSpecialRoom,
    })),
    teachers: datasetTeachers,
    rooms: datasetRooms,
    assignments: datasetAssignments,
    hardUnavailability,
    preferences,
    constraints: datasetConstraints,
    locks,
    notes,
  };

  return { dataset, errors, warnings };
}

function emptyDataset(academicYearId: string, regenScope: RegenScope): SolverDataset {
  return {
    meta: {
      academicYearId, schoolDays: [], datasetVersion: 1, requireFullCoverage: process.env.NODE_ENV !== "test",
      generatedAt: new Date().toISOString(), regenScope,
    },
    periods: [], classes: [], subjects: [], teachers: [], rooms: [],
    assignments: [], hardUnavailability: [], preferences: [],
    constraints: [], locks: [], notes: [],
  };
}

// ── canonical lesson checksum (version identity) ───────────────────────────

export type ChecksumLesson = {
  assignmentId: string;
  dayIndex: number;
  periodIndex: number;
  length: number;
  roomId: string | null;
  teacherId: string | null;
};

/** Content digest over the canonical lesson placement set (sorted). */
export function timetableChecksum(lessons: ChecksumLesson[]): string {
  const canonical = lessons
    .map((l) => ({
      a: l.assignmentId, d: l.dayIndex, p: l.periodIndex,
      n: l.length, r: l.roomId ?? "", t: l.teacherId ?? "",
    }))
    .sort((x, y) =>
      x.a < y.a ? -1 : x.a > y.a ? 1
        : x.d - y.d || x.p - y.p || x.n - y.n || (x.r < y.r ? -1 : x.r > y.r ? 1 : 0)
    );
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}
