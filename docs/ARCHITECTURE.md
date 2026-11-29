# AXIOM — Architecture Decision Log (condensed)

The full researched version with sources is the engineering report
(`download/AXIOM_Engineering_Report.docx`). This file is the repo-side record.
Phase B review (26 Nov 2026) added ADR-010..013 and amended ADR-004/005;
the review findings report is `download/AXIOM_PhaseB_Review_Report.docx`.
Phase B correctness & integrity pass (26 Nov 2026) added ADR-014/015,
amended ADR-003/004/010/011/012, and introduced the SQL migration history
(`prisma/migrations/0_init`, `1_integrity`).
Phase C (Wave 1, 27 Nov 2026) added ADR-016/017/018 and migration
`2_phase_c` (additive: Teacher.availabilityJson, Subject.archived).

## ADR-001 — Deployment model: modular monolith, single school

One installation = one school (Phase 1). All top-level tables carry `schoolId`
so multi-tenancy later is a migration, not a rewrite. No microservices except
the solver (ADR-003). AcademicYear/Room now enforce their School FK
(onDelete: Restrict) — review correction D2.

## ADR-002 — Web/API: Next.js 16 App Router (TypeScript)

Backend route handlers + service modules under `src/` keep one deployable.
NestJS was the alternative (DI, structured modules) — deferred; the module
boundaries (`src/lib/*`, `src/app/api/*`) can be extracted mechanically if
scale demands it.

## ADR-003 — Scheduling engine: Python + Google OR-Tools CP-SAT (separate service)

Verified in this sandbox (`scripts/cpsat_experiment.py`, OR-Tools 9.15):
- solved a 3-class Sun–Thu instance with hard constraints → OPTIMAL 0.11 s,
  independent validation PASS;
- determinism: single-worker and 8-worker runs each produced 1 distinct
  solution over 3 runs (reported as an honest OBSERVATION — the experiment
  passes when every run solves and validates);
- `sufficient_assumptions_for_infeasibility` returns a sufficient (not
  necessarily minimal) subset — usable for "explain why impossible".

Phase B review additions, corrected and hardened in the correctness pass:
- **Regression gate**: EVERY required experiment (1, 1b, 2, 3, 4) has an
  explicit PASS/FAIL result and the script exits non-zero if any fails;
  every experiment inspects its solver status (OPTIMAL/FEASIBLE/
  INFEASIBLE/UNKNOWN/MODEL_INVALID) BEFORE reading any solution value;
  failed runs are never hashed. Automated in `tests/review/cpsat-regression.test.ts`
  (spawns the script, asserts exit 0 + per-experiment RESULT lines).
- Experiment 1b (blocks): weekly requirement counted in periods (Σ block
  lengths); blocks can never cross the break; teacher UNAVAILABILITY is
  integrated into candidate generation, model construction and the
  independent validator (Ahmed can never receive a Sunday lesson); the
  independent validator checks valid class/subject/day/start, positive
  capped length, covered teaching periods, contiguity, class/teacher
  collisions, availability and exact weekly totals, and rejects 13
  deliberately invalid placements for the expected reason. The
  single-period validator (Experiment 1) is a SEPARATE function that counts
  rows and must never be reused for block schedules.
- Experiment 3 correction: the returned values are LITERAL values (variable
  indices), not lesson indices — the old code mislabeled the core as
  {lesson_0, lesson_2} when the actual core was {lesson_0, lesson_1}. The
  corrected mapping (`literal_display_name`) maps literal -> variable name,
  verifies every returned literal is a registered assumption, and verifies
  SUFFICIENCY by re-solving the model constrained to the core alone
  (minimality is explicitly NOT claimed).
- Experiment 4 (fairness): normalization is now EXACT integer arithmetic on
  a common scale = lcm(lesson counts) with coefficients scale//n (the old
  `1000 // n` was inexact for any n not dividing 1000); four cases including
  unequal teacher lesson counts; every case is cross-validated against a
  brute-force enumeration of the true optima. The experiment demonstrates
  an optimization PRINCIPLE, not the complete AXIOM fairness policy.

