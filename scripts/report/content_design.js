// AXIOM report — Sections 6 (API + MCP), 7 (security), 8 (scheduling engine), 9 (Arabic UX).
const { h1, h2, h3, para, bullet, dataTable, figure, src } = require("./helpers");

const DIAG = "/home/z/my-project/scripts/diagrams/out";

function apiSection() {
  const c = [];
  c.push(h1("6. API Design and MCP Tool Contracts"));
  c.push(h2("6.1 HTTP API conventions"));
  c.push(para([
    { text: "All routes are versioned under /api/v1 (the skeleton serves /api/health, /api/auth/*, /api/locale, /api/overview without the prefix while the surface is small; the prefix is introduced with the first Phase C module). Responses use a consistent envelope: { data } on success and { error: { code, message, details } } on failure; every route validates input with zod and authorizes with the RBAC module before any database access. Consequential operations accept an Idempotency-Key header, and timetable mutations require optimistic-concurrency tokens (versionLabel lineage)." },
  ]));
  c.push(...dataTable(
    "Table 4: Endpoint catalog by module (Phase B live in bold implementation; remainder mapped to phases)",
    ["Module", "Representative endpoints", "Authorization"],
    [
      ["Health", "GET /api/health \u2014 app, database, counts, latency (implemented)", "public"],
      ["Auth", "POST /api/auth/login, POST /api/auth/logout, GET /api/auth/me (implemented)", "public / session"],
      ["Locale", "POST /api/locale (implemented)", "optional session"],
      ["Overview", "GET /api/overview \u2014 role-aware configuration snapshot (implemented)", "session"],
      ["School settings", "GET/PUT /api/v1/school; weekdays, locales, timezone", "ADMIN, write SUPER_ADMIN"],
      ["Academic years", "GET/POST /api/v1/academic-years; POST /:id/copy-from/:fromId", "ADMIN"],
      ["Grades / classes / subjects / rooms / periods", "CRUD + archive per module; periods belong to an academic year", "ADMIN"],
      ["Teachers & qualifications", "CRUD; qualification verify; account provisioning", "ADMIN"],
      ["Assignments", "GET/POST/PATCH per class-subject-teacher; lesson-count request flow", "ADMIN (teacher may request)"],
      ["Demands", "POST /api/v1/demands (teacher); GET mine; admin: list/filter/review/approve/reject/edit/clear with confirmation", "TEACHER submit; ADMIN review"],
      ["Constraints & exceptions", "CRUD constraints; POST exceptions (reason mandatory)", "ADMIN; exceptions SUPER_ADMIN or delegated"],
      ["Timetables", "POST /api/v1/timetables/generate (solver run); GET versions/diff; PATCH lessons (edit, lock); POST validate; POST publish (class/grade/school)", "ADMIN"],
      ["Solver runs", "GET /api/v1/solver-runs/:id \u2014 status, params, report", "ADMIN"],
      ["Notifications", "GET list, PATCH read, PUT preferences (categories, muting)", "session"],
      ["Public pages", "GET /public/t/:token \u2014 read-only class timetable", "token (no account)"],
      ["Exports", "GET /api/v1/exports/(pdf|xlsx|ics)?scope=...", "ADMIN"],
      ["Admin (SA)", "users CRUD; audit read; AI provider config; MCP tool permissions; backups", "SUPER_ADMIN"],
    ],
    [22, 54, 24]
  ));
  c.push(h2("6.2 MCP tool contracts"));
  c.push(para([
    { text: "AXIOM exposes an MCP server (Streamable HTTP transport with the authorization framework of the specification" }, src(13),
    { text: ") whose tool set is intentionally small and permission-gated. Each tool declares a JSON-Schema input; outputs use structuredContent where structured data is returned. Tools are classified: " },
    { text: "read", bold: true },
    { text: " (no side effects), " },
    { text: "compute", bold: true },
    { text: " (deterministic computation, no writes), and " },
    { text: "consequential", bold: true },
    { text: " (creates pending-review data or triggers solver runs). Per the specification\u2019s own warning, annotations such as readOnlyHint are advisory only" }, src(13),
    { text: "; the backend re-authorizes every tools/call against the caller\u2019s role and logs the operation to the audit trail." },
  ]));
  c.push(...dataTable(
    "Table 5: MCP tool contracts (names are AXIOM\u2019s own; schemas summarized)",
    ["Tool", "Class", "Input (summary)", "Output (summary)", "Guardrail"],
    [
      ["get_school_configuration", "read", "\u2014", "school, locales, weekdays, timezone", "session role \u2265 ADMIN"],
      ["get_academic_year", "read", "{year?}", "year, grades, classes, periods, subjects", "role \u2265 ADMIN"],
      ["get_teachers / get_teacher_assignments", "read", "{filters?}", "teacher list / assignment list", "role \u2265 ADMIN"],
      ["get_teacher_demands", "read", "{status?, teacher?}", "demands with original text + items", "role \u2265 ADMIN (teachers via API only see own)"],
      ["get_room_availability", "compute", "{roomIds?, day?}", "availability matrix", "role \u2265 ADMIN"],
      ["get_scheduling_constraints", "read", "{scope?}", "constraints + active exceptions", "role \u2265 ADMIN"],
      ["analyze_demand", "consequential", "{demandId, provider?}", "structured interpretation (PENDING_REVIEW), confidence, ambiguity flags", "writes interpretation only; never activates"],
      ["validate_demand", "compute", "{demandId}", "clash report vs admin constraints + resolution options", "read-only computation"],
      ["generate_timetable", "consequential", "{scope, yearId, params?}", "SolverRun record + DRAFT timetable id + quality report", "role \u2265 ADMIN; solver does the work \u2014 AI never places lessons"],
      ["validate_timetable", "compute", "{timetableId}", "hard-constraint verdict + violation list", "runs the independent validator"],
      ["compare_timetable_versions", "compute", "{a, b}", "semantic diff of placements", "read-only"],
      ["get_unsatisfied_preferences", "read", "{timetableId}", "weighted report with explanations", "read-only"],
      ["suggest_timetable_changes / preview_timetable_changes", "compute", "{natural language or structured edit}", "proposed edit + consequence report (preview only)", "never applies; apply goes through the authorized REST API"],
    ],
    [22, 12, 20, 26, 20]
  ));
  c.push(para([
    { text: "Deliberately absent from the MCP surface: publishing (timetable.publish), deletion of demands, user administration, and any raw database access. This is the API-level implementation of the assignment\u2019s rule that the AI may assist but never publish, delete, or override." },
  ]));
  c.push(h2("6.3 Demand management workflow"));
  c.push(para([
    { text: "The demand pipeline is AXIOM\u2019s differentiating workflow, and its states are worth making explicit because several integrity rules hang on them. The teacher\u2019s original multilingual text is stored verbatim and is immutable after submission; the AI layer produces structured candidate items with severities and confidence that remain pending-review data; an administrator \u2014 and only an administrator \u2014 approves, edits, or rejects items; a conflict with an administrative constraint produces an explicit, audited exception record rather than a silent modification; and only approved items flip to active and enter the scheduling dataset, where mandatory severities become hard constraints and preferences become weighted soft constraints." },
  ]));
  c.push(...figure(`${DIAG}/axiom_demand_lifecycle.png`, "Teacher demand lifecycle \u2014 submission, AI interpretation, governed review, activation"));
  return c;
}

