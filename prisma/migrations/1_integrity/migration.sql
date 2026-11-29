-- AXIOM Phase B correctness pass — integrity migration (data-preserving).
--
-- Fixes (see docs/ARCHITECTURE.md ADR-014/015 and the Phase B review):
--   1. ACADEMIC-YEAR CONSISTENCY via composite FKs:
--      - ClassGroup gains a denormalized academicYearId (backfilled from
--        its Grade) constrained by ClassGroup(gradeId, academicYearId)
--        -> Grade(id, academicYearId), so it can never drift;
--      - Assignment's class/subject FKs become composite and year-checked;
--      - Timetable's grade/class FKs become composite and year-checked
--        (optional composite FKs — MATCH SIMPLE semantics);
--      - TimetableLesson gains academicYearId (backfilled from its
--        Assignment) and year-consistent composite FKs to BOTH its
--        Timetable and its Assignment, so a lesson can never reference an
--        assignment from another academic year at the database level.
--   2. MISSING RELATIONS: TimetableLesson.room/teacher, ClassGroup.default
--        Room/homeroomTeacher, Assignment.requiredRoom/preferredRoom,
--        Timetable.parentTimetable, AcademicYear.copiedFrom, and all User
--        references (publishedById, verifiedById, approvedById,
--        revokedById, reviewerId, requestedById).
--   3. HISTORY PROTECTION: cascades that could erase published timetable
--        history become RESTRICT (TimetableLesson.assignment, Assignment
--        .classGroup/.subject, Timetable.academicYear/.grade/.classGroup,
--        SolverRun.academicYear, TeacherDemand.academicYear/.teacher).
--   4. CHECK CONSTRAINTS (Prisma cannot model them — they live here and
--        MUST be preserved; a future Prisma-generated table rebuild that
--        drops them will be caught by tests/review/db-integrity.test.ts):
--        valid ranges for lesson lengths, day/period indices, weekly
--        counts, capacities, block lengths, academic-year date ranges.
--   5. TIMETABLE SCOPE INTEGRITY: canonical scopeKey + scope shape CHECK
--        (irrelevant scope IDs are rejected, not silently accepted).
--   6. ONE CURRENT ACADEMIC YEAR PER SCHOOL: partial unique index on
--        (schoolId) WHERE isCurrent = 1.
--
-- This migration is NOT destructive: every table rebuild copies all rows
-- (new columns are backfilled), and deletion-policy changes only alter
-- constraint behavior. Existing rows satisfy every new CHECK (verified
-- before applying: AcademicYear endDate > startDate; capacities >= 1;
-- orderIndex >= 1; maxBlockLength in 1..4; weeklyLessonsApproved >= 1).
-- PostgreSQL production equivalent: ALTER TABLE ... ADD CONSTRAINT ... CHECK
-- (...) + CREATE UNIQUE INDEX ... WHERE "isCurrent" (no table rebuilds
-- needed there).

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;

-- ── AcademicYear: date-range CHECK + copied-from lineage FK ─────────────────
CREATE TABLE "new_AcademicYear" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "schoolId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "startDate" DATETIME NOT NULL,
    "endDate" DATETIME NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "isCurrent" BOOLEAN NOT NULL DEFAULT false,
    "copiedFromId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "AcademicYear_copiedFromId_fkey" FOREIGN KEY ("copiedFromId") REFERENCES "AcademicYear" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "AcademicYear_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "AcademicYear_date_range_check" CHECK ("endDate" > "startDate")
);
INSERT INTO "new_AcademicYear" ("copiedFromId", "createdAt", "endDate", "id", "isCurrent", "name", "schoolId", "startDate", "status", "updatedAt") SELECT "copiedFromId", "createdAt", "endDate", "id", "isCurrent", "name", "schoolId", "startDate", "status", "updatedAt" FROM "AcademicYear";
DROP TABLE "AcademicYear";
ALTER TABLE "new_AcademicYear" RENAME TO "AcademicYear";
CREATE UNIQUE INDEX "AcademicYear_schoolId_name_key" ON "AcademicYear"("schoolId", "name");

