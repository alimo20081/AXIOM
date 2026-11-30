# AXIOM — Deployment guide (Wave 3)

## Runtime components

| Component | Purpose | Sandbox/demo |
| --- | --- | --- |
| Next.js app (`bun run dev` / `bun .next/standalone/server.js`) | UI + all APIs (modular monolith) | dev server, port 3000 |
| SQLite (`db/custom.db`) | local development and SQLite CI only | file |
| PostgreSQL (Supabase or managed PostgreSQL) | production database | remote PostgreSQL connection; use the PostgreSQL Prisma schema/client |
| Python export/export environment (`.venv`) | CP-SAT solver subprocess + PDF export (reportlab + Arabic shaping) | `.venv/bin/python` (ortools, fastapi, uvicorn, reportlab, arabic-reshaper, python-bidi, pillow, zxing-cpp) — self-healed at every boot by `scripts/ensure-python-runtime.sh` (the project archive EXCLUDES `.venv`, so a plain recycle would otherwise lose it) |

Optional components:

* **Solver service over HTTP** — set `AXIOM_SOLVER_URL` (FastAPI:
  `uvicorn solver.service:app`) instead of the per-solve subprocess.
* **FCM push** — set `FCM_CREDENTIALS_JSON` (see NOTIFICATIONS.md).


## PostgreSQL production build and migration

The default development commands generate the SQLite Prisma client. Do not point that client at a PostgreSQL URL.

For a PostgreSQL deployment (including Supabase), use the PostgreSQL schema for both client generation and migrations:

```bash
bun run db:postgres:validate
bun run db:postgres:generate
bun run db:postgres:deploy
bun run build:postgres
```

Set `DATABASE_URL` to the PostgreSQL connection string in the hosting provider's server-side environment. For Supabase, use a server-side connection string with SSL enabled. Never expose it as a `NEXT_PUBLIC_*` variable.

The PostgreSQL CI job starts a disposable PostgreSQL 16 instance, applies the actual migration, seeds the synthetic school, checks that each of its six classes has exactly 40 assigned teaching periods, verifies the multi-subject teacher qualification, and builds the application using the PostgreSQL-generated Prisma client.

## Environment variables

| Variable | Required | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | yes | SQLite URL for local development, PostgreSQL URL for production. The generated Prisma client must match the provider. |
| `AXIOM_TRUSTED_ORIGINS` | behind a proxy | comma-separated PUBLIC origins the app is served from — the CSRF Origin guard accepts same-host OR these (DECISION-23; fixes the all-mutations-403 class behind Host-rewriting proxies) |
| `AXIOM_PUBLIC_BASE_URL` | behind a proxy | the PUBLIC origin used to mint public timetable links + QR codes (without it QR codes encode the internal origin and are unscannable) |
| `AXIOM_SOLVER_URL` | no | solver HTTP service (subprocess transport otherwise) |
| `AXIOM_SOLVE_TIME_CAP` | behind a short-timeout proxy | ceiling (seconds, 5–600, default 600) applied SERVER-SIDE to every synchronous solve budget (`effectiveSolveBudget`). Behind the preview gateway (~30 s request cutoff, measured 28 Nov 2026) it MUST stay ≤ ~20 s so the browser actually receives the solve result |
| `AXIOM_PYTHON` | no | explicit Python interpreter for solver/PDF subprocesses |
| `FCM_CREDENTIALS_JSON` | no | FCM service account (push delivery) |
| `AXIOM_DEMO_ACCOUNTS` | demo only | `1` re-enables the demo account panel and shared demo password |
| `AXIOM_DEMO_SEED` | seeding | `1` explicitly permits demo-user seeding in production |
| `AXIOM_SEED_PASSWORD_<USERNAME>` | optional seeding | per-account override; defaults to the public showcase password `AxiomDemo2026!` |

## The reverse-proxy trap (Gate 0 lesson, 27 Nov 2026)

The preview gateway rewrites the `Host` header. The CSRF Origin check
compares the browser's `Origin` against the app-visible `Host`, so **every
POST/PATCH/DELETE returned `403 CSRF_ORIGIN_MISMATCH` through the deployed
preview** (including the reported `/api/solver/runs`). Two settings must be
configured when deploying behind such a proxy:

