# AXIOM — Phase C Milestone Report (Wave 1)

Date: 2026-11-27 · Status: **Phase C COMPLETE** — proceeding to Phase D.

## Completed functionality (all live, all connected to real backend)

1. **Dashboard** (نظرة عامة): real DB stats, school summary, system health,
   live weekly-teacher-workload table with honest over-cap flagging (the seed
   data legitimately flags T09 at 24/20 — displayed, not hidden).
2. **Academic years**: create/edit/archive/delete; atomic current-year switch
   (transaction unsets the previous year; a current year becomes ACTIVE).
3. **Grades & classes**: CRUD + archive; class year is DERIVED from the grade
   (never client-supplied); homeroom teacher + default room pickers.
4. **Period & break configuration**: CRUD with HH:MM validation, break kinds,
   up/down reordering through an atomic two-pass renormalization; deleting a
   period covered by a placed lesson is blocked with the reason.
5. **Subjects**: CRUD + archive; block cap 1–4 (zod + DB CHECK double gate);
   color; special-room flag; shrinking the cap below placed lesson lengths
   is blocked.
6. **Teacher management**: CRUD + status (ACTIVE/ON_LEAVE/ARCHIVED),
   workload caps, structured availability editor (whole days + per-period,
   fed by the year's real teaching periods), free-text degrees.
7. **Teacher qualifications** (rule-13 eligibility gate): per-teacher add /
   verify / un-verify / delete with in-use guards; verification records
   verifier + timestamp.
8. **Rooms & facilities**: CRUD + deactivate; type/capacity/equipment;
   structured availability editor.
9. **Lesson assignments + weekly requirements**: CRUD; teacher picker lists
   ONLY teachers with a VERIFIED qualification for the subject (rule 13,
   enforced again server-side); block policy ≤ subject cap; required/preferred
   rooms; filters by class/subject with live totals.
10. **Administrative constraints**: CRUD + activate/deactivate; structured
    per-type parameters (8 types); scope targets with id validation; hard vs
    soft (weight required).
11. **Constraint exceptions** (rules 27–28): create with MANDATORY reason +
    approver; revoke-only lifecycle (no delete — audited history); the
    exception trail blocks constraint deletion.
12. **CSRF layer** (ADR-017): SameSite=Lax + server-side Origin check on
    every mutation route.
13. **Teacher availability storage** (ADR-018): canonical structured format,
    additive migration, mirrored Room pattern.

## Changed files

- Schema/migrations: `prisma/schema.prisma` (+availabilityJson, +archived),
  `prisma/migrations/20261126160825_phase_c/` (hand-edited, purely additive),
  `prisma/seed.ts` (constraint targets → DB ids).
- Server: `src/lib/route-guards.ts` (+assertSameOrigin),
  `src/lib/api-helpers.ts` (new), `src/lib/validation.ts` (Phase C schemas),
  23 route files under `src/app/api/` (11 entity groups + reorder),
  extended `src/app/api/overview/route.ts`.
- UI: `src/components/axiom/shared.tsx` (new), 8 new section files under
  `src/components/axiom/sections/`, rewritten `app-shell.tsx`, extended
  `src/lib/i18n/dictionaries.ts` (~330 new keys, ar+en).
- Tests: `tests/review/phase-c-api.test.ts` (27 tests).

## Migration details

`20261126160825_phase_c` — HAND-EDITED (documented hazard): Prisma's
generated SQL rebuilt the Subject table, which would have silently DROPPED
`Subject_maxBlockLength_check` from migration 1. The applied SQL is two
`ALTER TABLE ... ADD COLUMN` statements (Teacher.availabilityJson TEXT,
Subject.archived BOOLEAN NOT NULL DEFAULT false). Verified post-migration:
migration-1 CHECKs intact, all rows preserved (9 subjects / 12 teachers),
`PRAGMA foreign_key_check` clean. Translates 1:1 to PostgreSQL.

## Test / lint / build results

- `bun test tests/review/` → **120 pass / 0 fail** (11 files; 93 baseline +
  27 Phase C API tests). The API tests found 2 real pre-ship bugs (year
  switch not setting ACTIVE; qualification guard blocking verification —
  direction inverted) plus a route returning a non-Response; all fixed
  with the tests as regression guards.
- `bun run lint` → 0 errors (1 pre-existing warning, unchanged from Phase B).
- `bun run build` → success; all 23 API routes compiled.
- Live verification (browser): login (admin + teacher), dashboard, all 8
  management sections, full mutation cycle (room create → audit → delete →
  audit), rule-13 teacher filtering in the assignment dialog, constraint
  target resolution, RTL↔LTR flip. 15 screenshots:
  `download/screenshots/phase-c/` (dashboard, academic, periods, subjects,
  teachers, qualifications, rooms, assignments, constraints, teacher portal;
  ar + en).

## Bugs found & fixed during verification (honesty log)

1. Year current-switch did not set status=ACTIVE (test-caught).
2. Qualification guard blocked VERIFICATION instead of UN-verification
   (test-caught; direction inverted).
3. periods/reorder returned a plain object, not a NextResponse (test-caught).
4. Seed wrote grade LEVEL / subject CODE as constraint targets instead of
   DB ids (UI-verification-caught; live data migrated to canonical format).
5. Phase-C test suite initially left the DB without a current year when a
   switch test failed mid-flight — afterAll is now state-independent
   (clear-all + restore inside one transaction).

## Outstanding issues

- PostgreSQL cutover items (inherited; no daemon in sandbox).
- Availability period references can be orphaned by later period-structure
   changes — flagged at solve/preview time (Phase E), not rejected.
- Teacher demand portal intentionally shows the seeded demands read-only —
   submission + AI interpretation is Phase D (next).
