# AXIOM — Implementation Progress Log

Persistent checklist required by the assignment. Status values:
`done`, `verified`, `in progress`, `planned (phase X)`.

## Phase A — Research & architecture (this repository + report)

| Item | Status |
|---|---|
| aSc Timetables feature research (official site + help center) | done — cited in report |
| Scheduling engine comparison (CP-SAT vs Timefold vs FET vs custom) | done — cited in report |
| CP-SAT sandbox verification: solve + independent validation | **verified** (OPTIMAL in 0.11 s, 50 lessons, validator PASS) |
| CP-SAT determinism experiment | **verified** (1 worker / 8 workers: 1 distinct solution over 3 runs each, OR-Tools 9.15) |
| CP-SAT infeasibility explanation (assumptions) | **verified** (returns sufficient subset, e.g. [lesson_0, lesson_2]) |
| MCP / OpenCode / Capacitor / FCM / Arabic typography research | done — cited in report |
| Architecture document + diagrams | done — report §3 + diagrams |
| Database schema (24 models) | **verified** — migrated via `prisma db push` |
| Roadmap with milestones & acceptance criteria | done — report §10 |

## Phase B — Foundation skeleton

| Item | Status |
|---|---|
| Next.js 16 project structure (modular monolith) | **verified** (lint clean, dev server 200) |
| Prisma schema + SQLite sandbox / PostgreSQL target | **verified** (db push + seed OK) |
| Seed: Egyptian school, Sun–Thu, 8 teaching periods + break after P4, 3 grades × 2 classes, 9 subjects, 12 teachers, 54 assignments, 2 sample demands, 3 admin constraints | **verified** (counts queried) |
| scrypt password hashing (node:crypto) | **verified** (login tests) |
| Opaque HttpOnly session cookies (hashed tokens in DB, revocation) | **verified** (login/logout/me via curl + browser) |
| Login rate limiting (10 failures / 5 min / IP) | implemented (in-memory; durable store in Phase I) |
| RBAC permission matrix enforced in backend routes | **verified** (teacher sees only own data; unauthenticated → 401) |
| Audit logging (append-only) | **verified** (auth.login / login_failed / logout / bootstrap recorded & displayed) |
| Arabic-first RTL + English LTR with server-side direction switch | **verified** (dir/lang flip browser-tested) |
| Health check `/api/health` (app + DB + counts) | **verified** (200, counts correct) |
| Admin/teacher app shells with honest planned states | **verified** (browser) |
| IBM Plex Sans Arabic typography (CDN + local fallback) | **verified** (fonts installed locally, renders Arabic) |

Not implemented in Phase B (by design): school settings write APIs, user
management UI, academic year copy, notifications, MCP server, solver service.

## Known problems / limitations (Phase B)

1. SQLite in sandbox → no enums / native JSON; String-encoded JSON fields,
   PostgreSQL migration documented in `docs/ARCHITECTURE.md`.
2. In-memory rate limiter resets on restart (fine for skeleton; Phase I item).
3. Sessions: no rotation on privilege-sensitive actions yet (Phase I item).
4. Only read-only admin views; write flows arrive with Phase C.
5. Automated tests beyond API/browser smoke checks not yet added (Phase I).

## Next milestone — Phase C (school management)

Write APIs + UI for academic years, grades, classes, subjects, teachers,
qualifications, rooms, and period configuration. Acceptance criteria are in
the report §10.

## Phase A/B closure (26 Nov 2026)

- Engineering report delivered: download/AXIOM_Engineering_Report.docx (31 pages,
  20-source register, 4 architecture diagrams, roadmap with acceptance criteria);
  postcheck 0 errors; PDF render verified page-by-page (no blank pages, no
  placeholder artifacts).
- Audit log count in the live DB: 7 events (bootstrap + logins/logouts/failures
  recorded during verification) — audit trail active.
- Dev server: GET / 200, /api/health 200 (db ok) — final state verified.

## Phase B Architecture Review & Correction (26 Nov 2026, before Phase C)

Independent technical review of code vs. report vs. schema. Deliverable:
`download/AXIOM_PhaseB_Review_Report.docx` (findings with severity, exact
references, corrections, tests). Repository-side record:
`docs/ARCHITECTURE.md` ADR-010..013 (+ amendments to ADR-004/005).

