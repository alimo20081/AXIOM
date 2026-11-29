// AXIOM — zod validation schemas for every String-encoded enum field.
// Phase B review correction: prisma/schema.prisma's header claimed this file
// ("validated by zod in src/lib/rbac.ts and src/lib/validation.ts — single
// source of truth") but it did not exist. SQLite has no native enums, so
// THIS module is the canonical catalogue of legal values; every write path
// (Phase C+) must validate through these schemas before persisting.

import { z } from "zod";

// ── identity / access ────────────────────────────────────────────────────────
export const RoleSchema = z.enum(["SUPER_ADMIN", "ADMIN", "TEACHER"]);
export const UserStatusSchema = z.enum(["ACTIVE", "DISABLED"]);
export const LocaleSchema = z.enum(["ar", "en"]);

// ── school / academic structure ─────────────────────────────────────────────
export const AcademicYearStatusSchema = z.enum(["DRAFT", "ACTIVE", "ARCHIVED"]);
export const PeriodKindSchema = z.enum(["TEACHING", "BREAK"]);
export const RoomTypeSchema = z.enum([
  "CLASSROOM", "SCIENCE_LAB", "COMPUTER_LAB", "SPORTS", "LIBRARY", "OTHER",
]);
export const AssignmentStatusSchema = z.enum(["DRAFT", "ACTIVE"]);
export const TeacherStatusSchema = z.enum(["ACTIVE", "ON_LEAVE", "ARCHIVED"]);
export const QualificationStatusSchema = z.enum(["PENDING", "VERIFIED", "REJECTED"]);

// ── demands ─────────────────────────────────────────────────────────────────
export const DemandLanguageSchema = z.enum(["ar", "en", "mixed"]);
export const DemandReviewStatusSchema = z.enum(["PENDING", "APPROVED", "REJECTED"]);
export const AiStatusSchema = z.enum(["NOT_PROCESSED", "PROCESSED", "ERROR"]);
export const DemandItemCategorySchema = z.enum([
  "UNAVAILABILITY", "DAY_PREFERENCE", "PERIOD_PREFERENCE",
  "BLOCK_PREFERENCE", "LESSON_COUNT_REQUEST", "NOTE",
]);
export const DemandItemSeveritySchema = z.enum(["MANDATORY", "STRONG", "FLEXIBLE", "INFO"]);

// ── administrative constraints ──────────────────────────────────────────────
export const AdminConstraintScopeSchema = z.enum([
  "SCHOOL", "GRADE", "CLASS", "TEACHER", "SUBJECT", "ROOM",
]);
export const AdminConstraintTypeSchema = z.enum([
  "MAX_WEEKLY_LOAD", "MAX_DAILY_LESSONS", "MIN_DAILY_LESSONS",
  "MAX_CONSECUTIVE_PERIODS", "FORBIDDEN_SLOT", "MANDATORY_ROOM",
  "SUBJECT_DISTRIBUTION", "OTHER",
]);

// ── timetables / solver runs ────────────────────────────────────────────────
export const TimetableScopeSchema = z.enum(["SCHOOL", "GRADE", "CLASS"]);
export const TimetableStatusSchema = z.enum(["DRAFT", "VALIDATED", "PUBLISHED", "ARCHIVED"]);
export const TimetableGeneratedBySchema = z.enum(["SOLVER", "MANUAL", "PARTIAL_REGEN"]);
export const LessonSourceSchema = z.enum(["GENERATED", "MANUAL", "REGEN"]);
export const SolverRunStatusSchema = z.enum(["QUEUED", "RUNNING", "COMPLETED", "FAILED", "TIMEOUT"]);
export const SolverResultStatusSchema = z.enum(["OPTIMAL", "FEASIBLE", "INFEASIBLE", "UNKNOWN"]);

// ── notifications ────────────────────────────────────────────────────────────
export const NotificationCategorySchema = z.enum([
  "TIMETABLE_PUBLISHED", "DEMAND_REVIEWED", "SYSTEM", "ANNOUNCEMENT",
]);

