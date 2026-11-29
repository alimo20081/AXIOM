-- Phase C additive columns (DECISION-18 teacher availability, DECISION-19
-- subject archive flag).
--
-- HAND-EDITED, intentionally NOT the Prisma-generated SQL: the generator
-- wanted to REBUILD the Subject table (RedefineTables), which would
-- silently DROP the migration-1 CHECK constraints on Subject (e.g.
-- Subject_maxBlockLength_check) — the documented hazard in KNOWN_ISSUES
-- guarded by tests/review/db-integrity.test.ts. Purely additive ALTER TABLE
-- ADD COLUMN statements preserve the existing table (and its CHECKs),
-- keep all rows, and translate 1:1 to PostgreSQL.
ALTER TABLE "Teacher" ADD COLUMN "availabilityJson" TEXT;
ALTER TABLE "Subject" ADD COLUMN "archived" BOOLEAN NOT NULL DEFAULT false;
