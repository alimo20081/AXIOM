# AXIOM — Task Log (persistent)

Append-only chronological log. One line per meaningful task.

- 2026-11-27 W1-start: inspected Phase B implementation (93 tests green,
  lint 0 errors, migrations up to date). Read ARCHITECTURE/PROGRESS/schema.
  Created persistent records (PROJECT_CONTEXT, IMPLEMENTATION_STATUS,
  DECISIONS, KNOWN_ISSUES, this log) and the Wave 1 execution plan.
- 2026-11-27 W1-C1: schema addition — Teacher.availabilityJson +
  Subject.archived via hand-edited additive migration 2_phase_c (rejected
  the Prisma-generated SQL that would have rebuilt Subject and dropped its
  migration-1 CHECK; verified CHECKs intact + data preserved).
- 2026-11-27 W1-C2: server infrastructure — assertSameOrigin CSRF guard
  (route-guards), api-helpers (parseJsonBody, prisma error mapping,
  in-transaction auditTx), Phase C zod schemas (validation.ts, incl.
  canonical availability + per-type constraint params).
- 2026-11-27 W1-C3: 23 write API routes across 11 entity groups
  (academic-years, periods+reorder, grades, classes, subjects, teachers,
  teacher-qualifications, rooms, assignments, constraints,
  constraint-exceptions) + extended /api/overview single read endpoint.
- 2026-11-27 W1-C5: Phase C API test suite — 27 tests. Found and fixed 2
  real bugs before they shipped: (1) year current-switch did not set status
  ACTIVE; (2) qualification guard blocked VERIFICATION (direction inverted);
  plus reorder route returning a plain object instead of NextResponse.
- 2026-11-27 W1-C4: management UI — shared.tsx + 8 sections (dashboard,
  academic, periods, subjects, teachers, rooms, assignments, constraints),
  app-shell rewrite with post-mutation refresh, ~330 new bilingual
  dictionary keys. Live browser verification: full room create→delete
  lifecycle incl. audit rows; rule-13 teacher filtering; RTL/LTR flip.
  Found and fixed: seed wrote grade LEVEL / subject CODE as constraint
  targets instead of DB ids (canonical format).
- 2026-11-27 W1-C6/C7: docs (ADR-016/017/018, PROGRESS, records) +
  verification: 120 tests pass / 0 fail, lint 0 errors (1 pre-existing
  warning), production build success (23 API routes), 14 screenshots.
  PHASE C COMPLETE.
- 2026-11-27 W1-D: Phase D executed — AI adapter (zai + rules providers,
  fallback, payload validation), demand submission/interpret/review APIs,
  conflicts module, teacher + admin demand UIs, 20 Phase D tests. Live
  verification: real LLM interpreted Arabic + mixed demands (3 structured
  items w/ confidence each); full approve + reject flows through the UI.
  Fixed during verification: Arabic day regex false-match (واحدة), extra-
  lesson regex breadth, stale payload inputs after re-interpret,
  fragile drift-guard count assertion. Suite 140 pass / 0 fail; build ok.
  WAVE 1 COMPLETE — stopped before Wave 2 per instructions.
- 2026-11-27 W2-start: Wave 2 authorized (Phases E/F/G). Re-verified baseline
  from source (not report): 140 tests pass, 3 migrations up to date, dev DB
  holds 1 year / 3 grades / 6 classes / 9 subjects / 12 teachers / 54
  assignments (156 weekly periods) / 9 periods (break at 5) / 9 rooms /
  3 constraints / 3 active demand items / 0 timetables. Installed fastapi +
  uvicorn into .venv (solver service transport). Verified the Phase E/F/G
  schema surface needs NO migration (Timetable/TimetableLesson/SolverRun
  already carry every required field). Wrote docs/WAVE2_PLAN.md.
