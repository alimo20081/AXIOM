# AXIOM — Phase E Milestone Report (Wave 2)

Date: 2026-11-27 · Scope: E1–E6 + solver API. Real CP-SAT engine behind a
service boundary, independent validation, infeasibility explanations,
lexicographic fairness, partial regeneration.

## Delivered

### E1 — Scheduling semantics + dataset builder
- `src/lib/scheduling/dataset.ts` — the normative bridge (ADR-020):
  weekly periods vs sessions vs block lengths; room policy (REQUIRED /
  PREFERRED / NONE with MANDATORY_ROOM intersect/replace semantics); demand
  item mapping (MANDATORY→hard, STRONG=10/FLEXIBLE=3→soft, lesson-count
  requests→admin notes, never solver input); constraint applicability
  matrix (type×scope) resolved to concrete application sets with ACTIVE
  exceptions subtracted; dataset diagnostics (teacher/class overload, no
  eligible room, unqualified assignment, all-days-unavailable, orphaned
  availability references→warnings); locks + regeneration scope;
  canonical checksum (sha256 over sorted placements).
- Data fix surfaced BY the builder: seeded teacher T09 had 24 approved
  periods vs a 20 cap — corrected to 25 through the real audited API
  (seed + dev DB), evidence the diagnostics work on real data.

### E2 — CP-SAT engine (`solver/` Python package)
- `contract.py` — strict JSON contract parsing (mirrors dataset.ts;
  rejects unknown shapes with precise messages).
- `model.py` — session-slot formulation with variable session count,
  placement bools (day×start×length×room), exact weekly totals
  (Σlength+locks), class/teacher/room collision-freedom, teacher
  unavailability (record + approved demands + FORBIDDEN_SLOT), room
  eligibility/availability, hard admin constraints (load caps, daily
  min/max, consecutive limits, distribution), soft penalties (demand
  preferences, gaps=2, balance=1 pairwise, same-day dup=3, room pref=5,
  soft admin weight×units). Placement-index architecture: one-pass
  bucketing (24-class model builds <1s; the first version rescanned and
  was 20× slower).
- `solve.py` — L0 diagnostics → L1 fairness → L2 total (adaptive time
  budget; L1-UNKNOWN fallback to L2-only, honestly recorded); every
  phase status inspected before reading values; incumbents returned as
  FEASIBLE when unproven.
- `cli.py` / `service.py` — stdin/stdout JSON and FastAPI HTTP
  transports behind one contract (ADR-003); `src/lib/scheduling/
  solver-client.ts` — HTTP first (AXIOM_SOLVER_URL), python subprocess
  fallback, transport recorded in SolverRun.paramsJson.

### E3 — Independent validation
- `solver/validator.py` — imports NO ortools, receives only dataset +
  placements: weekly totals, block legality (breaks/contiguity/policy),
  class/teacher/room collisions, unavailability (record+demands),
  room eligibility/availability, hard admin constraints, lock
  invariants, regeneration-scope invariants; soft violations reported as
  warnings. A solve result is refused unless this validator passes; the
  API route re-checks `validation.passed` before persisting (defense in
  depth) and the TS `validateTimetableLessons` remains the persist-time
  gate for manual edits (Phase F).

### E4 — Infeasibility explanations
- Dataset diagnostics (clearer than any solver core for structural
  problems) + CP-SAT explanation model: every switchable hard element
  behind an assumption literal; `sufficient_assumptions_for_infeasibility`
  → bilingual (AR/EN) messages naming teachers/classes/subjects/rooms;
  minimality explicitly NOT claimed; physical collisions never switchable
  (rule 28); soft preferences never cause infeasibility (stated in the
  summary).

### E5 — Optimization & fairness
- Lexicographic: L1 minimize M = max normalized per-teacher preference
  penalty (exact integer arithmetic, SCALE=lcm(loads)); L2 minimize total
  subject to M==M*. Recorded per run: OR-Tools version, transport,
  workers, seed, phase limits, phase statuses, wall time, objective
  values (M*, SCALE, total, per-teacher penalties) — SolverRun.paramsJson
  + logJson.

### E6 — Partial regeneration
- scope FULL/CLASSES/GRADES + baseline: locked AND out-of-scope lessons
  fixed verbatim (dataset builder); warm-start hints for in-scope lessons;
  successor draft records generatedBy=PARTIAL_REGEN + parentTimetableId;
  server-side diff against baseline (added/removed/moved/unchanged) in
  SolverRun.logJson; validator enforces REGEN_SCOPE_VIOLATED.

### Solver API
- `POST /api/solver/runs` (ADR-016 pipeline: RBAC timetable.generate →
  same-origin → zod → dataset → solve → validate → persist draft+run+
  audit in ONE transaction; 422 dataset errors; 503 solver unavailable;
  INFEASIBLE recorded honestly with explanation, no timetable),
  `GET /api/solver/runs`, `GET /api/solver/runs/[id]`.

## Evidence

- Python suite: `python -m unittest discover -s solver/tests` — **65 pass /
  0 fail** (contract 12, validator 27, solve/EXPLAIN/REGEN/FAIRNESS 17,
  benchmarks 3 + fixtures).
- Bun suite: **161 pass / 0 fail** (140 Wave 1 baseline + 16 dataset +
  5 solver API). The solver API tests run the REAL solver (subprocess
  transport) against the REAL seeded school: full generation (156/156
  weekly periods placed, all assignments exact, break never crossed),
  partial regeneration (out-of-scope lessons verbatim), solver-proven
  INFEASIBLE with bilingual explanation naming the class, dataset-error
  path, RBAC + CSRF.
- Real solve of the seeded school: status FEASIBLE (L1 OPTIMAL M*=45,
  L2 incumbent), independent validation PASS, ~26s at 25s budget.
- Benchmarks (honest numbers, 8 workers, seeds recorded):
  6 classes/36 assignments: FEASIBLE validated, 60s budget;
  12 classes/72 assignments: FEASIBLE validated, 90s;
  24 classes/144 assignments: FEASIBLE validated (L1 OPTIMAL), 120s.
  Every solved benchmark passes independent validation.

## Bugs found & fixed during this phase (all by the tests)

1. Teacher cap vs seed load inconsistency (T09) — found by the dataset
   diagnostics on real data.
2. SCHOOL-scope constraint exceptions were not subtracted from
   application sets.
3. MANDATORY_ROOM replaced soft room sources even when the constraint
   itself was soft.
4. `expr == 0` boolean-context crash in the model builder (OR-Tools
   BoundedLinearExpression).
5. Benchmark generator over-subscribed a single gym (48 PE periods in 40
   slots) — the solver correctly proved it infeasible; the data was
   wrong, not the engine.
6. L1 max-objective could not find first solutions at 24 classes →
   raised L1 ceiling + L2-only fallback (recorded honestly).
7. Fairness equality assertion was flaky under 8-worker incumbents →
   deterministic single-worker fairness tests asserting proven OPTIMAL.

## Known limitations (documented, not hidden)

- L2 optimality is often unproven at the time budget → honest FEASIBLE
  status with incumbents (aSc-class tools do not prove optimality
  either). Regenerate with a larger maxTimeSeconds for better incumbents.
- Explanation cores for larger schools may hit the 30s explanation cap →
  INFEASIBLE_UNEXPLAINED reported honestly.
- 8-worker determinism remains an observation, not a guarantee (ADR-003).
- Subprocess transport spawns python per run (~1.5s interpreter +
  OR-Tools import overhead); production uses the FastAPI service.

NEXT: Phase F (manual timetable editor) — not started.