The solver runs as a separate Python service (FastAPI, JSON contract over
HTTP) because OR-Tools is a native library with Python bindings; the web app
never embeds the solver. Deterministic policy: official generation runs use
fixed parameters (workers, seed) recorded in `SolverRun.paramsJson`.
Sandbox setup: `uv venv .venv && uv pip install --python .venv/bin/python ortools`
(the regression test auto-discovers `.venv/bin/python`, then `python3`).

## ADR-004 — Database: PostgreSQL in production, SQLite in sandbox

Sandbox has no PostgreSQL daemon. Schema is written PostgreSQL-first; sandbox
deltas: enums → validated Strings (zod in `src/lib/validation.ts`), JSON →
String payloads. Phase B review behavioral test matrix (both engines must pass
before Phase C write APIs ship):
- NULLs are DISTINCT inside UNIQUE indexes on both engines — nullable scope
  columns must never carry a uniqueness guarantee (fixed via `scopeKey`,
  ADR-010);
- SQLite serializes writers; PostgreSQL MVCC does not — timetable mutations
  must use transactions with unique constraints as the collision guard;
- DateTime precision and string-collation differences must be covered by the
  Phase C API test suite on both engines.

**Migration history (correctness pass)**: `prisma/migrations/0_init` is the
baseline of the pre-correction schema (marked applied on the existing sandbox
DB — no data touched); `1_integrity` is a hand-written, DATA-PRESERVING
migration (every table rebuild copies all rows; new columns are backfilled)
that implements ADR-014/015 and the CHECK constraints. Prisma cannot express
CHECK constraints or partial indexes, so they live in the migration SQL and
in `tests/review/db-integrity.test.ts` as a drift guard: a future
Prisma-GENERATED migration that rebuilds one of these tables would silently
DROP its CHECKs — the guard test fails if that happens, and the migration
must then be hand-edited (`--create-only`) to preserve them. PostgreSQL
production equivalents (no table rebuild needed there):
`ALTER TABLE ... ADD CONSTRAINT ... CHECK (...)` and
`CREATE UNIQUE INDEX ... ON "AcademicYear"("schoolId") WHERE "isCurrent"`.
PostgreSQL remains UNVERIFIED in this sandbox (no daemon available) —
explicitly recorded as an open verification item, to be closed by running
the same test suite against a PostgreSQL instance.

## ADR-005 — Auth: opaque cookie sessions + scrypt

No NextAuth dependency (removed from package.json in review — it was unused
while present); scrypt via node:crypto (no native deps); tokens random 32
bytes, only sha256 stored; sessions revocable; HttpOnly + SameSite=Lax +
Secure in production.

Phase B review amendments:
- scrypt parameters raised to the OWASP Password Storage Cheat Sheet minimum
  for scrypt (N=2^17=131072, r=8, p=1; Argon2id is OWASP's first choice but
  needs a native dependency, which this ADR avoids); hashing/verification is
  async and parameter-aware so legacy hashes keep verifying (format carries
  N/r/p per hash);
- the login rate limiter keys on the RIGHTMOST x-forwarded-for entry (the
  one appended by the trusted reverse proxy) and sweeps its failure map
  (memory bound); assumption: exactly one trusted proxy (Caddy) in front.
- demo credentials are env-gated (`src/lib/demo-accounts.ts`): hidden in
  production, seed refuses fixed-password users unless AXIOM_DEMO_SEED=1.

## ADR-006 — Arabic-first i18n & RTL

Locale cookie drives `<html lang dir>` server-side (verified flip ar↔en in
browser). Dictionaries are typed; missing keys fail the build (en must mirror
ar). Mixed teacher text renders via `<bdi>` isolation (verified in review:
app-shell.tsx lines 533/637/639). Numerals/dates via `Intl` with ar-EG/en-GB
locales. Fonts: IBM Plex Sans Arabic (CDN + local fallback installed in
sandbox).

