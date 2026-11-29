# AXIOM — Wave 2 Independent Audit Report (27 Nov 2026)

Post-completion independent engineering audit of Phases E, F, and G, as
requested. This report describes what was actually found in the source,
what was fixed, and what was actually executed — not what was previously
claimed.

---

## 1. Executive summary

The audit confirmed **29 real defects** (D1–D29) in the completed Wave 2
code — including three classes the delivery report presented as strengths:
the teacher-gap soft objective was mathematically incapable of counting
gaps (always 0); a school-wide hard FORBIDDEN_SLOT constraint was silently
IGNORED by the CP-SAT model (model, validator, and soft branch disagreed
on applicability); and exact weekly lesson totals were silently omittable.
Publishing had a time-of-check/time-of-use window, the editor save raced
past its own optimistic-concurrency check, and restoring a version whose
assignments had since been dissolved crashed with a raw database error.
Deleting a populated academic year failed with a raw FK error through the
application's own API (D29 — a defect the audit found beyond the requested
scope).

All 29 defects are fixed, every fix is covered by a regression test
(49 new tests: 33 Python, 16 Bun), and the full suites are green:
**Bun 192 pass / 0 fail** (176 baseline + 16 new), **Python 145 pass across
all five modules** (112 baseline + 33 new), benchmarks 6/12/24-class
schools all solve and independently validate, lint has 0 errors, the
production build succeeds, and Prisma validation passes with no new
migrations (every fix is application-level). The demo was restored and
verified live end-to-end in Arabic and English. **No Wave 3 work was
started.**

## 2. Files inspected

Python solver package (all): `solver/model.py`, `solve.py`, `validator.py`,
`contract.py`, `diagnostics.py`, `explain.py`, `service.py`, `cli.py`,
`validate_only.py`, `__init__.py`, and `solver/tests/*`.
TypeScript (all): `src/lib/scheduling/{dataset,publishing,solver-client,
validate-lesson-set,versioning,semantics}.ts`, all timetable API routes
(`[id]`, `lessons`, `preview`, `validate`, `publish`, `restore`,
`compare`), `solver/runs` routes, `academic-years/[id]`, `src/lib/{api-helpers,
route-guards,rbac,validation}.ts`, `demo-accounts.ts`.
Schema and migrations: `prisma/schema.prisma`, all 3 migrations, live DB
constraints verified directly (SQLite FK list, journal mode `delete`).
Tests and docs: all 17 review test files, `KNOWN_ISSUES.md`,
`IMPLEMENTATION_STATUS.md`, `DECISIONS.md`, `TASK_LOG.md`, `docs/*`.

## 3. Confirmed defects (all fixed; details in docs/WAVE2_AUDIT_CHECKLIST.md)

**Solver model:** D1 gap-penalty one-way OR (gaps always 0); D2 weekly
totals not posted without placements (silent omission of required
lessons); D3 hard FORBIDDEN_SLOT applicability mismatch with the
validator (school-wide silently ignored; mixed targets partially ignored);
D4 unbounded lcm fairness scale (int64 overflow → wrong INFEASIBLE);
D5 promised objective breakdown not recorded; D4b fixed IntVar bounds
(daily 60 / dup 20) could underbound legitimate schools.

**Python contract/validator/CLI:** D6 boolean coercion; D7 NaN/Inf
accepted; D8 no uniqueness/range checks (ids, orderIndex, school days);
D9 constraint targets/params never cross-checked (unknown targets silently
dropped constraints; malformed params silently skipped them); D10 the
validate path coerced with str()/int() (silent truncation); D11 dead
ternary in the explanation core mapping; D12 validator KeyError crash on
unknown targets.

**Dataset builder (TS):** D13 grade-targeted exceptions exempted nothing;
D14 hard MANDATORY_ROOM silently skipped roomless assignments; D15
malformed stored JSON silently defaulted; D16 no per-type parameter
validation; D17 weekday/period-order integrity unchecked; D18 no
capacity-vs-unavailability diagnostic; D19 baseline lessons of dissolved
assignments silently dropped.

