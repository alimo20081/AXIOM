# AXIOM — Known Issues (persistent)

Newest first. Anything listed here is documented, not hidden.

## Open

1. **PostgreSQL unverified in sandbox** — run the full suite against
   PostgreSQL before cutover (ADR-004). The 27 Nov 2026 audit additionally
   fixed FK-ordering fragility in year deletion (D29) by deleting children
   explicitly; the same explicit order is safe on PostgreSQL. The Wave 3
   migration (`20261127013000_wave3_notifications_publiclinks`) is portable
   SQL except SQLite `DATETIME` → PG `TIMESTAMP(3)` type names — an explicit
   item for the cutover checklist.
2. **L2 optimality is often unproven at the time budget** — incumbents are
   returned honestly as FEASIBLE with phase statuses recorded (aSc-class
   tools do not prove optimality either); larger maxTimeSeconds gives
   better incumbents. The 12-class benchmark leaves a bound gap at its
   budget — the objective landscape is genuinely hard.
3. **Explanation cores may hit their 30s cap on larger schools** —
   INFEASIBLE_UNEXPLAINED is reported honestly with the observation.
4. **Solver transport**: sandbox uses a python subprocess per solve
   (~1.5s process + OR-Tools import overhead, recorded in
   SolverRun.paramsJson.transport); production runs the FastAPI service
   (AXIOM_SOLVER_URL — either the base URL or one ending in /solve; both
   are normalized since the audit). Editor live validation uses the same
   transports. HTTP requests carry a hard timeout (solve budget + 60s;
   validate 120s) and the subprocess transport caps output at 32 MB.
5. **8-worker CP-SAT nondeterminism** — observed behavior, not a guarantee
   (ADR-003); official runs record fixed parameters.
6. **CSRF layer is Origin-check + SameSite=Lax + explicit public-origin
   allowlist (DECISION-23)** — behind a Host-rewriting proxy the operator
   MUST set AXIOM_TRUSTED_ORIGINS (every mutation 403s otherwise; fixed +
   regression-tested in Wave 3). Revisit if third-party embed contexts are
   ever needed.
7. **Teacher availabilityJson references Period.orderIndex** — structural
   validation only at write time; semantic validation happens at
   solve/preview time (orphaned references surface as warnings). Since the
   audit, MALFORMED stored JSON (parse/shape failure) is a dataset ERROR,
   never a silent default.
8. **In-memory rate limiter resets on restart** (login + public links) —
   acceptable for single-node deployments; needs a shared store behind a
   multi-instance deployment. **No session rotation on
   privilege-sensitive actions** — both deferred (documented in the Wave 3
   security review; no Wave 3 feature depends on them).
9. **First-solution search on large tightly-COUPLED schools remains hard**
   — since 2 Dec 2026 the feasibility phase solves scheduling-independent
   components separately (shared class/teacher/room) and hints the merged,
   independently validated schedule into the optimization phases, so
   grade-isolated staffing (the benchmark shape, and the common real
   school) scales to 24 classes and beyond; a school whose staffing couples
   EVERYTHING into one component still depends on the monolithic search and
   can return UNKNOWN at large sizes (recorded honestly). L1 exact-lcm is
   SKIPPED (recorded as `SKIPPED_SCALE_OVERFLOW`) when the lcm scale ×
   worst-case per-teacher penalty would exceed the CP-SAT int64-safe
   ceiling — a realistic prime-rich school hits this; the timetable itself
   is unaffected (D4).
10. **Prisma-generated migrations can drop CHECK constraints** — any future
    Prisma-generated migration that rebuilds a CHECK-guarded table MUST be
    hand-edited (`--create-only`); the drift-guard test
    (tests/review/db-integrity.test.ts) fails loudly if this is missed.
11. **Duplicate period orderIndex is blocked by the DB UNIQUE constraint**
    (academicYearId, orderIndex) — the dataset-level
    PERIOD_ORDER_INDEX_DUPLICATE check is second-line defense.
12. **Test suites publish in the SHARED main year** (phase-g + wave2-audit
    suites) — running the suites supersedes/cleans the previously PUBLISHED
    demo state; after any full-suite run, re-publish a validated draft to
    restore the live demo (done at Wave 3 final verification). Test-only
    issue; production data is never deleted (ADR-015 Restrict FKs).
13. **Push delivery requires provider configuration** — without
    FCM_CREDENTIALS_JSON (server) + google-services.json (app), deliveries
    are recorded SKIPPED_NO_PROVIDER and the in-app notification center is
    the delivery channel. The Android debug APK was built + verified; the
    RELEASE signing step (keystore) remains for the operator
    (docs/ANDROID.md).
14. **The demo preview runs `next dev`** (not the standalone production
    build) — dev-mode indicators are visible; production deployments use
    `bun run build` + `.next/standalone/server.js` (docs/DEPLOYMENT.md).