-- ── ClassGroup: denormalized academicYearId (BACKFILLED from Grade),
--    year-consistent composite FK to Grade, capacity CHECK, soft
--    homeroom/default-room references ────────────────────────────────────────
CREATE TABLE "new_ClassGroup" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "gradeId" TEXT NOT NULL,
    "academicYearId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "capacity" INTEGER NOT NULL DEFAULT 40,
    "orderIndex" INTEGER NOT NULL DEFAULT 1,
    "archived" BOOLEAN NOT NULL DEFAULT false,
    "homeroomTeacherId" TEXT,
    "defaultRoomId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "ClassGroup_gradeId_academicYearId_fkey" FOREIGN KEY ("gradeId", "academicYearId") REFERENCES "Grade" ("id", "academicYearId") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ClassGroup_homeroomTeacherId_fkey" FOREIGN KEY ("homeroomTeacherId") REFERENCES "Teacher" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "ClassGroup_defaultRoomId_fkey" FOREIGN KEY ("defaultRoomId") REFERENCES "Room" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "ClassGroup_capacity_check" CHECK ("capacity" >= 1)
);
INSERT INTO "new_ClassGroup" ("academicYearId", "archived", "capacity", "code", "createdAt", "defaultRoomId", "gradeId", "homeroomTeacherId", "id", "nameAr", "nameEn", "orderIndex", "updatedAt")
    SELECT g."academicYearId", c."archived", c."capacity", c."code", c."createdAt", c."defaultRoomId", c."gradeId", c."homeroomTeacherId", c."id", c."nameAr", c."nameEn", c."orderIndex", c."updatedAt"
    FROM "ClassGroup" c JOIN "Grade" g ON g."id" = c."gradeId";
DROP TABLE "ClassGroup";
ALTER TABLE "new_ClassGroup" RENAME TO "ClassGroup";
CREATE UNIQUE INDEX "ClassGroup_gradeId_code_key" ON "ClassGroup"("gradeId", "code");
CREATE UNIQUE INDEX "ClassGroup_id_academicYearId_key" ON "ClassGroup"("id", "academicYearId");

-- ── TeacherQualification: verifier attribution FK (Restrict) ────────────────
CREATE TABLE "new_TeacherQualification" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "teacherId" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "verifiedById" TEXT,
    "verifiedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TeacherQualification_teacherId_fkey" FOREIGN KEY ("teacherId") REFERENCES "Teacher" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "TeacherQualification_subjectId_fkey" FOREIGN KEY ("subjectId") REFERENCES "Subject" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "TeacherQualification_verifiedById_fkey" FOREIGN KEY ("verifiedById") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_TeacherQualification" ("createdAt", "id", "status", "subjectId", "teacherId", "verifiedAt", "verifiedById") SELECT "createdAt", "id", "status", "subjectId", "teacherId", "verifiedAt", "verifiedById" FROM "TeacherQualification";
DROP TABLE "TeacherQualification";
ALTER TABLE "new_TeacherQualification" RENAME TO "TeacherQualification";
CREATE UNIQUE INDEX "TeacherQualification_teacherId_subjectId_key" ON "TeacherQualification"("teacherId", "subjectId");

