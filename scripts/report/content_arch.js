// AXIOM report — Sections 3 (architecture), 4 (tech stack), 5 (database).
const { h1, h2, h3, para, bullet, dataTable, figure } = require("./helpers");

const DIAG = "/home/z/my-project/scripts/diagrams/out";

function architectureSection() {
  const c = [];
  c.push(h1("3. System Architecture"));
  c.push(para([
    { text: "AXIOM is architected as a " },
    { text: "modular monolith with one satellite service", bold: true },
    { text: ". The Next.js application carries the web UI, the HTTP API, authentication, RBAC, audit, and all configuration workflows as domain modules; the deterministic scheduling engine runs as a separate Python service because OR-Tools is a native library with Python bindings and because solver workloads (minutes-scale solves) must not block web request handling. The AI layer is deliberately not a service of its own: it is an adapter around pluggable external providers plus an MCP server that exposes governed tools to any compliant AI client." },
  ]));
  c.push(...figure(`${DIAG}/axiom_architecture.png`, "AXIOM system architecture — Phase B baseline, modular monolith with solver sidecar"));
  c.push(h2("3.1 Deployment model and multi-tenancy readiness"));
  c.push(para([
    { text: "Phase 1 deploys exactly one school per installation with its own database, administrators, and configuration, as required. Readiness for future multi-tenancy is achieved structurally rather than by feature: every top-level entity carries a schoolId, all authorization is resolved per session (never per hostname), and the school row is the root of every configuration graph. A later multi-school deployment therefore requires data migration and a tenant-resolution shim at the edge, not a rewrite of domain logic." },
  ]));
  c.push(h2("3.2 Module decomposition and boundaries"));
  c.push(para([
    { text: "The application is decomposed into modules along domain lines, each owning its API routes, service functions, and validation: identity and access; school configuration; academic structure (years, grades, classes, subjects, periods, rooms); teachers and qualifications; lesson assignments; teacher demands; administrative constraints and exceptions; timetables and versions; solver orchestration; notifications; public links; audit; and i18n. In the Phase B skeleton these boundaries are physically visible in the code layout (src/lib/*, route handlers per module) so that extracting any module into a separate service later is mechanical. This is the deliberate answer to the assignment\u2019s instruction to avoid premature microservices while preserving maintainability." },
  ]));
  c.push(h2("3.3 Position of the AI layer"));
  c.push(para([
    { text: "The AI layer never sits in the critical path of correctness: it interprets teacher demands into structured candidates, explains conflicts, drafts suggestions, and summarizes \u2014 all as advisory or review-queue data. Every AI-produced structure passes strict schema validation and enters the system as " },
    { text: "untrusted, pending-review data", bold: true },
    { text: ". No tool exists (neither in the REST API nor in the MCP tool set) that lets an AI client publish a timetable, delete demands, or modify an administrative constraint without an authenticated administrative operation; consequential operations always carry a human approval requirement server-side." },
  ]));
  return c;
}

