# AXIOM

**School timetable management, built around real scheduling constraints.**

AXIOM is an Arabic-first school timetable platform with a bilingual interface (Arabic and English). It brings school configuration, teacher requests, timetable generation, manual editing, validation, publishing, and timetable sharing into one application.

> Scheduling, without the chaos. — الجداول الدراسية، بلا فوضى.

## What it does

- **School setup:** academic years, grades, classes, subjects, teachers, assignments, periods, rooms, and scheduling rules.
- **Teacher requests:** teachers submit weekly lesson demands and availability preferences in plain Arabic or English for administrative review.
- **Multi-subject teachers:** teachers can hold verified qualifications in multiple subjects and receive assignments for each qualified subject.
- **Complete timetables:** every active class must have a lesson in every teaching period; breaks are excluded, and incomplete weekly loads are rejected before solving.
- **AI-assisted interpretation:** AI helps interpret free-text requests; it does not create, edit, or publish timetables.
- **Constraint-based scheduling:** a Python solver uses Google OR-Tools CP-SAT to generate candidate timetables.
- **Independent validation:** generated and manually edited timetables are checked against scheduling and resource constraints.
- **Timetable editor:** admins can adjust lessons, lock placements, and review validation feedback.
- **Versioning and publishing:** validated timetable versions can be published by scope.
- **Teacher portal:** teachers can view their schedules and notifications.
- **Public timetables:** revocable, read-only class links can be shared through QR codes.
- **Exports:** PDF, Excel, iCalendar, and print-friendly views.
- **Android shell:** a Capacitor application wraps the teacher-facing web experience.

The application supports Arabic RTL and English LTR layouts.

## Technology

| Area | Technology |
| --- | --- |
| Web application | Next.js App Router, React, TypeScript |
| UI | Tailwind CSS, Radix UI |
| Database access | Prisma |
| Local development database | SQLite |
| Scheduling | Python, Google OR-Tools CP-SAT |
| Validation | Independent Python timetable validator |
| Notifications | Transactional outbox and provider adapter (FCM) |
| PDF generation | ReportLab, Arabic shaping, Noto Naskh Arabic |
| Mobile | Capacitor for Android |
| Tests | Bun test runner and Python unittest |

AXIOM is structured as a modular monolith. The solver is isolated behind a service boundary so scheduling can run as a subprocess locally or through the optional FastAPI service.

## Getting started

### Requirements

- [Bun](https://bun.sh/) (the repository uses `bun.lock`)
- Python 3.12 or newer
- Git

### 1. Install dependencies

```bash
git clone https://github.com/alimo20081/AXIOM.git
cd AXIOM

bun install --frozen-lockfile

python3 -m venv .venv
source .venv/bin/activate
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
```

### 2. Configure the database

AXIOM uses SQLite for the current development and test setup.

```bash
mkdir -p db
export DATABASE_URL="file:../db/axiom.db"

bunx prisma generate
bunx prisma migrate deploy
```

The database URL is resolved relative to `prisma/schema.prisma`. For local work, put environment-specific values in an ignored `.env.local` file. Do not commit credentials, session secrets, service-account files, or production database URLs.

See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for deployment configuration, including the trusted-origin and public-base-URL settings.

### 3. Start the application

```bash
bun run dev
```

The web application starts on [http://localhost:3000](http://localhost:3000). The development script also checks that the Python runtime required by the solver and PDF exporter is available.

### Optional: seed demo data

```bash
bun run db:seed
```

The disposable showcase dataset includes four demo accounts: `sysadmin`, `principal`, `ahmed.t`, and `sara.t`. They share the public demo password `AxiomDemo2026!`; selecting an account on the demo login screen fills it automatically. Operators can override individual seed passwords with `AXIOM_SEED_PASSWORD_<USERNAME>`.

**Demo credentials are public and grant access to sample data only. Never use them with real school records or a production database containing personal information.** Production seeding and display remain disabled unless explicitly enabled with `AXIOM_DEMO_SEED=1` and `AXIOM_DEMO_ACCOUNTS=1` respectively.

## Quality checks

Run the same core checks used by GitHub Actions:

```bash
bun run lint
bun run test
python -m unittest discover -s solver/tests -v
bun run build
```

The GitHub Actions workflow runs on pushes and pull requests targeting `main`. It installs the JavaScript and Python dependencies, creates an isolated SQLite database, applies migrations, and runs lint, tests, and the production build.

## Repository map

```text
src/
  app/                 Next.js pages, layouts, and API routes
  components/          Application UI
  lib/                 Authentication, RBAC, validation, scheduling,
                       notifications, exports, and shared services
solver/
  model.py             CP-SAT scheduling model
  solve.py             Solver orchestration
  validator.py         Independent timetable validation
  service.py           Optional FastAPI service boundary
  tests/               Python solver and validator tests
prisma/
  schema.prisma        Database schema
  migrations/          Versioned SQL migrations
tests/review/           Bun regression and integration tests
android/                Capacitor Android project
docs/                   Architecture, deployment, and project notes
scripts/                Development and maintenance scripts
```

## Important project notes

- SQLite is the current development/test database. **The PostgreSQL production cutover has not yet been verified.**
- Push delivery requires operator-supplied Firebase configuration. In-app notifications do not require that provider.
- Android release builds require an operator-managed signing key. Do not commit keystores or signing credentials.
- Solver performance and known operational limitations are documented in [KNOWN_ISSUES.md](KNOWN_ISSUES.md).
- Deployment and Android instructions are maintained in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) and [docs/ANDROID.md](docs/ANDROID.md).

## Security

Please do not report vulnerabilities in public issues. Contact the repository owner privately. Never include real student, teacher, or school data in bug reports or test fixtures.


## Database providers

AXIOM keeps SQLite for local development and uses a separate PostgreSQL schema for Supabase deployments:

- Local schema: `prisma/schema.prisma` (SQLite).
- Supabase schema: `prisma/postgres/schema.prisma` (PostgreSQL).
- PostgreSQL migrations: `prisma/postgres/migrations/`.

The initial PostgreSQL migration has been applied to the AXIOM Supabase project. Its tables have row-level security enabled with no public policies, so Supabase Data API roles are denied by default. The server-side AXIOM backend must use a private database connection; never expose database credentials in browser code.

For a fresh Supabase database, use the Supabase connection string as `DATABASE_URL`, generate the matching Prisma client with `bun run db:postgres:generate`, and deploy migrations with `bun run db:postgres:deploy`. For the already-provisioned database, first baseline the two migrations already applied through Supabase:

```bash
bunx prisma migrate resolve --applied 20261130000000_init --schema prisma/postgres/schema.prisma
bunx prisma migrate resolve --applied 20261130000001_audit_log_search_path --schema prisma/postgres/schema.prisma
```

Keep `DATABASE_URL` private and configure it through local environment files or deployment secrets. Do not commit it.