- 2026-11-27 W2-E: PHASE E COMPLETE (E1–E6 + solver API). Dataset builder
  (ADR-020) + solver package (contract/model/validator/explain/solve/cli/
  service) + solver-client (HTTP→subprocess) + POST/GET /api/solver/runs +
  draft creation/versioning/diff modules. Fixed en route: T09 seed cap data
  bug (caught by dataset diagnostics on real data), SCHOOL-scope exception
  subtraction, soft MANDATORY_ROOM wrongly replacing candidates, OR-Tools
  expr==0 crash, L1 max-objective scalability (fallback + index rewrite —
  model builds <1s at 24 classes), benchmark gym over-subscription (solver
  correctly proved the data infeasible). Python suite 65 pass / 0 fail;
  bun suite 161 pass / 0 fail (real solve through the API: 156/156 periods
  placed, validated; INFEASIBLE explanation bilingual; partial regen
  verbatim). Benchmarks: 6/12/24 classes all FEASIBLE+validated.
  Report: docs/PHASE_E_REPORT.md.
- 2026-11-27 W2-F: Phase F — centralized manual-mutation gate
  (validate-lesson-set.ts: TS per-class canonical + cross-class overlaps +
  Python independent validator via CLI/service validate transports),
  preview + lessons-save routes (optimistic concurrency, published-history
  protection, delete+recreate lessons transaction after finding the
  transient seq-unique bug), editor UI (grids, dnd, resize, lock,
  unscheduled placement, undo/redo, debounced live verdicts, save) +
  teacher-view fix (overview now carries periods for teachers). 8 API
  tests. Bug found by tests: validateTimetableLessons is per-class
  (ADR-011) — feeding it the whole school produced false collisions; fixed
  with per-class grouping + explicit teacher/room overlap checks.
- 2026-11-27 W2-G: Phase G — validate/publish (SCHOOL/GRADES/CLASSES
  granularity, effective published state, supersede-by-archive,
  cross-version teacher/room physical integrity gate), restore (new
  draft, source untouched), compare (structural diff), my-timetable
  (published only). 8 API tests incl. the genuine cross-version conflict
  scenario constructed through the real APIs.
- 2026-11-27 W2-V: verification — 177 bun tests pass / 0 fail across 3
  consecutive full-suite runs (flaky assertions hardened after observing
  8-worker nondeterminism: version-label and slot-pick assumptions);
  Python solver suite 65 pass / 0 fail; lint 0 errors (1 pre-existing
  warning); production build success (44 API routes). Live browser
  verification AR+EN: generate→validate→publish→teacher view, editor
  drag→live-verdict→save cycle, 17 screenshots
  (download/screenshots/phase-e-f-g/). Benchmarks: 6/12/24-class schools
  all solve + independently validate. WAVE 2 COMPLETE — stopped before
  Wave 3 per instructions.
- 2026-11-27 W2-AUDIT: independent engineering audit of Wave 2 (requested
  by owner). Baselines recorded BEFORE changes: bun 176/0, Python 62 OK,
  benchmark 3 OK, prisma valid. 29 defects confirmed against source
  (D1–D29, docs/WAVE2_AUDIT_CHECKLIST.md) — headline findings: teacher-gap
  penalty was systematically 0 (one-way OR encoding); weekly totals were
  silently omittable when an assignment had no legal placements; a
  school-wide hard FORBIDDEN_SLOT was silently IGNORED by the CP-SAT model
  (hard/soft/validator disagreed on applicability); unbounded lcm fairness
  scale could overflow CP-SAT int64 → wrong INFEASIBLE; grade-targeted
  constraint exceptions exempted nothing; hard MANDATORY_ROOM silently
  skipped roomless assignments; malformed stored JSON defaulted silently;
  the solver client's /validate URL derivation was broken for every
  AXIOM_SOLVER_URL shape; HTTP requests had no timeout despite the
  AbortController; publish TOCTOU (conflict check outside the
  transaction); restore crashed with a raw FK error on dissolved
  assignments; editor saves raced past the checksum check; populated
  academic-year deletion failed with a raw FK error (SQLite cascade
  ordering). All fixed; 49 regression tests added (33 Python + 16 bun).
  Post-fix: bun 192/0, Python 145 OK across all modules, benchmarks OK,
  lint clean, build OK, prisma clean. Demo restored + verified live
  (login AR/EN, generate→validate→publish, teacher view; screenshots in
  download/screenshots/wave2-audit/). No Wave 3 work.
