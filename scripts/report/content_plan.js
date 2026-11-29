// AXIOM report — Sections 10-12 + Appendices.
const { h1, h2, h3, para, bullet, dataTable, figure } = require("./helpers");

function roadmapSection() {
  const c = [];
  c.push(h1("10. Implementation Roadmap"));
  c.push(para([
    { text: "The roadmap keeps the assignment\u2019s phase order and adds explicit acceptance criteria so that each phase closes on evidence, not on claims. Phase A closed with this report; Phase B closed with the tests recorded in Section 11. Durations are estimates for one senior full-stack engineer plus part-time scheduling-specialist review \u2014 they are planning assumptions, not commitments." },
  ]));
  c.push(...dataTable(
    "Table 6: Phases C\u2013I with milestones and acceptance criteria",
    ["Phase", "Scope (milestones)", "Acceptance criteria"],
    [
      ["C \u2014 School management (\u22483 wks)", "Write APIs + UI for academic years, grades, classes, subjects, teachers, qualifications, rooms, periods; year copy; archived semantics", "Admin creates a full new academic year from scratch and by copy; every mutation is validated, audited, and reflected in Arabic and English; automated API tests cover CRUD + authorization (401/403 paths)"],
      ["D \u2014 Demand management (\u22483 wks)", "Teacher submission UI; AI provider adapter + interpretation with strict schemas; admin review queue; demand editing by admin; constraint-conflict detection with exception records", "A mixed-language demand round-trips: original text unchanged, structured items shown side-by-side, approval activates items; a conflicting demand produces a documented exception with audit; teachers cannot edit after submit (enforced server-side)"],
      ["E \u2014 Scheduling engine (\u22484 wks)", "Python solver service (FastAPI), model builder for the full constraint set, fairness objective, independent validator, conflict reports, solver run records", "A seeded school generates a timetable with zero hard-constraint violations (validator-verified); infeasibility requests return assumption-core explanations; determinism policy verified by parameter-recorded reruns; engine tests run offline in CI"],
      ["F \u2014 Timetable editor (\u22484 wks)", "Grid views (class/teacher/grade/room/school), drag-and-drop, swap, lock, undo/redo, live validation with explanations, partial regeneration, versioning", "Every manual edit is validated with an explanation (not a red cell); locked lessons survive regeneration; version diff and restore work; publishing is explicit and audited"],
      ["G \u2014 AI + MCP (\u22482 wks)", "MCP server with the tool set of Table 5, per-tool authorization, audit of AI operations; natural-language edit previews", "OpenCode connected via documented MCP configuration executes read tools and produces review-queue interpretations; no AI path can publish or delete (verified by penetration-style tests)"],
      ["H \u2014 Publishing & apps (\u22483 wks)", "Publishing flows, public QR pages with field whitelists, FCM notifications with categories and muting, Capacitor Android build, PDF/Excel exports", "A phone scans a class QR and sees only whitelisted fields; teachers receive and can mute notifications; Arabic PDF renders correctly (Chromium pipeline); export tests pass on Arabic data"],
      ["I \u2014 Quality assurance (\u22483 wks)", "Automated suites: scheduling correctness, RTL/LTR layout, authN/Z, collisions, exceptions, partial regeneration, restoration, QR access, notification delivery; backup/restore drills", "CI green; each of the assignment\u2019s named test subjects has at least one automated test; a restore drill recovers a published timetable version end-to-end"],
    ],
    [16, 44, 40]
  ));
  return c;
}

