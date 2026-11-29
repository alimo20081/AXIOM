# AXIOM — Wave 2 Delivery Report

Date: 2026-11-27 · Scope: Phase E (scheduling engine), Phase F (manual
editor), Phase G (versioning & publishing). Wave 3 NOT started — awaiting
authorization, as instructed.

## What Wave 2 delivers

A REAL constraint-based scheduling system, not a slot-filler: every
timetable is produced by a CP-SAT model over the school's actual rules,
independently validated by a validator that shares no code with the solver,
explained when impossible, editable by hand through the same server-side
rules, and versioned/published with physical integrity guaranteed across
versions. **No mock scheduling results anywhere in production paths; no
`prisma db push` (no migration was needed — the Phase B schema already
carried every E/F/G structure, verified model by model).**

## 1. Working scheduling engine (Phase E)

- **Dataset builder** (`src/lib/scheduling/dataset.ts`, ADR-020) — the
  normative bridge: weekly required periods vs lesson sessions vs block
  lengths; room policy (REQUIRED from requiredRoom/special-room
  eligibility/hard MANDATORY_ROOM vs PREFERRED soft vs NONE); teacher
  unavailability from the record + approved MANDATORY demands +
  FORBIDDEN_SLOT; preferences from approved STRONG(=10)/FLEXIBLE(=3)
  items; lesson-count requests surfaced to the admin, never fed to the
  solver; the constraint type×scope applicability matrix resolved to
  concrete application sets with ACTIVE exceptions subtracted; dataset
  diagnostics that explain structurally impossible configurations
  (teacher/class overload, no eligible room, unqualified assignment,
  all-days-unavailable, orphaned availability references → warnings);
  locks + regeneration scope; canonical content checksum.
- **CP-SAT model** (`solver/model.py`) — session slots with variable
  counts, placement booleans over (day × start × length × room), exact
  weekly totals including locks, class/teacher/room collision-freedom
  (physical — never switchable, rule 28), hard admin constraints (weekly
  & daily load caps, minima, consecutive limits, forbidden slots,
  subject distribution, room requirements), and integer soft penalties
  (demand preferences, gaps 2, load balance 1/pairwise unit, same-day
  duplicates 3, preferred room 5, soft admin weight×units). One-pass
  placement-index architecture (the first version rescanned; 24-class
  models now build in <1s).