```
AXIOM_TRUSTED_ORIGINS=https://your-public-origin
AXIOM_PUBLIC_BASE_URL=https://your-public-origin
```

This is an explicit allowlist of the app's own public origins — CSRF
protection against third-party sites is unaffected (cross-site Origins are
still 403; regression tests in `tests/review/wave3-authorization.test.ts`).

## Durable runtime configuration on the sandbox (28 Nov 2026 incident)

The sandbox platform **rewrites `.env` on every boot** (only `DATABASE_URL`
survives) and its project archive **excludes `.venv`**. A recycle therefore
silently dropped `AXIOM_TRUSTED_ORIGINS`/`AXIOM_PUBLIC_BASE_URL` and the
Python solver/PDF runtime — reproducing BOTH release-blocking failure
classes of 28 Nov 2026 (every mutation 403 CSRF; solver/PDF 503). Durable
placement, locked by `tests/review/deployment-config.test.ts`:

* **`.env.local`** — restored with the project archive, never overwritten by
  the platform, higher priority than `.env` in Next.js, git-ignored. This is
  where deployment values (`AXIOM_TRUSTED_ORIGINS`,
  `AXIOM_PUBLIC_BASE_URL`, `AXIOM_SOLVE_TIME_CAP`) live.
* **`scripts/ensure-python-runtime.sh`** — idempotent `.venv` self-heal
  (probe → install → retry), invoked in the background by the `dev` script
  in `package.json`, which the platform runs on every boot. After a cold
  recycle the solver/PDF runtime is ready within seconds to ~1 minute
  (`pyruntime.log` records every attempt); until then those routes return
  their honest 503s.

## The short-timeout proxy trap (28 Nov 2026 incident)

The preview gateway returns **502 to the browser** for any request ≥ ~30 s
(measured: total 25.6 s delivered; 30.7 s / 45.9 s / 62 s all 502 — even
though the server completed each request and persisted the result). A
synchronous solve whose budget exceeds that line therefore LOOKS failed to
the user while it actually succeeded server-side. Mitigation:

* `AXIOM_SOLVE_TIME_CAP=20` in `.env.local` clamps every budget before
  solving (`effectiveSolveBudget`, `src/lib/scheduling/solver-client.ts`);
* the solver UI only offers budgets the gateway can deliver (10/15/20 s);
* the effective budget is returned in `meta.maxTimeSeconds` and recorded in
  `SolverRun.paramsJson` (never silently).

Self-hosted deployments without such a proxy keep the default 600 s schema
cap by simply not setting `AXIOM_SOLVE_TIME_CAP`.

## Deploying (demo pattern used for the preview)

```bash
bun install
bunx prisma migrate deploy      # apply migrations (never db push)
bunx prisma generate
bun run build                   # standalone output (.next/standalone)
NODE_ENV=production bun .next/standalone/server.js   # + env vars above
```

The live demo for this wave runs `next dev` behind the preview gateway
(dev-mode warnings are visible; production deployments should run the
standalone build).

## Health & smoke checks

* `GET /api/health` — 200 + DB check
* sign in (admin) → `GET /api/overview` → 200
* `POST /api/solver/runs` with a browser Origin → 200 (NOT 403 CSRF)
* teacher → `GET /api/my-timetable` → 200 (published only)
* public link → `GET /public/t/<token>` → 200 (anonymous)
* `POST /api/solver/runs` `{"maxTimeSeconds":600}` → response
  `meta.maxTimeSeconds` equals the configured cap (clamping in force)
* PDF export `GET /api/exports/school?format=pdf` → 200 `%PDF` (Python
  runtime healthy)

## Demo credentials

The isolated showcase database uses `sysadmin`, `principal`, `ahmed.t`, and `sara.t` with the shared public password `AxiomDemo2026!`. These credentials are deliberately public and must only be used with disposable sample data. Do not point a public demo build at a real school's database.

## Database

* migrations: `0_init`, `1_integrity`, `20261126160825_phase_c`,
  `20261127013000_wave3_notifications_publiclinks` — all additive;
* PostgreSQL target: the Wave 3 migration uses portable SQL except SQLite
  `DATETIME` type names (PG: `TIMESTAMP(3)`) — see KNOWN_ISSUES for the
  cutover note; the full suite must be run against PostgreSQL before
  cutover (ADR-004, still pending — no PostgreSQL daemon in the sandbox).