function securitySection() {
  const c = [];
  c.push(h1("7. Security, Permissions, Audit, and Data Privacy"));
  c.push(h2("7.1 Role-based access control"));
  c.push(para([
    { text: "Authorization is a backend module (src/lib/rbac.ts) consulted by every route handler; frontend hiding is cosmetic only. Three roles exist in Phase 1: TEACHER (submit and read own demands, read own timetable, notifications), ADMIN (all school configuration, review, scheduling, publishing within the school), SUPER_ADMIN (plus user management, audit access, AI and MCP configuration, backups). The permission catalog (24 permissions at Phase B) is data, not convention \u2014 new permissions are added to the matrix and enforced in one place. Object-level checks (a teacher reads only their own demands; public pages see only whitelisted fields) are implemented in the same layer." },
  ]));
  c.push(h2("7.2 Session and credential security"));
  c.push(bullet("Passwords are hashed with scrypt (node:crypto, N=16384) with per-user salt; parameters are stored with the hash so future upgrades remain verifiable. No plaintext or reversible storage."));
  c.push(bullet("Sessions are opaque 32-byte tokens in HttpOnly, SameSite=Lax cookies; only the sha256 of a token is stored, so a database leak does not yield usable sessions; logout revokes server-side; expiry is 8 hours."));
  c.push(bullet("Login is rate-limited (10 failures / 5 minutes / IP in the skeleton; a durable store is a Phase I item). Failed attempts are audited with the attempted username."));
  c.push(bullet("Secrets (database URL, AI provider keys, FCM credentials) live only in server-side environment configuration; no key is ever exposed to the client bundle, and the .env.example documents required variables without real values."));
  c.push(h2("7.3 Audit logging"));
  c.push(para([
    { text: "The AuditLog is append-only: no application code path updates or deletes audit rows; access is SUPER_ADMIN only. Events recorded in Phase B include auth.login, auth.login_failed, auth.login_blocked_disabled, auth.logout, and system.bootstrap; the catalog grows per module (demand.review, constraint.exception.approve, solver.run, timetable.publish, publiclink.regenerate, ai.operation with tool name and parameters digest, export.run, settings.change, backup.restore). Each event stores actor, role, entity, before/after snapshots, IP, user agent and time. Audit entries are already visible live in the running skeleton (Section 11)." },
  ]));
  c.push(h2("7.4 Data privacy"));
  c.push(bullet("Public QR pages render only fields whitelisted in PublicLink.visibleFieldsJson \u2014 by default grade, class, subjects, times, and last update; teacher names and rooms are opt-in by the administration."));
  c.push(bullet("Demand original text is personal data: read access is restricted to the author and administrators; it is never exposed through public or MCP read tools beyond the review surface."));
  c.push(bullet("Teacher workload reports aggregate counts without exposing contact data on public surfaces; contact information is stored once and surfaced only in the administrative console."));
  c.push(bullet("Regulatory context: Egypt PDPL 151/2020 is active with executive regulations issued [S19]; the design (minimization, purpose-bound visibility controls, auditability, on-premise single-school deployment) is aligned to support compliance; formal legal sign-off is an open item (Appendix B)."));
  return c;
}