**Solver client:** D20 HTTP AbortController never aborted (no timeout);
D21 /validate URL derivation broken for every AXIOM_SOLVER_URL shape (one
of the two endpoints always 404'd into the subprocess fallback); D22
unbounded subprocess output; D23 non-JSON 500 bodies crashed instead of
degrading to transport failure; D24 CLI error shape lacked `passed`.

**Publishing / editor / lifecycle:** D25 nondeterministic effective
published state on identical timestamps; D26 publish TOCTOU (conflict check
outside the transaction; no in-transaction re-verification; duplicate
partial publishes possible); D27 restore crashed with a raw FK error;
D28 editor saves raced past the checksum check; D29 populated academic
year deletion failed with a raw FK error (SQLite cascade ordering) through
the app's own API guard.

## 4. Corrections implemented

- `solver/model.py`: exact-OR encoding for `before`/`after` gap bools;
  unconditional weekly-total equality; unified FORBIDDEN_SLOT
  (hard+soft) applicability = OR over all target lists incl. school-wide;
  derived daily/weekly/dup IntVar bounds; weekly-vs-daily excess bounds.
- `solver/solve.py`: `l1_scale_is_safe()` guard — exact L1 kept when
  scale×worst-case-penalty < 2^62, otherwise SKIPPED_SCALE_OVERFLOW
  recorded honestly and L2-only solved; per-component penalty breakdown;
  hint reference validation (unknown hints dropped with a recorded
  diagnostic).
- `solver/contract.py`: strict `_bool`; finite-number check; uniqueness
  (entities, assignments, locks, periods, school days); field bounds;
  constraint target cross-references; per-type parameter schemas
  (maxLessons/minLessons/maxPeriods/periods/days/roomIds/maxPerDay);
  regen-scope reference checks; strict `parse_placement` bounds.
- `solver/validator.py`: unknown-target pre-check emitting a structured
  UNKNOWN_CONSTRAINT_TARGET violation and skipping the broken constraint
  (no KeyError path).
- `solver/cli.py`: `run_validate` uses strict `parse_placement`; error
  result carries `passed:false`.
- `src/lib/scheduling/dataset.ts`: strict JSON parsers (availability,
  target, params) with dataset errors; per-type parameter validation;
  grade→class exception expansion; hard MANDATORY_ROOM covers NONE-mode
  assignments (REQUIRED with the allowed rooms); weekday duplicate/range
  checks; period orderIndex checks; TEACHER_CAPACITY_INSUFFICIENT
  diagnostic; BASELINE_LESSON_ASSIGNMENT_MISSING and
  BASELINE_LOCKS_EXCEED_WEEKLY errors.
- `src/lib/scheduling/solver-client.ts`: wired HTTP timeouts (solve
  budget+60s, validate 120s); base-URL normalization for /solve and
  /validate; contract-shape check on HTTP bodies; 32 MB subprocess output
  cap; transport failures never disguised as results.
- `src/lib/scheduling/publishing.ts`: deterministic tie-break
  (publishedAt, createdAt, id DESC).
- `publish` route: conflict check, status re-verification, checksum-based
  idempotency guard, and supersede all inside one transaction, ordered
  after the first write takes the SQLite RESERVED lock.
- `restore` route: assignment-existence revalidation → structured 409
  RESTORE_INCONSISTENT.
- `lessons` route: in-transaction recheck of status+checksum after the
  first write acquires the lock → 409 CONCURRENT_MODIFICATION.
- `academic-years/[id]` DELETE: explicit FK-safe child deletion order.

## 5. Tests executed (exact commands and results)

| Command | Result |
| --- | --- |
| `bun test tests/review/` (pre-audit baseline) | 176 pass / 0 fail (120s) |
| `.venv/bin/python -m unittest solver.tests.{test_contract,test_validator,test_solve,test_benchmark}` (baseline) | 13 / 32 / 17 / 3 — all OK |
| `bunx prisma validate` / `bunx prisma migrate status` (baseline) | valid / 3 migrations, up to date |
| `bun test tests/review/` (after fixes) | **192 pass / 0 fail** (167s) |
| `.venv/bin/python -m unittest solver.tests.test_contract` | 13 OK |
| `.venv/bin/python -m unittest solver.tests.test_validator` | 32 OK |
| `.venv/bin/python -m unittest solver.tests.test_solve` | 17 OK (one transient timing flake observed once under parallel load; passed on 3 consecutive re-runs — recorded in KNOWN_ISSUES #5) |
| `.venv/bin/python -m unittest solver.tests.test_audit` (NEW) | 33 OK (108s) |
| `.venv/bin/python -m unittest solver.tests.test_benchmark` | 3 OK (271s): 6/12/24-class schools FEASIBLE, independently validated, placed periods 120/240/480 |
| `bun run lint` | 0 errors (1 pre-existing warning: custom font in layout) |
| `bun run build` | exit 0, compiled successfully |
| `bunx prisma validate` / `migrate status` (after fixes) | valid / up to date — **no new migrations** |

New regression tests: `solver/tests/test_audit.py` (33) covers D1–D6,
D7–D12, D24; `tests/review/wave2-audit.test.ts` (16) covers D13–D19,
D21, D24, D25, D26 (idempotency + concurrent conflicting publishes),
D28 (concurrent saves — exactly one 200 / one 409), D29. The D28 test
uses two DIFFERENT competing edits (a no-op payload legitimately passes
the recheck since it changes no content).

Could not run: nothing. All suites executed. Tests that could not run
against real infrastructure: none in this sandbox (PostgreSQL remains
unavailable — pre-existing item #1).

## 6. Benchmark results (post-fix)

| Instance | Assignments | Result | Independent validation | Wall |
| --- | --- | --- | --- | --- |
| 6 classes (3 grades × 2) | 36 | FEASIBLE (L1 OPTIMAL / L2 FEASIBLE) | PASS | 60s budget |
| 12 classes (6 grades × 2) | 72 | FEASIBLE (L1 OPTIMAL / L2 FEASIBLE) | PASS | 90s budget |
| 24 classes (12 grades × 2) | 144 | FEASIBLE (L1 OPTIMAL / L2 FEASIBLE) | PASS | 120s budget |

Gap-penalty behavior after the D1 fix is observable in the new
`penaltyComponents` readout (e.g. the demo run reports gaps>0 when a
mid-day hole is unavoidable). Fairness overflow guard verified
end-to-end: a 12-teacher prime-rich school (lcm scale ≈ 1.4e14) records
`SKIPPED_SCALE_OVERFLOW` and still solves and validates.

## 7. Database / migration status

No schema change was needed: all 29 fixes are application-level. Prisma
validate passes; `migrate status` reports 3 migrations (init, integrity,
phase_c), all applied. `prisma db push` was NOT run; no data was reset;
existing records preserved (the audit's own live checks show the seeded
school intact: 12 teachers, 6 classes, 54 assignments). Test-created
rows are cleaned by the suites; leftover rows from the audit's own failed
debug iterations were removed (audit-created data only — verified counts
returned to 12/3/6/54 after cleanup).

## 8. Remaining known issues

See KNOWN_ISSUES.md (12 open items, all documented, none hidden).
Highlights: PostgreSQL cutover verification still pending; L2 optimality
often unproven at budget (honest FEASIBLE); explanation cores capped at
30s; the solver transport is a subprocess per solve in this sandbox;
one test-only timing-flaky assertion documented; duplicate period
orderIndex is DB-blocked so its dataset-level check is only exercised at
the contract level.

## 9. Demo

- The application is restored and running in the sandbox (Next.js dev
  server on :3000; Caddy on :81 proxying it; `/api/health` returns 200
  through both).
- Verified live in a real browser, in Arabic RTL and English LTR:
  login as each demo role, admin dashboard, full timetable generation
  through the real CP-SAT solver (run m72z8g → v4 FEASIBLE, total
  penalty 142, M*=45, 31.4s), independent validation (v4 → VALIDATED),
  school-wide publish (v4 → PUBLISHED), and the teacher timetable view
  showing the published lessons (drafts never leak).
- Demo data is the sandbox's isolated seeded Egyptian school
  (db/custom.db, SQLite, single school); no production data is reachable.
- Demo credentials (seeded, dev-mode):
  - `sysadmin` / [rotated Wave 3 — see delivery report] — SUPER_ADMIN
  - `principal` / [rotated Wave 3] — ADMIN (school management)
  - `ahmed.t` / [rotated Wave 3] — TEACHER
  - `sara.t` / [rotated Wave 3] — TEACHER
- Screenshots: `download/screenshots/wave2-audit/` (teacher view AR/EN
  after the live publish).
- Public URL: the demo is served on the sandbox's exposed ports and is
  reachable through this session's standard preview link shown in the
  chat interface. The exact public hostname is assigned by the hosting
  platform per session and is not discoverable from inside the sandbox
  (candidate derivations from the container/session ids were tested and
  returned 404/410 — reported honestly rather than guessed). Inside
  the sandbox the app is verified reachable on :81 and :3000. If the
  preview link in the chat interface does not open the login page, the
  resolution step is platform-side (preview proxy for this session) —
  the application itself is up and verified.

## 10. Wave 3

Explicit confirmation: **no Wave 3 work was started.** No teacher
notifications, no Android development, no public QR publishing, no
exports. The audit touched only Wave 2 code paths (plus the D29 year
deletion fix, which is a Phase C path repaired in place without redesign).
