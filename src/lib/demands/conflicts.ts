// AXIOM — demand-vs-constraint conflict detection (Phase D).
// Detected BEFORE approval so the administrator sees why a demand is risky;
// approving an item that conflicts with a HARD administrative constraint
// requires an explicit, audited exception (rule 27). This is policy-level
// detection — physical collisions (teacher/room overlaps) remain solver
// hard constraints that NO exception can bypass (rule 28, Phase E).
//
// Conflict kinds (Phase D — no timetable exists yet):
//  * WORKLOAD_EXCEEDED: a LESSON_COUNT_REQUEST pushes the teacher's approved
//    weekly load over their hard cap (Teacher.maxWeeklyLessons or an active
//    hard MAX_WEEKLY_LOAD constraint covering the teacher).
//  * ALL_DAYS_UNAVAILABLE: UNAVAILABILITY covers EVERY configured school day
//    (the teacher can receive no lessons at all).
export type DemandConflict = {
  code: "WORKLOAD_EXCEEDED" | "ALL_DAYS_UNAVAILABLE";
  hard: boolean; // conflicts with a hard constraint (exception required to approve)
  constraintId: string | null; // the conflicting AdminConstraint, when applicable
  params: Record<string, number | string>;
};

export type ConflictInput = {
  teacherId: string;
  items: Array<{ category: string; severity?: string; payload: unknown }>;
  teacherWorkload: number; // Σ approved weekly periods from assignments
  teacherMaxWeeklyLessons: number | null;
  schoolDays: number[]; // configured weekday indices
  constraints: Array<{
    id: string; type: string; scope: string; isHard: boolean; active: boolean;
    targetJson: string | null; paramsJson: string;
  }>;
};

type UnavailabilityPayload = { days?: number[]; day?: number; periods?: number[] };
type LessonCountPayload = { delta?: number };

function coversAllSchoolDays(payload: unknown, schoolDays: number[]): boolean {
  const p = payload as UnavailabilityPayload | null;
  if (!p || !Array.isArray(p.days) || schoolDays.length === 0) return false;
  const set = new Set(p.days);
  return schoolDays.every((d) => set.has(d));
}

export function detectDemandConflicts(input: ConflictInput): DemandConflict[] {
  const conflicts: DemandConflict[] = [];

  // active hard MAX_WEEKLY_LOAD constraints that cover this teacher
  const applicableLoadConstraints = input.constraints.filter((c) => {
    if (!c.active || !c.isHard || c.type !== "MAX_WEEKLY_LOAD") return false;
    if (c.scope === "SCHOOL") return true;
    if (c.scope !== "TEACHER") return false;
    try {
      const target = c.targetJson ? (JSON.parse(c.targetJson) as { teachers?: string[] }) : null;
      return target?.teachers?.includes(input.teacherId) ?? false;
    } catch {
      return false;
    }
  });
  const constraintCap = applicableLoadConstraints
    .map((c) => {
      try {
        const params = JSON.parse(c.paramsJson) as { maxLessons?: number };
        return params.maxLessons ?? Number.POSITIVE_INFINITY;
      } catch {
        return Number.POSITIVE_INFINITY;
      }
    })
    .reduce((min, v) => Math.min(min, v), Number.POSITIVE_INFINITY);

  for (const item of input.items) {
    // 1) workload conflicts from lesson-count requests
    if (item.category === "LESSON_COUNT_REQUEST") {
      const delta = (item.payload as LessonCountPayload | null)?.delta;
      if (typeof delta === "number" && delta > 0) {
        const newTotal = input.teacherWorkload + delta;
        const capSources: string[] = [];
        let cap = Number.POSITIVE_INFINITY;
        if (input.teacherMaxWeeklyLessons !== null) {
          cap = input.teacherMaxWeeklyLessons;
          capSources.push("teacher.cap");
        }
        if (constraintCap !== Number.POSITIVE_INFINITY && constraintCap < cap) {
          cap = constraintCap;
          capSources.length = 0;
          capSources.push("constraint");
        }
        if (newTotal > cap) {
          const conflictConstraint = applicableLoadConstraints.find((c) => {
            try {
              const params = JSON.parse(c.paramsJson) as { maxLessons?: number };
              return params.maxLessons === constraintCap;
            } catch {
              return false;
            }
          });
          conflicts.push({
            code: "WORKLOAD_EXCEEDED",
            hard: true,
            constraintId: capSources.includes("constraint")
              ? (conflictConstraint?.id ?? null)
              : null,
            params: { current: input.teacherWorkload, delta, cap, total: newTotal },
          });
        }
      }
    }

    // 2) all-school-days unavailability
    if (item.category === "UNAVAILABILITY" && coversAllSchoolDays(item.payload, input.schoolDays)) {
      conflicts.push({
        code: "ALL_DAYS_UNAVAILABLE",
        hard: true,
        constraintId: null,
        params: { days: input.schoolDays.length },
      });
    }
  }

  return conflicts;
}