function schedulingSection() {
  const c = [];
  c.push(h1("8. Scheduling Engine Design"));
  c.push(para([
    { text: "The engine is a separate Python service exposing one operation: solve a validated problem instance (JSON contract) and return placements plus quality metrics. It is deterministic in policy and independently validated in principle \u2014 both properties are enforced by orchestration in the application, not by trusting the solver." },
  ]));
  c.push(...figure(`${DIAG}/axiom_scheduling_pipeline.png`, "Deterministic scheduling pipeline \u2014 solve, independent validation, versioning, publishing", 500));
  c.push(h2("8.1 Model formulation (CP-SAT)"));
  c.push(para([
    { text: "For every approved lesson count on an assignment, k = 1..N lesson instances are created. Each instance chooses (day, start period, block length) from a precomputed domain that already excludes: non-teaching periods (breaks), teacher mandatory unavailability, class unavailability, room unavailability, and block/period boundaries that would span a break. A boolean x[instance, day, start, len] is created only for allowed combinations, which keeps the model small and makes illegal placements structurally impossible rather than penalized. AddExactlyOne over each instance\u2019s domain enforces weekly counts exactly." },
  ]));
  c.push(h2("8.2 Hard constraints"));
  c.push(bullet("No class double-booking: for each class, day, period, the sum of covering placements is \u2264 1."));
  c.push(bullet("No teacher double-booking: same for each teacher (covers the assignment rule that the same teacher cannot be cloned)."));
  c.push(bullet("No room double-booking for lessons with a room requirement or default-room usage."));
  c.push(bullet("Mandatory room requirements (labs, sports) map to restricted domains (only eligible rooms)."));
  c.push(bullet("Teacher qualification: pre-validated before the model is built \u2014 unqualified assignments fail fast with a clear error, they never reach the solver."));
  c.push(bullet("Mandatory unavailability (teacher/class/school) is baked into domains; administrative hard constraints (max weekly load, forbidden slots) are enforced literally."));
  c.push(bullet("Weekly counts are exact (AddExactlyOne per instance), including requested-and-approved deltas."));
  c.push(h2("8.3 Soft constraints and configurable weights"));
  c.push(bullet("Teacher preferences from approved demand items: day/period preferences, consecutive-block preferences, gap minimization, working-day minimization \u2014 weighted by severity (strong > flexible) times an administrator-configurable weight."));
  c.push(bullet("Subject distribution: max-per-day limits, avoid-same-subject-twice, spread across the week (soft with weight)."));
  c.push(bullet("Room preferences and utilization: preferred lab allocation, avoiding moving a class between rooms more than necessary."));
  c.push(bullet("Daily load balance: penalize deviation from an even daily lesson count per class; penalize teacher overload days."));
  c.push(bullet("All weights are stored per academic year in AdminConstraint.weight (schema supports it) and are editable by the administration \u2014 the assignment\u2019s \u201cconfigurable priorities\u201d requirement."));
  c.push(h2("8.4 Objectives and fairness"));
  c.push(para([
    { text: "The single optimization objective is a weighted sum of soft-penalty terms. To prevent the assignment\u2019s failure mode \u2014maximizing aggregate satisfaction while ignoring one overloaded teacher\u2014 the objective adds a fairness term: a per-teacher normalized penalty p(t) (each teacher\u2019s soft penalties divided by their lesson count) and an auxiliary variable M \u2265 p(t) for all t; minimizing M bounds the worst-served teacher. The quality report lists p(t) per teacher so unfairness is visible, not hidden in an average. This is a design commitment; empirical tuning of weights happens in Phase E against real school data." },
  ]));
  c.push(h2("8.5 Validation, conflicts, and explanation"));
  c.push(para([
    { text: "Every solution passes an independent validator (recomputing every hard constraint directly from the returned placements \u2014 the same pattern proven in the sandbox experiment) before it may be marked VALIDATED. Conflict reports distinguish: infeasible input (with the sufficient-assumption core naming culprit requirements \u2014 the mechanism verified in \u00a72.8), hard-constraint violations (validator failures: impossible), soft conflicts (unmet weighted preferences with explanation), and optimization trade-offs (fairness/gap trade summaries). The report structure follows the assignment: identifier, severity, affected teachers/classes/subjects/rooms, conflicting requirements, explanation, suggested resolutions." },
  ]));
  c.push(h2("8.6 Partial regeneration and determinism policy"));
  c.push(bullet("Regeneration scopes: full school, single class, grade, or affected-teacher set. Locked lessons become fixed variables; the current timetable is supplied as solution hints (warm start)."));
  c.push(bullet("If the scoped request is infeasible, the run returns the assumption core explanation instead of silently touching unrelated schedules \u2014 no unrelated lesson may move unless it is explicitly unlocked."));
  c.push(bullet("Determinism policy: official generation runs use recorded parameters (engine version, worker count, fixed seed, time limit) persisted in SolverRun.paramsJson; reproducibility is by parameter record, and correctness never depends on bit-level determinism because the independent validator re-derives validity. Parallel workers are permitted only for exploratory what-if runs."));
  c.push(bullet("Timeouts: solve time limits are configurable; TIMEOUT status yields best-so-far with explicit labeling (never silently presented as optimal)."));
  return c;
}

