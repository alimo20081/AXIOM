# AXIOM — Decision Log (persistent, newest first)

Format: DECISION-<n> [date] context → decision → consequence. Extends
docs/ARCHITECTURE.md ADR-001..015 (read that for the full architecture).

## DECISION-25 — Publishing model & effective published state (2026-11-27, Phase G)

A SCHOOL-scope VALIDATED draft publishes at SCHOOL (one row) / GRADES /
CLASSES granularity (scoped PUBLISHED rows carrying exactly their scope's
lessons copied from the draft). The effective published state per class =
the newest (by publishedAt) PUBLISHED row covering that class; superseded
rows fully covered by a new publish are ARCHIVED (never deleted) inside the
same audited transaction. Publish-time integrity: newly published lessons vs
OTHER classes' effective published lessons must be teacher/room
collision-free (409 PUBLISH_CONFLICT — physical rule 28, never bypassable).
Teachers see only the effective PUBLISHED state (GET /api/my-timetable) —
drafts never leak to teachers. See ADR-022.

## DECISION-24 — Manual edits: one gate; structural vs strict (2026-11-27, Phase F)

Every manual mutation goes through ONE validation gate (fresh dataset → TS
canonical per-class validation + cross-class teacher/room findOverlaps →
Python independent validator through the service boundary). Drafts may be
structurally valid but incomplete (weekly totals short): saves allow
structural validity (work-in-progress is legitimate); the VALIDATED
transition requires the strict pass. Manual saves are full-set with
baseChecksum optimistic concurrency (409 CONCURRENT_MODIFICATION), and
lessons are delete+recreated with their payload ids inside one transaction
(in-place seq renumbering trips the (timetableId, assignmentId, seq) unique
constraint transiently — the first implementation hit this in testing).
teacherId is inherited from the assignment — a teacher swap is an
assignmentId swap (rule 13 stays airtight). See ADR-021.

## DECISION-23 — Lesson-count requests are admin notes, never solver input (2026-11-27, Phase E)

Approved LESSON_COUNT_REQUEST demand items are surfaced to the admin in the
solver UI as pending requests; materializing them means editing the
assignment's weeklyLessonsApproved (Phase C screen, in-use-guarded). The
solver must satisfy weeklyLessonsApproved EXACTLY, so a count request could
never be honored inside a solve anyway. MANDATORY demand unavailability
becomes hard unavailability; STRONG=10 / FLEXIBLE=3 are the soft weights
(dataset.ts constants are the single source of truth, mirrored by the
Python contract).

## DECISION-16 — Phase C mutation pipeline (2026-11-27)

All Phase C+ write APIs follow one pipeline: `authorizeRequest` (RBAC
matrix, ADR-013) → `assertSameOrigin(req)` on POST/PATCH/DELETE (DECISION-17)
→ zod body validation (single source of truth in src/lib/validation.ts) →
`db.$transaction` containing the mutation AND its audit row (in-transaction
audit: mutation + audit commit atomically or not at all — stronger than the
Phase B fire-and-forget audit(), which remains for non-transactional events
like login) → Prisma error mapping (P2002→409 DUPLICATE, P2003→409
REFERENCED or FK_INVALID, P2025→404 NOT_FOUND). Administrative mutations
are critical: an audit failure fails the whole transaction (fail-closed,
ADR-012 spirit).

## DECISION-17 — CSRF: SameSite=Lax + server-side Origin check (2026-11-27)

The Phase B review scheduled a CSRF layer for Phase C. Implementation:
sessions are SameSite=Lax (already) AND every state-changing API route
calls `assertSameOrigin(req)` in src/lib/route-guards.ts: when the Origin
header is present and does not match the request Host, respond 403
CSRF_ORIGIN_MISMATCH. Rationale (documented): browsers always attach Origin
to cross-site state-changing requests, so a mismatched Origin reliably
identifies CSRF; an absent Origin is allowed (non-browser clients, which
CSRF protection cannot help anyway — they would need a stolen cookie). A
per-request token layer was rejected for now: no measurable gain over
Lax+Origin for this threat model, more state to carry; revisit if the app
ever needs third-party embed contexts.

## DECISION-18 — Teacher availability storage (2026-11-27, Phase C)

