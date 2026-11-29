# AXIOM — Notifications (Wave 3, Phase H)

## Architecture (ADR-024/025)

```
domain event (publish / demand review / announcement)
  └─ ONE transaction:
       ├─ domain rows (timetable PUBLISHED / demand REVIEWED / ...)
       ├─ Notification rows (one per recipient; dedup on (userId, dedupKey))
       └─ NotificationOutbox rows (PENDING)
  └─ AFTER commit: dispatchOutbox()
       ├─ recipients with NO devices → outbox SENT (in-app only) + delivery row "SENT (in-app only)"
       ├─ muted (preference row)     → outbox SENT + delivery row SKIPPED_MUTED
       ├─ provider not configured    → delivery row SKIPPED_NO_PROVIDER, outbox stays
       │                                PENDING (backlog delivers once configured)
       ├─ provider success            → outbox SENT + delivery rows SENT
       ├─ provider failure (retryable)→ attempts+1, exponential backoff (15s..30m), max 5
       └─ provider invalid token      → DeviceRegistration deactivated
                                        (INVALID_TOKEN), delivery FAILED_PERMANENT
```

* **Transactional outbox**: a publication and its notification events can
  never become inconsistent — they commit together or not at all. An external
  push provider being down never fails the domain action.
* **Dedup**: `Notification.dedupKey` is unique per user — a retried event
  (same event id) never duplicates a notification.
* **Mute preferences are backend-enforced** (`isMuted` checked in the
  dispatcher; the meta-category `ALL` mutes everything) — not just hidden UI.
* **Opportunistic dispatch**: runs after event-producing requests
  (fire-and-forget) and on notification polls (`GET /api/notifications`).
  Outbox rows persist and retry with backoff — no separate worker process
  required in the modular-monolith deployment.

## Events produced

| Event | Category | Recipients |
| --- | --- | --- |
| Timetable published (any mode) | `TIMETABLE_PUBLISHED` | ACTIVE teachers with published lessons |
| Demand rejected / approved | `DEMAND_REVIEWED` | the demand's teacher |
| Administrative announcement | `ANNOUNCEMENT` | every ACTIVE teacher user |

## APIs

| Endpoint | Who | What |
| --- | --- | --- |
| `GET /api/notifications` | signed-in | own notifications + unreadCount (expired hidden) |
| `POST /api/notifications/mark-read` | signed-in | mark own rows read (ids or all) |
| `GET/PUT /api/notifications/preferences` | signed-in | own per-category enabled + mutedUntil |
| `POST /api/devices` | signed-in | register push token (own) |
| `DELETE /api/devices` | signed-in | unregister (own binding only) |
| `POST /api/announcements` | `announcements.manage` | announce to all ACTIVE teachers |
| `GET /api/admin/notification-deliveries` | `announcements.manage` | delivery monitor (recent 100) |

## Push provider setup (FCM)

The provider layer is **provider-independent**
(`src/lib/notifications/push-providers.ts`); FCM is the first provider.

1. Firebase console → create a project; enable Cloud Messaging.
2. Download the **service account** JSON (Project settings → Service
   accounts → Generate private key).
3. Server-side: set `FCM_CREDENTIALS_JSON` to the file's full content.
4. Android app: add `android/app/google-services.json` (Firebase console
   → Android app → package `school.axiom.timetable`), then rebuild the APK
   (`bunx cap sync android && cd android && ./gradlew assembleDebug`) — the
   Capacitor template applies the google-services plugin automatically when
   the file exists.
5. The app registers the token at runtime (`NativePushBridge` →
   `POST /api/devices`); the dispatcher delivers through FCM HTTP v1.

Without steps 3–4, the system records `SKIPPED_NO_PROVIDER` deliveries and
the in-app notification center keeps working fully — this is the honest
"provider unconfigured" state, never a fake success.

## Data model (migration `20261127013000_wave3_notifications_publiclinks`)

`Notification` (+entityType/entityId, +dedupKey unique per user, +expiresAt),
`NotificationPreference` (+mutedUntil), `NotificationOutbox`,
`DeviceRegistration` (unique per (provider, token); deactivation reasons:
INVALID_TOKEN / UNREGISTERED / REPLACED), `NotificationDelivery`
(per-attempt audit: SENT / FAILED / FAILED_PERMANENT / SKIPPED_MUTED /
SKIPPED_NO_PROVIDER).

## Tests

`tests/review/wave3-features.test.ts` covers creation, dedup, read state,
recipient isolation, preferences (unit + API), the full dispatch matrix with
a mock provider (success / retryable failure / permanent invalid-token
deactivation / mute / no-provider), device registration lifecycle and
cross-user protection, announcements RBAC, and the end-to-end
publish → notification → teacher-sees-it workflow against a real solve.