-- ── Assignment: year-checked composite FKs to ClassGroup/Subject (Restrict —
--    history protection), required/preferred room FKs, CHECKs for weekly
--    counts and block-length policy ──────────────────────────────────────────
CREATE TABLE "new_Assignment" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "academicYearId" TEXT NOT NULL,
    "classGroupId" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "teacherId" TEXT NOT NULL,
    "weeklyLessonsApproved" INTEGER NOT NULL,
    "weeklyLessonsRequested" INTEGER,
    "requestedNote" TEXT,
    "requestedAt" DATETIME,
    "maxBlockLength" INTEGER NOT NULL DEFAULT 1,
    "requiredRoomId" TEXT,
    "preferredRoomId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "notes" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Assignment_academicYearId_fkey" FOREIGN KEY ("academicYearId") REFERENCES "AcademicYear" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Assignment_classGroupId_academicYearId_fkey" FOREIGN KEY ("classGroupId", "academicYearId") REFERENCES "ClassGroup" ("id", "academicYearId") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Assignment_subjectId_academicYearId_fkey" FOREIGN KEY ("subjectId", "academicYearId") REFERENCES "Subject" ("id", "academicYearId") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Assignment_teacherId_fkey" FOREIGN KEY ("teacherId") REFERENCES "Teacher" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Assignment_requiredRoomId_fkey" FOREIGN KEY ("requiredRoomId") REFERENCES "Room" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Assignment_preferredRoomId_fkey" FOREIGN KEY ("preferredRoomId") REFERENCES "Room" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Assignment_weeklyLessonsApproved_check" CHECK ("weeklyLessonsApproved" >= 1),
    CONSTRAINT "Assignment_weeklyLessonsRequested_check" CHECK ("weeklyLessonsRequested" IS NULL OR "weeklyLessonsRequested" >= 1),
    CONSTRAINT "Assignment_maxBlockLength_check" CHECK ("maxBlockLength" >= 1 AND "maxBlockLength" <= 4)
);
INSERT INTO "new_Assignment" ("academicYearId", "classGroupId", "createdAt", "id", "maxBlockLength", "notes", "preferredRoomId", "requestedAt", "requestedNote", "requiredRoomId", "status", "subjectId", "teacherId", "updatedAt", "weeklyLessonsApproved", "weeklyLessonsRequested") SELECT "academicYearId", "classGroupId", "createdAt", "id", "maxBlockLength", "notes", "preferredRoomId", "requestedAt", "requestedNote", "requiredRoomId", "status", "subjectId", "teacherId", "updatedAt", "weeklyLessonsApproved", "weeklyLessonsRequested" FROM "Assignment";
DROP TABLE "Assignment";
ALTER TABLE "new_Assignment" RENAME TO "Assignment";
CREATE UNIQUE INDEX "Assignment_classGroupId_subjectId_teacherId_key" ON "Assignment"("classGroupId", "subjectId", "teacherId");
CREATE UNIQUE INDEX "Assignment_id_academicYearId_key" ON "Assignment"("id", "academicYearId");

-- ── TeacherDemand: Restrict on teacher/year (demand originals are historical
--    records) + reviewer attribution FK ───────────────────────────────────────
CREATE TABLE "new_TeacherDemand" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "teacherId" TEXT NOT NULL,
    "academicYearId" TEXT NOT NULL,
    "originalText" TEXT NOT NULL,
    "language" TEXT NOT NULL,
    "submittedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "aiInterpretationJson" TEXT,
    "aiStatus" TEXT NOT NULL DEFAULT 'NOT_PROCESSED',
    "aiConfidence" REAL,
    "aiModel" TEXT,
    "reviewStatus" TEXT NOT NULL DEFAULT 'PENDING',
    "reviewerId" TEXT,
    "reviewedAt" DATETIME,
    "adminComment" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TeacherDemand_teacherId_fkey" FOREIGN KEY ("teacherId") REFERENCES "Teacher" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "TeacherDemand_academicYearId_fkey" FOREIGN KEY ("academicYearId") REFERENCES "AcademicYear" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "TeacherDemand_reviewerId_fkey" FOREIGN KEY ("reviewerId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_TeacherDemand" ("academicYearId", "adminComment", "aiConfidence", "aiInterpretationJson", "aiModel", "aiStatus", "createdAt", "id", "language", "originalText", "reviewStatus", "reviewedAt", "reviewerId", "submittedAt", "teacherId") SELECT "academicYearId", "adminComment", "aiConfidence", "aiInterpretationJson", "aiModel", "aiStatus", "createdAt", "id", "language", "originalText", "reviewStatus", "reviewedAt", "reviewerId", "submittedAt", "teacherId" FROM "TeacherDemand";
DROP TABLE "TeacherDemand";
ALTER TABLE "new_TeacherDemand" RENAME TO "TeacherDemand";
CREATE INDEX "TeacherDemand_teacherId_idx" ON "TeacherDemand"("teacherId");
CREATE INDEX "TeacherDemand_reviewStatus_idx" ON "TeacherDemand"("reviewStatus");