Problem: rule 15 ("teachers may be unavailable for entire days or individual
periods") had NO storage — Room has availabilityJson but Teacher had
nothing; the CP-SAT experiment used out-of-DB config.

Decision: additive `Teacher.availabilityJson` (mirrors Room's pattern),
canonical structure (zod-validated in validation.ts):
  { "unavailableDays": number[],                  // dayIndex 0..6, whole days
    "unavailablePeriods": [ { "day": 0..6, "periods": number[] } ] }
`periods` reference Period.orderIndex (canonical index, ADR-011). Structural
validation at write time (ranges, duplicates, whole-day vs partial-same-day
contradiction rejected); semantic validation against the actual period
structure happens in the Phase E solver dataset builder and the Phase D+ UI
reads (a changed period structure can orphan references — flagged, not
rejected, because period structures legitimately change between years).
Migration `2_phase_c` is hand-written, additive-only (ALTER TABLE ADD
COLUMN), data-preserving; additive columns do not rebuild tables so the
migration-1 CHECK constraints survive (drift-guard test confirms).

## DECISION-19 — Subject archive flag (2026-11-27, Phase C)

Subject had no soft-removal state while Grade/ClassGroup have `archived`,
Room has `isActive`, Teacher has `status`. Deleting a subject is Restricted
while assignments reference it (ADR-015), so without an archive state
referenced subjects could never leave the active list. Decision: additive
`Subject.archived Boolean @default(false)` (same migration 2_phase_c);
archiving hides a subject from new-assignment pickers but preserves history.

## DECISION-20 — Rule 13 enforcement point (2026-11-27, Phase C)

"Teachers must be qualified for assigned subjects" is enforced at
ASSIGNMENT CREATE/UPDATE: the API rejects (400 TEACHER_NOT_QUALIFIED) any
assignment whose teacher lacks a VERIFIED TeacherQualification for the
subject. Admins must verify the qualification first (Phase C teachers
screen). The Phase E solver re-checks it as a hard constraint (defense in
depth) — the API check is the UX gate, not the only barrier.

## DECISION-21 — Period editing guard (2026-11-27, Phase C)

Period structure is freely editable while no timetable for that academic
year references the affected orderIndex; deleting a period whose orderIndex
is covered by any timetable lesson (DRAFT or PUBLISHED) is rejected (409
PERIOD_IN_USE) — published history must stay valid, and drafts are not
silently corrupted either. Reordering normalizes orderIndex to 1..N in two
passes inside one transaction (temp 1000+i then final values) to avoid
transient unique collisions. Constraint: period.kind BREAK periods are
ordinary rows (canonical day structure, ADR-011).

## DECISION-22 — Phase C UI structure (2026-11-27)

Preserve the single-route app-shell (client-side section switching) — extract
sections into `src/components/axiom/sections/*.tsx` (component extraction,
NOT a route-architecture change). Two new admin sections: assignments
(class-subject-teacher + weekly requirements) and constraints (admin
constraints + exceptions). Mutations call the new REST endpoints; the shell
refetches /api/overview after each success (single source of UI truth).
Forms are controlled components in shadcn Dialogs; API 400/409 payloads
drive inline error messages (no guessed client-side duplication of server
rules). Sonner toasts for success feedback. All copy through the typed
bilingual dictionaries (missing keys fail the build).

## DECISION-23 — audit fixes: same architecture, hardened boundaries (2026-11-27)

The Wave 2 audit fixed 29 defects WITHOUT changing the architecture: CP-SAT
stays the sole authority behind the service boundary; the independent
validator stays OR-Tools-free; hard constraints stay constraints (the gap fix
changes only the penalty encoding, not any hard rule). Two semantics were
made STRICTER, in the audit's required direction: (a) applicability of
FORBIDDEN_SLOT/MANDATORY_ROOM is now OR-over-all-target-lists in the model,
matching the validator (previously the hard branch silently ignored
school-wide and mixed constraints — D3); (b) exact weekly totals are posted
even when an assignment has no legal placements, so omission is INFEASIBLE,
never silent (D2). Publishing concurrency is handled with SQLite's actual
single-writer semantics: the archive-write takes the RESERVED lock FIRST,
then the transaction re-verifies status, idempotency (same scope-subset
checksum → 409 ALREADY_PUBLISHED), and cross-version integrity — no
advisory locks, no schema change (D26). Editor saves re-verify the base
checksum after their first write inside the same transaction (D28).
Academic-year deletion deletes children in explicit FK-safe order instead
of relying on cascade ordering (D29).
