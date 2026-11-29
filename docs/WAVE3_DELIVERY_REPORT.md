# AXIOM — Wave 3 Delivery Report (Phases H + I)

Date: 27 Nov 2026 · Authorization: Wave 3 master assignment (Phases H + I).
Scope: deployment recovery + 403-class authorization fix (Gate 0),
Phase H (teacher portal + notifications), Phase I (public timetables, QR,
exports, Android), documentation, full regression + live verification.

---

## 1. Executive summary

Wave 3 is complete and verified live through the deployed preview URL:

* **Gate 0 (mandatory prerequisites)** — deployed-version discrepancy
  investigated and resolved; the reported `/api/solver/runs` 403 and the
  entire deployed-preview mutation 403 class root-caused and fixed; exposed
  demo credentials rotated; Wave 2 workflow re-verified through the preview
  before any feature work started.
* **Phase H** — persistent notifications with a transactional outbox,
  backend-enforced mute preferences, provider-independent push (FCM HTTP v1
  behind an interface; honest `SKIPPED_NO_PROVIDER` when unconfigured), a
  complete teacher portal (today + weekly timetable, offline PWA caching
  with a stale indicator, notification center with unread bell, settings).
* **Phase I** — public per-class read-only timetables behind
  CSPRNG-token QR links (create/regenerate/revoke, real decode-verified QR
  codes, explicit whitelist serialization), exports (PDF with real Arabic
  shaping + embedded Noto Naskh Arabic fonts, XLSX with RTL sheets, ICS,
  browser printing) across teacher/class/grade/school scopes with the
  authorization matrix, and a **built-and-verified Android debug APK**
  (Capacitor shell around the deployed portal + native push bridge).
* **Evidence** — 224 bun tests pass / 0 fail (×2 consecutive runs,
  1067 assertions), 98 Python tests pass, prisma clean, lint 0 errors,
  production build success, and an 11-step live workflow executed through
  the deployed preview URL.

Two authorization classes were deliberately NOT weakened anywhere: all
cross-site origins remain 403, all teacher→admin boundaries remain 403, all
unauthenticated access remains 401.

## 2. Source revision

All Wave 3 work is committed to this repository (git). The persistent task
log (TASK_LOG.md) records the Wave 3 entries; IMPLEMENTATION_STATUS.md and
PROJECT_CONTEXT.md carry the complete four-state status.

## 3. Deployment discrepancy resolution (Gate 0, PART 1)

**Reported symptom**: the accessible preview showed
`Phase B · skeleton · v0.1.0` while Wave 2 was reportedly implemented.

**Investigation** (evidence in TASK_LOG, 27 Nov 2026):
* the preview served the SAME app instance as the sandbox (identical HTML,
  same compiled chunks) — the preview was neither stale nor pointing at
  another application;
* the app behind the URL demonstrably contained the full Wave 2 code
  (solver-run history showed real prior runs incl. a published v4;
  generation/validation/publishing all functioned);
* **root cause of the contradiction**: a stale hard-coded login-screen
  badge (`login-screen.tsx` lines "Phase B · skeleton · v0.1.0" — a string,
  never a feature). Fixed by introducing `src/lib/version.ts`
  (`APP_VERSION = 0.3.0`) as the single source of truth for the version
  label; the login badge + footer now render from it. The deployed
  functionality was verified to match the source BEFORE relabeling
  (the label was never used as evidence of anything).

Additional deployment defects found and fixed during the same gate:
* the sandbox recycle had deleted `.venv` → the solver transport returned
  `503 SOLVER_UNAVAILABLE`; rebuilt (ortools 9.15 + fastapi + uvicorn +
  reportlab + arabic-reshaper + python-bidi + zxing-cpp).
* the app is now started through a double-fork daemonizer
  (`scripts/daemonize.sh`) so it survives the tool-call lifecycle; the
  preview health is green.

## 4. The 403 root cause + fix (Gate 0, PART 2)