Corrections applied (each with a passing reproducing test — `bun test
tests/review/`, 59 tests, 0 fail; CP-SAT experiment rerun exit 0):

| Correction | Test evidence |
|---|---|
| Scheduling semantics canonicalized: weekly periods vs sessions vs blocks; periodIndex = Period.orderIndex incl. breaks; Σ length == weeklyLessonsApproved | scheduling-semantics.test.ts (rules 1–3) |
| Blocks can never cross a BREAK / unavailable period | scheduling-semantics.test.ts + CP-SAT Experiment 1b (validator rejects break-crossing block) |
| TimetableLesson slot index documented as NOT collision prevention; overlap validator added | scheduling-semantics.test.ts (rule 6) |
| Timetable unique fixed: NULL-dodging 5-column unique → non-null scopeKey unique | guards-db.integration.test.ts (P2002 on duplicate CLASS-scope version) |
| School FKs added for AcademicYear + Room (Restrict) | guards-db.integration.test.ts (P2003 on bogus schoolId) |
| rbac.requirePermission dead code removed; route-guards applied in /api/overview | guards-db.integration.test.ts (401/403/pass with real sessions) |
| Demo credentials env-gated (UI + seed) | demo-accounts.test.ts (prod → hidden; seed refuses) |
| scrypt N=2^17 (OWASP min) + async + legacy-hash compatibility | password.test.ts (N=16384 legacy hash still verifies) |
| Rate limiter: rightmost XFF key + map sweeping | rate-limit.test.ts; live audit row ip=198.51.100.7 |
| Audit critical events fail-closed | audit.test.ts (critical → throws) |
| validation.ts created (zod enum single source of truth) | validation.test.ts |
| Locks/partial-regen semantics + fairness lexicographic hierarchy | scheduling-semantics.test.ts (rule 7) + CP-SAT Experiment 4 |
| Removed: /api/route.ts scaffold, next-auth + next-intl deps, .env from git; Prisma query logging gated to dev; lint ignores for report tooling (lint now actually clean) | repo-hygiene.test.ts; `bun run lint` → 0 errors |

Smoke test after corrections (running dev server): health 200, login
(sysadmin + ahmed.t) 200 with legacy hashes, /api/overview admin snapshot +
teacher own-demands only, 401 unauthenticated, logout + audit rows written.

Known-remaining (documented, needs human/product decision — see review
report §Unresolved questions): CSRF token layer (scheduled Phase C), durable
rate-limit store, session rotation, Postgres migration incl. EXCLUDE
constraint + audit REVOKE, multiple isCurrent years guard, soft-reference
FK policy (publishedById/requiredRoomId/etc.), login timing equalization,
health endpoint counts exposure.

## Phase B correctness & integrity pass (26 Nov 2026, before Phase C)

Independent review of `schema.prisma` + the CP-SAT experiment script found
correctness and integrity defects. All were corrected with reproducing
automated tests; nothing was rewritten, no data was lost. Migration history
introduced: `prisma/migrations/0_init` (baseline, marked applied — no data
touched) and `1_integrity` (hand-written, data-preserving: every table
rebuild copies rows; new columns backfilled). Docs: ADR-014/015 added,
ADR-003/004/010/011/012 amended.

