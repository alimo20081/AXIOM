# AXIOM — Wave 2 Execution Plan (Phases E, F, G)

Date: 2026-11-27 · Authorization: Wave 2 (user message, this session).
Objective: a real constraint-based scheduling system, a functional timetable
editor, and a reliable timetable lifecycle — no mock results, no unverified
claims.

## Verified starting point (source, not report)

- Baseline re-verified at Wave 2 start: `bun test tests/review/` →
  140 pass / 0 fail; `prisma migrate status` → 3 migrations (0_init,
  1_integrity, 20261126160825_phase_c), up to date; OR-Tools 9.15 present in
  `.venv` (plus fastapi+uvicorn, installed for the service boundary).
- Dev DB (real Egyptian school demo): 1 year (2026–2027, current), 3 grades,
  6 classes, 9 subjects, 12 teachers, 54 assignments (156 weekly periods),
  9 periods (8 teaching + break at index 5), Sun–Thu, 9 rooms, 3 admin
  constraints, 3 active demand items, 0 timetables, 0 solver runs.
- Schema already contains every Phase E/F/G structure (Timetable statuses,
  scopeKey, parentTimetableId, checksum; TimetableLesson dayIndex/periodIndex/
  length/isLocked/source/seq; SolverRun full result record). **Wave 2 needs
  NO database migration** — verified model by model against the E/F/G
  requirements. (If an unexpected gap appears, it goes through
  `prisma migrate dev`, never `db push`.)

## E1 — Scheduling semantics (formalized, ADR-020)

Written into `src/lib/scheduling/dataset.ts` (normative builder) +
`solver/contract.py` (mirror). Distinguished explicitly:

1. **Weekly required teaching periods** = `Assignment.weeklyLessonsApproved`
   (admin-defined). NOT rows, NOT sessions.
2. **Lesson session** = one TimetableLesson: `periodIndex` = orderIndex of the
   FIRST covered period, `length` = consecutive TEACHING periods (1..4).
3. **Weekly invariant**: Σ lesson.length per assignment == weeklyLessonsApproved.
4. **Block policy**: 1 ≤ length ≤ min(assignment.maxBlockLength,
   subject.maxBlockLength, 4); never covers BREAK/missing/non-consecutive.
5. **Teacher unavailability** (hard): Teacher.availabilityJson (days +
   periods by orderIndex) + active MANDATORY UNAVAILABILITY demand items +
   FORBIDDEN_SLOT constraints covering the teacher.
6. **Teacher preferences** (soft): active STRONG/FLEXIBLE demand items —
   DAY_PREFERENCE, PERIOD_PREFERENCE, BLOCK_PREFERENCE.
7. **LESSON_COUNT_REQUEST** items: NOT solver input (the solver must satisfy
   weeklyLessonsApproved exactly); surfaced to the admin in the solver UI as
   pending requests → materialized by editing the assignment (Phase C screen,
   ASSIGNMENT_IN_USE-guarded). Documented decision.
8. **Room requirements** (ADR-020 room policy):
   - `requiredRoomId` → hard fixed room for every session;
   - else `requiresSpecialRoom` → hard: one of the eligible ACTIVE rooms
     (RoomSubjectEligibility) per session; empty eligible set → dataset error
     (explains, never silently drops rooms);
   - else preferred/default room (`Assignment.preferredRoomId` >
     `ClassGroup.defaultRoomId`) → the room is modeled per session with a
     soft stay-in-preferred-room penalty and the no-double-booking rule;
   - no candidate at all → session has NO room (roomId null; honest display).
   - Room availability (Room.availabilityJson) is hard.
9. **Fixed admin constraints** (hard when isHard, penalty when soft+weight):
   explicit type→scope applicability matrix (below). TYPE OTHER → no solver
   semantics (reported as informational).
10. **Approved exceptions** (ConstraintException ACTIVE): remove the affected
    target(s) — teacherId/classId/gradeId/subjectId/roomId named in
    affectsJson — from that constraint's application set, nothing broader.
11. **Locks** (E6): locked lessons of the warm-start baseline are fixed
    variables; must reappear verbatim in successors.

