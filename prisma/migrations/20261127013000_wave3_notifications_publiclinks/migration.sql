-- Wave 3 (Phases H/I) — notifications, push devices, public links.
--
-- HAND-WRITTEN, purely additive (same discipline as migration 2_phase_c —
-- the Prisma generator is not used because it may REBUILD tables and drop
-- migration-1 CHECK constraints; tests/review/db-integrity.test.ts guards
-- those). Statements translate 1:1 to PostgreSQL except the SQLite DATETIME
-- type names (PG: TIMESTAMP(3)) — see KNOWN_ISSUES for the PostgreSQL
-- cutover note.
--
--  * NotificationOutbox: transactional outbox (ADR-024). A notification
--    and its outbox row are created in the SAME transaction as the domain
--    event (e.g. the publish), so an event can never be half-committed.
--    A dispatcher delivers after commit with retries + backoff.
--  * DeviceRegistration: push tokens (provider-independent), deactivated
--    when the provider reports them invalid; unique (provider, token).
--  * NotificationDelivery: per-attempt delivery audit (SENT / FAILED /
--    FAILED_PERMANENT / SKIPPED_MUTED / SKIPPED_NO_PROVIDER).
--  * Notification: +entityType/entityId (navigation), +dedupKey (unique per
--    user — event retries cannot duplicate), +expiresAt.
--  * NotificationPreference: +mutedUntil (temporary mute, honored by the
--    BACKEND dispatcher, not just hidden in the UI).
--  * PublicLink: +revokedAt, +expiresAt (independent revocation/expiry of
--    the public QR link without touching the timetable itself).
CREATE TABLE "NotificationOutbox" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "notificationId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastError" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" DATETIME,
    CONSTRAINT "NotificationOutbox_status_check" CHECK ("status" IN ('PENDING', 'SENT', 'FAILED')),
    CONSTRAINT "NotificationOutbox_attempts_check" CHECK ("attempts" >= 0),
    CONSTRAINT "NotificationOutbox_notificationId_fkey" FOREIGN KEY ("notificationId") REFERENCES "Notification" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "DeviceRegistration" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "platform" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "lastSeenAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deactivatedAt" DATETIME,
    "deactivatedReason" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "DeviceRegistration_provider_check" CHECK ("provider" IN ('fcm')),
    CONSTRAINT "DeviceRegistration_token_check" CHECK (length("token") >= 32),
    CONSTRAINT "DeviceRegistration_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "NotificationDelivery" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "outboxId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "detail" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "NotificationDelivery_status_check" CHECK ("status" IN ('SENT', 'FAILED', 'FAILED_PERMANENT', 'SKIPPED_MUTED', 'SKIPPED_NO_PROVIDER')),
    CONSTRAINT "NotificationDelivery_outboxId_fkey" FOREIGN KEY ("outboxId") REFERENCES "NotificationOutbox" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

ALTER TABLE "Notification" ADD COLUMN "entityType" TEXT;
ALTER TABLE "Notification" ADD COLUMN "entityId" TEXT;
ALTER TABLE "Notification" ADD COLUMN "dedupKey" TEXT;
ALTER TABLE "Notification" ADD COLUMN "expiresAt" DATETIME;

ALTER TABLE "NotificationPreference" ADD COLUMN "mutedUntil" DATETIME;

ALTER TABLE "PublicLink" ADD COLUMN "revokedAt" DATETIME;
ALTER TABLE "PublicLink" ADD COLUMN "expiresAt" DATETIME;

-- dedup: one notification per (user, event); NULL dedupKey rows are exempt
-- (SQLite and PostgreSQL both treat NULLs as distinct in unique indexes).
CREATE UNIQUE INDEX "Notification_userId_dedupKey_key" ON "Notification"("userId", "dedupKey");
CREATE INDEX "Notification_expiresAt_idx" ON "Notification"("expiresAt");
CREATE INDEX "NotificationOutbox_status_nextAttemptAt_idx" ON "NotificationOutbox"("status", "nextAttemptAt");
CREATE UNIQUE INDEX "DeviceRegistration_provider_token_key" ON "DeviceRegistration"("provider", "token");
CREATE INDEX "DeviceRegistration_userId_idx" ON "DeviceRegistration"("userId");
CREATE INDEX "NotificationDelivery_outboxId_idx" ON "NotificationDelivery"("outboxId");
CREATE INDEX "NotificationDelivery_status_createdAt_idx" ON "NotificationDelivery"("status", "createdAt");