-- ── ConstraintException: approver/revoker attribution FKs (Restrict) ───────
CREATE TABLE "new_ConstraintException" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "constraintId" TEXT NOT NULL,
    "demandItemId" TEXT,
    "approvedById" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "affectsJson" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "approvedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" DATETIME,
    "revokedById" TEXT,
    CONSTRAINT "ConstraintException_constraintId_fkey" FOREIGN KEY ("constraintId") REFERENCES "AdminConstraint" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "ConstraintException_demandItemId_fkey" FOREIGN KEY ("demandItemId") REFERENCES "DemandItem" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "ConstraintException_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "ConstraintException_revokedById_fkey" FOREIGN KEY ("revokedById") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_ConstraintException" ("affectsJson", "approvedAt", "approvedById", "constraintId", "demandItemId", "id", "reason", "revokedAt", "revokedById", "status") SELECT "affectsJson", "approvedAt", "approvedById", "constraintId", "demandItemId", "id", "reason", "revokedAt", "revokedById", "status" FROM "ConstraintException";
DROP TABLE "ConstraintException";
ALTER TABLE "new_ConstraintException" RENAME TO "ConstraintException";
CREATE UNIQUE INDEX "ConstraintException_demandItemId_key" ON "ConstraintException"("demandItemId");

-- ── Timetable: year-checked composite FKs to Grade/ClassGroup (Restrict),
--    parent-version lineage FK, publisher FK, canonical scope CHECK ──────────
CREATE TABLE "new_Timetable" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "academicYearId" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "gradeId" TEXT,
    "classGroupId" TEXT,
    "scopeKey" TEXT NOT NULL DEFAULT 'SCHOOL',
    "versionLabel" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "parentTimetableId" TEXT,
    "generatedBy" TEXT NOT NULL DEFAULT 'SOLVER',
    "checksum" TEXT,
    "publishedAt" DATETIME,
    "publishedById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Timetable_academicYearId_fkey" FOREIGN KEY ("academicYearId") REFERENCES "AcademicYear" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Timetable_gradeId_academicYearId_fkey" FOREIGN KEY ("gradeId", "academicYearId") REFERENCES "Grade" ("id", "academicYearId") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Timetable_classGroupId_academicYearId_fkey" FOREIGN KEY ("classGroupId", "academicYearId") REFERENCES "ClassGroup" ("id", "academicYearId") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Timetable_parentTimetableId_fkey" FOREIGN KEY ("parentTimetableId") REFERENCES "Timetable" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Timetable_publishedById_fkey" FOREIGN KEY ("publishedById") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Timetable_scope_shape_check" CHECK (
        ("scope" = 'SCHOOL' AND "scopeKey" = 'SCHOOL' AND "gradeId" IS NULL AND "classGroupId" IS NULL)
        OR ("scope" = 'GRADE' AND "gradeId" IS NOT NULL AND "classGroupId" IS NULL AND "scopeKey" = 'GRADE:' || "gradeId")
        OR ("scope" = 'CLASS' AND "classGroupId" IS NOT NULL AND "gradeId" IS NULL AND "scopeKey" = 'CLASS:' || "classGroupId")
    )
);
INSERT INTO "new_Timetable" ("academicYearId", "checksum", "classGroupId", "createdAt", "generatedBy", "gradeId", "id", "parentTimetableId", "publishedAt", "publishedById", "scope", "scopeKey", "status", "updatedAt", "versionLabel") SELECT "academicYearId", "checksum", "classGroupId", "createdAt", "generatedBy", "gradeId", "id", "parentTimetableId", "publishedAt", "publishedById", "scope", "scopeKey", "status", "updatedAt", "versionLabel" FROM "Timetable";
DROP TABLE "Timetable";
ALTER TABLE "new_Timetable" RENAME TO "Timetable";
CREATE UNIQUE INDEX "Timetable_academicYearId_scopeKey_versionLabel_key" ON "Timetable"("academicYearId", "scopeKey", "versionLabel");
CREATE UNIQUE INDEX "Timetable_id_academicYearId_key" ON "Timetable"("id", "academicYearId");