Applicability matrix (type → scopes the builder honors):
- MAX_WEEKLY_LOAD: SCHOOL (all teachers), TEACHER
- MAX_DAILY_LESSONS: SCHOOL (teachers+classes), TEACHER, GRADE, CLASS, SUBJECT
- MIN_DAILY_LESSONS: SCHOOL (classes), GRADE, CLASS, TEACHER
- MAX_CONSECUTIVE_PERIODS: SCHOOL (teachers), TEACHER
- FORBIDDEN_SLOT: SCHOOL, GRADE, CLASS, TEACHER, SUBJECT, ROOM
- MANDATORY_ROOM: SCHOOL, GRADE, CLASS, TEACHER, SUBJECT (intersects the
  assignment's room candidates)
- SUBJECT_DISTRIBUTION: SCHOOL, GRADE, CLASS, SUBJECT (per class+subject/day)
Out-of-matrix combos are dataset WARNINGS (visible), not silent ignores.

Acceptance: semantics tests (TS) — weekly invariant, block policy, room
policy, exception scoping, demand-item mapping; dataset builder tests
against the seeded dev DB (real data: 54 assignments, 3 constraints, 3
active items).

## E2 — CP-SAT engine (`solver/` Python package)

Boundary (ADR-003 realized): JSON contract; two transports behind ONE
client (`src/lib/scheduling/solver-client.ts`):
1. HTTP → FastAPI service `solver/service.py` (AXIOM_SOLVER_URL; production
   transport; `python -m solver.service`).
2. Subprocess → `solver/cli.py` (stdin/stdout JSON; sandbox + tests; python
   discovery AXIOM_PYTHON → .venv/bin/python → python3, same as
   cpsat-regression). No HTTP daemon can persist in this sandbox — the
   subprocess transport IS a process boundary (never embedded in node).

Hard constraints (model constraints — never demoted to penalties):
no teacher/class/room double-booking; qualification is data-level
(assignments only exist for qualified teachers — rule 13 gate + solver
re-check in validator); teacher unavailability (all 3 sources); room
eligibility + availability + required rooms; exact weekly periods; valid
consecutive blocks; no break crossing; no invalid placements; fixed admin
constraints; exceptions only within scope; locks fixed.

Soft constraints (integer-weighted penalties):
- teacher demand items: STRONG=10, FLEXIBLE=3 (constant, documented);
  preferred day/period/block preference violations
- gaps in teacher days (avoid idle holes): 2/gap period
- balanced daily teacher load (Σ|load_d − mean| per teacher): 2
- same class+subject multiple sessions on one day: 3
- preferred/default room not used (when alternatives exist): 5
- soft admin constraints: their configured weight (1..100) per violation

## E3 — Independent validation

- `solver/validator.py`: pure Python, does NOT import ortools, receives ONLY
  dataset + placements (never the model, never solver status). Checks every
  assignment/lesson/period: collisions (class/teacher/room), weekly totals,
  block legality vs period structure (breaks, contiguity, caps),
  qualifications (from dataset), unavailability, room eligibility/availability
  /double-booking, admin constraints, exception scope, lock invariants
  (regeneration), scope invariants (partial regeneration must not move
  out-of-scope lessons).
- A timetable is VALIDATED only if: Python validator passes AND the TS
  `validateTimetableLessons` (semantics.ts) passes at persist time against a
  FRESH dataset build (guards against stale datasets).
- Solver refuses to report success if its own placement fails the independent
  validator (status=ERROR with the violations).

## E4 — Infeasibility explanations

Two-stage: (1) pre-solve dataset diagnostics (structurally impossible:
class weekly requirement > available slots; teacher load > available slots;
empty eligible room sets; orphaned availability references flagged); (2)
CP-SAT explanation model — each hard-constraint element switchable via
assumption literal (b_i + OnlyEnforceIf), all b_i assumed →
`sufficient_assumptions_for_infeasibility` → sufficient core (NOT claimed
minimal) → mapped back to human-readable AR/EN messages naming teachers/
classes/subjects/rooms involved + which DB entities. Soft preferences never
cause infeasibility (penalties) — reports say so explicitly.

## E5 — Optimization & fairness (ADR-011 hierarchy, documented)

Lexicographic: L0 feasibility → L1 minimize M = max normalized per-teacher
dissatisfaction (EXACT integer arithmetic on lcm scale, per corrected
experiment 4) → L2 minimize total penalty subject to L1==M* → L3 fixed
recorded params (workers=8, seed=1, max_time configurable; ortools version
recorded). Every run records: params (SolverRun.paramsJson), resultStatus,
objective values (L1 M*, L2 total, per-component breakdown in logJson),
wall time, validator verdict. No universal determinism claim (KNOWn issue
carried over — 8-worker repeatability is an observation).

## E6 — Partial regeneration

Solver request scope: FULL | CLASSES(ids) | GRADES(ids), warm-start
baseline = an existing timetable version (published or draft). Locked lessons
and all out-of-scope lessons are FIXED (verbatim from baseline); in-scope
unlocked lessons re-solved. Successor draft = new Timetable row
(generatedBy=PARTIAL_REGEN, parentTimetableId=baseline). Diff report
(what moved / added / removed / room+teacher changes) computed server-side
and stored in SolverRun.logJson; lockInvariants + out-of-scope invariants
verified by the independent validator before anything is persisted.

## F — Manual editor (after E works, per execution order)

APIs (all behind ADR-016 pipeline: RBAC timetable.edit → origin → zod →
transaction{mutation+audit} → error mapping):
- `POST /api/timetables/[id]/preview` — hypothetical lesson set → full
  validation verdict (same validator as solver persist path), no writes.
- `PUT /api/timetables/[id]/lessons` — full-set draft save with optimistic
  concurrency (baseChecksum; 409 CONCURRENT_MODIFICATION), validate-then-
  commit, audit before/after.
- UI (`sections/editor.tsx` + subcomponents): class / teacher / room grid
  views; dnd move (@dnd-kit), block resize within policy (popover, not
  pixel resize), lock/unlock, undo/redo (client stacks + server validation
  via preview before applying), conflict previews (invalid=red reason,
  valid=green, soft warnings=amber badges), unscheduled-lessons panel
  (remaining periods per assignment), manual placement, partial
  regeneration launcher, save draft. Teachers never see/edit drafts.

## G — Versioning & publishing

- Lifecycle: DRAFT → (independent validation) → VALIDATED → (publish)
  PUBLISHED → (supersede) ARCHIVED. RESTORE creates a NEW draft from an old
  version (parent = source); the source is never mutated.
- Publishing granularity: whole version (school), selected classes (one
  CLASS-scope published version per class, carrying exactly that class's
  lessons), selected grades (GRADE-scope per grade). Superseded per-class/
  grade versions are ARCHIVED (audited), never deleted.
- Cross-version teacher collision check at publish: union of lessons of all
  other classes' currently-PUBLISHED versions + this publication must be
  collision-free (hard; publishing fails with the colliding teacher/slots).
- Published history protected: no mutation route may touch PUBLISHED/ARCHIVED
  versions (409 PROTECTED_VERSION); deletion is not exposed; DB Restrict FKs
  (ADR-015) are the final barrier. Tests: publish → attempt mutate/restore-
  into-same-row/delete paths → all refused.
- Checksum: sha256 over canonical lesson serialization (version comparison
  + concurrency guard). Version diff: added/removed/moved/resized/room/
  teacher changes, exposed via API + UI compare view.
- Publishing history + audit records: every publish/archive/restore audited
  with before/after snapshots.
- Teacher view: `GET /api/my-timetable` — the active published lessons of
  the requesting teacher (teachers see published only; drafts never leak).

## Test plan (automated, all stages)

- Python: `solver/tests/` (unittest, no new deps): contract parsing,
  dataset diagnostics, hard-constraint battery (each violation type), soft
  penalty accounting, lexicographic fairness, infeasibility cores (AR/EN
  message structure), locks/partial regen, validator independence (rejects
  15+ deliberately invalid placements).
- Bun: dataset builder (real DB), solver-client round-trip (real python
  subprocess), solver API happy path + infeasible path (real solve),
  preview/save concurrency + protection, publish flows (school/classes/
  grades) + cross-version collisions, historical protection, RBAC
  (teacher blocked from admin endpoints), regression: full suite must stay
  green (140 existing + new).
- Performance: benchmark test on scaled synthetic datasets (6 classes /
  12 classes / 24 classes) — recorded solve+validate times in the delivery
  report; not a hard pass/fail gate beyond a generous timeout, but honest
  numbers.

## Execution order (locked)

E1 → E2 → E3 → E4 → E5 → E6 → E-API (Phase E milestone report) → F → G →
final verification + docs + delivery report. Each stage lands with its
acceptance tests before the next starts (engine usable before editor).