- 2026-11-27 W3-G0: Wave 3 authorized. Gate 0 deployment recovery complete:
  (1) baseline re-verified from source: bun 192/0, Python 98 OK (1 known
  timing-marginal flake under load), .venv rebuilt (ortools 9.15 + fastapi +
  uvicorn) after sandbox recycle had dropped it (solver was 503 SOLVER_UNAVAILABLE).
  (2) 403 ROOT CAUSE (reported /api/solver/runs + app-wide mutation failures):
  the preview gateway rewrites Host, so browser Origin (public domain) never
  matched the app-visible Host → CSRF_ORIGIN_MISMATCH 403 on EVERY
  POST/PATCH/DELETE through the deployed preview (all 33 routes calling
  assertSameOrigin). GET solver-runs 403 was teacher-role (correct); unauth
  was 401 (correct). FIX: DECISION-23 trusted public origins
  (AXIOM_TRUSTED_ORIGINS env allowlist; same-host OR explicitly configured
  app origins; cross-site still 403). Verified through the deployed preview:
  POST solver/runs 200 (real solve v5 FEASIBLE), cross-site Origin 403,
  teacher 403, unauth 401. 8 CSRF regression tests
  (tests/review/wave3-authorization.test.ts incl. the exact reproduction).
  (3) "Phase B skeleton v0.1.0" was a stale hardcoded login-screen label;
  replaced by src/lib/version.ts APP_RELEASE_LABEL (deployed app already
  contained full Wave 1+2 — proven by live solver-run history).
  (4) demo credentials ROTATED (all 4 accounts, random 25+ char); old
  passwords verified rejected (401); all 29 existing sessions revoked;
  passwords removed from source/client bundle (demo-accounts.ts now carries
  usernames+roles only; seed generates/prints one-time passwords from env);
  login screen shows usernames/roles only; old literals scrubbed from
  tests/docs. (5) Deployed Wave 2 workflow re-verified through the preview:
  login → generate (v5) → validate (strict PASS) → publish (SCHOOL, 6
  classes) → teacher my-timetable (20 published lessons).
- 2026-11-27 W3-H/I: PHASES H + I COMPLETE. Migration
  20261127013000_wave3_notifications_publiclinks (hand-written additive:
  outbox/devices/deliveries tables + Notification entity/dedup/expires +
  preference mutedUntil + PublicLink revokedAt/expiresAt; applied via
  migrate deploy + drift-guard green; a first draft MISSED the
  DeviceRegistration (provider,token) unique index — caught by the tests,
  dev-migration state rebuilt cleanly + documented). Phase H: notification
  service (transactional outbox ADR-024; backend-enforced mutes; dedup per
  (userId,event); exponential backoff; permanent invalid-token deactivation;
  opportunistic dispatch), FCM-v1 provider behind the provider-independent
  interface (ADR-025; JWT RS256 sign; SKIPPED_NO_PROVIDER when
  unconfigured — never a fake success), notifications/preferences/devices/
  announcements APIs + admin delivery monitoring; publish + demand-review
  now create notifications INSIDE their transactions; teacher portal:
  today+weekly timetable with now/next highlighting, offline (PWA sw)
  stale indicator, in-app notification center + unread bell, settings
  (language + per-category mutes). Phase I: public per-class links
  (32-byte CSPRNG tokens; revoke/regenerate/expiry; audited), public
  read-only mobile-first page (explicit whitelist serializer; honest
  NO_LINK/REVOKED/EXPIRED/UNPUBLISHED states; per-IP rate limit), QR
  generation (server SVG; admin view/download/print/preview) verified by a
  REAL decode (zxing-cpp), exports: PDF (Python reportlab + arabic-reshaper
  + embedded Noto Naskh Arabic; RTL layouts; multi-page grade/school),
  XLSX (exceljs; RTL sheets; merged multi-period cells), ICS (weekly
  RRULE), browser print; teacher-own/class/grade/school scopes with the
  export.run matrix. PWA manifest + service worker (teacher endpoints
  only). Android (ADR-028): Capacitor shell around the deployed portal +
  native push bridge; DEBUG APK BUILT + verified via aapt (package
  school.axiom.timetable v1.0; release signing config wired, keystore
  pending). 16 new Wave 3 feature tests + 8 authorization tests.
  Fixed en route (all found by tests): missing NextResponse imports in 5
  export routes; TimetableLesson has NO classGroupId (class identity via
  assignment — links/exports filters); weekdaysJson stores INDICES not
  names (locale-aware weekday rendering, new src/lib/weekdays.ts);
  non-ASCII content-disposition header (RFC 5987 filename*).

