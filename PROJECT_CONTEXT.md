# AXIOM — Project Context (persistent)

Single source of truth for project context across sessions. Update after every
meaningful milestone (see also IMPLEMENTATION_STATUS.md, DECISIONS.md,
KNOWN_ISSUES.md, TASK_LOG.md, docs/ARCHITECTURE.md, docs/PROGRESS.md).

## Product

AXIOM — Arabic-first (RTL) school timetable management platform with English
(LTR) as secondary language. One school per installation (Phase 1); Egyptian
school defaults (Sun–Thu, Africa/Cairo). Target: production-grade tool with
aSc-Timetables-level flexibility plus serious teacher-demand management,
AI-assisted interpretation (AI NEVER writes timetables or overrides
constraints), deterministic CP-SAT generation, conflict explanations, and
auditable administrative workflows.

## Confirmed product rules (do not re-ask)

See the 30 confirmed rules in the master roadmap (product rules 1–30), incl.:
numbered periods; configurable breaks; per-class timetables; multi-teacher
per class-subject; teacher qualification gate (rule 13); blocks up to 4
consecutive teaching periods that may never cross breaks; teacher day/period
unavailability; demands immutable after submission; published history is
administrator-only and never silently erased; physical collisions can never
be bypassed by exceptions; a deterministic solver validates/generates — AI
only interprets; Arabic default UI.

## Architecture (locked)

- Next.js 16 App Router + TypeScript (modular monolith, one deployable).
- Prisma ORM. SQLite sandbox (no daemon) / PostgreSQL production target.
  CHECK constraints + partial index live in SQL migrations (drift-guarded).
- Python + OR-Tools CP-SAT solver as a separate service (FastAPI, JSON over
  HTTP) — verified feasible in Phase A experiments; real service arrives in
  Phase E (Wave 2).
- Opaque cookie sessions + scrypt (N=2^17) auth; RBAC matrix in
  src/lib/rbac.ts applied via src/lib/route-guards.ts (ADR-013).
- Append-only audit log (ADR-012); fail-closed on critical auth events.
- AI: provider-independent adapter layer (planned Phase D use + MCP later).
- Android: Capacitor + FCM (Wave 3).

## Development waves (current)

- **WAVE 1** = Phase C (administrative configuration) + Phase D (teacher
  demands + AI interpretation). ✓ COMPLETE
- **WAVE 2** = Phases E (CP-SAT service), F (manual editor), G (versioning
  & publishing). ✓ COMPLETE
- **WAVE 3** = Phases H (teacher portal + notifications), I (public
  timetables + QR + exports + Android). ✓ COMPLETE (27 Nov 2026) —
  docs/WAVE3_DELIVERY_REPORT.md, docs/NOTIFICATIONS.md, docs/ANDROID.md,
  docs/DEPLOYMENT.md.

## Repository layout (essentials)

- `prisma/schema.prisma` — 24 models (migrations `0_init`, `1_integrity`).
- `src/lib/` — rbac, route-guards, validation (zod single source of truth),
  auth (session/password), audit, rate-limit, i18n/dictionaries (typed,
  ar-first), scheduling/semantics (ADR-011 normative rules).
- `src/app/api/` — auth (login/logout/me), locale, health, overview.
- `src/components/axiom/` — app-shell (single visible route, client-side
  section switching), login-screen.
- `scripts/cpsat_experiment.py` — CP-SAT feasibility experiments (regression
  gate: exit non-zero on any failure).
- `tests/review/` — automated suite (93 tests green at Wave 1 start).
- `prisma/seed.ts` — Egyptian school demo data (env-gated demo users).

## Baseline at Wave 3 completion (2026-11-27)

- `bun test tests/review/` → 224 pass / 0 fail (19 files; incl. 24 Wave 3
  tests). Python solver suite → 98 pass / 0 fail (1 known timing-marginal
  flake under load). PDF export module + QR decode verified.
- `bun run lint` → 0 errors (1 pre-existing warning: custom font in layout).
- `bun run build` → success (68 API route handlers incl. Wave 3:
  notifications, devices, announcements, public-links (+QR), exports ×5,
  admin deliveries; public page `/public/t/[token]`).
- `prisma migrate status` → 4 migrations clean.
- Debug APK: download/axiom-teachers-v1.0-debug.apk (built + aapt-verified).
- Demo credentials ROTATED (Gate 0); login screen shows usernames/roles only.

## Baseline at Wave 2 completion (2026-11-27)

- `bun test tests/review/` → 177 pass / 0 fail (16 files; 3 consecutive
  clean full-suite runs). Python solver suite → 65 pass / 0 fail.
- `bun run lint` → 0 errors (1 pre-existing warning: custom font in layout).
- `bun run build` → success (44 API route handlers; single visible route UI).
- `prisma migrate status` → 3 migrations (0_init, 1_integrity, 2_phase_c).
  Wave 2 added NO migration: the Phase B schema already carried every
  E/F/G structure (verified model by model before starting).
- Dev DB: seeded Egyptian school + Wave 2 live-verification demo state
  (published v1 MANUAL + drafts; solver runs; audit trail).
- 17 live-verification screenshots: download/screenshots/phase-e-f-g/.

Wave 2 delivered (docs/WAVE2_DELIVERY_REPORT.md): the real CP-SAT engine
(solver/ package: contract / diagnostics / independent validator / model /
explain / lexicographic solve + FastAPI & CLI transports), the dataset
builder (ADR-020), the manual editor with live validation (ADR-021), and
the versioning/publishing lifecycle with cross-version physical integrity
(ADR-022).

NEXT: Wave 3 (Phases H/I) — NOT started; awaiting authorization.

Phase C delivered: full administrative configuration (years, grades/classes,
periods, subjects, teachers + qualifications + availability, rooms,
assignments with rule-13 gate, constraints + audited exceptions) behind
the ADR-016 mutation pipeline with CSRF origin guard (ADR-017) and teacher
availability storage (ADR-018).

Phase D delivered: teacher demand portal (verbatim free-text submission,
immutable by route surface), AI interpretation adapter (ADR-019: zai LLM +
deterministic rules providers, confidence indicators, payload validation,
outage-safe), admin review with editable structured items, server-side
conflict detection vs hard constraints, exception-required approvals with
audited ConstraintExceptions (rule 27). Delivery report:
docs/WAVE1_DELIVERY_REPORT.md. Screenshots: phase-c/ + phase-d/.

NEXT: Wave 2 (Phases E/F/G) — NOT started; awaiting authorization.

## Working rules for this wave

1. Execute Phase C COMPLETELY before starting Phase D (no parallelism). ✓
2. Do not begin Wave 2 / Wave 3 under any circumstances.
3. Every screen connects to real backend functionality — no mockups, no
   fake data, no silent failures, no unverified completion claims.
4. All mutations: route-guards (RBAC) + zod validation + transaction +
   in-transaction audit row.
5. Use Prisma migrations only — never `db push`.
6. Preserve historical records (ADR-015 deletion policy matrix).
7. Teachers cannot edit submitted demands (Phase D).
8. Milestone report at end of Phase C ✓; delivery report at end of Wave 1;
   stop and wait for authorization before Wave 2.
