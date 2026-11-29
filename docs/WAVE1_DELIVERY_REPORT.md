# AXIOM — Wave 1 Delivery Report

Date: 2026-11-27 · Scope: Phase C (administrative configuration) + Phase D
(teacher demands & AI interpretation). Wave 2 NOT started — awaiting
authorization, as instructed.

## What Wave 1 delivers

A complete, functional school-management and teacher-demand foundation:
every screen connects to real backend functionality — no mockups, no fake
data, no silent failures. All mutations pass through the ADR-016 pipeline
(RBAC → same-origin CSRF guard → zod validation → transaction with
in-transaction audit → mapped errors), and the audit trail records every
consequential action.

### Phase C — administrative configuration
- Dashboard with live workload analysis (honestly flags over-cap teachers).
- Academic years (create/edit/archive/delete; atomic current-year switch).
- Grades & classes (archive-first removal; year derived from grade server-side).
- Periods & breaks (HH:MM validation, atomic two-pass reordering,
  in-use deletion guard).
- Subjects (block cap 1–4 double-gated by zod + DB CHECK; archive flow).
- Teachers (workload caps, status, structured availability editor,
  degrees) + subject-eligibility gate (verify/un-verify with in-use guards).
- Rooms (type/capacity/equipment/availability; deactivate/delete guards).
- Lesson assignments + weekly requirements (rule-13 qualification gate in
  UI AND API; block policy; required/preferred rooms; filters + totals).
- Administrative constraints (structured per-type params; scoped targets
  with id validation; hard vs soft with weights) + audited constraint
  exceptions (create with mandatory reason; revoke-only lifecycle).
- CSRF layer (SameSite=Lax + server-side Origin check, ADR-017).
- Teacher availability storage (ADR-18, additive migration 2_phase_c).

### Phase D — teacher demands & AI interpretation
- Teacher portal: free-text submission (AR/EN), server-side language
  detection, original text stored VERBATIM and immutable (no teacher
  edit/delete route exists at all — rule 17).
- AI interpretation (ADR-019): provider-independent adapter with two real
  providers — zai (LLM chat completion, strict-JSON prompt) and rules
  (deterministic Arabic/English pattern extraction) with automatic
  fallback; per-item and overall confidence indicators; every item
  payload-validated against its category schema (invalid items dropped).
- Interpretation runs at submission AND on admin re-interpret (audited);
  an AI outage never loses a demand (aiStatus records reality).
- Admin review: original text displayed verbatim with the immutability
  note; AI items shown with confidence badges and AI explanations;
  category/severity/payload fully editable before approval; NOTE items
  stay informational; rejection requires an explanatory comment; review
  decisions are an immutable trail (re-review → 409).
- Conflict detection against fixed constraints (server-side only):
  WORKLOAD_EXCEEDED (vs teacher cap AND active hard MAX_WEEKLY_LOAD
  constraints) and ALL_DAYS_UNAVAILABLE; approving a conflicting item
  requires an explicit exception reason and creates audited
  ConstraintExceptions linked to the demand items (rule 27). Physical
  constraints are never exceptable (rule 28 — Phase E hard constraints).
- AI interpretations NEVER become active scheduling rules without the
  explicit, audited administrative approval (rule 29) — enforced by the
  server, not by UI convention.

## Evidence

- Automated tests: `bun test tests/review/` → **140 pass / 0 fail**
  (12 files; 93 Phase B baseline + 27 Phase C + 20 Phase D). The suites
  found and fixed 7 real pre-ship bugs (documented in PROGRESS.md).
- Lint: 0 errors (1 pre-existing warning, unchanged since Phase B).
- Production build: success (27 API routes + single visible route UI).
- Live browser verification: login (admin + teacher), every management
  section, full mutation cycles (room create→audit→delete→audit; demand
  submit→AI interpret→approve→items materialized; reject-without-comment
  refused; re-interpretation), Arabic RTL + English LTR.
- Screenshots: download/screenshots/phase-c/ (15), phase-d/ (5).
- The live demand trail (audit): demand.submit → demand.interpret →
  demand.approve / demand.reject — visible in the audit log.

## Working teacher-demand demonstration (as required)

1. Teacher (ahmed.t) logs in → "مطالباتي" → writes free Arabic text →
   submit → demand stored verbatim; real LLM interpretation returns 3
   structured items with confidence (Tuesday-afternoon unavailability,
   period-1 preference, +1 English lesson) + advisory notice.
2. Admin (sysadmin) → "مطالبات المعلمين" → review queue shows the demand
   (teacher, language, AI model, confidence) → review dialog shows the
   verbatim original + immutability note + editable structured items →
   conflict check (server-side) → approve with comment → items materialize
   as active scheduling rules; rejection path demonstrated with mandatory
   explanation.
3. All of the above is visible in Arabic RTL and English LTR.

## Outstanding issues

- PostgreSQL cutover items (inherited; no daemon in the sandbox).
- Availability/demand period references can be orphaned by later period
  changes — flagged at solve time (Phase E), never silently accepted.
- LLM subject codes may be near-canonical ("Math" vs "MATH") — the admin
  review dialog exists precisely to correct such details before approval.
- Durable rate-limit store + session rotation: Phase I items (inherited).
- The remaining seeded demo demand (from the seed, rejected during
  verification) plus the two review decisions live in the dev DB — real
  audit history, kept.

## Persistent records updated

PROJECT_CONTEXT.md, IMPLEMENTATION_STATUS.md, DECISIONS.md (16–22),
KNOWN_ISSUES.md, TASK_LOG.md, docs/ARCHITECTURE.md (ADR-016..019),
docs/PROGRESS.md, docs/PHASE_C_REPORT.md, this report.

**Stopped before Wave 2 (Phases E/F/G) — awaiting authorization.**