## ADR-007 — AI/MCP posture (design for Phases D/G)

AI never writes timetables or overrides constraints; it interprets teacher
demands into structured candidates pending admin approval. AXIOM will expose
an MCP server (JSON-RPC, Streamable HTTP transport) with whitelisted,
backend-authorized tools; publishing/deletion are not AI-exposed. Provider-
independent adapter layer (configurable per school).

## ADR-008 — Android: Capacitor wrapper + FCM (planned Phase H)

Shared responsive web code, WebView runtime, FCM push with category muting.
React Native was the alternative (native UI at the cost of a second UI code
base) — rejected for code sharing on a simple teacher portal.

## ADR-009 — Public class timetables

Opaque per-class token (`PublicLink.token`, 32 bytes) → `/public/t/<token>`;
visible fields configurable; no PII beyond what admins allow; students need
no accounts.

## ADR-010 — Timetable version identity & concurrency-safe mutations (review)

The original `@@unique([academicYearId, scope, gradeId, classGroupId,
versionLabel])` never fired for GRADE/CLASS rows: both SQLite and PostgreSQL
treat NULLs as distinct inside unique indexes, so duplicate scope+version
rows were insertable (verified by test pre-fix). Correction: a canonical
NON-NULL `scopeKey` ("SCHOOL" | "GRADE:<id>" | "CLASS:<id>", built by
`src/lib/validation.ts timetableScopeKey()`) is the actual collision
constraint: `@@unique([academicYearId, scopeKey, versionLabel])`.
Concurrency contract for every timetable mutation (Phase C+): run inside a
transaction, rely on unique constraints as serialization guards, then
re-validate with `validateTimetableLessons()` before commit. Slot collision
prevention is NOT an index: the `(timetableId, dayIndex, periodIndex)` index
is query performance only; the PostgreSQL production target adds an EXCLUDE
constraint over covered period ranges.

Correctness-pass amendment: scope integrity is now DB-enforced, not
comment-enforced — the `Timetable_scope_shape_check` SQL CHECK rejects
SCHOOL rows carrying gradeId/classGroupId or a non-canonical scopeKey,
GRADE rows without a same-year grade, and CLASS rows with irrelevant IDs;
the GRADE/CLASS scope references are year-checked composite FKs
(ADR-014). Duplicate versions are additionally impossible at the DB level
via `@@unique([academicYearId, scopeKey, versionLabel])`. All shapes are
tested in `tests/review/db-integrity.test.ts`.

## ADR-011 — Canonical scheduling semantics & optimization hierarchy (review)

`src/lib/scheduling/semantics.ts` is the normative, tested reference:
- WEEKLY REQUIRED PERIODS: `Assignment.weeklyLessonsApproved` counts
  teaching periods per week; multi-teacher class-subjects are multiple
  Assignment rows each carrying their own count.
- LESSON SESSION = one TimetableLesson row; `periodIndex` is the
  Period.orderIndex of the FIRST covered period; `length` = consecutive
  teaching periods spanned.
- Weekly invariant: Σ lesson.length per assignment == weeklyLessonsApproved
  (periods, not rows) ⇒ 4-period blocks can never distort weekly counts
  (verified: CP-SAT Experiment 1b + semantics tests).
- Blocks (1..4, ≤ min(assignment, subject) cap) may never cover a BREAK,
  missing period, or non-consecutive orderIndex.
- Locks: locked lessons are excluded from regeneration scope and must
  reappear verbatim in successor versions (fixed variables/hints).

Optimization hierarchy (mathematically precise, replaces the report §8.4
single-objective wording): lexicographic by solve phases —
L0 hard feasibility (INFEASIBLE ⇒ stop, report assumption core);
L1 fairness: minimize M where M ≥ p(t) = Σ penalties(t)/|lessons(t)|
(per-teacher normalized penalty — max-min fairness);
L2 minimize the weighted sum of soft penalties subject to M == M*;
L3 determinism: fixed (workers, seed) parameters recorded in SolverRun.
Hard constraints are model constraints and validator errors — never
demote-able into the objective.