function technologySection() {
  const c = [];
  c.push(h1("4. Technology Stack Decisions"));
  c.push(para([
    { text: "Each choice below records the decision, the primary reason, and the alternative considered with the conditions under which it would win. Preferences stated in the assignment were treated as candidates to be validated, not as automatic choices." },
  ]));
  c.push(...dataTable(
    "Table 3: Technology decisions, reasoning, and alternatives",
    ["Layer", "Decision", "Why (reasoning)", "Alternative and its winning condition"],
    [
      ["Web app / API", "Next.js 16 + TypeScript, App Router", "One deployable covering SSR UI and API; module boundaries keep extraction cheap; the sandbox toolchain is built around it; strong typing matches the correctness posture", "NestJS as a dedicated API service \u2014 chosen if the team grows and the API must be consumed by non-Next clients at scale"],
      ["Styling / UI", "Tailwind CSS 4 + shadcn/ui, dark navy identity", "Utility styling maps cleanly to logical (RTL-safe) properties; shadcn components are accessible and theme-token based", "Custom CSS-in-JS \u2014 rejected as slower and less consistent"],
      ["Database", "PostgreSQL in production (Prisma ORM)", "Relational integrity for scheduling data, partial/unique indexes for collision guards, jsonb for flexible payloads, transactions for versioning", "MySQL \u2014 rejected: weaker constraint/index toolbox for this domain"],
      ["Sandbox DB", "SQLite via Prisma", "No daemon available in sandbox; identical schema except documented deltas (\u00a75), so the PostgreSQL migration is mechanical", "Embedded Postgres \u2014 unnecessary for Phase B"],
      ["Scheduling", "Python + OR-Tools CP-SAT (separate service)", "\u00a72.3: native Python API, hard/soft modeling, assumptions mechanism, Apache-2.0, sandbox-verified", "Timefold (JVM) \u2014 if a JVM platform becomes the house standard"],
      ["Auth", "Opaque server-side sessions + scrypt (node:crypto)", "No third-party dependency; tokens hashed at rest; revocable; HttpOnly cookies", "NextAuth \u2014 deferred; its coupling was unnecessary for three roles and session revocation requirements"],
      ["AI integration", "Provider adapter + MCP server (JSON-RPC)", "MCP is an open protocol with documented tool semantics [S13]; OpenCode supports MCP server registration [S14]; provider independence by construction", "Direct SDK lock-in \u2014 rejected"],
      ["Android", "Capacitor wrapper + FCM (Phase H)", "Code sharing with the responsive portal; push via documented, no-cost FCM [S15][S16]", "React Native \u2014 if a materially richer native offline experience is demanded"],
      ["Real-time", "WebSocket channel (Phase F/H)", "Live editor collaboration and notification fan-out", "Polling \u2014 acceptable interim fallback"],
    ],
    [12, 20, 38, 30]
  ));
  return c;
}

function databaseSection() {
  const c = [];
  c.push(h1("5. Database Design"));
  c.push(para([
    { text: "The initial schema comprises 21 models covering identity/access/audit, school configuration, academic structure and facilities, people and lesson assignments, teacher demands and administrative constraints, timetables and solver runs, and publishing/notifications. It is migrated and seeded in the sandbox database; the entity map in Figure 2 presents the domain grouping and the keys that implement the critical invariants." },
  ]));
  c.push(...figure(`${DIAG}/axiom_er_schema.png`, "AXIOM initial database schema \u2014 21 models grouped by module"));
  c.push(h2("5.1 Invariants expressed at the schema level"));
  c.push(bullet("Assignment uniqueness on (class, subject, teacher) enforces \u201cmultiple teachers may teach the same subject in one class\u201d without duplication."));
  c.push(bullet("TimetableLesson carries (dayIndex, periodIndex, length \u2264 4) with an index on (timetableId, dayIndex, periodIndex) \u2014 the physical basis for collision validation and multi-period blocks."));
  c.push(bullet("TeacherDemand.originalText is append-only by policy; DemandItem.active flips only through review, separating \u201cwhat the teacher said\u201d from \u201cwhat the solver must obey\u201d."));
  c.push(bullet("ConstraintException records approver, reason, scope and revocation separately from AdminConstraint, which is never mutated for an exception."));
  c.push(bullet("Timetable.status encodes the DRAFT \u2192 VALIDATED \u2192 PUBLISHED \u2192 ARCHIVED lifecycle with parentTimetableId lineage for version history and restoration."));
  c.push(bullet("PublicLink.token is an opaque per-class token; visibleFieldsJson whitelists exactly what a public QR page may render."));
  c.push(h2("5.2 Sandbox deltas versus the PostgreSQL target"));
  c.push(para([
    { text: "SQLite (the sandbox engine) lacks native enums and JSON columns: status/role/type fields are validated Strings (zod in the application layer is the single source of truth), and structured payloads are serialized into String columns named *Json. On PostgreSQL these become ENUMs where enumeration semantics exist and jsonb for payload columns; both migrations are textual and were catalogued in the schema header. No logic depends on the SQLite representation." },
  ]));
  c.push(h2("5.3 Migration and safety strategy"));
  c.push(para([
    { text: "Phase B uses prisma db push for the sandbox; from Phase C onward the production path uses versioned prisma migrations so each phase\u2019s schema change is reviewable and reversible. Destructive migrations touching historical academic years are forbidden by policy: years are archived, never overwritten. Backup and restore to any previously published timetable version is implemented through the immutable Timetable rows plus the solver/audit trail, satisfying the assignment\u2019s restoration requirement." },
  ]));
  return c;
}

module.exports = { architectureSection, technologySection, databaseSection };