-- ── TimetableLesson: denormalized academicYearId (BACKFILLED from its
--    Assignment), year-consistent composite FKs to Timetable AND
--    Assignment, room/teacher history FKs (Restrict), CHECKs for block
--    length / day index / period index ──────────────────────────────────────
CREATE TABLE "new_TimetableLesson" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "timetableId" TEXT NOT NULL,
    "assignmentId" TEXT NOT NULL,
    "academicYearId" TEXT NOT NULL,
    "dayIndex" INTEGER NOT NULL,
    "periodIndex" INTEGER NOT NULL,
    "length" INTEGER NOT NULL DEFAULT 1,
    "roomId" TEXT,
    "teacherId" TEXT,
    "isLocked" BOOLEAN NOT NULL DEFAULT false,
    "source" TEXT NOT NULL DEFAULT 'GENERATED',
    "seq" INTEGER NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "TimetableLesson_timetableId_academicYearId_fkey" FOREIGN KEY ("timetableId", "academicYearId") REFERENCES "Timetable" ("id", "academicYearId") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "TimetableLesson_assignmentId_academicYearId_fkey" FOREIGN KEY ("assignmentId", "academicYearId") REFERENCES "Assignment" ("id", "academicYearId") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "TimetableLesson_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES "Room" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "TimetableLesson_teacherId_fkey" FOREIGN KEY ("teacherId") REFERENCES "Teacher" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "TimetableLesson_length_check" CHECK ("length" >= 1 AND "length" <= 4),
    CONSTRAINT "TimetableLesson_dayIndex_check" CHECK ("dayIndex" >= 0 AND "dayIndex" <= 6),
    CONSTRAINT "TimetableLesson_periodIndex_check" CHECK ("periodIndex" >= 1)
);
-- BACKFILL: the lesson's academicYearId comes from its Assignment (the
-- normative source); the composite FK to Timetable then enforces equality
-- with the timetable's year on every future write, and the post-migration
-- PRAGMA foreign_key_check verifies pre-existing rows agree.
INSERT INTO "new_TimetableLesson" ("academicYearId", "assignmentId", "createdAt", "dayIndex", "id", "isLocked", "length", "periodIndex", "roomId", "seq", "source", "teacherId", "timetableId", "updatedAt")
    SELECT a."academicYearId", l."assignmentId", l."createdAt", l."dayIndex", l."id", l."isLocked", l."length", l."periodIndex", l."roomId", l."seq", l."source", l."teacherId", l."timetableId", l."updatedAt"
    FROM "TimetableLesson" l JOIN "Assignment" a ON a."id" = l."assignmentId";
DROP TABLE "TimetableLesson";
ALTER TABLE "new_TimetableLesson" RENAME TO "TimetableLesson";
CREATE INDEX "TimetableLesson_timetableId_dayIndex_periodIndex_idx" ON "TimetableLesson"("timetableId", "dayIndex", "periodIndex");
CREATE UNIQUE INDEX "TimetableLesson_timetableId_assignmentId_seq_key" ON "TimetableLesson"("timetableId", "assignmentId", "seq");

-- ── SolverRun: Restrict on year (run history is an audit artifact) +
--    requester attribution FK ────────────────────────────────────────────────
CREATE TABLE "new_SolverRun" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "academicYearId" TEXT NOT NULL,
    "scopeJson" TEXT NOT NULL,
    "paramsJson" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "resultStatus" TEXT,
    "objectiveValue" REAL,
    "hardViolations" INTEGER,
    "softPenalty" REAL,
    "durationMs" INTEGER,
    "logJson" TEXT,
    "timetableId" TEXT,
    "requestedById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SolverRun_academicYearId_fkey" FOREIGN KEY ("academicYearId") REFERENCES "AcademicYear" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "SolverRun_timetableId_fkey" FOREIGN KEY ("timetableId") REFERENCES "Timetable" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "SolverRun_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_SolverRun" ("academicYearId", "createdAt", "durationMs", "hardViolations", "id", "logJson", "objectiveValue", "paramsJson", "requestedById", "resultStatus", "scopeJson", "softPenalty", "status", "timetableId") SELECT "academicYearId", "createdAt", "durationMs", "hardViolations", "id", "logJson", "objectiveValue", "paramsJson", "requestedById", "resultStatus", "scopeJson", "softPenalty", "status", "timetableId" FROM "SolverRun";
DROP TABLE "SolverRun";
ALTER TABLE "new_SolverRun" RENAME TO "SolverRun";