function phaseBSection() {
  const c = [];
  c.push(h1("11. Phase B Skeleton \u2014 Implementation and Test Report"));
  c.push(para([
    { text: "This section records exactly what exists in the sandbox repository now, what was tested and how, what is knowingly incomplete, and known problems. Nothing in this section describes unimplemented behavior as working." },
  ]));
  c.push(h2("11.1 What was implemented"));
  c.push(bullet("Project foundation: Next.js 16 App Router project with TypeScript, Tailwind, shadcn/ui; module layout under src/lib (auth, rbac, audit, i18n) and src/app/api; ESLint passes with a single benign warning."));
  c.push(bullet("Database: 21-model Prisma schema, migrated to the sandbox SQLite database and seeded with one Egyptian school (Arabic/English names, Africa/Cairo, Sunday\u2013Thursday), academic year 2026\u20132027, 8 teaching periods plus one break after the 4th, 3 grades \u00d7 2 classes, 9 subjects with block policies, 12 teachers with verified qualifications, 54 lesson assignments including mandatory lab/sports rooms, 3 administrative constraint examples, 2 sample teacher demands stored verbatim (Arabic and mixed), 4 user accounts."));
  c.push(bullet("Authentication and authorization: scrypt password hashing, opaque HttpOnly sessions with hashed tokens and server-side revocation, login rate limiting, a 24-permission RBAC matrix enforced in every route, object-level checks (teachers see only their own demands)."));
  c.push(bullet("API: /api/health (unauthenticated probe: app, database, counts, latency), /api/auth/login|logout|me, /api/locale (persisted preference), /api/overview (role-aware configuration snapshot)."));
  c.push(bullet("Arabic-first UI: server-side direction switching with the locale cookie, IBM Plex Sans Arabic typography with local fallback, bilingual dictionaries with type-checked keys, login screen, and two role shells (admin: overview/academic/teachers/subjects/rooms/periods/demands/audit/system; teacher: my timetable/my demands/notifications/settings) rendering real database data, with honest planned states for later phases."));
  c.push(bullet("Audit: append-only log writer wired into auth events and bootstrap, visible live in the super admin console."));
  c.push(bullet("Research artifacts: the CP-SAT experiment script with the three experiments of \u00a72.8, kept in the repository for re-execution."));
  c.push(h2("11.2 What was tested (evidence)"));
  c.push(...dataTable(
    "Table 7: Verification evidence for the Phase B skeleton",
    ["Check", "Method", "Result"],
    [
      ["Schema validity", "prisma db push + prisma generate", "Migration succeeds; client generated (21 models)"],
      ["Seed correctness", "Direct database queries via Prisma", "12 teachers, 9 subjects, 3 grades, 6 classes, 9 rooms, 9 periods, 54 assignments, 2 demands, 3 constraints, 4 users confirmed"],
      ["Health endpoint", "curl GET /api/health", "200 with {status: ok, checks.database: ok, counts\u2026}, response 54 ms"],
      ["Login \u2014 rejection", "curl POST bad credentials", "401; audit row auth.login_failed created"],
      ["Login \u2014 success + session", "curl POST sysadmin, cookie jar; GET /api/auth/me", "200; HttpOnly cookie set; me returns role SUPER_ADMIN"],
      ["Authorization", "curl /api/overview unauthenticated; teacher session", "401 unauthenticated; teacher payload contains only own demands and no school-wide teacher list"],
      ["Audit trail", "Super admin overview (browser) + DB query", "auth.login, auth.login_failed, auth.logout, system.bootstrap visible"],
      ["RTL default", "curl / (no locale cookie)", "HTML renders dir=\u201crtl\u201d lang=\u201car\u201d with Arabic brand text"],
      ["RTL/LTR switch (browser)", "agent-browser: click language toggle", "document.dir flips rtl\u2194ltr, lang ar\u2194en, navigation re-renders in the selected language"],
      ["Login flow (browser)", "agent-browser form fill + submit", "Session established; admin dashboard renders with seeded real data (teachers, periods, grades)"],
      ["Teacher flow (browser)", "Login as teacher, open My demands", "The seeded Arabic demand original text renders correctly alongside status and language badges"],
      ["Logout (browser)", "Click logout in both languages", "Session revoked server-side; login screen returns"],
      ["Dev server health", "dev.log review during all tests", "No runtime or hydration errors"],
      ["Lint", "bun run lint", "0 errors, 1 advisory warning (font link pattern)"],
      ["CP-SAT experiments", "scripts/cpsat_experiment.py", "See \u00a72.8 \u2014 OPTIMAL + validator PASS; determinism observed; assumption core returned"],
    ],
    [22, 34, 44]
  ));
  c.push(h2("11.3 Knowingly incomplete (by design)"));
  c.push(bullet("All Phase C\u2013H functionality: write APIs and screens for configuration entities, demand submission/review UI, the solver service itself, the timetable editor, MCP server, publishing, QR pages, notifications, exports, Android packaging."));
  c.push(bullet("Rate limiting is in-memory (resets on restart); a durable store is scheduled for Phase I."));
  c.push(bullet("No automated test suite yet (Phase I); current verification is scripted manual/CLI/browser evidence as recorded above."));
  c.push(bullet("No CSRF middleware yet (SameSite=Lax is the current mitigation; a token-based CSRF layer is scheduled with the first state-changing admin form in Phase C)."));
  c.push(bullet("Sandbox uses SQLite; the PostgreSQL migration is documented but not yet executed against a live PostgreSQL instance (Phase C task with production deployment)."));
  c.push(h2("11.4 Known problems"));
  c.push(bullet("The teacher shell\u2019s \u201cmy timetable\u201d is an honest empty state \u2014 correct behavior, listed here because it is visibly empty until Phase F publishing exists."));
  c.push(bullet("Period times render as stored Latin-digit strings (\u201c07:45\u201d) in both locales; per-school numeral rendering for clock times is deferred to the i18n polish item in Phase C."));
  c.push(bullet("One lint advisory (custom font link in layout head) is a pages-router-era rule misfiring on App Router usage; harmless, kept under review."));
  return c;
}

