-- AXIOM PostgreSQL baseline for Supabase.

-- Generated from prisma/schema.prisma; preserves all 27 models, relations, indexes, and PostgreSQL integrity rules.

-- Serialized JSON fields remain TEXT to preserve the current application contract.

BEGIN;

CREATE TABLE "User" (
  "id" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  "username" TEXT NOT NULL,
  "email" TEXT,
  "passwordHash" TEXT NOT NULL,
  "locale" TEXT NOT NULL DEFAULT 'ar',
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "lastLoginAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Session" (
  "id" TEXT NOT NULL,
  "tokenHash" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "revokedAt" TIMESTAMP(3),
  "ip" TEXT,
  "userAgent" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Session_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AuditLog" (
  "id" TEXT NOT NULL,
  "actorUserId" TEXT,
  "actorRole" TEXT,
  "action" TEXT NOT NULL,
  "entityType" TEXT,
  "entityId" TEXT,
  "beforeJson" TEXT,
  "afterJson" TEXT,
  "ip" TEXT,
  "userAgent" TEXT,
  "requestId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "School" (
  "id" TEXT NOT NULL,
  "nameAr" TEXT NOT NULL,
  "nameEn" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "timezone" TEXT NOT NULL DEFAULT 'Africa/Cairo',
  "defaultLocale" TEXT NOT NULL DEFAULT 'ar',
  "localesJson" TEXT NOT NULL DEFAULT '[\"ar\",\"en\"]',
  "weekdaysJson" TEXT NOT NULL DEFAULT '[0,1,2,3,4]',
  "logoUrl" TEXT,
  "contactEmail" TEXT,
  "contactPhone" TEXT,
  "addressAr" TEXT,
  "addressEn" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "School_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AcademicYear" (
  "id" TEXT NOT NULL,
  "schoolId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "startDate" TIMESTAMP(3) NOT NULL,
  "endDate" TIMESTAMP(3) NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'DRAFT',
  "isCurrent" BOOLEAN NOT NULL DEFAULT false,
  "copiedFromId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "AcademicYear_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Period" (
  "id" TEXT NOT NULL,
  "academicYearId" TEXT NOT NULL,
  "orderIndex" INTEGER NOT NULL,
  "nameAr" TEXT NOT NULL,
  "nameEn" TEXT NOT NULL,
  "startTime" TEXT NOT NULL,
  "endTime" TEXT NOT NULL,
  "kind" TEXT NOT NULL DEFAULT 'TEACHING',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Period_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Grade" (
  "id" TEXT NOT NULL,
  "academicYearId" TEXT NOT NULL,
  "level" INTEGER NOT NULL,
  "nameAr" TEXT NOT NULL,
  "nameEn" TEXT NOT NULL,
  "orderIndex" INTEGER NOT NULL,
  "archived" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Grade_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ClassGroup" (
  "id" TEXT NOT NULL,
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
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ClassGroup_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Subject" (
  "id" TEXT NOT NULL,
  "academicYearId" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "nameAr" TEXT NOT NULL,
  "nameEn" TEXT NOT NULL,
  "color" TEXT NOT NULL DEFAULT '#3AAFA9',
  "maxBlockLength" INTEGER NOT NULL DEFAULT 1,
  "requiresSpecialRoom" BOOLEAN NOT NULL DEFAULT false,
  "archived" BOOLEAN NOT NULL DEFAULT false,
  "notes" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Subject_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Teacher" (
  "id" TEXT NOT NULL,
  "userId" TEXT,
  "code" TEXT NOT NULL,
  "fullNameAr" TEXT NOT NULL,
  "fullNameEn" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "maxWeeklyLessons" INTEGER,
  "maxConsecutivePeriods" INTEGER,
  "qualificationsJson" TEXT,
  "availabilityJson" TEXT,
  "notes" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Teacher_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "TeacherQualification" (
  "id" TEXT NOT NULL,
  "teacherId" TEXT NOT NULL,
  "subjectId" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "verifiedById" TEXT,
  "verifiedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "TeacherQualification_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Room" (
  "id" TEXT NOT NULL,
  "schoolId" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "nameAr" TEXT NOT NULL,
  "nameEn" TEXT NOT NULL,
  "type" TEXT NOT NULL DEFAULT 'CLASSROOM',
  "capacity" INTEGER NOT NULL DEFAULT 40,
  "equipmentJson" TEXT,
  "availabilityJson" TEXT,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Room_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "RoomSubjectEligibility" (
  "roomId" TEXT NOT NULL,
  "subjectId" TEXT NOT NULL,
  CONSTRAINT "RoomSubjectEligibility_pkey" PRIMARY KEY ("roomId", "subjectId")
);

CREATE TABLE "Assignment" (
  "id" TEXT NOT NULL,
  "academicYearId" TEXT NOT NULL,
  "classGroupId" TEXT NOT NULL,
  "subjectId" TEXT NOT NULL,
  "teacherId" TEXT NOT NULL,
  "weeklyLessonsApproved" INTEGER NOT NULL,
  "weeklyLessonsRequested" INTEGER,
  "requestedNote" TEXT,
  "requestedAt" TIMESTAMP(3),
  "maxBlockLength" INTEGER NOT NULL DEFAULT 1,
  "requiredRoomId" TEXT,
  "preferredRoomId" TEXT,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "notes" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Assignment_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "TeacherDemand" (
  "id" TEXT NOT NULL,
  "teacherId" TEXT NOT NULL,
  "academicYearId" TEXT NOT NULL,
  "originalText" TEXT NOT NULL,
  "language" TEXT NOT NULL,
  "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "aiInterpretationJson" TEXT,
  "aiStatus" TEXT NOT NULL DEFAULT 'NOT_PROCESSED',
  "aiConfidence" DOUBLE PRECISION,
  "aiModel" TEXT,
  "reviewStatus" TEXT NOT NULL DEFAULT 'PENDING',
  "reviewerId" TEXT,
  "reviewedAt" TIMESTAMP(3),
  "adminComment" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "TeacherDemand_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "DemandItem" (
  "id" TEXT NOT NULL,
  "demandId" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "severity" TEXT NOT NULL,
  "payloadJson" TEXT NOT NULL,
  "active" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DemandItem_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AdminConstraint" (
  "id" TEXT NOT NULL,
  "academicYearId" TEXT NOT NULL,
  "nameAr" TEXT NOT NULL,
  "nameEn" TEXT,
  "scope" TEXT NOT NULL DEFAULT 'SCHOOL',
  "targetJson" TEXT,
  "type" TEXT NOT NULL,
  "paramsJson" TEXT NOT NULL,
  "isHard" BOOLEAN NOT NULL DEFAULT true,
  "weight" INTEGER,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "AdminConstraint_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ConstraintException" (
  "id" TEXT NOT NULL,
  "constraintId" TEXT NOT NULL,
  "demandItemId" TEXT,
  "approvedById" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "affectsJson" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "approvedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "revokedAt" TIMESTAMP(3),
  "revokedById" TEXT,
  CONSTRAINT "ConstraintException_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Timetable" (
  "id" TEXT NOT NULL,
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
  "publishedAt" TIMESTAMP(3),
  "publishedById" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Timetable_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "TimetableLesson" (
  "id" TEXT NOT NULL,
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
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "TimetableLesson_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "SolverRun" (
  "id" TEXT NOT NULL,
  "academicYearId" TEXT NOT NULL,
  "scopeJson" TEXT NOT NULL,
  "paramsJson" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'QUEUED',
  "resultStatus" TEXT,
  "objectiveValue" DOUBLE PRECISION,
  "hardViolations" INTEGER,
  "softPenalty" DOUBLE PRECISION,
  "durationMs" INTEGER,
  "logJson" TEXT,
  "timetableId" TEXT,
  "requestedById" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SolverRun_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Notification" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "titleAr" TEXT NOT NULL,
  "titleEn" TEXT NOT NULL,
  "bodyAr" TEXT,
  "bodyEn" TEXT,
  "payloadJson" TEXT,
  "entityType" TEXT,
  "entityId" TEXT,
  "dedupKey" TEXT,
  "readAt" TIMESTAMP(3),
  "expiresAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "NotificationPreference" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "mutedUntil" TIMESTAMP(3),
  CONSTRAINT "NotificationPreference_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "NotificationOutbox" (
  "id" TEXT NOT NULL,
  "notificationId" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastError" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "sentAt" TIMESTAMP(3),
  CONSTRAINT "NotificationOutbox_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "DeviceRegistration" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "provider" TEXT NOT NULL,
  "token" TEXT NOT NULL,
  "platform" TEXT,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deactivatedAt" TIMESTAMP(3),
  "deactivatedReason" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DeviceRegistration_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "NotificationDelivery" (
  "id" TEXT NOT NULL,
  "outboxId" TEXT NOT NULL,
  "provider" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "detail" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "NotificationDelivery_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "PublicLink" (
  "id" TEXT NOT NULL,
  "classGroupId" TEXT NOT NULL,
  "token" TEXT NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "visibleFieldsJson" TEXT NOT NULL DEFAULT '[\"grade\",\"class\",\"subjects\",\"times\",\"updated\"]',
  "lastRegeneratedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "revokedAt" TIMESTAMP(3),
  "expiresAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "PublicLink_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "User_username_key" ON "User" ("username");

CREATE UNIQUE INDEX "User_email_key" ON "User" ("email");

CREATE INDEX "User_role_idx" ON "User" ("role");

CREATE UNIQUE INDEX "Session_tokenHash_key" ON "Session" ("tokenHash");

CREATE INDEX "Session_userId_idx" ON "Session" ("userId");

CREATE INDEX "AuditLog_actorUserId_idx" ON "AuditLog" ("actorUserId");

CREATE INDEX "AuditLog_action_idx" ON "AuditLog" ("action");

CREATE INDEX "AuditLog_entityType_entityId_idx" ON "AuditLog" ("entityType", "entityId");

CREATE UNIQUE INDEX "School_code_key" ON "School" ("code");

CREATE UNIQUE INDEX "AcademicYear_schoolId_name_key" ON "AcademicYear" ("schoolId", "name");

CREATE UNIQUE INDEX "Period_academicYearId_orderIndex_key" ON "Period" ("academicYearId", "orderIndex");

CREATE UNIQUE INDEX "Grade_academicYearId_level_key" ON "Grade" ("academicYearId", "level");

CREATE UNIQUE INDEX "Grade_id_academicYearId_key" ON "Grade" ("id", "academicYearId");

CREATE UNIQUE INDEX "ClassGroup_gradeId_code_key" ON "ClassGroup" ("gradeId", "code");

CREATE UNIQUE INDEX "ClassGroup_id_academicYearId_key" ON "ClassGroup" ("id", "academicYearId");

CREATE UNIQUE INDEX "Subject_academicYearId_code_key" ON "Subject" ("academicYearId", "code");

CREATE UNIQUE INDEX "Subject_id_academicYearId_key" ON "Subject" ("id", "academicYearId");

CREATE UNIQUE INDEX "Teacher_userId_key" ON "Teacher" ("userId");

CREATE UNIQUE INDEX "Teacher_code_key" ON "Teacher" ("code");

CREATE UNIQUE INDEX "TeacherQualification_teacherId_subjectId_key" ON "TeacherQualification" ("teacherId", "subjectId");

CREATE UNIQUE INDEX "Room_code_key" ON "Room" ("code");

CREATE INDEX "Room_schoolId_idx" ON "Room" ("schoolId");

CREATE UNIQUE INDEX "Assignment_classGroupId_subjectId_teacherId_key" ON "Assignment" ("classGroupId", "subjectId", "teacherId");

CREATE UNIQUE INDEX "Assignment_id_academicYearId_key" ON "Assignment" ("id", "academicYearId");

CREATE INDEX "TeacherDemand_teacherId_idx" ON "TeacherDemand" ("teacherId");

CREATE INDEX "TeacherDemand_reviewStatus_idx" ON "TeacherDemand" ("reviewStatus");

CREATE INDEX "DemandItem_demandId_idx" ON "DemandItem" ("demandId");

CREATE INDEX "AdminConstraint_academicYearId_idx" ON "AdminConstraint" ("academicYearId");

CREATE UNIQUE INDEX "ConstraintException_demandItemId_key" ON "ConstraintException" ("demandItemId");

CREATE UNIQUE INDEX "Timetable_academicYearId_scopeKey_versionLabel_key" ON "Timetable" ("academicYearId", "scopeKey", "versionLabel");

CREATE UNIQUE INDEX "Timetable_id_academicYearId_key" ON "Timetable" ("id", "academicYearId");

CREATE UNIQUE INDEX "TimetableLesson_timetableId_assignmentId_seq_key" ON "TimetableLesson" ("timetableId", "assignmentId", "seq");

CREATE INDEX "TimetableLesson_timetableId_dayIndex_periodIndex_idx" ON "TimetableLesson" ("timetableId", "dayIndex", "periodIndex");

CREATE UNIQUE INDEX "Notification_userId_dedupKey_key" ON "Notification" ("userId", "dedupKey");

CREATE INDEX "Notification_userId_readAt_idx" ON "Notification" ("userId", "readAt");

CREATE INDEX "Notification_expiresAt_idx" ON "Notification" ("expiresAt");

CREATE UNIQUE INDEX "NotificationPreference_userId_category_key" ON "NotificationPreference" ("userId", "category");

CREATE INDEX "NotificationOutbox_status_nextAttemptAt_idx" ON "NotificationOutbox" ("status", "nextAttemptAt");

CREATE UNIQUE INDEX "DeviceRegistration_provider_token_key" ON "DeviceRegistration" ("provider", "token");

CREATE INDEX "DeviceRegistration_userId_idx" ON "DeviceRegistration" ("userId");

CREATE INDEX "NotificationDelivery_outboxId_idx" ON "NotificationDelivery" ("outboxId");

CREATE INDEX "NotificationDelivery_status_createdAt_idx" ON "NotificationDelivery" ("status", "createdAt");

CREATE UNIQUE INDEX "PublicLink_classGroupId_key" ON "PublicLink" ("classGroupId");

CREATE UNIQUE INDEX "PublicLink_token_key" ON "PublicLink" ("token");

ALTER TABLE "Session" ADD CONSTRAINT "Session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AcademicYear" ADD CONSTRAINT "AcademicYear_copiedFromId_fkey" FOREIGN KEY ("copiedFromId") REFERENCES "AcademicYear" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "AcademicYear" ADD CONSTRAINT "AcademicYear_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Period" ADD CONSTRAINT "Period_academicYearId_fkey" FOREIGN KEY ("academicYearId") REFERENCES "AcademicYear" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Grade" ADD CONSTRAINT "Grade_academicYearId_fkey" FOREIGN KEY ("academicYearId") REFERENCES "AcademicYear" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ClassGroup" ADD CONSTRAINT "ClassGroup_gradeId_academicYearId_fkey" FOREIGN KEY ("gradeId", "academicYearId") REFERENCES "Grade" ("id", "academicYearId") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ClassGroup" ADD CONSTRAINT "ClassGroup_homeroomTeacherId_fkey" FOREIGN KEY ("homeroomTeacherId") REFERENCES "Teacher" ("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "ClassGroup" ADD CONSTRAINT "ClassGroup_defaultRoomId_fkey" FOREIGN KEY ("defaultRoomId") REFERENCES "Room" ("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "Subject" ADD CONSTRAINT "Subject_academicYearId_fkey" FOREIGN KEY ("academicYearId") REFERENCES "AcademicYear" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Teacher" ADD CONSTRAINT "Teacher_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "TeacherQualification" ADD CONSTRAINT "TeacherQualification_teacherId_fkey" FOREIGN KEY ("teacherId") REFERENCES "Teacher" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "TeacherQualification" ADD CONSTRAINT "TeacherQualification_subjectId_fkey" FOREIGN KEY ("subjectId") REFERENCES "Subject" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "TeacherQualification" ADD CONSTRAINT "TeacherQualification_verifiedById_fkey" FOREIGN KEY ("verifiedById") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Room" ADD CONSTRAINT "Room_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "RoomSubjectEligibility" ADD CONSTRAINT "RoomSubjectEligibility_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES "Room" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "RoomSubjectEligibility" ADD CONSTRAINT "RoomSubjectEligibility_subjectId_fkey" FOREIGN KEY ("subjectId") REFERENCES "Subject" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Assignment" ADD CONSTRAINT "Assignment_academicYearId_fkey" FOREIGN KEY ("academicYearId") REFERENCES "AcademicYear" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Assignment" ADD CONSTRAINT "Assignment_classGroupId_academicYearId_fkey" FOREIGN KEY ("classGroupId", "academicYearId") REFERENCES "ClassGroup" ("id", "academicYearId") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Assignment" ADD CONSTRAINT "Assignment_subjectId_academicYearId_fkey" FOREIGN KEY ("subjectId", "academicYearId") REFERENCES "Subject" ("id", "academicYearId") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Assignment" ADD CONSTRAINT "Assignment_teacherId_fkey" FOREIGN KEY ("teacherId") REFERENCES "Teacher" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Assignment" ADD CONSTRAINT "Assignment_requiredRoomId_fkey" FOREIGN KEY ("requiredRoomId") REFERENCES "Room" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Assignment" ADD CONSTRAINT "Assignment_preferredRoomId_fkey" FOREIGN KEY ("preferredRoomId") REFERENCES "Room" ("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "TeacherDemand" ADD CONSTRAINT "TeacherDemand_teacherId_fkey" FOREIGN KEY ("teacherId") REFERENCES "Teacher" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "TeacherDemand" ADD CONSTRAINT "TeacherDemand_academicYearId_fkey" FOREIGN KEY ("academicYearId") REFERENCES "AcademicYear" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "TeacherDemand" ADD CONSTRAINT "TeacherDemand_reviewerId_fkey" FOREIGN KEY ("reviewerId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "DemandItem" ADD CONSTRAINT "DemandItem_demandId_fkey" FOREIGN KEY ("demandId") REFERENCES "TeacherDemand" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AdminConstraint" ADD CONSTRAINT "AdminConstraint_academicYearId_fkey" FOREIGN KEY ("academicYearId") REFERENCES "AcademicYear" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ConstraintException" ADD CONSTRAINT "ConstraintException_constraintId_fkey" FOREIGN KEY ("constraintId") REFERENCES "AdminConstraint" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ConstraintException" ADD CONSTRAINT "ConstraintException_demandItemId_fkey" FOREIGN KEY ("demandItemId") REFERENCES "DemandItem" ("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "ConstraintException" ADD CONSTRAINT "ConstraintException_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ConstraintException" ADD CONSTRAINT "ConstraintException_revokedById_fkey" FOREIGN KEY ("revokedById") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Timetable" ADD CONSTRAINT "Timetable_academicYearId_fkey" FOREIGN KEY ("academicYearId") REFERENCES "AcademicYear" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Timetable" ADD CONSTRAINT "Timetable_gradeId_academicYearId_fkey" FOREIGN KEY ("gradeId", "academicYearId") REFERENCES "Grade" ("id", "academicYearId") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Timetable" ADD CONSTRAINT "Timetable_classGroupId_academicYearId_fkey" FOREIGN KEY ("classGroupId", "academicYearId") REFERENCES "ClassGroup" ("id", "academicYearId") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Timetable" ADD CONSTRAINT "Timetable_parentTimetableId_fkey" FOREIGN KEY ("parentTimetableId") REFERENCES "Timetable" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Timetable" ADD CONSTRAINT "Timetable_publishedById_fkey" FOREIGN KEY ("publishedById") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "TimetableLesson" ADD CONSTRAINT "TimetableLesson_timetableId_academicYearId_fkey" FOREIGN KEY ("timetableId", "academicYearId") REFERENCES "Timetable" ("id", "academicYearId") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "TimetableLesson" ADD CONSTRAINT "TimetableLesson_assignmentId_academicYearId_fkey" FOREIGN KEY ("assignmentId", "academicYearId") REFERENCES "Assignment" ("id", "academicYearId") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "TimetableLesson" ADD CONSTRAINT "TimetableLesson_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES "Room" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "TimetableLesson" ADD CONSTRAINT "TimetableLesson_teacherId_fkey" FOREIGN KEY ("teacherId") REFERENCES "Teacher" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "SolverRun" ADD CONSTRAINT "SolverRun_academicYearId_fkey" FOREIGN KEY ("academicYearId") REFERENCES "AcademicYear" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "SolverRun" ADD CONSTRAINT "SolverRun_timetableId_fkey" FOREIGN KEY ("timetableId") REFERENCES "Timetable" ("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "SolverRun" ADD CONSTRAINT "SolverRun_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Notification" ADD CONSTRAINT "Notification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "NotificationPreference" ADD CONSTRAINT "NotificationPreference_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "NotificationOutbox" ADD CONSTRAINT "NotificationOutbox_notificationId_fkey" FOREIGN KEY ("notificationId") REFERENCES "Notification" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "DeviceRegistration" ADD CONSTRAINT "DeviceRegistration_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "NotificationDelivery" ADD CONSTRAINT "NotificationDelivery_outboxId_fkey" FOREIGN KEY ("outboxId") REFERENCES "NotificationOutbox" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "PublicLink" ADD CONSTRAINT "PublicLink_classGroupId_fkey" FOREIGN KEY ("classGroupId") REFERENCES "ClassGroup" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AcademicYear" ADD CONSTRAINT "AcademicYear_date_range_check" CHECK ("startDate" < "endDate");

CREATE UNIQUE INDEX "AcademicYear_one_current_year_per_school_idx" ON "AcademicYear" ("schoolId") WHERE "isCurrent" = TRUE;

ALTER TABLE "Period" ADD CONSTRAINT "Period_orderIndex_check" CHECK ("orderIndex" >= 1);

ALTER TABLE "ClassGroup" ADD CONSTRAINT "ClassGroup_capacity_check" CHECK ("capacity" >= 1);

ALTER TABLE "Subject" ADD CONSTRAINT "Subject_maxBlockLength_check" CHECK ("maxBlockLength" BETWEEN 1 AND 4);

ALTER TABLE "Room" ADD CONSTRAINT "Room_capacity_check" CHECK ("capacity" >= 1);

ALTER TABLE "Assignment" ADD CONSTRAINT "Assignment_weeklyLessonsApproved_check" CHECK ("weeklyLessonsApproved" >= 1);

ALTER TABLE "Assignment" ADD CONSTRAINT "Assignment_weeklyLessonsRequested_check" CHECK ("weeklyLessonsRequested" IS NULL OR "weeklyLessonsRequested" >= 1);

ALTER TABLE "Assignment" ADD CONSTRAINT "Assignment_maxBlockLength_check" CHECK ("maxBlockLength" BETWEEN 1 AND 4);

ALTER TABLE "TimetableLesson" ADD CONSTRAINT "TimetableLesson_length_check" CHECK ("length" BETWEEN 1 AND 4);

ALTER TABLE "TimetableLesson" ADD CONSTRAINT "TimetableLesson_dayIndex_check" CHECK ("dayIndex" BETWEEN 0 AND 6);

ALTER TABLE "TimetableLesson" ADD CONSTRAINT "TimetableLesson_periodIndex_check" CHECK ("periodIndex" >= 1);

ALTER TABLE "Timetable" ADD CONSTRAINT "Timetable_scope_shape_check" CHECK (( "scope" = 'SCHOOL' AND "scopeKey" = 'SCHOOL' AND "gradeId" IS NULL AND "classGroupId" IS NULL) OR ("scope" = 'GRADE' AND "gradeId" IS NOT NULL AND "classGroupId" IS NULL AND "scopeKey" = 'GRADE:' || "gradeId") OR ("scope" = 'CLASS' AND "classGroupId" IS NOT NULL AND "gradeId" IS NULL AND "scopeKey" = 'CLASS:' || "classGroupId"));

ALTER TABLE "User" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "Session" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "AuditLog" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "School" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "AcademicYear" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "Period" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "Grade" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "ClassGroup" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "Subject" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "Teacher" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "TeacherQualification" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "Room" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "RoomSubjectEligibility" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "Assignment" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "TeacherDemand" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "DemandItem" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "AdminConstraint" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "ConstraintException" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "Timetable" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "TimetableLesson" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "SolverRun" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "Notification" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "NotificationPreference" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "NotificationOutbox" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "DeviceRegistration" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "NotificationDelivery" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "PublicLink" ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.axiom_audit_log_immutable()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'AuditLog is append-only';
END;
$$;
CREATE TRIGGER "AuditLog_prevent_update_delete"
BEFORE UPDATE OR DELETE ON "AuditLog"
FOR EACH ROW EXECUTE FUNCTION public.axiom_audit_log_immutable();
CREATE TRIGGER "AuditLog_prevent_truncate"
BEFORE TRUNCATE ON "AuditLog"
FOR EACH STATEMENT EXECUTE FUNCTION public.axiom_audit_log_immutable();

COMMIT;