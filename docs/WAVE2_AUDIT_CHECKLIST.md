# AXIOM — Wave 2 Independent Audit Checklist (pre-modification snapshot)

**STATUS (27 Nov 2026): ALL 29 defects (D1–D29) FIXED and regression-tested.**
Post-fix suites: bun 192/0 (176 baseline + 16 new); Python 145 OK (112 baseline + 33 new);
benchmarks OK; lint 0 errors; build OK; prisma valid, no new migrations. See
docs/WAVE2_AUDIT_REPORT.md for the full report.

Baseline recorded BEFORE any modification (27 Nov 2026):

- Bun suite (`bun test tests/review/`): **176 pass / 0 fail** (120 s)
- Python `solver.tests.test_contract`: **13 OK**
- Python `solver.tests.test_validator`: **32 OK**
- Python `solver.tests.test_solve`: **17 OK** (59 s)
- Python `solver.tests.test_benchmark`: **3 OK** (271 s; 6/12/24-class synthetic schools solve + validate)
- `bunx prisma validate`: valid; `prisma migrate status`: 3 migrations, up to date

## Confirmed defects (verified against source, to be fixed + regression-tested)

### Python
- **D1 Gap objective broken** — `model.py _quality_penalties`: `before/after` vars only
  constrained by `b <= sum(earlier)` (posted twice, no OR enforcement) — solver may leave
  them 0, so `gap >= before + (1-busy) + after - 2` never forces; teacher gaps are
  systematically undercounted (objective component always 0).
- **D2 Weekly totals silently omittable** — `_weekly_totals` posts the exact equality only
  when placement entries exist; an assignment with NO structurally legal placements gets no
  constraint and its required lessons silently disappear from a "feasible" timetable.
- **D3 FORBIDDEN_SLOT applicability mismatch (hard branch)** — a school-wide hard
  FORBIDDEN_SLOT (no targets) is silently IGNORED by the hard branch; teacher+class mixed
  targets honor only teachers; room+class mixed targets ignore rooms. The validator and the
  soft branch use full OR semantics — the hard branch must match.
- **D4 Fairness scale overflow** — `fairness_terms` returns lcm of teacher weekly counts
  with no bound; `m_var` is `NewIntVar(0, 10**9)`. Large lcm (realistic prime-rich counts)
  makes the L1 model wrongly INFEASIBLE or overflows CP-SAT int64. No guard, no record.
- **D5 Objective breakdown not recorded** — solve.py docstring promises per-component
  breakdown; the objective dict carries none.
- **D6 Boolean coercion in contract** — `is_hard=bool(...)`, `requiresSpecialRoom=bool(...)`
  coerce arbitrary truthy values.
- **D7 NaN/Infinity accepted** — `_num` accepts NaN; `maxTimeSeconds=NaN` passes both bounds
  checks.
- **D8 No uniqueness/range checks** — duplicate entity/assignment IDs, duplicate period
  orderIndex, duplicate school days, out-of-range days/orders silently accepted.
- **D9 Constraint target/params unvalidated** — appliesTo* ids are never cross-checked
  (unknown ids silently drop constraints inside the model); constraint params are an
  arbitrary dict (malformed params silently skip the constraint in model + validator).
- **D10 cli validate path coerces** — `run_validate` uses `str()/int()` coercion instead of
  the strict `parse_placement` (e.g. `dayIndex: 3.7` silently truncates to 3).
- **D11 explain.py dead ternary** — `lit if lit >= 0 else (-lit - 1 if False else lit)`.
- **D12 Validator KeyError crash path** — `ds.teacher_by_id[tid]` / class / subject direct
  indexing on constraint targets can crash instead of returning structured errors.

### TypeScript
- **D13 Grade-level exceptions ignored** — dataset builder subtracts only directly-listed
  exempt classes; an exception targeting a GRADE exempts nothing.
- **D14 Hard MANDATORY_ROOM skips roomless assignments** — assignments with roomMode NONE
  are skipped; the hard mandate is silently unenforced for them.
- **D15 Malformed stored JSON silently defaulted** — parseAvailability/parseTarget/
  parseParams/exceptionTargets/weekdaysJson return empty defaults on parse/shape failure
  with no diagnostic.
- **D16 No per-type constraint param validation (TS)** — invalid params pass through to the
  Python contract (which, pre-fix D9, silently dropped them).
- **D17 Period/day integrity unchecked (TS)** — duplicate orderIndex, school days outside
  0..6, duplicate school days never diagnosed.
- **D18 Availability-capacity contradiction unchecked** — a teacher whose hard
  unavailability (record + approved demands) leaves fewer slots than their approved weekly
  load is only reported as a bare solver INFEASIBLE, never as a dataset error.
- **D19 Baseline lessons silently dropped** — `if (!assignment) continue` in the baseline
  loop: partial regeneration silently loses out-of-scope lessons of dissolved assignments.
- **D20 No HTTP timeout** — solveViaHttp creates an AbortController but never aborts; a
  stalled service hangs the request forever.
- **D21 /validate URL derivation broken** — solve posts to AXIOM_SOLVER_URL as-is, validate
  appends /validate; the two are inconsistent for any URL shape (one of the two always 404s
  into the subprocess fallback).
- **D22 Unbounded stdout/stderr accumulation** in the subprocess transport.
- **D23 500-with-garbage crashes instead of falling back** — `res.json()` SyntaxError from a
  proxy error page propagates as an unstructured error; no result-schema sanity check.
- **D24 cli `_error_result` lacks `passed`** — validate-mode contract errors surface as an
  undefined `passed` field on the TS side.
- **D25 Nondeterministic effective published state** — `orderBy: publishedAt desc` only;
  identical timestamps give nondeterministic effective timetables.
- **D26 Publish TOCTOU** — the cross-version conflict check runs OUTSIDE the transaction;
  concurrent publishes can both pass it; no in-transaction re-verification of draft status;
  duplicate GRADES/CLASSES publishes of the same validated draft are possible.
- **D27 Restore FK crash** — restoring a version whose lessons reference dissolved
  assignments fails with a raw DB FK error (500) instead of a structured 409.
- **D28 Lessons-save checksum race** — baseChecksum verified outside the transaction;
  two concurrent saves with the same stale checksum both apply (last-writer-wins silently).

## Non-defects investigated and confirmed sound
- Collision-freedom is never switchable (physical, rule 28) — model + validator agree.
- Hard constraints are never demoted into the objective (weights only on soft penalties).
- Lock/REGEN scope invariants enforced by both validators; out-of-scope lessons reappear.
- E3 gate runs in both the solve path and the editor save path (TS + Python validators).
- Solver never touches the DB; web app never embeds OR-Tools (subprocess/HTTP boundary).
- Published history protected: Restrict FKs + 409 PROTECTED_VERSION on every mutation route.
- scopeKey unique constraint prevents duplicate (year, scope, versionLabel) rows at DB level.