// ── scheduling policy constants (ADR-011) ───────────────────────────────────
/** Hard cap from the assignment: a lesson block may span at most 4 consecutive periods. */
export const MAX_BLOCK_LENGTH = 4;

/** Block-length policy for an assignment: must be within 1..4 and no larger
 * than the subject's own cap. Returns a list of issues (empty = valid). */
export function assignmentBlockPolicyIssues(
  assignmentMaxBlock: number,
  subjectMaxBlock: number,
): string[] {
  const issues: string[] = [];
  if (!Number.isInteger(assignmentMaxBlock) || assignmentMaxBlock < 1 || assignmentMaxBlock > MAX_BLOCK_LENGTH) {
    issues.push(
      `assignment.maxBlockLength must be an integer in 1..${MAX_BLOCK_LENGTH}, got ${assignmentMaxBlock}`,
    );
  }
  if (!Number.isInteger(subjectMaxBlock) || subjectMaxBlock < 1 || subjectMaxBlock > MAX_BLOCK_LENGTH) {
    issues.push(
      `subject.maxBlockLength must be an integer in 1..${MAX_BLOCK_LENGTH}, got ${subjectMaxBlock}`,
    );
  }
  if (
    assignmentMaxBlock > subjectMaxBlock &&
    Number.isInteger(assignmentMaxBlock) && Number.isInteger(subjectMaxBlock)
  ) {
    issues.push(
      `assignment.maxBlockLength (${assignmentMaxBlock}) exceeds subject.maxBlockLength (${subjectMaxBlock})`,
    );
  }
  return issues;
}

// ── timetable scope canonical key (ADR-010) ─────────────────────────────────
// Prisma unique constraints treat NULLs as distinct on both SQLite and
// PostgreSQL, so the old @@unique([academicYearId, scope, gradeId,
// classGroupId, versionLabel]) never fired for scope rows carrying NULLs.
// scopeKey is a NON-NULL canonical encoding of the scope triple, unique per
// academic year + version label.
export type TimetableScope = z.infer<typeof TimetableScopeSchema>;