Correctness-pass amendment (experiment math fixed): the normalization
p(t) = penalty(t)/n(t) is implemented in EXACT integer arithmetic on the
common scale SCALE = lcm(n_t) with coefficients c(t) = SCALE // n_t (exact,
since SCALE % n_t == 0), so norm(t) = penalty(t)·c(t) equals p(t)·SCALE for
ARBITRARY positive lesson counts — the earlier `1000 // n_t` scaling was
only exact when n_t divided 1000. The corrected Experiment 4 runs four
cases (equal counts, two unequal-count cases, one three-teacher case),
verifies L1/L2 statuses before reading values, and cross-checks every
optimum against a brute-force enumeration. On every case the naive
total-penalty optimum admits an unfair solution (max p = 1.0) that the
lexicographic hierarchy excludes at NO extra total penalty (e.g. the
{A:2, B:3} case: M* = 2/3 vs 1.0, totals equal). The experiment demonstrates
the PRINCIPLE, not the complete AXIOM fairness policy (production adds
weighted preference categories and workload caps).

## ADR-012 — Audit: append-only + fail-closed critical events (review)

AuditLog stays insert-only (no update/delete path in application code —
enforced by tests/review/repo-hygiene.test.ts; PostgreSQL production step:
REVOKE UPDATE/DELETE and/or triggers). Audit writes for security-relevant
events (auth.*) are now critical: a failed audit write fails the request
(fail-closed) instead of silently losing the record; non-critical events
remain fire-and-forget.

Correctness-pass amendment: AuditLog deliberately carries NO foreign key
to User (ADR-015): the append-only trail must survive user deletion and
must never be blocked by referential checks. `actorUserId` is stored as
plain text and may reference a deleted account (historical fact).

## ADR-013 — Authorization entrypoint (review)

`src/lib/route-guards.ts` (authenticateRequest + authorizeUser) applies the
`src/lib/rbac.ts` permission matrix for every authenticated route; Phase B
review found the matrix was defined but never consulted by any route. All
Phase C+ routes must use these guards so every timetable mutation follows
the same validation (ADR-010 validator) and authorization (this ADR) path.

## ADR-014 — DB-level academic-year consistency via composite foreign keys (correctness pass)

Problem: nothing prevented an Assignment from referencing a class or subject
of another academic year, or a TimetableLesson from referencing an
assignment of another year than its timetable — the schema only *documented*
those rules, and the review explicitly rejected claiming referential
integrity where only application-level validation exists.

Solution (chosen after prototyping, applied in `prisma/migrations/1_integrity`):
- every parent gains the composite anchor `@@unique([id, academicYearId])`
  (Grade, Subject, Assignment, Timetable);
- children carry a year-consistent composite FK:
  `ClassGroup(gradeId, academicYearId) -> Grade(id, academicYearId)`,
  `Assignment(classGroupId, academicYearId) -> ClassGroup(id, academicYearId)`
  and `Assignment(subjectId, academicYearId) -> Subject(id, academicYearId)`,
  `Timetable(gradeId|classGroupId, academicYearId) -> ...`,
  `TimetableLesson(assignmentId, academicYearId) -> Assignment(id, academicYearId)`
  and `TimetableLesson(timetableId, academicYearId) -> Timetable(id, academicYearId)`;
- the denormalized `academicYearId` on ClassGroup/TimetableLesson CANNOT
  drift: the composite FK to its own parent pins it.

Semantics notes (verified by test on SQLite, identical on PostgreSQL):
- optional composite FKs are legal: Timetable.gradeId/classGroupId are
  nullable, and both engines use MATCH SIMPLE semantics — a row with a NULL
  FK column suspends that FK (exactly the SCHOOL-scope case);