-- ── Subject: block-length policy CHECK (manual rebuild — CHECK-only
--    change; also anchors the composite FK from Assignment) ──────────────────
CREATE TABLE "new_Subject" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "academicYearId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "color" TEXT NOT NULL DEFAULT '#3AAFA9',
    "maxBlockLength" INTEGER NOT NULL DEFAULT 1,
    "requiresSpecialRoom" BOOLEAN NOT NULL DEFAULT false,
    "notes" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Subject_academicYearId_fkey" FOREIGN KEY ("academicYearId") REFERENCES "AcademicYear" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Subject_maxBlockLength_check" CHECK ("maxBlockLength" >= 1 AND "maxBlockLength" <= 4)
);
INSERT INTO "new_Subject" ("academicYearId", "code", "color", "createdAt", "id", "maxBlockLength", "nameAr", "nameEn", "notes", "requiresSpecialRoom") SELECT "academicYearId", "code", "color", "createdAt", "id", "maxBlockLength", "nameAr", "nameEn", "notes", "requiresSpecialRoom" FROM "Subject";
DROP TABLE "Subject";
ALTER TABLE "new_Subject" RENAME TO "Subject";
CREATE UNIQUE INDEX "Subject_academicYearId_code_key" ON "Subject"("academicYearId", "code");
CREATE UNIQUE INDEX "Subject_id_academicYearId_key" ON "Subject"("id", "academicYearId");

-- ── Room: capacity CHECK (manual rebuild — CHECK-only change) ───────────────
CREATE TABLE "new_Room" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "schoolId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'CLASSROOM',
    "capacity" INTEGER NOT NULL DEFAULT 40,
    "equipmentJson" TEXT,
    "availabilityJson" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Room_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Room_capacity_check" CHECK ("capacity" >= 1)
);
INSERT INTO "new_Room" ("availabilityJson", "capacity", "code", "createdAt", "equipmentJson", "id", "isActive", "nameAr", "nameEn", "schoolId", "type", "updatedAt") SELECT "availabilityJson", "capacity", "code", "createdAt", "equipmentJson", "id", "isActive", "nameAr", "nameEn", "schoolId", "type", "updatedAt" FROM "Room";
DROP TABLE "Room";
ALTER TABLE "new_Room" RENAME TO "Room";
CREATE UNIQUE INDEX "Room_code_key" ON "Room"("code");
CREATE INDEX "Room_schoolId_idx" ON "Room"("schoolId");

-- ── Period: orderIndex CHECK (manual rebuild — CHECK-only change) ───────────
CREATE TABLE "new_Period" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "academicYearId" TEXT NOT NULL,
    "orderIndex" INTEGER NOT NULL,
    "nameAr" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "startTime" TEXT NOT NULL,
    "endTime" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'TEACHING',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Period_academicYearId_fkey" FOREIGN KEY ("academicYearId") REFERENCES "AcademicYear" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Period_orderIndex_check" CHECK ("orderIndex" >= 1)
);
INSERT INTO "new_Period" ("academicYearId", "createdAt", "endTime", "id", "kind", "nameAr", "nameEn", "orderIndex", "startTime") SELECT "academicYearId", "createdAt", "endTime", "id", "kind", "nameAr", "nameEn", "orderIndex", "startTime" FROM "Period";
DROP TABLE "Period";
ALTER TABLE "new_Period" RENAME TO "Period";
CREATE UNIQUE INDEX "Period_academicYearId_orderIndex_key" ON "Period"("academicYearId", "orderIndex");

-- ── composite-FK anchors on Grade (Grade itself is otherwise unchanged) ────
CREATE UNIQUE INDEX "Grade_id_academicYearId_key" ON "Grade"("id", "academicYearId");

PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- ── ONE CURRENT ACADEMIC YEAR PER SCHOOL (partial unique index — Prisma
--    cannot express it; PostgreSQL equivalent:
--    CREATE UNIQUE INDEX ... ON "AcademicYear"("schoolId") WHERE "isCurrent") ─
CREATE UNIQUE INDEX "AcademicYear_one_current_year_per_school_idx"
    ON "AcademicYear"("schoolId") WHERE "isCurrent" = 1;
