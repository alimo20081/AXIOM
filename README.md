# AXIOM — منصة إدارة الجداول الدراسية / School Timetable Management Platform

AXIOM is a production-oriented school timetable management platform (Arabic-first,
full RTL, English secondary): full administrative configuration, teacher demands
with AI-assisted interpretation (AI never writes timetables), a deterministic
CP-SAT scheduling engine with independent validation, a manual editor with live
verdicts, versioned publishing with cross-version physical integrity, teacher
portal with notifications, public per-class QR timetables, exports (PDF/XLSX/ICS),
and an Android app.

> Scheduling, without the chaos. — الجداول الدراسية، بلا فوضى.

## Status: Waves 1–3 complete

| Wave | Scope | Docs |
|---|---|---|
| 1 | Phases C+D — administrative configuration + teacher demands + AI interpretation | docs/WAVE1_DELIVERY_REPORT.md |
| 2 | Phases E+F+G — CP-SAT engine, manual editor, versioning & publishing (+ independent audit, 29 defects fixed) | docs/WAVE2_DELIVERY_REPORT.md, docs/WAVE2_AUDIT_REPORT.md |
| 3 | Phases H+I — teacher portal + notifications; public timetables + QR + exports + Android + deployment recovery + 403-class authorization fix | docs/WAVE3_DELIVERY_REPORT.md |

Current version label: `src/lib/version.ts` (shown on the login screen).

## Stack

| Layer | Choice |
|---|---|
| Web framework | Next.js 16 (App Router) + TypeScript (modular monolith) |
| Styling | Tailwind CSS 4 + shadcn/ui (dark navy / cyan identity) |
| Database | Prisma ORM — SQLite in this sandbox; **PostgreSQL is the production target** |
| Auth | opaque HttpOnly cookie sessions (scrypt), RBAC matrix, CSRF origin guard |
| Scheduling engine | Python + Google OR-Tools CP-SAT (subprocess or FastAPI service boundary) |
| Notifications | transactional outbox + provider-independent push (FCM HTTP v1) |
| PDF export | Python reportlab + arabic_reshaper + embedded Noto Naskh Arabic |
| Android | Capacitor shell around the deployed portal + native push bridge |

## Run (sandbox)

```bash
bun install
bunx prisma migrate deploy   # apply the migration history (NEVER db:push)
bunx prisma generate
bun run db:seed              # demo school (env-gated demo users)
bun run dev                  # dev server on :3000
```

Deployment (incl. the reverse-proxy `AXIOM_TRUSTED_ORIGINS` /
`AXIOM_PUBLIC_BASE_URL` settings): **docs/DEPLOYMENT.md**.

## Demo accounts

The login screen lists the demo USERNAMES AND ROLES ONLY outside production —
**passwords are never displayed or shipped in source** (Wave 3 credential
rotation). Current demo credentials are delivered through a private channel
with the deployment owner; re-seeding generates one-time random passwords
printed to the operator's console (or set `AXIOM_SEED_PASSWORD_<USERNAME>`).

## Layout

```
prisma/schema.prisma     full schema (identity, school config, academic
                         structure, demands, constraints, timetables,
                         solver runs, notifications + outbox + devices,
                         public QR links)
prisma/migrations/       0_init + 1_integrity (hand-written CHECKs) +
                         2_phase_c + 3_wave3 (additive, hand-written)
src/lib/                 auth, rbac + route-guards, audit, validation,
                         scheduling (semantics/dataset/publishing/versioning/
                         solver-client), notifications (service + providers),
                         public/links (whitelist serializer), exports
                         (pdf/xlsx/ics/data), i18n dictionaries, weekdays
src/app/api/             all APIs (auth, overview, entities, demands,
                         solver runs, timetables incl. publish/restore/
                         lessons, notifications, devices, announcements,
                         public-links (+QR), exports, admin deliveries)
src/app/public/t/[token] public read-only class timetable page (QR target)
solver/                  Python: contract, CP-SAT model, independent
                         validator, explanations, solve (lexicographic),
                         CLI + FastAPI service, PDF export CLI
android/                 Capacitor project (debug APK builds; docs/ANDROID.md)
tests/review/            bun regression suite (224 tests)
solver/tests/            Python suite (98 tests)
docs/                    SPEC, ARCHITECTURE (ADRs), per-phase reports,
                         NOTIFICATIONS, ANDROID, DEPLOYMENT, KNOWN_ISSUES
```

## Engineering rules

1. No fake interactivity — every feature is backed by real backend behavior.
2. Authorization is enforced in backend routes via `src/lib/route-guards.ts`
   applying the `src/lib/rbac.ts` matrix, never by hiding buttons only.
3. Teacher demand original text is stored verbatim and never overwritten.
4. Timetables are generated only by the deterministic solver; publishing
   requires independent strict validation; physical collisions are never
   bypassable.
5. Audit log is append-only; every consequential operation is recorded.
6. The AI interprets demands only — it never writes timetables or overrides
   constraints.
7. Run the suites: `bun test tests/review/`, the Python suite
   (`PYTHONPATH=. .venv/bin/python -m unittest discover -s solver/tests`),
   `bun run lint`, `bun run build` — never weaken a test to make it pass.
# AXIOM