## 2026-11-28 — Release-blocking incident: "حدث خطأ غير متوقع" on almost every action

DIAGNOSIS (through the deployed preview, before any code change):
- reproduced: POST /api/solver/runs with the browser Origin → 403
  CSRF_ORIGIN_MISMATCH (CSRF guard runs BEFORE auth, so it reproduces even
  anonymous); without Origin → 401 (rest of the chain fine); all GETs 200.
- root cause ①: the platform's /start.sh rewrites .env on every boot with
  only DATABASE_URL — the Wave 3 AXIOM_TRUSTED_ORIGINS (CSRF allowlist
  behind the Host-rewriting preview gateway) was erased at the 00:38Z
  recycle → EVERY browser mutation 403'd → the UI's generic Arabic error.
- root cause ② (same class): the project archive EXCLUDES .venv → the
  CP-SAT/PDF Python runtime was gone → solver 503 / PDF export 503.
- root cause ③: AXIOM_PUBLIC_BASE_URL lost with .env → QR codes would mint
  internal URLs.
- root cause ④ (measured): the preview gateway 502s any request ≥ ~30 s
  (25.6 s delivered; 30.7/45.9/62 s → 502 while the server completed and
  persisted each solve) → the UI's 30/60/120 s solve budgets looked failed.

FIXES (each at its correct layer):
- .env.local (archived by the platform, never overwritten, git-ignored,
  higher priority than .env): AXIOM_TRUSTED_ORIGINS + AXIOM_PUBLIC_BASE_URL
  + AXIOM_SOLVE_TIME_CAP=20.
- scripts/ensure-python-runtime.sh: idempotent .venv self-heal (probe →
  install ortools reportlab arabic-reshaper python-bidi fastapi uvicorn
  pillow zxing-cpp → retry), invoked in the background by the `dev` script
  (package.json) so EVERY boot re-provisions the runtime.
- src/lib/scheduling/solver-client.ts: effectiveSolveBudget/solveTimeCap
  (AXIOM_SOLVE_TIME_CAP, default 600 = self-hosted semantics unchanged);
  wired into POST /api/solver/runs; effective budget returned in
  meta.maxTimeSeconds.
- src/components/axiom/sections/solver.tsx: budgets 10/15/20 s (default 15).
- regression tests: tests/review/deployment-config.test.ts (7) +
  tests/review/solve-budget.test.ts (6).

VERIFICATION (all through the deployed preview URL):
- three roles via DB-minted sessions (credentials untouched); dashboard,
  config reads via /api/overview, teacher create/update/delete, demand
  submit→PATCH review→APPROVE, announcements, notification prefs PUT,
  mark-all-read, device register/unregister, solver 15s run → validate →
  publish (6 classes), teacher my-timetable (published only) + notification
  center, exports PDF/XLSX/ICS (school/grade/class/teacher; magic bytes
  verified), public timetable anonymous 200, QR decoded by zxing-cpp →
  exact public URL, RBAC boundaries intact (teacher→solver/admin 403,
  anonymous 401, cross-site Origin 403).
