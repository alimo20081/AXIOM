// AXIOM — notification service (Wave 3, Phase H; ADR-024/025).
//
// Transactional outbox: `notifyUsers` runs INSIDE the caller's transaction
// (the same one that publishes the timetable / reviews the demand), so an
// event can never be committed without its notification+outbox rows (and
// vice versa). `dispatchOutbox` runs AFTER commit — opportunistically after
// event-producing requests and on notification polls — with bounded retries
// and exponential backoff. An external push provider being down can never
// fail the domain action; failures are recorded honestly.
//
// Mute preferences are enforced HERE (backend), never only in the UI.

import type { Prisma, PrismaClient } from "@prisma/client";
import { db } from "@/lib/db";
import {
  NOTIFICATION_CATEGORIES,
  PREFERENCE_ALL,
  type NotificationCategory,
  type DeliveryStatus,
} from "./categories";
import { getPushProvider } from "./push-providers";

const MAX_ATTEMPTS = 5;
const BACKOFF_S = [0, 15, 60, 300, 1800];

export type NotifyInput = {
  userIds: string[];
  category: NotificationCategory;
  titleAr: string;
  titleEn: string;
  bodyAr?: string;
  bodyEn?: string;
  entityType?: string;
  entityId?: string;
  /** event id: same event retried ⇒ no duplicate rows (unique per user). */
  dedupKey?: string;
  expiresAt?: Date;
  payloadJson?: string;
};

/** Create notifications + outbox rows inside the CALLER's transaction. */
export async function notifyUsers(tx: Prisma.TransactionClient, input: NotifyInput): Promise<string[]> {
  const created: string[] = [];
  for (const userId of input.userIds) {
    let notificationId: string | null = null;
    if (input.dedupKey) {
      // dedup: the unique (userId, dedupKey) index rejects retries — an
      // existing row means this event was already recorded; skip silently.
      const row = await tx.notification.upsert({
        where: { userId_dedupKey: { userId, dedupKey: input.dedupKey } },
        create: {
          userId,
          category: input.category,
          titleAr: input.titleAr,
          titleEn: input.titleEn,
          bodyAr: input.bodyAr,
          bodyEn: input.bodyEn,
          entityType: input.entityType,
          entityId: input.entityId,
          dedupKey: input.dedupKey,
          expiresAt: input.expiresAt,
          payloadJson: input.payloadJson,
        },
        update: {},
      });
      notificationId = row.id;
    } else {
      const row = await tx.notification.create({
        data: {
          userId,
          category: input.category,
          titleAr: input.titleAr,
          titleEn: input.titleEn,
          bodyAr: input.bodyAr,
          bodyEn: input.bodyEn,
          entityType: input.entityType,
          entityId: input.entityId,
          expiresAt: input.expiresAt,
          payloadJson: input.payloadJson,
        },
      });
      notificationId = row.id;
    }
    created.push(notificationId);
    await tx.notificationOutbox.create({
      data: { notificationId, status: "PENDING" },
    });
  }
  return created;
}

/** Effective mute state for (user, category): ALL row OR category row.
 *  A category is muted when enabled=false OR mutedUntil is in the future. */
export function isMuted(
  prefs: Array<{ category: string; enabled: boolean; mutedUntil: Date | null }>,
  category: NotificationCategory,
  now = new Date(),
): boolean {
  const check = (row?: { enabled: boolean; mutedUntil: Date | null }) =>
    row !== undefined &&
    (!row.enabled || (row.mutedUntil !== null && row.mutedUntil.getTime() > now.getTime()));
  const all = prefs.find((p) => p.category === PREFERENCE_ALL);
  const own = prefs.find((p) => p.category === category);
  return check(all) || check(own);
}

type DispatchDb = Prisma.TransactionClient | PrismaClient;