- Prisma 6 supports both composite FKs to compound uniques and mixed-nullability
  composite FK fields (prototyped before committing to this design).

Write-path contract (Phase C+): every timetable/assignment/lesson write must
supply the denormalized `academicYearId` (derivable from its parent); the DB
then makes cross-year references impossible (P2003), verified by
`tests/review/db-integrity.test.ts` including positive controls.

## ADR-015 — Deletion policy matrix: published history is never cascade-erased (correctness pass)

Problem: several `onDelete: Cascade` chains could erase published timetable
history as a side effect of a routine delete (assignment → lessons; class/
subject → assignments → lessons; academic year → timetables).

Policy (implemented by migration `1_integrity`, tested in
`tests/review/db-integrity.test.ts`):
- RESTRICT (deletion blocked while referenced; archiving is the removal
  flow): TimetableLesson.assignment/room/teacher; Timetable.academicYear/
  grade/classGroup; Assignment.classGroup/subject/teacher/requiredRoom;
  TeacherDemand.academicYear/teacher/reviewer; SolverRun.academicYear/
  requestedBy; every User attribution (publishedById, verifiedById,
  approvedById, revokedById); Timetable.parentTimetable;
  AcademicYear.copiedFrom.
- SET NULL (config preference evaporates, the history row survives):
  ClassGroup.defaultRoom, ClassGroup.homeroomTeacher, Assignment.preferredRoom,
  Teacher.userId, SolverRun.timetableId, ConstraintException.demandItemId.
- CASCADE (composition/config only, never published-history-bearing):
  Timetable→TimetableLesson (version lifecycle), Grade→ClassGroup,
  AcademicYear→Grade/Period/Assignment/AdminConstraint, TeacherQualification,
  DemandItem, RoomSubjectEligibility, Session, Notification,
  NotificationPreference, PublicLink.

Consequences: teachers/rooms are deactivated or archived (status fields),
never deleted while history references them; deleting an academic year is an
explicit, nearly-empty operation guarded by Timetable/SolverRun/TeacherDemand
restricts; deleting an assignment requires deleting its timetables' lessons
first (explicit, audited admin action). AuditLog deliberately carries NO FK
to User (ADR-012): the append-only trail outlives users.

One-current-year rule: a partial unique index on `AcademicYear(schoolId)
WHERE isCurrent = 1` enforces at most one current year per school (Prisma
cannot express it; PostgreSQL equivalent `CREATE UNIQUE INDEX ... WHERE
"isCurrent"`). Switching the current year is a transaction: unset the old,
set the new (tested).

## ADR-016 — Phase C mutation pipeline & read model (Wave 1, 27 Nov 2026)

Every administrative write route follows one pipeline (tested in
`tests/review/phase-c-api.test.ts`, 27 tests): `authorizeRequest` (RBAC
matrix, ADR-013) → `assertSameOrigin` (ADR-017) → zod body validation
(`src/lib/validation.ts` Phase C entity schemas — single source of truth) →
`db.$transaction` containing the mutation AND its audit row (auditTx from
`src/lib/api-helpers.ts` — atomic fail-closed audit: the row commits with the
mutation or not at all) → Prisma error mapping (P2002→409 DUPLICATE,
P2003→409 FK_INVALID, P2025→404 NOT_FOUND; business guards throw friendly
codes like TEACHER_NOT_QUALIFIED / PERIOD_IN_USE / *_HAS_HISTORY).
Read model: `/api/overview` is the admin console's SINGLE read endpoint
(one round trip; the shell refetches after every successful mutation);
no per-entity GET routes exist — they would duplicate read logic.
Business rules enforced server-side (never client-only): rule 13
(assignment requires VERIFIED TeacherQualification — the UI additionally
filters the teacher list, but the API is the gate), block policy
(assignment.maxBlockLength ≤ subject.maxBlockLength, ADR-011), one current
year per school (switch = transaction), weekly-invariant protection
(weeklyLessonsApproved / maxBlockLength changes blocked while lessons are
placed — 409 ASSIGNMENT_IN_USE; lesson surgery is Phase F editor work),
archive-first deletion policy (friendly 409 with reasons; ADR-015 matrix
enforced by Restrict FKs as the final barrier).