export function timetableScopeKey(
  scope: TimetableScope,
  gradeId: string | null | undefined,
  classGroupId: string | null | undefined,
): string {
  switch (scope) {
    case "SCHOOL":
      if (gradeId || classGroupId) {
        throw new Error("SCHOOL-scope timetable must not set gradeId/classGroupId");
      }
      return "SCHOOL";
    case "GRADE":
      if (!gradeId) throw new Error("GRADE-scope timetable requires gradeId");
      if (classGroupId) throw new Error("GRADE-scope timetable must not set classGroupId");
      return `GRADE:${gradeId}`;
    case "CLASS":
      if (!classGroupId) throw new Error("CLASS-scope timetable requires classGroupId");
      if (gradeId) throw new Error("CLASS-scope timetable must not set gradeId (redundant; derivable)");
      return `CLASS:${classGroupId}`;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Phase C entity input schemas (DECISION-16). EVERY write route validates its
// payload through these before touching the database. Shared rules:
//   * dates arrive as JSON strings and are coerced to Date;
//   * times are zero-padded "HH:MM" local school time (string compare works);
//   * identifiers are non-empty strings (existence is checked in the route,
//     which turns invalid references into friendly 4xx codes).
// ─────────────────────────────────────────────────────────────────────────────

/** Zero-padded 24h time "HH:MM" (lexicographic order == chronological order). */
export const HHMM_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Hex color for subject display. */
export const HEX_COLOR_REGEX = /^#[0-9A-Fa-f]{6}$/;

const nameAr = z.string().trim().min(1).max(120);
const nameEn = z.string().trim().min(1).max(160);
const shortText = z.string().trim().min(1).max(80);
const optionalText = z.string().trim().max(1000).optional();

// ── academic years ──────────────────────────────────────────────────────────
const yearDates = z.object({
  startDate: z.coerce.date(),
  endDate: z.coerce.date(),
}).refine((s) => s.endDate > s.startDate, {
  message: "endDate must be after startDate",
  path: ["endDate"],
});

export const AcademicYearCreateSchema = z.object({
  name: shortText,
  status: AcademicYearStatusSchema.optional(),
  isCurrent: z.boolean().optional(),
}).and(yearDates);

export const AcademicYearUpdateSchema = z
  .object({
    name: shortText.optional(),
    status: AcademicYearStatusSchema.optional(),
    isCurrent: z.boolean().optional(),
    startDate: z.coerce.date().optional(),
    endDate: z.coerce.date().optional(),
  })
  .refine((s) => Object.keys(s).length > 0, { message: "empty update" });

// ── periods ─────────────────────────────────────────────────────────────────
const periodTimes = z.object({
  startTime: z.string().regex(HHMM_REGEX, 'startTime must be "HH:MM"'),
  endTime: z.string().regex(HHMM_REGEX, 'endTime must be "HH:MM"'),
}).refine((s) => s.endTime > s.startTime, {
  message: "endTime must be after startTime",
  path: ["endTime"],
});

export const PeriodCreateSchema = z.object({
  academicYearId: z.string().min(1),
  orderIndex: z.number().int().min(1),
  nameAr: shortText,
  nameEn: shortText,
  kind: PeriodKindSchema,
}).and(periodTimes);

export const PeriodUpdateSchema = z
  .object({
    orderIndex: z.number().int().min(1).optional(),
    nameAr: shortText.optional(),
    nameEn: shortText.optional(),
    kind: PeriodKindSchema.optional(),
    startTime: z.string().regex(HHMM_REGEX, 'startTime must be "HH:MM"').optional(),
    endTime: z.string().regex(HHMM_REGEX, 'endTime must be "HH:MM"').optional(),
  })
  .refine((s) => Object.keys(s).length > 0, { message: "empty update" });

/** POST /api/periods/reorder — full ordered id list; renormalized to 1..N. */
export const PeriodReorderSchema = z.object({
  academicYearId: z.string().min(1),
  orderedIds: z.array(z.string().min(1)).min(1),
});

// ── grades & classes ─────────────────────────────────────────────────────────
export const GradeCreateSchema = z.object({
  academicYearId: z.string().min(1),
  level: z.number().int().min(1).max(14),
  nameAr: nameAr,
  nameEn: nameEn,
  orderIndex: z.number().int().min(0).optional(), // default: max+1
});

export const GradeUpdateSchema = z
  .object({
    level: z.number().int().min(1).max(14).optional(),
    nameAr: nameAr.optional(),
    nameEn: nameEn.optional(),
    orderIndex: z.number().int().min(0).optional(),
    archived: z.boolean().optional(),
  })
  .refine((s) => Object.keys(s).length > 0, { message: "empty update" });

export const ClassCreateSchema = z.object({
  gradeId: z.string().min(1), // academicYearId is derived from the grade
  code: shortText,
  nameAr: nameAr,
  nameEn: nameEn,
  capacity: z.number().int().min(1).max(200),
  orderIndex: z.number().int().min(0).optional(), // default: max+1
  homeroomTeacherId: z.string().min(1).nullish(),
  defaultRoomId: z.string().min(1).nullish(),
});

export const ClassUpdateSchema = z
  .object({
    code: shortText.optional(),
    nameAr: nameAr.optional(),
    nameEn: nameEn.optional(),
    capacity: z.number().int().min(1).max(200).optional(),
    orderIndex: z.number().int().min(0).optional(),
    homeroomTeacherId: z.string().min(1).nullish(),
    defaultRoomId: z.string().min(1).nullish(),
    archived: z.boolean().optional(),
  })
  .refine((s) => Object.keys(s).length > 0, { message: "empty update" });

// ── subjects ────────────────────────────────────────────────────────────────
export const SubjectCreateSchema = z.object({
  academicYearId: z.string().min(1),
  code: z.string().trim().min(1).max(16),
  nameAr: nameAr,
  nameEn: nameEn,
  color: z.string().regex(HEX_COLOR_REGEX, 'color must be "#RRGGBB"').optional(),
  maxBlockLength: z.number().int().min(1).max(MAX_BLOCK_LENGTH),
  requiresSpecialRoom: z.boolean().optional(),
  archived: z.boolean().optional(),
  notes: optionalText,
});

export const SubjectUpdateSchema = z
  .object({
    code: z.string().trim().min(1).max(16).optional(),
    nameAr: nameAr.optional(),
    nameEn: nameEn.optional(),
    color: z.string().regex(HEX_COLOR_REGEX, 'color must be "#RRGGBB"').optional(),
    maxBlockLength: z.number().int().min(1).max(MAX_BLOCK_LENGTH).optional(),
    requiresSpecialRoom: z.boolean().optional(),
    archived: z.boolean().optional(),
    notes: optionalText,
  })
  .refine((s) => Object.keys(s).length > 0, { message: "empty update" });

// ── teacher availability (DECISION-18 canonical structure) ─────────────────
export const AvailabilitySchema = z
  .object({
    unavailableDays: z.array(z.number().int().min(0).max(6)).max(7).default([]),
    unavailablePeriods: z
      .array(
        z.object({
          day: z.number().int().min(0).max(6),
          periods: z.array(z.number().int().min(1)).min(1),
        }),
      )
      .default([]),
  })
  .superRefine((a, ctx) => {
    if (new Set(a.unavailableDays).size !== a.unavailableDays.length) {
      ctx.addIssue({ code: "custom", message: "unavailableDays contains duplicates", path: ["unavailableDays"] });
    }
    const wholeDays = new Set(a.unavailableDays);
    const seenDays = new Set<number>();
    for (const entry of a.unavailablePeriods) {
      if (wholeDays.has(entry.day)) {
        ctx.addIssue({
          code: "custom",
          message: `day ${entry.day} is already fully unavailable — remove it from unavailablePeriods`,
          path: ["unavailablePeriods"],
        });
      }
      if (seenDays.has(entry.day)) {
        ctx.addIssue({
          code: "custom",
          message: `day ${entry.day} appears more than once in unavailablePeriods`,
          path: ["unavailablePeriods"],
        });
      }
      seenDays.add(entry.day);
      if (new Set(entry.periods).size !== entry.periods.length) {
        ctx.addIssue({
          code: "custom",
          message: `day ${entry.day}: duplicate periods`,
          path: ["unavailablePeriods"],
        });
      }
    }
  });

/** Serialized availability payload (the canonical JSON stored in the DB). */
export function serializeAvailability(a: z.infer<typeof AvailabilitySchema>): string {
  return JSON.stringify({
    unavailableDays: a.unavailableDays,
    unavailablePeriods: a.unavailablePeriods,
  });
}

// ── teachers ────────────────────────────────────────────────────────────────
export const TeacherCreateSchema = z.object({
  code: shortText,
  fullNameAr: nameAr,
  fullNameEn: nameEn,
  status: TeacherStatusSchema.optional(),
  maxWeeklyLessons: z.number().int().min(1).max(60).nullish(),
  maxConsecutivePeriods: z.number().int().min(1).max(8).nullish(),
  availability: AvailabilitySchema.optional(),
  qualifications: z
    .array(z.object({ degree: shortText, field: shortText }))
    .max(20)
    .optional(), // free-text degrees (display only — the ELIGIBILITY gate is TeacherQualification)
  notes: optionalText,
});

export const TeacherUpdateSchema = z
  .object({
    code: shortText.optional(),
    fullNameAr: nameAr.optional(),
    fullNameEn: nameEn.optional(),
    status: TeacherStatusSchema.optional(),
    maxWeeklyLessons: z.number().int().min(1).max(60).nullish(),
    maxConsecutivePeriods: z.number().int().min(1).max(8).nullish(),
    availability: AvailabilitySchema.optional(),
    qualifications: z.array(z.object({ degree: shortText, field: shortText })).max(20).optional(),
    notes: optionalText,
  })
  .refine((s) => Object.keys(s).length > 0, { message: "empty update" });

// ── teacher qualifications ───────────────────────────────────────────────────
export const QualificationCreateSchema = z.object({
  teacherId: z.string().min(1),
  subjectId: z.string().min(1),
  status: QualificationStatusSchema.optional(), // PENDING unless verified directly
});

export const QualificationUpdateSchema = z
  .object({
    status: QualificationStatusSchema,
  });

// ── rooms ───────────────────────────────────────────────────────────────────
export const RoomCreateSchema = z.object({
  code: shortText,
  nameAr: nameAr,
  nameEn: nameEn,
  type: RoomTypeSchema.optional(),
  capacity: z.number().int().min(1).max(500),
  equipment: z.array(z.string().trim().min(1).max(60)).max(30).optional(),
  availability: AvailabilitySchema.optional(),
  isActive: z.boolean().optional(),
});

export const RoomUpdateSchema = z
  .object({
    code: shortText.optional(),
    nameAr: nameAr.optional(),
    nameEn: nameEn.optional(),
    type: RoomTypeSchema.optional(),
    capacity: z.number().int().min(1).max(500).optional(),
    equipment: z.array(z.string().trim().min(1).max(60)).max(30).optional(),
    availability: AvailabilitySchema.optional(),
    isActive: z.boolean().optional(),
  })
  .refine((s) => Object.keys(s).length > 0, { message: "empty update" });

// ── assignments (class × subject × teacher × weekly periods) ────────────────
export const AssignmentCreateSchema = z.object({
  academicYearId: z.string().min(1),
  classGroupId: z.string().min(1),
  subjectId: z.string().min(1),
  teacherId: z.string().min(1),
  weeklyLessonsApproved: z.number().int().min(1).max(40),
  maxBlockLength: z.number().int().min(1).max(MAX_BLOCK_LENGTH).optional(),
  requiredRoomId: z.string().min(1).nullish(),
  preferredRoomId: z.string().min(1).nullish(),
  status: AssignmentStatusSchema.optional(),
  notes: optionalText,
});

export const AssignmentUpdateSchema = z
  .object({
    teacherId: z.string().min(1).optional(),
    weeklyLessonsApproved: z.number().int().min(1).max(40).optional(),
    maxBlockLength: z.number().int().min(1).max(MAX_BLOCK_LENGTH).optional(),
    requiredRoomId: z.string().min(1).nullish(),
    preferredRoomId: z.string().min(1).nullish(),
    status: AssignmentStatusSchema.optional(),
    notes: optionalText,
  })
  .refine((s) => Object.keys(s).length > 0, { message: "empty update" });

// ── administrative constraints ───────────────────────────────────────────────
/** Target ids per scope — SCHOOL carries no targets. */
export const ConstraintTargetSchema = z
  .object({
    grades: z.array(z.string().min(1)).min(1).optional(),
    classes: z.array(z.string().min(1)).min(1).optional(),
    teachers: z.array(z.string().min(1)).min(1).optional(),
    subjects: z.array(z.string().min(1)).min(1).optional(),
    rooms: z.array(z.string().min(1)).min(1).optional(),
  })
  .superRefine((t, ctx) => {
    const keys = Object.keys(t).filter((k) => t[k as keyof typeof t] !== undefined);
    if (keys.length > 1) {
      ctx.addIssue({ code: "custom", message: "target must carry exactly one id list" });
    }
  });

/** Structured parameters per constraint type. */
export const ConstraintParamsSchema = z.union([
  z.object({ type: z.literal("MAX_WEEKLY_LOAD"), maxLessons: z.number().int().min(1).max(60) }),
  z.object({ type: z.literal("MAX_DAILY_LESSONS"), maxLessons: z.number().int().min(1).max(12) }),
  z.object({ type: z.literal("MIN_DAILY_LESSONS"), minLessons: z.number().int().min(0).max(12) }),
  z.object({ type: z.literal("MAX_CONSECUTIVE_PERIODS"), maxPeriods: z.number().int().min(1).max(8) }),
  z.object({
    type: z.literal("FORBIDDEN_SLOT"),
    periods: z.array(z.number().int().min(1)).min(1),
    days: z.array(z.number().int().min(0).max(6)).optional(), // default: all school days
  }),
  z.object({ type: z.literal("MANDATORY_ROOM"), roomIds: z.array(z.string().min(1)).min(1) }),
  z.object({ type: z.literal("SUBJECT_DISTRIBUTION"), maxPerDay: z.number().int().min(1).max(8) }),
  z.object({ type: z.literal("OTHER"), params: z.record(z.string(), z.unknown()) }),
]);

export const AdminConstraintCreateSchema = z
  .object({
    academicYearId: z.string().min(1),
    nameAr: nameAr,
    nameEn: nameEn.optional(),
    scope: AdminConstraintScopeSchema,
    target: ConstraintTargetSchema.nullish(),
    params: ConstraintParamsSchema,
    isHard: z.boolean().optional(),
    weight: z.number().int().min(1).max(100).nullish(),
    active: z.boolean().optional(),
  })
  .superRefine((c, ctx) => {
    if (c.scope === "SCHOOL" && c.target && Object.keys(c.target).length > 0) {
      ctx.addIssue({ code: "custom", message: "SCHOOL-scope constraint must not carry a target", path: ["target"] });
    }
    if (c.scope !== "SCHOOL" && !c.target) {
      ctx.addIssue({ code: "custom", message: `${c.scope}-scope constraint requires a target`, path: ["target"] });
    }
    if (c.scope !== "SCHOOL" && c.target) {
      const expectedKey = c.scope === "GRADE" ? "grades" : c.scope === "CLASS" ? "classes" :
        c.scope === "TEACHER" ? "teachers" : c.scope === "SUBJECT" ? "subjects" : "rooms";
      if (!c.target[expectedKey as keyof typeof c.target]) {
        ctx.addIssue({ code: "custom", message: `target must use "${expectedKey}" for ${c.scope} scope`, path: ["target"] });
      }
    }
    if (c.isHard === false && !c.weight) {
      ctx.addIssue({ code: "custom", message: "soft constraints require a weight (>= 1)", path: ["weight"] });
    }
  });

export const AdminConstraintUpdateSchema = z
  .object({
    nameAr: nameAr.optional(),
    nameEn: nameEn.optional(),
    target: ConstraintTargetSchema.nullish(),
    params: ConstraintParamsSchema.optional(),
    isHard: z.boolean().optional(),
    weight: z.number().int().min(1).max(100).nullish(),
    active: z.boolean().optional(),
  })
  .refine((s) => Object.keys(s).length > 0, { message: "empty update" });

// ── constraint exceptions ────────────────────────────────────────────────────
export const ConstraintExceptionCreateSchema = z.object({
  constraintId: z.string().min(1),
  reason: z.string().trim().min(1).max(500), // mandatory human justification (rule 27)
  affects: z.record(z.string(), z.unknown()), // who/what the exception covers
  demandItemId: z.string().min(1).nullish(), // linked teacher demand item (Phase D)
});

export const ConstraintExceptionRevokeSchema = z.object({
  reason: z.string().trim().min(1).max(500),
});

// ── solver runs (Phase E) ────────────────────────────────────────────────────

/** Regeneration scope: FULL, or selected classes/grades of a warm-started
 *  baseline (locked + out-of-scope lessons are fixed; E6). */
export const RegenScopeSchema = z.union([
  z.object({ kind: z.literal("FULL") }),
  z.object({ kind: z.literal("CLASSES"), ids: z.array(z.string().min(1)).min(1).max(50) }),
  z.object({ kind: z.literal("GRADES"), ids: z.array(z.string().min(1)).min(1).max(20) }),
]);

export const SolverRunCreateSchema = z.object({
  academicYearId: z.string().min(1).optional(), // default: current year
  scope: RegenScopeSchema.optional(),           // default: FULL
  baselineTimetableId: z.string().min(1).nullish(), // warm start (locks + hints)
  workers: z.number().int().min(1).max(64).optional(),
  seed: z.number().int().min(0).max(2 ** 31 - 1).optional(),
  maxTimeSeconds: z.number().min(1).max(600).optional(),
});

// ── timetable lessons (Phase F manual editor) ────────────────────────────────

/** One lesson row of a manual draft edit. teacherId is INHERITED from the
 *  assignment (rule 13 stays airtight — a teacher swap is an assignmentId
 *  swap); the id (optional) preserves row identity for updates. */
export const LessonInputSchema = z.object({
  id: z.string().min(1).optional(),
  assignmentId: z.string().min(1),
  dayIndex: z.number().int().min(0).max(6),
  periodIndex: z.number().int().min(1).max(30),
  length: z.number().int().min(1).max(MAX_BLOCK_LENGTH),
  roomId: z.string().min(1).nullish(),
  isLocked: z.boolean().optional(),
});

/** Full-set manual draft save with optimistic concurrency (baseChecksum). */
export const TimetableLessonsSaveSchema = z.object({
  lessons: z.array(LessonInputSchema).max(2000),
  baseChecksum: z.string().min(1),
});

/** Hypothetical validation preview (no writes). */
export const TimetablePreviewSchema = z.object({
  lessons: z.array(LessonInputSchema).max(2000),
});

// ─────────────────────────────────────────────────────────────────────────────
// Phase D — teacher demands & AI interpretation (structured payload schemas).
// One payload shape per DemandItem category; validated for AI output AND for
// admin-edited items before anything becomes an active scheduling rule.
// ─────────────────────────────────────────────────────────────────────────────

/** days/periods reference dayIndex 0..6 (0=Sunday) and Period.orderIndex. */
export const UnavailabilityPayloadSchema = z.union([
  z.object({ days: z.array(z.number().int().min(0).max(6)).min(1) }),
  z.object({ day: z.number().int().min(0).max(6), periods: z.array(z.number().int().min(1)).min(1) }),
]);
export const DayPreferencePayloadSchema = z.object({
  days: z.array(z.number().int().min(0).max(6)).min(1),
});
export const PeriodPreferencePayloadSchema = z.object({
  periods: z.array(z.number().int().min(1)).min(1),
});
export const BlockPreferencePayloadSchema = z.object({
  maxBlock: z.number().int().min(1).max(MAX_BLOCK_LENGTH),
});
export const LessonCountRequestPayloadSchema = z.object({
  subjectCode: z.string().trim().max(16).nullish(),
  delta: z.number().int().min(-20).max(20),
});
export const NotePayloadSchema = z.object({
  text: z.string().trim().min(1).max(500),
});

/** Category → payload schema (single source of truth for both AI output and
 *  admin edits). NOTE items are free text and never become scheduling rules. */
export const DemandItemPayloadSchemas = {
  UNAVAILABILITY: UnavailabilityPayloadSchema,
  DAY_PREFERENCE: DayPreferencePayloadSchema,
  PERIOD_PREFERENCE: PeriodPreferencePayloadSchema,
  BLOCK_PREFERENCE: BlockPreferencePayloadSchema,
  LESSON_COUNT_REQUEST: LessonCountRequestPayloadSchema,
  NOTE: NotePayloadSchema,
} as const;

export type DemandItemCategory = keyof typeof DemandItemPayloadSchemas;

/** One structured rule (AI-extracted or admin-authored), pre-approval. */
export const InterpretedItemSchema = z.object({
  category: z.enum([
    "UNAVAILABILITY", "DAY_PREFERENCE", "PERIOD_PREFERENCE",
    "BLOCK_PREFERENCE", "LESSON_COUNT_REQUEST", "NOTE",
  ]),
  severity: z.enum(["MANDATORY", "STRONG", "FLEXIBLE", "INFO"]),
  confidence: z.number().min(0).max(1),
  payload: z.unknown(),
  explanation: z.string().trim().max(500).optional(),
});

/** Teacher demand submission — ONLY originalText; language is auto-detected
 *  server-side; the text is stored VERBATIM and never edited by anyone. */
export const DemandSubmitSchema = z.object({
  originalText: z.string().trim().min(1).max(4000),
});

/** Admin review action. REJECT requires an explanatory comment (rule: rejection
 *  with explanations). APPROVE carries the admin-approved item list (possibly
 *  edited from the AI interpretation); if conflicts with hard constraints are
 *  present, an exceptionReason is MANDATORY and audited exceptions are created. */
export const DemandReviewSchema = z
  .object({
    action: z.enum(["APPROVE", "REJECT"]),
    comment: z.string().trim().max(1000).optional(),
    items: z.array(InterpretedItemSchema).max(30).optional(),
    exceptionReason: z.string().trim().min(1).max(500).optional(),
  })
  .superRefine((r, ctx) => {
    if (r.action === "REJECT" && !r.comment) {
      ctx.addIssue({ code: "custom", message: "rejection requires an explanatory comment", path: ["comment"] });
    }
    if (r.action === "APPROVE" && r.items === undefined) {
      ctx.addIssue({ code: "custom", message: "approval requires the item list (possibly edited)", path: ["items"] });
    }
  });

/** Detect the demand language: Arabic (default), English, or mixed. */
export function detectDemandLanguage(text: string): "ar" | "en" | "mixed" {
  const arabic = (text.match(/[\u0600-\u06FF]/g) ?? []).length;
  const latin = (text.match(/[A-Za-z]/g) ?? []).length;
  if (arabic > 0 && latin > 0) return "mixed";
  if (latin > 0 && arabic === 0) return "en";
  return "ar";
}

// ─────────────────────────────────────────────────────────────────────────────
// Wave 3 — notifications, devices, announcements, public links
// ─────────────────────────────────────────────────────────────────────────────

export const NOTIFICATION_CATEGORIES_ZOD = z.enum([
  "TIMETABLE_PUBLISHED", "DEMAND_REVIEWED", "ANNOUNCEMENT", "SYSTEM",
]);

export const PREFERENCE_CATEGORIES_ZOD = z.enum([
  "ALL", "TIMETABLE_PUBLISHED", "DEMAND_REVIEWED", "ANNOUNCEMENT", "SYSTEM",
]);

export const NotificationPrefUpdateSchema = z.object({
  category: PREFERENCE_CATEGORIES_ZOD,
  enabled: z.boolean().optional(),
  mutedUntil: z.coerce.date().nullish(),
}).refine((v) => v.enabled !== undefined || v.mutedUntil !== undefined, {
  message: "nothing to update",
});

export const NotificationsMarkReadSchema = z.object({
  ids: z.array(z.string().min(1)).max(200).optional(),
  all: z.boolean().optional(),
}).refine((v) => v.all !== undefined || (v.ids !== undefined && v.ids.length > 0), {
  message: "provide ids or all",
});

export const DeviceRegisterSchema = z.object({
  provider: z.enum(["fcm"]),
  token: z.string().min(32).max(512),
  platform: z.string().trim().max(40).optional(),
});

export const DeviceUnregisterSchema = z.object({
  provider: z.enum(["fcm"]),
  token: z.string().min(32).max(512),
});

export const AnnouncementCreateSchema = z.object({
  titleAr: z.string().trim().min(1).max(200),
  titleEn: z.string().trim().min(1).max(200),
  bodyAr: z.string().trim().max(2000).optional(),
  bodyEn: z.string().trim().max(2000).optional(),
  /** days after which the announcement notification expires (optional) */
  expiresAfterDays: z.number().int().min(1).max(365).optional(),
});

export const PublicLinkUpsertSchema = z.object({
  classGroupId: z.string().min(1),
  /** optional hard expiry */
  expiresAt: z.coerce.date().nullish(),
});

export const PublicLinkRegenerateSchema = z.object({
  classGroupId: z.string().min(1),
});

export const PublicLinkRevokeSchema = z.object({
  classGroupId: z.string().min(1),
});