function arabicUxSection() {
  const c = [];
  c.push(h1("9. Arabic-First UI/UX Architecture"));
  c.push(h2("9.1 Direction and language plumbing"));
  c.push(para([
    { text: "Arabic is the default language and the default direction is RTL. The locale is a server-side concern: a cookie selects ar or en, the root layout renders <html lang dir> accordingly, and the flip was verified in-browser during the Phase B tests (documented in Section 11). This avoids the classic anti-pattern of mirroring via CSS alone. Styling uses logical properties (margin-inline, padding-inline, text-start) so components mirror automatically; iconography that encodes direction (arrows, chevrons) flips explicitly; tables order columns so that the semantically first column is nearest the reading origin." },
  ]));
  c.push(h2("9.2 Typography and mixed-direction text"));
  c.push(para([
    { text: "The shortlist is IBM Plex Sans Arabic (primary) with Noto Sans Arabic as fallback \u2014 both open-source and installed in the sandbox for rendering verification [S17]. Numerals and dates are formatted through Intl with the ar-EG locale; the digit system is configurable per school (Arabic-Indic numerals are the default rendering for ar-EG locale formatting). Mixed Arabic/English user text \u2014 above all, teacher demand originals \u2014 is rendered inside bidi-isolated elements (<bdi>) so embedded Latin fragments never scramble surrounding Arabic runs; this is in the live skeleton CSS." },
  ]));
  c.push(h2("9.3 Design identity"));
  c.push(para([
    { text: "The visual identity follows the assignment\u2019s direction: a dark navy/charcoal foundation with a restrained electric-cyan accent, subtle borders, and tabular numerals for data alignment. Implemented as shadcn theme tokens (documented in globals.css) rather than ad-hoc colors, the identity is already live in the skeleton: the login screen and both role shells render the navy/cyan system in Arabic by default with an immediate English switch." },
  ]));
  c.push(h2("9.4 Role-appropriate information architecture"));
  c.push(para([
    { text: "Teacher surface: my timetable, my demands, notifications, settings \u2014 four destinations, nothing administrative. Administrator surface: overview, academic structure, teachers, subjects, rooms, periods, demands, conflicts, timetables, scheduling, audit, system health \u2014 advanced controls grouped by object, not scattered on a dashboard. Super admin additions (users, AI/MCP configuration, audit, backups) appear only for that role. Unbuilt areas display honest planned states labeled with the responsible phase; no fake interactivity exists anywhere in the skeleton." },
  ]));
  return c;
}

module.exports = { apiSection, securitySection, schedulingSection, arabicUxSection };