/** Process due PENDING outbox rows. Never throws — failures are recorded. */
export async function dispatchOutbox(
  client: DispatchDb = db,
  opts: { now?: Date; limit?: number } = {},
): Promise<{ processed: number; sent: number; failed: number; skipped: number }> {
  const now = opts.now ?? new Date();
  const limit = opts.limit ?? 25;
  let processed = 0;
  let sent = 0;
  let failed = 0;
  let skipped = 0;

  const due = await client.notificationOutbox.findMany({
    where: { status: "PENDING", nextAttemptAt: { lte: now } },
    orderBy: { createdAt: "asc" },
    take: limit,
    include: {
      notification: {
        include: {
          user: {
            select: {
              id: true,
              locale: true,
              notificationPrefs: { select: { category: true, enabled: true, mutedUntil: true } },
              devices: { where: { active: true } },
            },
          },
        },
      },
    },
  });

  for (const job of due) {
    processed += 1;
    const n = job.notification;
    try {
      const devices = n.user.devices;
      if (devices.length === 0) {
        // nothing to push to: the in-app notification is the delivery
        await client.notificationOutbox.update({
          where: { id: job.id },
          data: { status: "SENT", sentAt: new Date(), attempts: job.attempts + 1 },
        });
        await client.notificationDelivery.create({
          data: { outboxId: job.id, provider: "none", status: "SENT", detail: "no registered devices — in-app only" },
        });
        sent += 1;
        continue;
      }

      if (isMuted(n.user.notificationPrefs, n.category as NotificationCategory, now)) {
        await client.notificationOutbox.update({
          where: { id: job.id },
          data: { status: "SENT", sentAt: new Date(), attempts: job.attempts + 1 },
        });
        await client.notificationDelivery.create({
          data: { outboxId: job.id, provider: "none", status: "SKIPPED_MUTED" },
        });
        skipped += 1;
        continue;
      }

      // group devices by provider; unknown providers are recorded, not retried
      const byProvider = new Map<string, typeof devices>();
      for (const d of devices) {
        const arr = byProvider.get(d.provider) ?? [];
        arr.push(d);
        byProvider.set(d.provider, arr);
      }

      let anyOk = false;
      const errors: string[] = [];
      const nowStr = new Date().toISOString();
      for (const [providerName, providerDevices] of byProvider) {
        const provider = getPushProvider(providerName);
        if (!provider || !provider.configured) {
          await client.notificationDelivery.create({
            data: {
              outboxId: job.id,
              provider: providerName,
              status: "SKIPPED_NO_PROVIDER",
              detail: provider ? "provider not configured (e.g. set FCM_CREDENTIALS_JSON)" : "unknown provider",
            },
          });
          skipped += 1;
          continue;
        }
        const results = await provider.sendToMany(
          {
            title: n.user.locale === "en" ? n.titleEn : n.titleAr,
            body: (n.user.locale === "en" ? n.bodyEn ?? null : n.bodyAr ?? null) ?? undefined ?? "",
            category: n.category as NotificationCategory,
            data: { entityType: n.entityType ?? "", entityId: n.entityId ?? "", category: n.category, at: nowStr },
          },
          providerDevices.map((d) => ({ provider: d.provider, token: d.token })),
        );
        for (const r of results) {
          if (r.ok) {
            anyOk = true;
            await client.notificationDelivery.create({
              data: { outboxId: job.id, provider: providerName, status: "SENT" },
            });
          } else {
            errors.push(`${providerName}: ${r.error}`);
            await client.notificationDelivery.create({
              data: {
                outboxId: job.id,
                provider: providerName,
                status: r.permanent ? "FAILED_PERMANENT" : "FAILED",
                detail: r.error.slice(0, 500),
              },
            });
            if (r.permanent) {
              // invalid token: deactivate — never retried again
              await client.deviceRegistration.updateMany({
                where: { provider: providerName, token: r.token, active: true },
                data: {
                  active: false,
                  deactivatedAt: new Date(),
                  deactivatedReason: `INVALID_TOKEN (${r.error.slice(0, 80)})`,
                },
              });
            }
          }
        }
      }

      if (anyOk) {
        await client.notificationOutbox.update({
          where: { id: job.id },
          data: { status: "SENT", sentAt: new Date(), attempts: job.attempts + 1 },
        });
        sent += 1;
      } else if (errors.length > 0) {
        const attempts = job.attempts + 1;
        if (attempts >= MAX_ATTEMPTS) {
          await client.notificationOutbox.update({
            where: { id: job.id },
            data: { status: "FAILED", attempts, lastError: errors.join(" | ").slice(0, 900) },
          });
        } else {
          const backoffS = BACKOFF_S[Math.min(attempts, BACKOFF_S.length - 1)];
          await client.notificationOutbox.update({
            where: { id: job.id },
            data: {
              attempts,
              nextAttemptAt: new Date(Date.now() + backoffS * 1000),
              lastError: errors.join(" | ").slice(0, 900),
            },
          });
        }
        failed += 1;
      } else {
        // only SKIPPED_NO_PROVIDER outcomes: keep PENDING so configuring the
        // provider later delivers the backlog (bounded by expiry)
        await client.notificationOutbox.update({
          where: { id: job.id },
          data: { attempts: job.attempts + 1 },
        });
        skipped += 1;
      }
    } catch (e) {
      // dispatcher never throws to its caller
      failed += 1;
      try {
        const attempts = job.attempts + 1;
        if (attempts >= MAX_ATTEMPTS) {
          await client.notificationOutbox.update({
            where: { id: job.id },
            data: {
              status: "FAILED",
              attempts,
              lastError: `dispatcher error: ${e instanceof Error ? e.message : String(e)}`.slice(0, 900),
            },
          });
        } else {
          const backoffS = BACKOFF_S[Math.min(attempts, BACKOFF_S.length - 1)];
          await client.notificationOutbox.update({
            where: { id: job.id },
            data: {
              attempts,
              nextAttemptAt: new Date(Date.now() + backoffS * 1000),
              lastError: `dispatcher error: ${e instanceof Error ? e.message : String(e)}`.slice(0, 900),
            },
          });
        }
      } catch {
        // even the failure record failed — the outbox row stays PENDING
      }
    }
  }
  return { processed, sent, failed, skipped };
}

/** Fire-and-forget dispatch after a committed event (safe: no await of the
 *  domain action's outcome; failures land in the outbox for the next poll). */
export function dispatchOutboxInBackground(): void {
  void dispatchOutbox().catch(() => undefined);
}

/** Active teachers of the given academic year (notification recipients). */
export async function teacherUserIdsOfAssignments(
  tx: DispatchDb,
  assignmentTeacherIds: string[],
): Promise<string[]> {
  if (assignmentTeacherIds.length === 0) return [];
  const teachers = await tx.teacher.findMany({
    where: { id: { in: assignmentTeacherIds }, status: "ACTIVE" },
    select: { userId: true },
  });
  const users = await tx.user.findMany({
    where: { id: { in: teachers.map((t) => t.userId).filter((v): v is string => v !== null) }, status: "ACTIVE" },
    select: { id: true },
  });
  return users.map((u) => u.id);
}

export const NOTIFICATION_CATEGORY_VALUES = NOTIFICATION_CATEGORIES;
export type { DeliveryStatus };
