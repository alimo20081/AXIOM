// AXIOM report — Section 2: Research findings (verified, cited).
const { h1, h2, h3, para, bullet, dataTable, src } = require("./helpers");

function researchSection() {
  const c = [];

  c.push(h1("2. Research Report and Verified Findings"));
  c.push(para([
    { text: "This section reports the research performed before any implementation, as required by the assignment. Every significant claim carries a source reference in the form [S#], resolved in Appendix A. Claims are labeled as one of: " },
    { text: "verified-official", bold: true },
    { text: " (read directly from vendor or standards documentation), " },
    { text: "verified-community", bold: true },
    { text: " (reported by practitioners on official repositories or forums), or " },
    { text: "sandbox-verified", bold: true },
    { text: " (reproduced experimentally in this development sandbox by the author of this report). Anything that could not be verified is explicitly marked as an assumption in Appendix B rather than presented as fact." },
  ]));

  c.push(h2("2.1 Methodology and source classification"));
  c.push(para([
    { text: "Sources were opened directly wherever possible (official product sites, official documentation, specification pages). Where a page could not be fully retrieved, the finding is cited only at the strength of the search-result excerpt and is labeled accordingly. No feature of a third-party product is assumed to exist without a citation; where the assignment hypothesized a capability (for example, specific aSc constraint types), the text below records only what documentation confirms." },
  ]));

  c.push(h2("2.2 aSc Timetables — feature inventory relevant to AXIOM"));
  c.push(para([
    { text: "aSc Timetables is a long-established desktop timetabling product by aSc Applied Software Consultants, widely used internationally including in the MENA region. The official product site positions it around automatic generation, manual control, and school-wide publishing. The following capabilities are " },
    { text: "verified-official", bold: true },
    { text: " from the product homepage unless noted otherwise" }, src(1), { text: ":" },
  ]));
  c.push(bullet("Automatic generation: the vendor states the software evaluates \u201cover 5,000,000 possibilities\u201d to produce a balanced schedule." ));
  c.push(bullet("Integrated AI: the site advertises the ability to \u201ctype what you want to change in your timetable or ask for help\u201d \u2014 i.e., natural-language assistance already exists in this product category."));
  c.push(bullet("Manual editing: \u201cmove/split or join lessons\u201d is an advertised capability."));
  c.push(bullet("Sharing and mobility: timetable and substitution information is shared to teachers, students, and parents, with a mobile application fed from the same data."));
  c.push(bullet("Adjacent modules: class register, calendar linked to the register, and room or event booking that combines timetable, substitution, and event data."));
  c.push(bullet("Platforms: Timetables Online runs on macOS, Windows, Linux, and ChromeOS, alongside a Windows PC application."));
  c.push(bullet("Licensing model: a free trial performs all functions except export and adds a watermark to printouts; the pricing page lists a one-time payment of $995 for the full product [S2]."));
  c.push(para([
    { text: "The vendor help center documents a timetable " },
    { text: "verification", bold: true },
    { text: " tool (runnable from the main menu), " },
    { text: "constraint relaxation", bold: true },
    { text: " (\u201callows generator to partially violate some constraints in order to fully generate the timetable\u201d), class-level constraint examples such as limiting how often a specific period may be used and gap checking, and terms/weeks scheduling for schools with multi-week cycles" }, src(3),
    { text: ". These are cited from the official help center as surfaced through indexed help pages; individual constraint dialogs were not opened page-by-page." },
  ]));
  c.push(para([
    { text: "Implications for AXIOM: the differentiating gap is not raw scheduling capability but the workflow around it. aSc remains a desktop-first product with a Windows-centered editing experience and a company-hosted publishing channel (Edupage). AXIOM inverts this: web-native Arabic-first operation, teacher demands as first-class governed data, institutional control over publishing, and an audited exception model. Nothing in the research suggests aSc exposes a programmable API, self-hosted publishing, or an auditable demand-review pipeline; those are treated as AXIOM\u2019s differentiation hypotheses, not verified competitor absence." },
  ]));

  c.push(h2("2.3 Scheduling engines — comparison and selection"));
  c.push(para([
    { text: "Four candidate families were evaluated: Google OR-Tools CP-SAT, Timefold Solver (the continuation of OptaPlanner), the dedicated open-source timetabler FET, and custom local-search heuristics. The decisive criterion set: hard/soft constraint modeling, determinism controls, explainable infeasibility, licensing, language fit with a Python service, and maintainability." },
  ]));
  c.push(...dataTable(
    "Table 1: Scheduling engine comparison (facts cited; evaluation is this report\u2019s assessment)",
    ["Criterion", "OR-Tools CP-SAT", "Timefold Solver", "FET", "Custom heuristics"],
    [
      ["License", "Apache 2.0 (samples); open-source suite [S4][S6]", "Apache 2.0 fork of OptaPlanner [S11]", "AGPL v3 [S18]", "n/a (own code)"],
      ["Primary language", "Python / C++ / Java / C# [S4]", "Java / Kotlin; Python beta halted [S10][S12]", "C++ (Qt)", "any"],
      ["Hard/soft constraints", "Integer CP model with optimization objective [S4]", "Constraint streams with hard/soft score [S10]", "Constraint set with weights [S18]", "hand-rolled"],
      ["Infeasibility explanation", "Assumptions / sufficient core (mechanism; see \u00a72.8) [S8][S9]", "not verified", "not verified", "n/a"],
      ["Determinism", "Single-worker deterministic; parallel mode documented as not guaranteed on some versions [S7]; sandbox-tested here", "not verified", "not verified", "by construction"],
      ["Integration fit", "Native Python service; no JVM dependency", "Requires JVM service", "Desktop app; GPL coupling", "high effort/risk"],
    ],
    [16, 26, 24, 16, 18]
  ));
  c.push(para([
    { text: "Decision: ", bold: true },
    { text: "Google OR-Tools CP-SAT is selected as the AXIOM scheduling engine, running in a separate Python service. The selection is supported by official documentation of the modeling capabilities and licenses" }, src(4), { text: ", by the suitability experiments reproduced in this sandbox (\u00a72.8), and by the following reasoning: (1) the engine must be callable from a small, independently deployable service, and CP-SAT\u2019s Python API is the native path; (2) the assignment\u2019s hard-requirement modeling (multi-period blocks, teacher/class/room no-overlap, mandatory unavailability) maps directly onto integer CP with interval logic; (3) the assumptions mechanism gives a credible path to the required \u201cexplain why this is impossible\u201d behavior; and (4) Apache-2.0 licensing imposes no copyleft obligations on the product. Timefold remains the strongest alternative if a Java/JVM service is ever preferable, and its OptaPlanner heritage (Red Hat EOL notice for the upstream project, fork maintained by the original team" }, src(11), { text: ") makes it a viable second source. FET\u2019s AGPL license and desktop-oriented architecture make embedding unsuitable for a closed-school deployment. Hand-rolled metaheuristics were rejected: they cannot provide the correctness arguments the assignment demands." },
  ]));

  c.push(h2("2.4 AI integration and the Model Context Protocol"));
  c.push(para([
    { text: "MCP (Model Context Protocol) is an open protocol built on JSON-RPC 2.0. The 2025-03-26 specification defines the message envelope (requests, responses, notifications), the server primitives \u2014 resources, prompts, and tools \u2014 and an authorization framework for HTTP transports" }, src(13),
    { text: ". Tools are defined with a JSON-Schema inputSchema and are invoked through tools/call, with tool-execution errors reported via isError in the result rather than protocol errors" }, src(13),
    { text: ". The specification explicitly states that clients \u201cMUST consider tool annotations to be untrusted unless they come from trusted servers\u201d \u2014 confirming that behavioral hints such as read-only markings cannot be the security boundary. This aligns exactly with AXIOM\u2019s rule that backend authorization, never model- or client-side claims, is the enforcement point." },
  ]));
  c.push(para([
    { text: "OpenCode (open-source coding agent) is verified to support configurable MCP servers under the \u201cmcp\u201d key of its opencode.json(c) project configuration, alongside configurable providers, agents, permissions, and policies" }, src(14),
    { text: ". Therefore the OpenCode integration path for AXIOM is documented and does not require undocumented APIs: AXIOM exposes an MCP server, and an administrator registers it in the OpenCode configuration with credentials supplied through the environment. Because MCP is an open protocol, the same server serves any compliant client; the AI layer of AXIOM is provider-independent by construction, and no vendor-specific endpoint is assumed." },
  ]));

  c.push(h2("2.5 Android delivery and notifications"));
  c.push(para([
    { text: "Capacitor is an open-source cross-platform native runtime that packages web technology into iOS, Android, and Progressive Web Apps, exposing native functionality through a plugin API; the vendor\u2019s guidance is that \u201cif it works in the browser, it probably works in a mobile app when using Capacitor\u201d" }, src(15),
    { text: ". Firebase Cloud Messaging is the standard Android push channel, documented by Google with dedicated Android client guides" }, src(16), { text: ", and the product page states there is no cost for using Cloud Messaging" }, src(16),
    { text: ". Decision (recommendation, not yet implemented): the teacher application is a Capacitor wrapper around the responsive teacher portal, with FCM for notifications and per-category muting, because the teacher surface is small and code-sharing with the web portal outweighs native-UI benefits. React Native remains the alternative if a richer offline-native experience is later required; this is marked as a Phase H decision with a review gate." },
  ]));

  c.push(h2("2.6 Arabic typography and RTL engineering"));
  c.push(para([
    { text: "IBM Plex is an open-source typeface superfamily available under the Open Font License, and IBM Plex Sans supports extended Latin plus Arabic among other scripts" }, src(17),
    { text: ". Google\u2019s Noto Sans Arabic is the fallback family in the same class. The sandbox has both IBM Plex Sans Arabic and Noto Sans Arabic installed locally (verified with fc-list), which allows offline rendering verification of Arabic shaping during development. These are the two families shortlisted for the product identity: they are professionally maintained, carry permissive licenses allowing self-hosting and subsetting, and cover the Latin range needed for mixed Arabic/English text. Technical direction for the web application (logical CSS properties, server-side direction switching, bidirectional isolation of user text) is elaborated in Section 9." },
  ]));

  c.push(h2("2.7 Regulatory context — Egypt PDPL"));
  c.push(para([
    { text: "Egypt promulgated the Personal Data Protection Law No. 151 of 2020; its executive regulations and activation milestones are tracked by legal publishers, including the issuance of implementing regulations" }, src(19),
    { text: ". An unofficial English translation of the law exists in legal databases. This is recorded as regulatory context, not as a compliance opinion: AXIOM processes teacher and administrative staff personal data, so the privacy design in Section 7 (minimization on public pages, retention controls, access governance, and auditability) is aligned to be able to support a school\u2019s compliance obligations. Formal legal review of PDPL obligations is listed as an open item in Appendix B." },
  ]));

  c.push(h2("2.8 Sandbox verification log — CP-SAT experiments"));
  c.push(para([
    { text: "The following facts were reproduced experimentally in this sandbox (scripts/cpsat_experiment.py, OR-Tools 9.15.6755 installed via pip). They are the strongest form of evidence used in this report because they were observed directly:" },
  ]));
  c.push(...dataTable(
    "Table 2: CP-SAT sandbox experiments and observed results",
    ["Experiment", "Setup", "Observed result"],
    [
      ["Suitability: full small-school instance", "3 classes, Sun\u2013Thu, 7 periods/day, 4 subjects, 4 shared teachers, 50 lesson placements; hard constraints: exact weekly counts, class no-overlap, teacher no-overlap, teacher day-unavailability", "Status OPTIMAL in 0.112 s; an independent re-validator (outside the solver) confirmed all hard constraints \u2014 PASS"],
      ["Determinism, single worker", "Same model solved 3 times with num_search_workers=1", "1 distinct solution digest across 3 runs \u2014 deterministic for this instance"],
      ["Determinism, parallel", "Same model solved 3 times with num_search_workers=8, and separately with random_seed=42", "1 distinct solution digest across 3 runs each \u2014 deterministic for this instance on v9.15; community reports exist for other versions/models [S7], so mitigation policies remain mandatory"],
      ["Infeasibility explanation", "3 mandatory lessons constrained to a single teacher-slot (model assumptions per lesson)", "Status INFEASIBLE; sufficient_assumptions_for_infeasibility returned [lesson_0_required, lesson_2_required] \u2014 a sufficient subset naming the culprit requirements, matching the semantics reported in [S8][S9]"],
    ],
    [22, 40, 38]
  ));
  c.push(para([
    { text: "Interpretation: the engine solves a representative hard-constraint instance quickly, the assumptions mechanism is real and usable for infeasibility explanation (though the returned core is sufficient, not necessarily minimal \u2014 consistent with community reports" }, src(8),
    { text: "), and determinism must be treated as a property to be engineered (fixed parameters, recorded runs, independent validation) rather than assumed. These conclusions are conservative on purpose: one instance does not prove universal determinism." },
  ]));

  return c;
}
module.exports = { researchSection };