## ADR-017 — CSRF: SameSite=Lax + server-side Origin check (Wave 1, 27 Nov 2026)

The Phase B review scheduled a CSRF layer for Phase C. Implementation:
session cookies are SameSite=Lax (already) AND every state-changing route
calls `assertSameOrigin(req)` (`src/lib/route-guards.ts`): a present Origin
that does not match the request authority (Host header, falling back to the
URL authority for runtimes that omit Host) → 403 CSRF_ORIGIN_MISMATCH; an
absent Origin is allowed (non-browser clients — CSRF protection cannot help
an attacker who already has the cookie). Browsers always attach Origin to
cross-site state-changing requests, so a mismatch reliably identifies CSRF.
A per-request token layer was rejected for now (no gain over Lax+Origin for
this threat model); revisit if third-party embed contexts are ever needed.

## ADR-018 — Teacher availability storage (Wave 1, 27 Nov 2026)

Rule 15 ("teachers may be unavailable for entire days or individual periods")
had NO storage in the Phase B schema (Room had availabilityJson; Teacher had
nothing). Solution: additive `Teacher.availabilityJson` (migration
`2_phase_c`, hand-edited to be purely ALTER TABLE ADD COLUMN — the
Prisma-generated variant rebuilt Subject and would have dropped its
migration-1 CHECK; drift-guard test protects this). Canonical structure
(zod-validated `AvailabilitySchema`):
  { "unavailableDays": number[],                          // dayIndex 0..6
    "unavailablePeriods": [{ "day": 0..6, "periods": number[] }] }