- **Independent validator** (`solver/validator.py`, E3) — imports NO
  OR-Tools and receives only dataset + placements (never the model, never
  the solver's status). Re-checks every assignment, lesson, occupied
  period, all collisions, weekly totals, block legality vs breaks,
  qualifications, unavailability, rooms, hard admin constraints, lock and
  regeneration-scope invariants. A solved run is REFUSED unless this
  passes; the API route re-checks before persisting (defense in depth);
  manual saves run BOTH the TS canonical validator and this one.
- **Infeasibility explanations** (E4) — dataset diagnostics first
  (clearer than any solver core for structural problems), then a CP-SAT
  explanation model with every switchable hard element behind an
  assumption literal → `sufficient_assumptions_for_infeasibility` →
  bilingual AR/EN messages naming the teachers, classes, subjects, and
  rooms involved. Minimality explicitly NOT claimed; soft preferences
  never cause infeasibility (stated in every summary).
- **Optimization & fairness** (E5, ADR-011) — lexicographic: L0
  feasibility (never softened — hard constraints are model constraints,
  not penalties) → L1 minimize M = worst normalized per-teacher
  preference penalty in EXACT integer arithmetic (SCALE = lcm of loads)
  → L2 minimize total penalty with M fixed at M*. Adaptive budgets
  (L1 ≤ min(30s, half), L2 the remainder); L1-UNKNOWN falls back to
  L2-only with the phase status recorded honestly. Every run records
  transport, OR-Tools version, workers, seed, phase limits, phase
  statuses, wall time, and objective values (M*, SCALE, total,
  per-teacher) in `SolverRun`.
- **Partial regeneration** (E6) — scope FULL / CLASSES / GRADES with a
  baseline: locked AND out-of-scope lessons are fixed verbatim,
  in-scope lessons re-solved with warm-start hints at their old
  positions; the successor draft records `PARTIAL_REGEN` +
  `parentTimetableId` + a server-side diff against the baseline
  (added/removed/moved/unchanged) in `SolverRun.logJson`; the validator
  enforces lock + scope invariants (REGEN_SCOPE_VIOLATED).

## 2. Functional manual editor (Phase F, ADR-021)

- **One centralized mutation gate**: `POST /api/timetables/[id]/preview`
  (live conflict feedback, no writes) and `PUT
  /api/timetables/[id]/lessons` (the only manual mutation path) both run
  the SAME pipeline: fresh dataset → TS canonical per-class validation +
  cross-class teacher/room overlap checks → Python independent validator
  through the service boundary. The frontend cannot bypass backend rules
  — it renders verdicts, it never enforces them.
- **Verdict semantics**: STRUCTURAL violations (collisions, illegal
  placements) refuse the save; STRICT incompleteness (weekly totals
  short) is allowed in drafts but blocks VALIDATION; soft warnings are
  informational. The editor shows all three, live, debounced.
- **Editor UX** (`components/axiom/editor/timetable-editor.tsx`):
  class / teacher / room grids (periods incl. breaks × school days,
  RTL-aware), drag & drop with @dnd-kit (locked lessons pinned — unlock
  first), block resize 1..4 within policy via popover, lock/unlock,
  unplace, unscheduled-lessons panel with drag-to-place, undo/redo
  stacks, checksum-guarded saves (409 CONCURRENT_MODIFICATION when the
  draft moved on). Teachers never see or edit drafts.

## 3. Versioning & publishing lifecycle (Phase G, ADR-022)

- DRAFT → **VALIDATED** only when the strict independent validation
  passes against a fresh dataset → **PUBLISHED** at SCHOOL / GRADES /
  CLASSES granularity (scoped published rows carry exactly their scope's
  lessons copied from the validated draft) → **ARCHIVED** when superseded
  (never deleted; published history is protected — every mutation route
  refuses PUBLISHED/ARCHIVED versions with 409 PROTECTED_VERSION, and
  ADR-015 Restrict FKs remain the final barrier).
- **Effective published state** per class = the newest published row
  covering it; superseded rows fully covered by a new publish are archived
  inside the same audited transaction.
- **Cross-version physical integrity at publish**: newly published
  lessons vs the OTHER classes' effective published lessons must be
  teacher- and room-collision-free (409 PUBLISH_CONFLICT with the
  offending slots — a genuine conflict scenario is constructed through
  the real APIs in the tests and correctly refused).
- **Restore** creates a NEW draft from any version (lineage recorded; the
  source never mutated). **Compare** returns the structural lesson diff
  (added/removed/moved/unchanged) between any two versions of a year.
- **Publishing history**: every publish/validate/restore/save is audited
  with before/after snapshots; the audit trail from the live
  verification shows solver.run → timetable.validate → timetable.publish
  → timetable.lessons.save chains.
- **Teacher view** (`GET /api/my-timetable`): the requesting teacher's
  lessons from the effective PUBLISHED state only — drafts never leak.

## AI posture (unchanged, honored)

AI remains advisory only: it interprets teacher demands (Wave 1) and its
output becomes scheduling input ONLY through audited admin approval. The
CP-SAT engine is authoritative; no AI ever writes timetables, bypasses
hard constraints, or publishes. Explanations of infeasibility are
deterministic (CP-SAT sufficient cores + dataset diagnostics).

## Evidence

### Automated tests
- Bun suite: **177 pass / 0 fail** (16 files; 140 Wave 1 baseline + 16
  dataset + 5 solver API + 8 editor + 8 publishing). Three consecutive
  clean full-suite runs after hardening the flaky assertions exposed by
  8-worker solver nondeterminism (version-label and slot-pick assumptions
  — documented in KNOWN_ISSUES).
- Python solver suite: **65 pass / 0 fail** (contract 12, validator 27,
  solve/explain/regen/fairness 17, benchmarks 3, fixtures).
- The suites found and fixed real bugs before they shipped: T09's seeded
  cap below its own assignment load; SCHOOL-scope constraint exceptions
  not subtracted; soft MANDATORY_ROOM replacing soft room sources; the
  OR-Tools `expr == 0` boolean-context crash; the per-class validator
  misapplied to whole-school sets; the transient `(timetableId,
  assignmentId, seq)` unique violation on manual saves; the benchmark
  generator over-subscribing a single gym (the solver correctly proved
  the data infeasible); L1 max-objective failing to find first solutions
  at 24 classes (fallback + index rewrite).

### Live verification (17 screenshots: download/screenshots/phase-e-f-g/)
Arabic RTL AND English LTR: solver section (generate → FEASIBLE run
history with M*/penalty), timetables list (version statuses, edit /
validate / restore actions), editor open → real drag & drop → live
3-level verdict → save (undo/redo enabled during edit), validate →
VALIDATED, publish dialog → PUBLISHED, teacher portal showing the
published lessons (20 for T01 after the fix that added the period
structure to the teacher's overview payload).

### Performance benchmarks (honest numbers, 8 workers, seed recorded)
- 6 classes / 36 assignments / 120 periods: FEASIBLE + validated, 60s
  budget (L1 OPTIMAL).
- 12 classes / 72 assignments / 240 periods: FEASIBLE + validated, 90s.
- 24 classes / 144 assignments / 480 periods: FEASIBLE + validated (L1
  proved OPTIMAL), 120s.
- Real seeded school (6 classes, real constraints + preferences):
  FEASIBLE + validated in ~26s at a 25s budget; INFEASIBLE proof with
  bilingual explanation in ~10s when a class is fully forbidden.

### Exact changed/added file list
- New `solver/` package: `__init__.py`, `contract.py`, `diagnostics.py`,
  `validator.py`, `model.py`, `explain.py`, `solve.py`,
  `validate_only.py`, `cli.py`, `service.py`, `tests/` (fixtures,
  test_contract, test_validator, test_solve, test_benchmark).
- New lib modules: `src/lib/scheduling/solver-client.ts`,
  `validate-lesson-set.ts`, `versioning.ts`, `publishing.ts`.
- Extended lib: `dataset.ts` (new), `validation.ts` (solver + lesson
  schemas), `i18n/dictionaries.ts` (~110 new keys), overview route
  (teacher payload carries periods).
- New API routes: `api/solver/runs` (+[id]), `api/timetables` (+[id],
  [id]/preview, [id]/lessons, [id]/validate, [id]/publish, [id]/restore,
  [id]/compare), `api/my-timetable`.
- New UI: `components/axiom/editor/timetable-editor.tsx`,
  `sections/solver.tsx`, `sections/timetables.tsx`,
  `sections/my-timetable.tsx`; app-shell wiring.
- Tests: `tests/review/scheduling-dataset.test.ts`,
  `phase-e-solver.test.ts`, `phase-f-editor.test.ts`,
  `phase-g-publishing.test.ts`.
- Docs: WAVE2_PLAN.md, PHASE_E_REPORT.md, this report; ADR-020/021/022
  + PROGRESS updated; persistent records updated.

### Database migrations
**None required.** The Phase B schema (migrations 0_init, 1_integrity,
2_phase_c) already contained every structure Wave 2 needed (Timetable
statuses/scopeKey/lineage/checksum, TimetableLesson placement fields,
SolverRun result records) — verified model by model before
implementation; `prisma migrate status` unchanged and clean.

## Known limitations (documented, not hidden)

- L2 optimality is often unproven at the time budget → honest FEASIBLE
  status with incumbents; regenerate with a larger budget for better
  ones. The 12-class benchmark still shows a real bound gap (~48 vs 94
  at 45s) — the objective landscape is genuinely hard.
- Explanation cores can hit their 30s cap on larger schools →
  INFEASIBLE_UNEXPLAINED reported honestly.
- Sandbox transport spawns a python process per solve/preview (~1.5s
  overhead, recorded); production uses the FastAPI service.
- 8-worker determinism is an observation, not a guarantee (ADR-003);
  official runs record fixed parameters.
- Wave 1 inherited items (PostgreSQL cutover verification, durable rate
  limiter, session rotation) remain open.

**Stopped before Wave 3 (Phases H/I) — awaiting authorization.**
