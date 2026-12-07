# AXIOM — Implementation Status (persistent)

Four-state split (per Phase B correctness pass): implemented+tested /
implemented-not-independently-tested / documented-not-implemented / unverified.

## Phase A — research & architecture: DONE (see docs/PROGRESS.md)

## Phase B — foundation + review + correctness pass: DONE (120-test suite green baseline: 93)

## WAVE 1 (current)

### Phase C — administrative configuration: COMPLETE (27 Nov 2026)

Implemented AND tested (each with passing automated + live verification):

- Migration `2_phase_c` — additive Teacher.availabilityJson +
  Subject.archived (hand-edited; migration-1 CHECKs verified intact,
  data preserved; drift-guard test green).
- CSRF layer (ADR-017): SameSite=Lax + assertSameOrigin on all
  POST/PATCH/DELETE routes.
- Phase C mutation pipeline (ADR-016): RBAC → origin → zod →
  transaction{mutation+audit} → error mapping, across 23 API routes
  (11 entity groups incl. periods/reorder + constraint-exceptions).
- Write APIs: academic years (create/edit/archive/delete/current-switch
  transaction), periods (CRUD + atomic two-pass reorder, PERIOD_IN_USE
  guard), grades, classes (year derived from grade), subjects (block-cap
  shrink guard), teachers (structured availability, status/archive),
  teacher-qualifications (verify/reject/unverify with in-use guards),
  rooms (availability, deactivate/delete), assignments (rule-13 gate,
  block policy, weekly-invariant guard), admin constraints (structured
  params per type, target-id validation), constraint exceptions
  (create/revoke-only, mandatory reason).