`periods` reference Period.orderIndex (canonical, ADR-011); whole-day and
partial entries for the same day are contradictory and rejected. Structural
validation happens at write time; semantic validation against the actual
period structure happens at solve/preview time (a changed period structure
can orphan references — flagged, not rejected; recorded in KNOWN_ISSUES.md).
UI: shared AvailabilityEditor (whole-day switches + per-period checkboxes
fed by the year's real teaching periods). Subject.archived (DECISION-19) was
added in the same additive migration.

## ADR-019 — Phase D: teacher demands & AI interpretation (Wave 1, 27 Nov 2026)

**Demand immutability (rule 17)**: no teacher PATCH/DELETE route exists for
demands — enforced by route surface, not by convention; review decisions are
final (ALREADY_REVIEWED on re-review). The admin edits the STRUCTURED items
during review; the original text is verbatim for everyone.

**AI posture (rule 29, ADR-007 realized)**: `src/lib/ai/adapter.ts` defines
the provider-independent interpreter interface with TWO real implementations:
`zai-provider.ts` (z-ai-web-dev-sdk chat completion, strict-JSON prompt,
backend only) and `rules-provider.ts` (deterministic AR/EN pattern extraction
— weekday/period/block/lesson-count semantics, honest confidence values).
Provider selection: AXIOM_AI_PROVIDER env (default zai); provider failure
falls back to rules — a demand is never lost to an AI outage
(aiStatus records what actually happened; admin can re-interpret).
Every interpreted item is validated against its category payload schema
(`DemandItemPayloadSchemas` in validation.ts — single source of truth);
invalid items are dropped, never guessed into place. Interpretations are
ADVISORY: they become active scheduling rules (DemandItem.active=true) only
through the audited administrative review (demand.approve).

**Conflict policy (rules 27–28)**: `src/lib/demands/conflicts.ts` detects
WORKLOAD_EXCEEDED (lesson-count requests vs Teacher.maxWeeklyLessons and
active hard MAX_WEEKLY_LOAD constraints) and ALL_DAYS_UNAVAILABLE
(unavailability covering every configured school day). Approval with
conflicts REQUIRES an exceptionReason; conflicts tied to an AdminConstraint
row create audited ConstraintExceptions linked to the demand item
(demandItemId). Teacher-cap conflicts (no constraint row) require the reason
but create no exception — the admin either edits the cap (Phase C screens)
or the item. Physical constraints (teacher/room collisions) are NOT
exceptable here at all — they are Phase E solver hard constraints.

**Known AI nuance**: the LLM may return near-canonical subject codes
("Math" vs "MATH"); payloads pass structural validation, and the admin
review dialog exists precisely to correct such details before approval.

## ADR-020 — Scheduling semantics, dataset boundary & solver service (Wave 2, 27 Nov 2026)

Phase E realizes ADR-003/011 with one normative DATASET BUILDER and one
solver package:

- **Dataset builder** (`src/lib/scheduling/dataset.ts`): the single normative
  producer of the solver dataset. Weekly required periods =
  Assignment.weeklyLessonsApproved; sessions = TimetableLesson blocks
  (1..4 consecutive TEACHING periods, never crossing breaks); room policy
  per assignment: REQUIRED (requiredRoomId / special-room eligibility /
  hard MANDATORY_ROOM) vs PREFERRED (preferred/default room, soft) vs NONE;
  demand-item mapping: MANDATORY→hard unavailability, STRONG=10 /
  FLEXIBLE=3→soft penalties, LESSON_COUNT_REQUEST→admin-visible note
  (NEVER solver input — the solver must satisfy weeklyLessonsApproved
  exactly; count changes are materialized by editing assignments);
  constraint applicability matrix (type×scope) resolved in TS to concrete
  application sets, ACTIVE exceptions subtract affected targets only;
  dataset ERRORS abort solves with bilingual explanations (overloads, no
  eligible room, unqualified assignment, all-days-unavailable), warnings
  surface orphaned references. Locks: locked + out-of-scope lessons are
  fixed; regen scope FULL/CLASSES/GRADES.
- **Solver service boundary**: one JSON contract, two transports
  (`src/lib/scheduling/solver-client.ts`): HTTP (FastAPI `solver/service.py`
  via AXIOM_SOLVER_URL, production) → subprocess (`.venv/bin/python -m
  solver.cli`, sandbox/tests; python discovery AXIOM_PYTHON→.venv→python3).
  The web app never embeds OR-Tools.
- **Model** (`solver/model.py`): session slots with variable counts,
  placement bools (day×start×length×room), exact weekly totals incl. locks,
  collision-freedom as model constraints (physical — never switchable,
  rule 28), availability as switchable constraints (explanation model),
  hard admin constraints, soft penalties (demand prefs; gaps 2/period;
  load balance 1/pairwise unit; same-class-subject extra session 3;
  periods; preferred room 5/period; soft admin weight×units).
  One-pass placement-index architecture: O(constraints × slots)
  buckets.
- **Independent validation (E3)**: `solver/validator.py` imports NO ortools and
  receives only dataset + placements — never the model or the solver's own
  success status. A solved run is refused unless this validator passes; the
  API route re-checks `validation.passed` before persisting anything
  (defense in depth), and Phase F manual saves run the TS
  `validateTimetableLessons` against a FRESH dataset build. A timetable can
  be marked VALIDATED only when the independent validators pass.
- **Infeasibility explanations (E4)**: dataset diagnostics first (structural
  impossibilities get clearer messages than any solver core), then a CP-SAT
  explanation model with every switchable hard element behind an assumption
  literal → `sufficient_assumptions_for_infeasibility` → bilingual messages
  naming teachers/classes/subjects/rooms. Minimality explicitly NOT claimed.
- **Lexicographic optimization (E5)**: L0 feasibility → L1 minimize
  M = max per-teacher normalized preference penalty (exact integers,
  SCALE=lcm(loads)) → L2 minimize total subject to M==M* (L1-UNKNOWN falls
  back to L2-only, recorded honestly) → recorded params (transport,
  ortools version, workers, seed, phase limits/statuses, objective values).
- **Partial regeneration (E6)**: scope + baseline → locked AND out-of-scope
  lessons fixed; warm-start hints; successor draft generatedBy=PARTIAL_REGEN
  with parentTimetableId; server-side diff in SolverRun.logJson; validator
  enforces lock + scope invariants (REGEN_SCOPE_VIOLATED).

## ADR-021 — Manual editor mutation pipeline (Wave 2, 27 Nov 2026)

Phase F realizes the centralized timetable mutation path demanded by
ADR-010/016 for manual edits:

- ONE validation gate for every manual mutation (`src/lib/scheduling/
  validate-lesson-set.ts`): build a FRESH dataset (no baseline locks — a
  draft may unlock/move anything; locks are regeneration pins, not edit
  constraints) → TS canonical validation (per-class
  `validateTimetableLessons` for weekly totals/block legality/class
  collisions + `findOverlaps` for cross-class teacher/room collisions)
  → PYTHON independent validator through the service boundary
  (`solver/cli.py validate` / `POST /validate` — no model, no solve).
  The verdict distinguishes STRUCTURAL violations (refused on save:
  collisions, illegal placements) from STRICT incompleteness (drafts may
  be incomplete — VALIDATION requires completion) from soft warnings
  (informational).
- `POST /api/timetables/[id]/preview` — hypothetical validation for the
  editor's live conflict feedback (read-only, debounced client-side);
  `PUT /api/timetables/[id]/lessons` — the ONLY manual mutation gate:
  RBAC(timetable.edit) → origin → zod (full lesson set + baseChecksum) →
  status gate (only DRAFT/VALIDATED school drafts; PUBLISHED/ARCHIVED →
  409 PROTECTED_VERSION) → optimistic concurrency (checksum mismatch →
  409) → the validation gate → ONE transaction (delete+recreate lessons
  with payload ids — in-place seq renumbering trips the
  (timetableId,assignmentId,seq) unique transiently) + checksum + status
  transitions (content change resets VALIDATED→DRAFT) + audit.
- teacherId on lessons is inherited from the assignment (a teacher swap
  is an assignmentId swap — rule 13 stays airtight end to end).
- The editor UI (`components/axiom/editor/timetable-editor.tsx`) is a
  thin client: class/teacher/room grids, @dnd-kit drag&drop (locked
  lessons pinned), block resize/lock/unplace via popover, unscheduled
  panel, undo/redo stacks, debounced live verdicts, checksum-guarded
  saves. NO scheduling rule is enforced client-side.

## ADR-022 — Timetable versioning & publishing (Wave 2, 27 Nov 2026)

Lifecycle: SCHOOL-scope DRAFT (the only editable artifact) → VALIDATED
(independent strict validation passed) → PUBLISHED → ARCHIVED
(superseded, never deleted). Publishing granularity: SCHOOL (one row) /
GRADES (one row per grade) / CLASSES (one row per class), each carrying
exactly its scope's lessons copied from the VALIDATED school draft.

- Effective published state per class = the newest (by publishedAt)
  PUBLISHED row covering that class (`effectivePublishedLessons`,
  src/lib/scheduling/publishing.ts). Superseded rows fully covered by a
  new publish are ARCHIVED inside the same audited transaction;
  partially covered rows stay (recency resolves).
- Publish-time physical integrity: the union of OTHER classes' effective
  published lessons and the newly published lessons must be teacher- and
  room-collision-free (409 PUBLISH_CONFLICT with the colliding slots —
  physical constraints are never bypassable, rule 28).
- RESTORE creates a NEW draft from any version (parentTimetableId
  lineage); the source is never mutated. COMPARE returns the structural
  lesson diff (added/removed/moved/unchanged).
- Teacher view (`GET /api/my-timetable`): the requesting teacher's
  lessons from the effective PUBLISHED state only — drafts never leak to
  teachers; published history is read-only for everyone.
