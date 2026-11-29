// AXIOM — append-only audit log writer.
// Every consequential operation (auth events, reviews, publishing, AI ops)
// must leave a record here. The AuditLog table is insert-only by policy;
// no application code path updates or deletes audit rows (enforced by the
// repo hygiene test tests/review/repo-hygiene.test.ts; PostgreSQL hardening
// via REVOKE UPDATE/DELETE is the production step — ADR-012).
//
// Phase B review correction: audit() used to swallow EVERY write failure,
// which contradicts "must leave a record" for security-relevant events.
// Pass { critical: true } for events whose loss must fail the request
// (fail-closed) — auth.login / login_failed / login_blocked / logout use it.
// Non-critical events keep the fire-and-forget behaviour so UI reads and
// best-effort telemetry never break the request path.
import { db } from "@/lib/db";

export type AuditEvent = {
  action: string; // dotted namespace, e.g. "auth.login"
  actorUserId?: string | null;
  actorRole?: string | null;
  entityType?: string;
  entityId?: string;
  before?: unknown;
  after?: unknown;
  ip?: string;
  userAgent?: string;
};

export async function audit(ev: AuditEvent, opts?: { critical?: boolean }): Promise<void> {
  try {
    await db.auditLog.create({
      data: {
        action: ev.action,
        actorUserId: ev.actorUserId ?? null,
        actorRole: ev.actorRole ?? null,
        entityType: ev.entityType ?? null,
        entityId: ev.entityId ?? null,
        beforeJson: ev.before === undefined ? null : JSON.stringify(ev.before),
        afterJson: ev.after === undefined ? null : JSON.stringify(ev.after),
        ip: ev.ip ?? null,
        userAgent: ev.userAgent ?? null,
      },
    });
  } catch (e) {
    // Audit failures must never break the request path — EXCEPT for critical
    // security events, where losing the record is worse than failing the
    // request (fail-closed, ADR-012).
    console.error("[audit] write failed", ev.action, e);
    if (opts?.critical) {
      throw new Error(`audit write failed for critical event ${ev.action}`);
    }
  }
}