| Correction | Test evidence |
|---|---|
| CP-SAT: every required experiment has explicit PASS/FAIL; exit non-zero on any failure; status checked (OPTIMAL/FEASIBLE/INFEASIBLE/UNKNOWN/MODEL_INVALID) before reading values; failed runs never hashed | cpsat-regression.test.ts (exit 0 + per-experiment RESULT lines); forced-failure harness returned rc=1 |
| CP-SAT 1b: teacher unavailability integrated (candidates + model + independent validator); Ahmed cannot receive a Sunday lesson; validator independently detects an illegal Sunday placement | cpsat-regression.test.ts ("Ahmed Sunday blocks in solution: 0", "validator rejects Ahmed-on-Sunday placement: YES") |
| CP-SAT 1b: independent block validator checks class/subject/day/start, positive capped length, covered teaching periods, contiguity, class/teacher collisions, availability, exact weekly totals; 13 deliberately invalid placements rejected for the expected reason | cpsat-regression.test.ts (all PASS: lines) |
| CP-SAT: single-period validator separated from block validator (row-counting is correct ONLY for single-period schedules) | cpsat_experiment.py validate_single_period_solution docstring + separation; scheduling-semantics.test.ts unchanged and green |
| CP-SAT 3: literal→name mapping fixed (old output reported the wrong core: lesson_0+lesson_2 instead of lesson_0+lesson_1); every returned literal verified registered; sufficiency verified by re-solve; non-minimality documented | cpsat-regression.test.ts ("sufficient assumption core (correctly mapped…['lesson_0_required'", "re-solve … INFEASIBLE") |
| CP-SAT 4: exact integer normalization via scale = lcm(lesson counts) (1000//n was inexact); 4 cases incl. unequal teacher lesson counts; brute-force cross-validation of L1/L2/naive optima; principle-not-policy documented | cpsat-regression.test.ts; cpsat_experiment_output.txt regenerated (exit 0) |
| DB: academic-year consistency via composite FKs (ADR-014) — cross-year assignment combos, cross-year timetable lessons, cross-year GRADE/CLASS scope references all P2003; positive controls accepted | db-integrity.test.ts |
| DB: missing relations added (TimetableLesson.room/teacher, ClassGroup.defaultRoom/homeroomTeacher, Assignment.requiredRoom/preferredRoom, Timetable.parentTimetable, AcademicYear.copiedFrom, user references publishedById/verifiedById/approvedById/revokedById/reviewerId/requestedById); bogus references P2003 | db-integrity.test.ts |
| DB: published history protected (ADR-015) — deleting assignment/class/subject/teacher/room/year/grade under a published lesson is P2003; timetable→lessons cascade preserved (version lifecycle); assignment with no history still deletable | db-integrity.test.ts |
| DB: timetable scope integrity CHECK (canonical scopeKey, no irrelevant scope IDs, GRADE/CLASS same-year composite FKs); duplicate versions P2002 | db-integrity.test.ts |
| DB: one current academic year per school — partial unique index (schoolId) WHERE isCurrent; switch flow (unset, set) verified in one transaction | db-integrity.test.ts |
| DB: CHECK constraints for lesson lengths (1..4), dayIndex (0..6), periodIndex ≥ 1, positive weekly counts, capacities, block lengths (1..4), year date ranges — plus drift guard (all constraints asserted present in the live DB) | db-integrity.test.ts |
| Migration data preservation: row counts identical before/after (verified on a copy first, then live); PRAGMA foreign_key_check clean; seed re-verified on a fresh throwaway DB | db-integrity.test.ts; migration dry-run output |

Test totals after the pass: `bun test tests/review/` → 93 pass / 0 fail
(10 files); CP-SAT suite exit 0 (`scripts/cpsat_experiment_output.txt`).

Known limitations after this pass (all documented in ADR-004/014/015):
- PostgreSQL behavior remains UNVERIFIED in this sandbox (no daemon); the
  same test suite must run against PostgreSQL before production cutover.
- CHECK constraints and the partial unique index live in SQL migrations;
  Prisma cannot model them. A future Prisma-GENERATED migration that
  rebuilds one of these tables silently drops its CHECKs — the drift-guard
  test fails if that happens; such migrations must be hand-edited.
- The CP-SAT experiment suite needs a Python env with ortools
  (`uv venv .venv && uv pip install ortools`); without it the regression
  test skips loudly (never silently green).

Implementation-status matrix (correctness pass, explicit four-state split):

1. **Implemented and tested** (each with a passing automated test above):
   CP-SAT regression gate incl. status handling, unavailability, extended
   block validator with 13 negative cases, exact fairness normalization with
   brute-force cross-checks, corrected infeasibility literal mapping;
   DB composite year-consistency FKs, missing relations, deletion policy
   matrix, timetable scope CHECK, one-current-year partial index, domain
   CHECKs, migration data preservation; seed on the new schema.
2. **Implemented but not independently tested**: none — every correction in
   this pass has a reproducing test.
3. **Documented but not implemented** (PostgreSQL cutover items):
   PG equivalents of the CHECK constraints (`ALTER TABLE ... ADD
   CONSTRAINT ... CHECK (...)`), the one-current-year index in PG syntax,
   the `EXCLUDE` constraint over covered period ranges (ADR-010), and the
   audit `REVOKE UPDATE/DELETE` hardening (ADR-012). These cannot be
   implemented in the SQLite sandbox.
4. **Not yet verified**: PostgreSQL engine behavior of the whole constraint
   set (no daemon in the sandbox); multi-process write concurrency on the
   SQLite file (single-writer serialization is documented, not
   stress-tested); CP-SAT 8-worker determinism is an OBSERVATION, not a
   guarantee.

## Phase C — administrative configuration (Wave 1, 27 Nov 2026): COMPLETE

Executed after the Wave 1 roadmap reorganization (Phases C+D = Wave 1).
All screens connect to real backend functionality; no mockups.

| Item | Status |
|---|---|
| Migration `2_phase_c` (additive: Teacher.availabilityJson, Subject.archived; hand-edited purely-ADDITIVE SQL — Prisma's generated variant would have rebuilt Subject and dropped its CHECK) | **verified** (CHECKs present post-migration, rows preserved, drift-guard test green) |
| CSRF layer (ADR-017): SameSite=Lax + assertSameOrigin on every POST/PATCH/DELETE | **verified** (cross-origin → 403 CSRF_ORIGIN_MISMATCH; absent Origin allowed) |
| Phase C mutation pipeline (ADR-016): RBAC → origin → zod → transaction{mutation+audit} → error mapping | **verified** (27-test API suite: phase-c-api.test.ts) |
| Write APIs: academic-years (+isCurrent switch transaction), periods (+reorder two-pass renormalization), grades, classes (year derived from grade), subjects, teachers (+structured availability), teacher-qualifications (verify/reject/unverify guards), rooms (+availability), assignments (rule-13 qualification gate, block policy), constraints (structured params per type, target-id existence), constraint-exceptions (create/revoke only — no delete, rule 27) | **verified** (27 tests; live UI end-to-end) |
| Delete protections (ADR-015 policy → friendly 409s): year/grade/class/subject/teacher/room/period/assignment/qualification/constraint with reasons | **verified** (409 codes asserted per entity) |
| Weekly-invariant protection (weeklyLessonsApproved/maxBlockLength blocked while lessons placed) | **verified** (409 ASSIGNMENT_IN_USE) |
| Rule 13 gate (assignment requires VERIFIED qualification; UI filters teacher list, API is the barrier) | **verified** (400 TEACHER_NOT_QUALIFIED; UI teacher dropdown shows only MATH-verified teachers for MATH) |
| Management UI: dashboard (real workload + honest over-cap flag), academic (years+grades+classes), periods (+up/down reorder), subjects, teachers (+eligibility mgmt + availability editor), rooms (+availability), assignments (qualification-gated picker, filters), constraints (+exceptions + revoke) | **verified** (live browser walk-through; room create→audit→delete→audit via UI) |
| Arabic RTL / English LTR for all new screens | **verified** (dir/lang flip; snapshots in download/screenshots/phase-c/) |
| Seed fix: AdminConstraint targets now store DB ids (old seed stored grade LEVEL and subject CODE — caught during UI verification when targets showed raw values) | **verified** (live DB migrated to canonical ids; targets resolve to names) |

Test totals after Phase C: `bun test tests/review/` → 120 pass / 0 fail
(11 files; +27 Phase C API tests). `bun run lint` → 0 errors (1 pre-existing
warning). `bun run build` → success (all 23 API routes compiled).

Known Phase C decisions (DECISIONS.md 16–22; ADR-016/017/018):
read model is /api/overview only (no per-entity GETs); constraint exceptions
have revoke-only lifecycle; availability semantics are re-validated at solve
time (Phase E); PostgreSQL cutover items remain open (inherited).

Next: Phase D — teacher demands & AI interpretation (Wave 1 continues).

## Phase D — teacher demands & AI interpretation (Wave 1, 27 Nov 2026): COMPLETE

| Item | Status |
|---|---|
| Demand submission portal (teacher role): free text AR/EN, verbatim storage, server-side language detection, immutable after submission (no teacher edit/delete routes exist) | **verified** (20-test API suite + live UI) |
| AI interpretation adapter (ADR-019): provider-independent interface + zai (LLM, strict-JSON prompt) + rules (deterministic AR/EN extractor) with automatic fallback; per-item + overall confidence; payload-schema validation with invalid-item dropping | **verified** (unit tests: 4 rules-interpreter cases incl. the "واحدة"-vs-"الأحد" false-match fix; live: real LLM interpreted Arabic + mixed demands correctly) |
| Interpretation at submission + admin re-interpret action (audited; AI outage never blocks submission) | **verified** (demand.submit / demand.interpret audit rows) |
| Admin review: reject requires comment; approve materializes (editable) items — NOTE items stay informational; immutable decision trail (ALREADY_REVIEWED) | **verified** (API tests + live UI: rejection refused without comment, bilingual message) |
| Conflict detection vs fixed constraints (WORKLOAD_EXCEEDED, ALL_DAYS_UNAVAILABLE) + exception-required approval (rule 27) creating audited ConstraintExceptions linked to demand items | **verified** (unit + API tests + conflicts preview endpoint) |
| Teacher portal UI: submission form, AI preview with confidence, status history | **verified** (live; screenshots download/screenshots/phase-d/) |
| Admin review UI: verbatim original + immutability note, AI items with confidence badges, editable category/severity/payload, conflicts check, exception reason, approve/reject | **verified** (live; full approve + reject flows exercised) |

Test totals after Phase D: `bun test tests/review/` → 140 pass / 0 fail
(12 files; +20 Phase D tests). Lint 0 errors (1 pre-existing warning).
Build success (all routes incl. /api/demands + [id]/interpret|review|conflicts).

Bugs found & fixed during Phase D verification:
1. Rules interpreter: bare Arabic /احد/ false-matched داخل "واحدة" (one) —
   tightened to definite-article forms.
2. Arabic "extra lesson" phrasing with a subject between the nouns
   ("حصة رياضيات إضافية") missed — regex broadened.
3. Review dialog: uncontrolled payload inputs keyed by index kept stale text
   after re-interpretation replaced the item list — key now includes the
   payload (remounts on change).
4. db-integrity drift guard asserted an exact snapshot count (teacherDemand
   == 2) — changed to >= seed counts: the dev DB legitimately grows with
   real usage; preservation means seed rows still exist.

WAVE 1 COMPLETE — delivery report in docs/WAVE1_DELIVERY_REPORT.md.
Stopped before Wave 2 as instructed (authorization required).


## Wave 2 (Phases E, F, G) — 2026-11-27 — COMPLETE

- **Phase E (engine)**: dataset builder (ADR-020) + `solver/` python package
  (contract / diagnostics / independent validator / CP-SAT model with a
  one-pass placement index / explanation via sufficient assumption cores /
  lexicographic L1-fairness → L2-total solve with adaptive budgets) +
  HTTP & subprocess transports + `/api/solver/runs` routes. Real solve of
  the seeded school: all 156 weekly periods placed, independent validation
  PASS, bilingual INFEASIBLE explanations name the conflicting entities.
  Benchmarks (honest): 6/12/24-class schools all FEASIBLE + validated
  (60/90/120s budgets; L1 proved OPTIMAL at 24 classes).
- **Phase F (editor)**: one centralized validation gate (ADR-021) for every
  manual mutation; preview + lessons-save routes with optimistic
  concurrency and published-history protection; grid editor (class /
  teacher / room views, drag & drop, resize, lock, unscheduled placement,
  undo/redo, debounced 3-level live verdicts). Live drag→validate→save
  cycle verified in AR + EN.
- **Phase G (versioning)**: DRAFT→VALIDATED→PUBLISHED→ARCHIVED lifecycle
  with the strict independent-validation gate; SCHOOL/GRADES/CLASSES
  publishing; effective published state per class; supersede-by-archive;
  cross-version teacher/room physical integrity gate at publish (a genuine
  conflict scenario is constructed through the real APIs in the tests);
  restore; compare; teacher view (published only).
- **Tests**: bun 177 pass / 0 fail (3 consecutive full runs; 16 files),
  python 65 pass / 0 fail, lint 0 errors (1 pre-existing warning), build
  success. NO database migration was needed — the Phase B schema already
  carried every E/F/G structure.
- Reports: docs/PHASE_E_REPORT.md, docs/WAVE2_DELIVERY_REPORT.md.