function conclusionSection() {
  const c = [];
  c.push(h1("12. Conclusions and Next Milestone"));
  c.push(para([
    { text: "The research phase produced a defensible engine choice (CP-SAT, verified experimentally), an integration posture for AI that never grants model-side authority, and an architecture that keeps a small deployment footprint while preserving later extensibility. The Phase B foundation is real and verified: a migrated and seeded 21-model database, enforced authentication and authorization, an append-only audit trail, and an Arabic-first RTL/LTR interface \u2014 all exercised through recorded tests. The platform deliberately does not yet schedule timetables; that capability belongs to Phase E and its acceptance criteria." },
  ]));
  c.push(para([
    { text: "Next milestone \u2014 Phase C (school management): ", bold: true },
    { text: "build the write APIs and screens for academic years, grades, classes, subjects, teachers, qualifications, rooms, and period structures, including copy-from-previous-year and archive semantics, with automated API tests for authorization on every route. Acceptance: an administrator can construct a complete, valid academic year in the Arabic UI (verified in-browser), every mutation is audited, and the regression suite for CRUD and 401/403 paths runs green in CI." },
  ]));
  return c;
}

function appendixSection() {
  const c = [];
  c.push(h1("Appendix A: Verified Sources"));
  c.push(para([
    { text: "All URLs below were opened or surfaced through the research tooling of this session. \u201cOfficial\u201d denotes vendor or specification documentation; \u201ccommunity\u201d denotes repositories, forums, or legal databases not maintained by the vendor." },
  ]));
  c.push(...dataTable(
    "Table 8: Source register",
    ["#", "Source", "URL", "Type", "What it verified"],
    [
      ["S1", "aSc Timetables homepage", "https://www.asctimetables.com/", "official", "Feature set: automatic generation, AI assistant, manual edit, sharing/mobile, register/calendar/room booking, platforms, trial limits"],
      ["S2", "aSc Timetables pricing", "https://www.asctimetables.com/a/prices", "official", "One-time payment $995; digital services bundle"],
      ["S3", "aSc help center (EduPage)", "https://help.edupage.org/", "official (indexed pages)", "Timetable verification tool; constraints relaxation; class constraints; terms/weeks"],
      ["S4", "Google OR-Tools \u2014 CP-SAT", "https://developers.google.com/optimization/cp/cp_solver", "official", "Integer modeling, status codes, Python/C++/Java/C# APIs, docs/code licenses"],
      ["S5", "Google OR-Tools \u2014 CP overview", "https://developers.google.com/optimization/cp", "official", "CP-SAT is the primary CP solver of the suite"],
      ["S6", "OR-Tools repository", "https://github.com/google/or-tools", "official", "Open-source suite composition (CP, LP, wrappers)"],
      ["S7", "OR-Tools issue #3590", "https://github.com/google/or-tools/issues/3590", "community (official repo)", "Reported CP-SAT non-determinism even with single worker on versions 9.4/9.5"],
      ["S8", "or-tools-discuss \u2014 Assumptions", "https://groups.google.com/g/or-tools-discuss/c/qlVv2uSq1uo", "community", "SufficientAssumptionsForInfeasibility returns a small set; not fully implemented at that time"],
      ["S9", "OR-Tools issue #3983", "https://github.com/google/or-tools/issues/3983", "community (official repo)", "Assumptions-based infeasibility usage/testing"],
      ["S10", "Timefold Solver quickstart", "https://docs.timefold.ai/timefold-solver/latest/quickstart/overview", "official", "School timetabling quickstart; Java/Kotlin guides"],
      ["S11", "Timefold fork & Red Hat EOL", "https://timefold.ai/blog/optaplanner-fork; https://timefold.ai/blog/red-hat-optaplanner-end-of-life-notice; https://optaplanner.io/the-history-of-optaplanner.html", "official", "Apache-2.0 fork by OptaPlanner creator; Red Hat EOL (Mar 2024)"],
      ["S12", "Timefold Python status", "https://timefold.ai/blog/introducing-timefold-python-solver; https://github.com/TimefoldAI/timefold-solver/discussions/1698", "official", "Python alpha (May 2024); active Python development halted (Aug 2025)"],
      ["S13", "MCP Specification 2025-03-26", "https://modelcontextprotocol.io/specification/2025-03-26/basic and /server/tools", "official", "JSON-RPC 2.0; primitives; tools/call + inputSchema; annotations untrusted; isError; authorization framework"],
      ["S14", "OpenCode documentation", "https://opencode.ai/docs/config; https://opencode.ai/docs/tools", "official", "opencode.jsonc configuration; MCP servers under \u201cmcp\u201d key; provider/permission configuration"],
      ["S15", "Capacitor", "https://capacitorjs.com/ and /docs", "official", "Cross-platform native runtime; iOS/Android/Web-PWA; plugin API"],
      ["S16", "Firebase Cloud Messaging", "https://firebase.google.com/docs/cloud-messaging; /products/cloud-messaging", "official", "FCM documentation structure; Android client guides; no cost"],
      ["S17", "IBM Plex / Noto Arabic", "https://github.com/ibm/plex; https://www.ibm.com/plex; fonts.google.com IBM Plex Sans", "official", "Open Font License; Arabic script support"],
      ["S18", "FET", "https://lalescu.ro/liviu/fet/", "official", "AGPL v3; school/high-school/university scope; typical solve times"],
      ["S19", "Egypt PDPL 151/2020", "https://www.lexismiddleeast.com/eJournal/2026-02-04_47/en; https://cyrilla.org/fr/entity/gn0ylwx3ufq/", "legal databases", "Law existence; executive regulations issued; English translation exists"],
      ["S20", "Sandbox experiments", "scripts/cpsat_experiment.py (this repository)", "first-party", "OR-Tools 9.15 install; OPTIMAL solve + independent validation; determinism runs; assumption core behavior"],
    ],
    [6, 20, 28, 12, 34]
  ));
  c.push(h1("Appendix B: Assumptions and Open Questions"));
  c.push(para([
    { text: "The following were not verifiable facts at writing time. They are assumptions or recommendations, tracked so they can be revisited as evidence arrives. Nothing above silently depends on them being true." },
  ]));
  c.push(...dataTable(
    "Table 9: Assumption register",
    ["#", "Assumption / open question", "Current default chosen"],
    [
      ["A1", "Report language and length were not specified by the user", "English engineering report (the working language of the brief), \u22488,000 words of body text plus tables and figures (31 rendered pages)"],
      ["A2", "Egyptian school day start/end times and academic-year dates were not supplied", "Demo configuration: 07:45\u201314:05, 8 teaching periods + one 20-minute break after the 4th; year 2026\u20132027 demo dates \u2014 clearly demo data, all configurable"],
      ["A3", "Weekly lesson counts per subject were illustrative in the assignment", "Seeded defaults per subject (5/4/3/2/1), administrator-editable; no claim about Egyptian curricula"],
      ["A4", "PostgreSQL production target not yet exercised (no daemon in sandbox)", "SQLite now; documented deltas (\u00a75.2); PostgreSQL migration is a Phase C task"],
      ["A5", "CP-SAT determinism is instance-dependent (one sandbox instance showed determinism; other reports differ [S7])", "Determinism-by-policy: recorded parameters, fixed seeds for official runs, independent validation as the correctness boundary"],
      ["A6", "OpenCode is the preferred AI ecosystem per the assignment; only its MCP-client capability is documented and needed", "AXIOM ships an MCP server usable by OpenCode and any compliant client; no undocumented endpoints assumed"],
      ["A7", "FCM availability to the school\u2019s Android fleet (Google services) not yet surveyed", "FCM as the Phase H default with an optional self-hosted WebPush review gate"],
      ["A8", "PDPL legal review not yet performed", "Privacy-by-design posture adopted; legal sign-off open"],
      ["A9", "Solver service infrastructure (FastAPI sidecar) is designed but not built", "Verified experiment script now; service skeleton is the first Phase E milestone"],
      ["A10", "Multi-tenancy requirements are future", "schoolId on all top-level entities; no tenant routing implemented"],
    ],
    [6, 52, 42]
  ));
  return c;
}

module.exports = { roadmapSection, phaseBSection, conclusionSection, appendixSection };