- browser (agent-browser): admin dashboard renders live data; solver
  generate click → FEASIBLE v17 rendered in the run history; teacher portal
  (bell with unread count → mark-all-read mutation); public page renders.
- suites: bun 236/236; python unittest 98/98 (one known timing-marginal
  flake on the first run under load — passes standalone and on the rerun,
  matching the documented Wave 3 behavior); lint 0 errors (1 pre-existing
  layout warning); prisma validate OK; production build OK.
- incident scripts kept as operator tooling: scripts/incident-verify.sh,
  incident-sessions.ts (+ cleanup), evidence in
  download/incident-verification.log.

POSTSCRIPT (same incident): during final verification the demo box
OOM-killed the dev server (kernel log: next-server at ~1.5 GB RSS; 3.9 GB
RAM, no swap) while the full suite + Python benchmarks + production build
ran against the live preview — the preview 502'd until the server was
restarted with `bun run dev` (scripts/daemonize.sh). The restart exercised
the new dev-script hook live: pyruntime.log recorded "python runtime OK"
and the whole three-role workflow was re-verified afterwards (34/34 checks,
v19 PUBLISHED). Documented as KNOWN_ISSUES #18. Verification sessions
revoked post-work (scripts/incident-cleanup.ts).

- 2026-12-02 PR4-CI: reproduced the failing PR #4 CI locally from a clean
  checkout of fix/full-timetable-editor-tests (seeded CI DB, CI env). Two
  failures found and fixed. (1) python test_bench_24_classes: the reworked
  full-coverage benchmark returned UNKNOWN in its 120s budget — the
  monolithic first-solution search cannot crack a tightly-coupled
  full-coverage school (measured: one 6-class block 9-51s by seed/workers;
  24 classes >300s). Fixes, all solver-level + benchmark-shape: (a)
  component-decomposed feasibility in solve.py — union-find over shared
  class/teacher/room splits assignments into independent components, each
  solved on a hard-constraint sub-model, the merged schedule must pass the
  INDEPENDENT validator against the full dataset before it is hinted into
  the monolithic L1/L2 phases (component INFEASIBLE proves the whole
  INFEASIBLE; any failure falls back to the monolithic search with the
  remaining budget; everything recorded in phaseStatuses);
  (b) implied-redundant full-coverage constraints in model.py (per-cell
  ExactlyOne channeling + per-class-day exact occupancy — both provably
  implied by diagnostics+weekly totals+collision-freedom); (c) L1 -> L2
  re-hint (the first-solution hint can become infeasible once M is fixed
  to M*, which previously left L2 searching from scratch); (d) benchmark
  specialist staffing moved per-grade (full coverage consumes a grade's
  whole teacher supply; per-3-grade sharing coupled every grade into one
  unsolvable monolithic packing). (2) `bun run build` panicked whenever
  .venv existed: Turbopack constant-folds a ".venv/bin/python" literal
  (even behind an env-var fallback) into a project directory asset and
  refuses the venv symlink escaping the project root. The fallback literal
  in solver-client.ts + exports/pdf.ts is now base64-decoded at runtime
  (atob), runtime behavior identical (verified end-to-end with no env
  vars: subprocess transport OPTIMAL). NEW TESTS: solver/tests/
  test_decomposition.py (8: partition semantics incl. room coupling and
  PREFERRED no-room isolation; decomposed multi-component solve validated
  against the full dataset; single-component monolithic path preserved;
  in-isolation infeasible component -> INFEASIBLE; exact weekly totals).
  VERIFICATION (clean env, seeded CI DB, .venv present): python 110/110
  (102 + 8 new); bun 238/238; lint 0 errors (1 pre-existing warning);
  production build OK WITH .venv present; benchmarks 6/12/24-class all
  FEASIBLE + independently validated (24-class: DECOMPOSED(12 components),
  L1 OPTIMAL, L2 FEASIBLE).