15. **Public-link per-IP rate limiting is in-memory** (resets on restart,
    per-instance) — see item 8.
16. **Sandbox recycles drop non-archived runtime state (28 Nov 2026
    incident — MITIGATED, kept open as a platform constraint)** — the
    platform rewrites `.env` on every boot and its archive excludes
    `.venv`; a recycle previously reproduced BOTH release-blocking classes
    (CSRF allowlist gone → all mutations 403; Python runtime gone →
    solver/PDF 503). Mitigations: deployment values live in `.env.local`
    (archived, platform-untouched) and `scripts/ensure-python-runtime.sh`
    self-heals `.venv` at every boot (via the `dev` script). Residual risk:
    on a COLD recycle the Python runtime may take up to ~1 minute before
    solver/PDF work (routes return honest 503s meanwhile; `pyruntime.log`
    shows progress). Locked by `tests/review/deployment-config.test.ts`.
17. **The preview gateway 502s requests ≥ ~30 s (28 Nov 2026 incident —
    MITIGATED)** — measured: 25.6 s delivered; 30.7 s/45.9 s/62 s all
    returned 502 to the browser although the server completed and persisted
    each request. Synchronous solves are clamped to 20 s
    (`AXIOM_SOLVE_TIME_CAP` + `effectiveSolveBudget` + UI budgets 15/30/45);
    longer-running future endpoints (e.g. an async solve API) must either
    stay under the cutoff or be polled.
18. **The demo box (3.9 GB RAM, no swap) can OOM-kill the dev server when
    the full test suite and/or `next build` run while it is serving (28 Nov
    2026: the kernel killed next-server at ~1.5 GB RSS during suite +
    build; the preview then 502'd until the server was restarted)** —
    operational hazard of running verification against the live demo, not a
    code defect. Recovery: `cd /home/z/my-project && bash
    scripts/daemonize.sh dev.out /home/z/my-project bun run dev` (verified
    28 Nov: server restored, health 200, full workflow re-verified).
    Prefer pausing heavy verification or freeing memory before production
    builds on the same box.

## Closed (kept for context)

- **2026-11-28 release-blocking incident — RESOLVED, live-verified through
  the deployed preview.** Symptom: almost every action showed
  "حدث خطأ غير متوقع". Root causes (shared class: sandbox recycle dropped
  deployment runtime state): ① the platform's `/start.sh` rewrites `.env`
  each boot with only `DATABASE_URL`, erasing `AXIOM_TRUSTED_ORIGINS` →
  every browser mutation (all POST/PATCH/DELETE behind the Host-rewriting
  gateway) returned 403 CSRF_ORIGIN_MISMATCH; ② the project archive
  excludes `.venv` → solver and PDF-export Python runtime gone (503s);
  ③ `AXIOM_PUBLIC_BASE_URL` lost with `.env` → QR codes would have minted
  internal URLs; ④ the gateway's ~30 s cutoff made the UI's then-default
  30/60/120 s solve budgets return 502 to the browser while the solve
  silently completed server-side. Fixes: deployment config moved to
  `.env.local`; `scripts/ensure-python-runtime.sh` hooked into the
  `dev` script; `effectiveSolveBudget` server-side clamping with
  `AXIOM_SOLVE_TIME_CAP=45` in CI + UI budgets 15/30/45; regression tests
  `tests/review/deployment-config.test.ts` + `tests/review/solve-budget.test.ts`.
  Verified live: 236/236 bun suite, 98/98 Python suite, lint 0 errors,
  prisma validate OK, production build OK, and the full three-role workflow
  through the preview (evidence: download/incident-verification.log).

- **Wave 2 audit (27 Nov 2026)** — all 29 confirmed defects D1–D29 fixed
  with regression tests (solver/tests/test_audit.py: 33;
  tests/review/wave2-audit.test.ts: 16). See docs/WAVE2_AUDIT_REPORT.md.
- **Wave 3 Gate 0 (27 Nov 2026)** — the app-wide deployed-preview 403 class
  (CSRF Origin vs rewritten Host) fixed with the trusted-origins allowlist;
  the "Phase B skeleton v0.1.0" login-screen label was a stale hardcoded
  string (the deployed code already contained Wave 2 — verified live before
  relabeling via src/lib/version.ts); exposed demo credentials rotated
  (passwords removed from source/client; all sessions revoked).
- **"Phase I" naming confusion (resolved)** — earlier KNOWN_ISSUES entries
  referenced "Phase I" for the rate limiter and session rotation: those
  were legacy PHASE-PLAN labels from the original roadmap (Wave 3's Phase I
  = public timetables/QR/Android/exports did not exist before the Wave 3
  authorization). Before Wave 3, NO public timetable, QR, notification,
  device, export, or Android work existed beyond empty schema models
  (Notification/NotificationPreference/PublicLink) — Wave 3 implemented
  them; entries 8/13 above carry the residual items forward.