- Extended /api/overview as the single admin read endpoint.
- Management UI (single-route shell + sections/*.tsx): dashboard with
  live workload + honest over-cap flag, academic, periods, subjects,
  teachers (eligibility + availability editors), rooms, assignments
  (qualification-gated teacher picker), constraints (+exceptions).
  Arabic RTL / English LTR verified live.
- Seed fix: constraint targets store DB ids (canonical format).
- Tests: tests/review/phase-c-api.test.ts (27) — CSRF, RBAC, validation,
  year consistency, rule 13, block policy, delete protections, audit
  rows, one-current-year invariant. Full suite: 120 pass / 0 fail.

Live verification: dev-server browser walk-through (login → dashboard →
all sections; real mutation cycle room create→audit→delete→audit; rule-13
teacher filtering in the assignment dialog; constraint target resolution).
14 screenshots: download/screenshots/phase-c/.

### Phase D — teacher demands & AI interpretation: COMPLETE (27 Nov 2026)

Implemented AND tested (each verified by automated tests + live UI):

- Demand submission portal (teacher role): free text AR/EN, verbatim
  storage, server-side language detection, immutability by route surface
  (no teacher PATCH/DELETE exists — rule 17).
- AI adapter (ADR-019): provider-independent interface; zai (LLM,
  strict-JSON) + rules (deterministic AR/EN) providers with fallback;
  confidence indicators; per-category payload validation.
- Interpretation at submission + admin re-interpret (audited; AI outage
  never blocks submission). GET /api/demands (teacher: own only).
- Admin review (PATCH /api/demands/[id]/review): reject requires comment;
  approve materializes admin-edited items (NOTE stays informational);
  immutable decision trail. Conflicts preview endpoint (server-side).
- Conflict detection (src/lib/demands/conflicts.ts): WORKLOAD_EXCEEDED,
  ALL_DAYS_UNAVAILABLE; conflicting approvals REQUIRE an exceptionReason
  and create audited ConstraintExceptions linked to demand items (rule 27).
- Teacher portal UI (submission + AI preview + history) and admin review
  UI (verbatim original + editable structured items + confidence badges +
  conflict check + exception reason + approve/reject). RTL/LTR verified.
- Tests: tests/review/phase-d-api.test.ts (20). Suite: 140 pass / 0 fail.

WAVE 1 COMPLETE. Delivery report: docs/WAVE1_DELIVERY_REPORT.md.

## WAVE 2

### Phase E — scheduling engine: COMPLETE (27 Nov 2026)

Implemented AND tested (each item verified by automated tests + live UI):
- E1 dataset builder (ADR-020): normative semantics (weekly periods vs
  sessions vs blocks; room REQUIRED/PREFERRED/NONE; demand-item mapping;
  constraint applicability matrix + exception subtraction; dataset
  diagnostics incl. orphaned-reference warnings; locks + regen scope;
  canonical checksum). 16 dataset tests.
- E2 CP-SAT engine (solver/ package): strict JSON contract, session-slot
  model with variable session counts, exact weekly totals, physical
  collision-freedom, unavailability/room/admin hard constraints, integer
  soft penalties; placement-index architecture (24-class model builds
  <1s); FastAPI + CLI transports; solver-client (HTTP→subprocess).
- E3 independent validator (imports NO ortools, dataset+placements only)
  + the E3 gate in the solve path AND the editor save path (TS + Python
  validators both run).
- E4 infeasibility explanations: dataset diagnostics + CP-SAT sufficient
  assumption cores → bilingual messages naming entities; minimality NOT
  claimed; physical collisions never switchable.
- E5 lexicographic L0→L1 (exact lcm-scaled max-min fairness) → L2 (total
  penalty with M fixed), adaptive budgets, L1-UNKNOWN fallback; all
  params + objective values recorded in SolverRun.
- E6 partial regeneration: scope CLASSES/GRADES + baseline (locked +
  out-of-scope lessons fixed), warm-start hints, PARTIAL_REGEN lineage,
  server-side baseline diff; validator enforces scope/lock invariants.
- APIs: POST/GET /api/solver/runs, GET /api/solver/runs/[id] (ADR-016
  pipeline; 422 dataset errors; 503 solver unavailable; INFEASIBLE
  recorded honestly with no timetable). Benchmarks: 6/12/24-class
  synthetic schools all solve + independently validate.

### Phase F — manual editor: COMPLETE (27 Nov 2026)

- Centralized validation gate (ADR-021): fresh dataset → TS canonical
  per-class validation + cross-class teacher/room overlap checks →
  Python independent validator via the service boundary; structural vs
  strict vs soft verdicts. POST /api/timetables/[id]/preview (live
  conflict feedback) + PUT /api/timetables/[id]/lessons (optimistic
  concurrency, published-history protection, transaction + audit).
  8 API tests.
- Editor UI: class/teacher/room grids, drag&drop (@dnd-kit), block
  resize, lock, unplace, unscheduled-panel placement, undo/redo,
  debounced live verdicts (3-level feedback), checksum-guarded saves.
  Live browser verification incl. a real drag→validate→save cycle
  (Arabic RTL + English LTR).

### Phase G — versioning & publishing: COMPLETE (27 Nov 2026)

- Lifecycle DRAFT→VALIDATED→PUBLISHED→ARCHIVED with the independent
  strict-validation gate; publishing at SCHOOL/GRADES/CLASSES
  granularity; effective-published-state model (newest covering row);
  supersede-by-archive inside audited transactions; cross-version
  teacher/room physical integrity gate (409 PUBLISH_CONFLICT); restore
  (new draft, source untouched); version comparison (structural diff);
  teacher view (published only — drafts never leak). 8 API tests
  including the genuine cross-version conflict scenario.

WAVE 2 COMPLETE. Delivery report: docs/WAVE2_DELIVERY_REPORT.md.
Stopped before Wave 3 — awaiting authorization.

## WAVE 3

### Phase H — teacher portal & notifications: COMPLETE (27 Nov 2026)

Implemented AND tested (each item verified by automated tests + live UI):
- Migration `20261127013000_wave3_notifications_publiclinks` (hand-written
  additive; outbox + devices + deliveries + Notification/Preference/PublicLink
  extensions; drift-guard green; applied via `migrate deploy`).
- Notification service (ADR-024): transactional outbox — publishing /
  demand review / announcements create Notification + Outbox rows inside
  the SAME transaction; dispatch after commit with bounded retries +
  backoff; dedup on (userId, event); mute preferences enforced by the
  BACKEND; permanent invalid-token deactivation.
- Push providers (ADR-025): provider-independent interface + FCM HTTP v1
  implementation (service-account JWT); `SKIPPED_NO_PROVIDER` recorded
  honestly when unconfigured (never a fake success).
- APIs: notifications (list/unread/mark-read), preferences, device
  registration/unregistration (cross-user safe, replacement semantics),
  announcements (announcements.manage), admin delivery monitoring.
- Teacher portal: today's timetable (now/next lesson highlighting, free
  periods), weekly grid, offline PWA caching with a stale indicator,
  notification center (unread bell, mark-read, entity navigation),
  settings (language + per-category mutes + ALL master switch).
- PWA: manifest + icons + service worker (teacher's own endpoints only;
  mutations and administrative data never cached).

### Phase I — public timetables, QR, exports, Android: COMPLETE (27 Nov 2026)

- Public per-class links: 32-byte CSPRNG tokens (no sequential IDs),
  revoke/regenerate (old QR codes stop resolving — verified), optional
  expiry, all lifecycle actions audited.
- Public read-only page `/public/t/[token]`: mobile-first, Arabic-first
  RTL + English, EXPLICIT whitelist serializer (never a serialized model),
  honest NO_LINK/REVOKED/EXPIRED/UNPUBLISHED states, per-IP rate limit.
- QR codes: server-side SVG of the REAL public URL (AXIOM_PUBLIC_BASE_URL);
  admin view/download/print/preview; verified by a REAL decode round-trip
  (zxing-cpp).
- Exports (ADR-027): PDF (Python reportlab + arabic_reshaper + embedded
  Noto Naskh Arabic, RTL layouts, multi-page grade/school), XLSX (exceljs,
  RTL sheets, merged multi-period cells), ICS (weekly RRULE), browser
  printing. Teacher-own (PDF/XLSX/ICS incl. academic-year selector),
  class/grade/school admin exports with the export.run matrix; 401/403
  boundaries tested.
- Android (ADR-028): Capacitor shell around the deployed teacher portal +
  native push bridge (token → /api/devices); DEBUG APK BUILT AND VERIFIED
  (download/axiom-teachers-v1.0-debug.apk; aapt badging checks; release
  signing config wired, keystore pending for release builds).
- 24 new Wave 3 tests (16 feature incl. the publish→notification workflow
  against a real solve + QR decode; 8 authorization incl. the exact
  deployed 403 reproduction). Suite: 224 pass / 0 fail (see report).

WAVE 3 delivery report: docs/WAVE3_DELIVERY_REPORT.md.

### Pre-Wave-3 state (for the record)

Before the Wave 3 authorization, NO public timetable, QR, notification,
device, export, or Android functionality existed beyond EMPTY schema models
(Notification, NotificationPreference, PublicLink) from the Phase B
foundation. Old "Phase I" references in previous known-issues entries were
legacy phase-plan labels — resolved in KNOWN_ISSUES.

## Open verification items (inherited + new)

- PostgreSQL engine behavior of the full constraint set (no daemon in
  sandbox) — run the same suite against PostgreSQL before cutover.
- Prisma-GENERATED migrations that rebuild CHECK-guarded tables must be
  hand-edited (drift-guard test fails loudly otherwise).
- Teacher availabilityJson references Period.orderIndex — structural
  validation only at write time; a later period-structure change can
  orphan references (flagged at solve/preview time; KNOWN_ISSUES).
- In-memory rate limiter resets on restart (Phase I).
- Session rotation on privilege-sensitive actions (Phase I).
- CP-SAT 8-worker determinism is an OBSERVATION, not a guarantee.

## Solver scalability pass (2 Dec 2026, PR #4 CI)

- Decomposed feasibility phase (solve.py): independent components (shared
  class/teacher/room) solved separately, merged schedule validated against
  the FULL dataset by the independent validator, then hinted into the
  monolithic L1/L2 phases; monolithic fallback on any component failure;
  component infeasibility proves global infeasibility. Recorded in
  phaseStatuses/phaseLimits.
- Full-coverage channeling (model.py): implied per-cell ExactlyOne +
  per-class-day exact occupancy, posted only when requireFullCoverage.
- L1 -> L2 incumbent re-hint (the first-solution hint can become
  infeasible after fixing M == M*).
- Turbopack build fix: the venv interpreter path is base64-decoded at
  runtime so `next build` stops panicking on the .venv symlink
  (".venv/bin/python is invalid, it points out of the filesystem root").
- Tests: solver/tests/test_decomposition.py (8). Post-change verification:
  python 110/110, bun 238/238, lint clean, production build OK with .venv
  present, 6/12/24-class full-coverage benchmarks all FEASIBLE+validated.

## WAVE 2 INDEPENDENT AUDIT — COMPLETE (27 Nov 2026)

Post-completion independent audit of Phases E/F/G: 29 confirmed defects
(D1–D29) found and fixed, every fix covered by a regression test. Full
details: docs/WAVE2_AUDIT_REPORT.md; defect list: docs/WAVE2_AUDIT_CHECKLIST.md.

- Solver model: gap penalty re-encoded as exact OR (D1, was systematically
  0); weekly totals posted unconditionally so required lessons can never be
  silently omitted (D2); hard FORBIDDEN_SLOT applicability unified to the
  validator's OR semantics incl. school-wide and mixed targets (D3); lcm
  fairness scale overflow guard with honest SKIPPED_SCALE_OVERFLOW record
  (D4); per-component penalty breakdown recorded (D5); derived IntVar bounds
  (D4).
- Contract (Python): strict booleans, NaN/Inf rejection, id/orderIndex/school
  day uniqueness, field bounds, constraint target cross-references, per-type
  constraint parameter schemas, strict placement parsing in the validate
  path (D6–D10); validator fails safe on unknown targets (D12).
- Dataset builder (TS): grade-level exceptions exempt the classes of the
  grade (D13); hard MANDATORY_ROOM covers roomless assignments (D14);
  malformed stored JSON and invalid params are dataset ERRORS (D15/D16);
  weekday integrity checks (D17); teacher capacity diagnostic (D18);
  baseline lessons of dissolved assignments refuse instead of silently
  dropping (D19).
- Solver client: HTTP timeouts wired (D20); AXIOM_SOLVER_URL normalized for
  BOTH /solve and /validate (D21 — one always 404'd before); 32 MB
  subprocess output cap (D22); non-contract 4xx/5xx bodies surface as
  transport failures, never crash (D23); CLI error shape carries
  passed:false (D24).
- Publishing: deterministic effective-published tie-breaking (D25);
  conflict check + status re-verification + idempotency guard inside the
  transaction after the write lock (D26); restore revalidates against the
  current configuration with a structured 409 (D27); editor saves re-verify
  the base checksum inside the transaction (D28); populated academic-year
  deletion uses explicit FK-safe child order (D29 — cascade-only deletion
  of a populated year failed with a raw FK error).
- Verification after fixes: bun 192 pass / 0 fail (176 baseline + 16 new);
  Python 13+32+17+33 pass / 0 fail (62 baseline + 33 new); benchmarks
  6/12/24-class all solve + validate; lint 0 errors; production build OK;
  prisma validate + migrate status clean (no new migrations — all fixes
  are application-level). Live demo verified end-to-end (AR+EN): login →
  generate (v4, FEASIBLE, penalty 142, M*=45) → independent validation →
  publish → teacher timetable view.