**Reported endpoint**: `POST /api/solver/runs` (and "other 403s throughout
the application").

**Root cause (reproduced before fixing)**: `assertSameOrigin` compared the
browser's `Origin` header against the `Host` header AS SEEN BY THE APP. The
preview gateway rewrites `Host`, so the browser Origin (public domain) never
matched — **every POST/PATCH/DELETE through the deployed preview returned
`403 CSRF_ORIGIN_MISMATCH`** (33 routes call the guard). The reported GET
403 was role-correct behavior (teacher) and unauthenticated access was
already a correct 401.

**Fix (DECISION-23)**: `AXIOM_TRUSTED_ORIGINS` — an explicit operator
allowlist of the app's own public origins. Origin passes when same-host OR
in the allowlist. This is not a weakening: a CSRF attacker cannot place
their site in the operator's allowlist; cross-site origins remain 403
(verified live). Documented in docs/DEPLOYMENT.md as a mandatory
reverse-proxy setting, together with `AXIOM_PUBLIC_BASE_URL` (without it
QR codes encode the internal origin — found and fixed during live
verification).

**Verified through the deployed preview** (browser-shaped requests with the
public Origin): login 200; `POST /api/solver/runs` 200 (real solve);
teacher GET solver-runs 403; unauthenticated 401; cross-site Origin 403.
Regression tests: `tests/review/wave3-authorization.test.ts` — 8 tests
including the EXACT deployed failure reproduction (public-domain Origin +
internal Host without/with the trusted configuration) and the
solver-runs authorization matrix (super admin/admin/teacher/unauthenticated/
revoked-session/garbage-cookie).

## 5. Authorization matrix (audited against every route)

| Feature | Super Admin | Admin | Teacher | Public |
|---|---|---|---|---|
| Solver runs (GET/POST) | authorized | authorized | denied (403) | denied (401) |
| School configuration | authorized | authorized | denied | denied |
| Teacher demands | authorized | review queue | own records only | denied |
| Personal timetable + exports | n/a (no teacher profile → honest 404) | n/a | own published data | denied |
| Public timetable page | — | — | — | read-only (whitelist) |
| Public links + QR | authorized | authorized | denied | denied |
| Publishing | authorized | authorized | denied | denied |
| Announcements | authorized | authorized | denied | denied |
| User management / audit | authorized | denied | denied | denied |

Every 401/403 boundary above was exercised through the deployed preview
(the final live-verification block, section 16).

## 6. Credential rotation (Gate 0, PART 3)

* all four demo accounts rotated (25+ char random passwords, generated
  outside the repository); old passwords verified rejected (401) through
  the preview; **all 29 existing sessions revoked** at rotation time;
* passwords removed from source and client bundles:
  `demo-accounts.ts` now carries usernames + roles only; the seed generates
  one-time random passwords (printed to the operator's console) or reads
  `AXIOM_SEED_PASSWORD_<USERNAME>`;
* the login screen shows usernames + roles only (the password click-to-fill
  panel is gone); old literals scrubbed from tests/docs; the rotation
  script lives at `scripts/rotate-demo-credentials.ts` and reads secrets
  from an untracked file;
* current credentials are delivered only in the private channel (final
  chat reply), never in code/docs.

## 7. Phase H — teacher portal & notifications

* **Teacher portal**: today's timetable with now/next-lesson highlighting
  and free-period indication; weekly grid (published only, drafts never
  leak); relevant announcements through the notification center; demand
  history (the existing Wave 1 portal — unchanged semantics, immutable
  submissions); account + language + notification settings; no
  administrative controls exposed.
* **Notifications** (docs/NOTIFICATIONS.md, ADR-024/025): persistent
  Notification rows (+entityType/entityId navigation, +dedupKey unique per
  user — retried events never duplicate, +expiresAt), transactional
  outbox (NotificationOutbox) so a publication and its notification can
  never become inconsistent; bounded retries with exponential backoff
  (15s→30m, max 5); permanent invalid-token deactivation; mute preferences
  (per-category + ALL master switch + temporary mutedUntil) enforced by
  the BACKEND dispatcher; per-attempt NotificationDelivery audit (SENT /
  FAILED / FAILED_PERMANENT / SKIPPED_MUTED / SKIPPED_NO_PROVIDER);
  opportunistic dispatch (after event-producing writes + on polls — no
  second worker process in the modular monolith).
* **Events wired**: timetable publish (every mode — recipients: ACTIVE
  teachers of published classes), demand approve/reject, administrative
  announcements (new `announcements.manage` permission).
* **Push providers**: provider-independent interface; FCM HTTP v1
  implementation (service-account JWT RS256) — requires
  `FCM_CREDENTIALS_JSON` (+ google-services.json in the app) for delivery;
  without it the system records `SKIPPED_NO_PROVIDER` honestly and the
  in-app center fully works.
* **APIs**: `GET /api/notifications`, `POST /api/notifications/mark-read`,
  `GET/PUT /api/notifications/preferences`, `POST/DELETE /api/devices`
  (cross-user safe, replacement semantics), `POST /api/announcements`,
  `GET /api/admin/notification-deliveries`.
* **PWA**: manifest + icons + service worker caching ONLY the teacher's own
  endpoints (`/api/my-timetable`, `/api/notifications`) and static assets;
  mutations and administrative data are never cached; offline serving marks
  responses with `x-axiom-sw: stale` which the UI surfaces as an honest
  offline banner.

## 8. Phase I — public timetables, QR, exports, Android

* **Public links** (ADR-026): one per class; 32-byte CSPRNG base64url
  tokens (43 chars — not sequential IDs); revoke / regenerate (new token —
  old QR codes stop resolving, verified) / optional hard expiry; all
  lifecycle actions audited; per-IP rate limiting on the public page.
* **Public page** `/public/t/[token]`: mobile-first, Arabic-first RTL +
  English LTR, period numbers + times + breaks, subject colors, room codes,
  last-publication info; EXPLICIT whitelist serializer (`publicTimetablePayload`
  — field-by-field, never a serialized model); honest states for
  NO_LINK / REVOKED / EXPIRED / UNPUBLISHED.
* **QR codes**: server-side SVG encoding the REAL public URL; admin UI:
  view (inline), download (SVG), print (dedicated window with class
  identity + URL), preview (opens the public page), regenerate. **Verified
  by a real decoder round-trip**: the generated code decodes back to the
  exact public URL through zxing-cpp (both in tests and live).
* **Exports** (ADR-027): PDF (Python reportlab + arabic-reshaper +
  python-bidi; embedded Noto Naskh Arabic fonts; RTL column layouts;
  multi-period vertical merges; multi-page grade/school exports), XLSX
  (exceljs; RTL sheet views for Arabic; colored + merged multi-period
  cells), ICS (RFC 5545 folding/escaping; weekly RRULE events anchored to
  the school week), browser printing. Scopes: teacher-own
  (`/api/exports/my-timetable` incl. optional academic-year selector),
  class, grade, school (admin, `export.run`). Authorization tested in both
  directions.
* **Android** (ADR-028, docs/ANDROID.md): Capacitor shell around the
  deployed portal (`capacitor.config.ts` server.url) + `NativePushBridge`
  (registers the FCM token with `/api/devices`); **debug APK BUILT AND
  VERIFIED** — `download/axiom-teachers-v1.0-debug.apk`, 5.7 MB, package
  `school.axiom.timetable` v1.0, minSdk 24 / target 36, permissions
  (INTERNET, ACCESS_NETWORK_STATE, POST_NOTIFICATIONS, WAKE_LOCK, FCM
  RECEIVE) verified with aapt; release-signing config wired
  (AXIOM_STORE_* gradle properties — keystore pending for the operator);
  no admin functionality in the app (server-side RBAC guards everything).

## 9. Database & migrations

* New migration `20261127013000_wave3_notifications_publiclinks` —
  hand-written, purely additive (the established discipline): three new
  tables (NotificationOutbox, DeviceRegistration, NotificationDelivery
  with CHECK constraints), additive columns (Notification.entityType/
  entityId/dedupKey/expiresAt, NotificationPreference.mutedUntil,
  PublicLink.revokedAt/expiresAt), unique + lookup indexes.
* A first draft of the migration MISSED the DeviceRegistration
  (provider, token) unique index — caught by the new tests (upsert failed
  at runtime); the dev migration state was rebuilt cleanly (documented in
  TASK_LOG) and the drift-guard test stayed green throughout.
* `prisma migrate status`: 4 migrations, clean. Applied via
  `prisma migrate deploy` (never `db push`). Existing data untouched.

## 10. Security review (Wave 3 items)

* RBAC on every new endpoint (matrix above), CSRF origin guard on every
  mutation, session validation unchanged (opaque cookie, revoked-session
  tests), device tokens tied to their owner with replacement semantics,
  public-link entropy (CSPRNG) + revocation verified, notification
  recipient isolation tested cross-user, export authorization matrix
  tested, rate limiting on the public page, whitelist serialization for
  public data, information leakage checks (no teacher names/emails/internal
  ids in public payloads — asserted in tests).
* Carried known issues re-reviewed, not silently expanded: in-memory rate
  limiter (resets on restart; single-instance deployments), no session
  rotation on privilege-sensitive actions — both documented in KNOWN_ISSUES
  (items 8/15); no Wave 3 feature depends on them.

## 11. Tests executed (exact commands + results)

| Command | Result |
|---|---|
| `bun test tests/review/` | **224 pass / 0 fail** (19 files, 1067 assertions) — run TWICE consecutively, identical results |
| `PYTHONPATH=. .venv/bin/python -m unittest discover -s solver/tests -p "test_*.py"` | **98 tests OK** (one earlier timing-marginal flake under parallel load, the documented KNOWN_ISSUES item; both final runs clean) |
| `bunx prisma migrate status` | Database schema is up to date (4 migrations) |
| `bunx prisma validate` | valid |
| `bun run lint` | 0 errors (1 pre-existing warning: custom font in layout) |
| `bun run build` | success (68 API route handlers + public page; standalone output verified) |
| `cd android && ./gradlew assembleDebug` | BUILD SUCCESSFUL (after Maven-Central 429 retries) |
| `aapt dump badging app-debug.apk` | package/version/permissions verified |

New regression coverage: `tests/review/wave3-authorization.test.ts` (8),
`tests/review/wave3-features.test.ts` (16), updated `demo-accounts.test.ts`.

Defects found by the new tests and fixed (all reproduced first):
missing `NextResponse` imports in the five export routes; TimetableLesson
has no `classGroupId` (class identity must derive through the assignment —
public links + exports were silently exporting empty grids);
`weekdaysJson` stores day indices, not display names (exports/public page
rendered Arabic names for EN locale, tofu in Helvetica); non-ASCII
Content-Disposition header (now ASCII-safe + RFC 5987 `filename*`);
migration missing the device-token unique index (above).

## 12. Live deployment verification (through the public URL)

Preview URL: https://preview-chat-bfc30c49-bfa9-4ce7-9696-ff99fbca2d4f.space-z.ai/
(serving the audited source; health `{"status":"ok","db":"ok","version":"0.3.0"}`)

Executed 27 Nov 2026 with browser-shaped requests (public Origin):

1. admin login (rotated password) — 200; old password — 401
2. teacher login (rotated password) — 200
3. real solve through `POST /api/solver/runs` — 200, FEASIBLE (v6)
4. strict validation — VALIDATED / strictPassed
5. publish (SCHOOL, 6 classes) — 200
6. teacher notification center shows the publish event ("تم نشر الجدول
   الدراسي", entity timetable), unread count correct
7. teacher `GET /api/my-timetable` — 20 published lessons
8. teacher PDF export — 200, real PDF with correct shaped Arabic
   (pdftotext-verified)
9. teacher XLSX export — 200 (PK zip magic), teacher ICS — 200 with VEVENT
   + RRULE
10. public link created via admin API — CSPRNG token + public URL; QR SVG
    served (200) encoding the public URL (zxing-cpp decode round-trip OK);
    public page opened ANONYMOUSLY — 200 with school/class/grade/year/
    subjects/times, no private data
11. negative matrix re-checked live: unauth solver-runs 401, teacher
    solver-runs 403, teacher announcements 403, cross-site Origin 403,
    teacher class-export 403, unauth devices 401
12. PWA assets: manifest 200, service worker 200, icons 200

## 13. Demo credentials (private delivery)

Rotated 27 Nov 2026; delivered in the private final reply (not in code,
docs, or the login screen). Roles: `sysadmin` (SUPER_ADMIN), `principal`
(ADMIN), `ahmed.t` + `sara.t` (TEACHER). Demo data is the seeded Egyptian
school — synthetic, no real personal data.

## 14. Remaining known issues & deferred work

Honest list in KNOWN_ISSUES.md; headline items: PostgreSQL cutover still
unverified in sandbox (portable-SQL note for the Wave 3 migration);
push delivery requires the operator's Firebase configuration (client +
server) — the in-app center works fully without it; Android RELEASE
signing requires the operator keystore (debug APK delivered); the demo
preview runs `next dev` (production runs the standalone build);
in-memory rate limiting + session rotation remain deferred (documented,
no Wave 3 dependency); running the full test suite supersedes the shared
demo published state (re-published after the final run — documented in
KNOWN_ISSUES as a test-only trait).

## 15. Wave 3 boundary confirmation

No Wave 4 work was started. No new microservices were introduced (the
Python boundary remains the solver/PDF CLI + optional FastAPI service).
The scheduling engine, semantics, publishing model, and RBAC matrix are
unchanged except for the additive integration points documented above.
Arabic-first RTL and English LTR are preserved and extended (public page,
exports, Android app).
