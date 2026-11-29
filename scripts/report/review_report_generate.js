// AXIOM Phase B Review Report generator (docx).
// Uses R1 cover recipe + DM-1 palette per skills/docx design-system.md.
const {
  Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell,
  Header, Footer, PageBreak, PageNumber, NumberFormat, AlignmentType,
  HeadingLevel, WidthType, BorderStyle, ShadingType, TableLayoutType,
  SectionType, TableOfContents,
} = require("docx");
const fs = require("fs");

// ── palette: DM-1 Deep Cyan (tech review) ──────────────────────────────────
const P = {
  bg: "162235", accent: "37DCF2",
  titleColor: "FFFFFF", subtitleColor: "B0B8C0", metaColor: "90989F", footerColor: "687078",
  heading: "1B6B7A",          // darkened accent for white-page headings
  body: "000000",
  table: { headerBg: "1B6B7A", headerText: "FFFFFF", accentLine: "1B6B7A", innerLine: "C8DDE2", surface: "EDF3F5" },
};
const sevColor = { CRITICAL: "C0392B", HIGH: "C0392B", MEDIUM: "B7950B", LOW: "566573", OK: "1E8449" };

// ── shared border constants ─────────────────────────────────────────────────
const NB = { style: BorderStyle.NONE, size: 0, color: "FFFFFF" };
const noBorders = { top: NB, bottom: NB, left: NB, right: NB };
const allNoBorders = { top: NB, bottom: NB, left: NB, right: NB, insideHorizontal: NB, insideVertical: NB };

// ── cover helpers (from design-system.md) ─────────────────────────────────
function splitTitleLines(title, charsPerLine) {
  if (title.length <= charsPerLine) return [title];
  const breakAfter = new Set([..."\uFF0C\u3002\u3001\uFF1B\uFF1A\uFF01\uFF1F", ..."-_\u2014\u2013\u00B7/", ..." \t"]);
  const lines = [];
  let remaining = title;
  while (remaining.length > charsPerLine) {
    let breakAt = -1;
    for (let i = charsPerLine; i >= Math.floor(charsPerLine * 0.6); i--) {
      if (i < remaining.length && breakAfter.has(remaining[i - 1])) { breakAt = i; break; }
    }
    if (breakAt === -1) {
      const limit = Math.min(remaining.length, Math.ceil(charsPerLine * 1.3));
      for (let i = charsPerLine + 1; i < limit; i++) {
        if (breakAfter.has(remaining[i - 1])) { breakAt = i; break; }
      }
    }
    if (breakAt === -1) breakAt = charsPerLine;
    lines.push(remaining.slice(0, breakAt).trim());
    remaining = remaining.slice(breakAt).trim();
  }
  if (remaining) lines.push(remaining);
  if (lines.length > 1 && lines[lines.length - 1].length <= 2) {
    const last = lines.pop();
    lines[lines.length - 1] += last;
  }
  return lines;
}

function calcTitleLayout(title, maxWidthTwips, preferredPt = 40, minPt = 24) {
  const charsPerLine = (pt) => Math.floor(maxWidthTwips / (pt * 20));
  let titlePt = preferredPt, lines;
  while (titlePt >= minPt) {
    const cpl = charsPerLine(titlePt);
    if (cpl < 2) { titlePt -= 2; continue; }
    lines = splitTitleLines(title, cpl);
    if (lines.length <= 3) break;
    titlePt -= 2;
  }
  if (!lines || lines.length > 3) {
    lines = splitTitleLines(title, charsPerLine(minPt));
    titlePt = minPt;
  }
  return { titlePt, titleLines: lines };
}

function calcCoverSpacing(params) {
  const { titleLineCount = 1, titlePt = 36, hasSubtitle = false, hasEnglishLabel = false,
    metaLineCount = 0, fixedHeight = 800, pageHeight = 16838, marginTop = 0, marginBottom = 0 } = params;
  const SAFETY = 1200;
  const usableHeight = pageHeight - marginTop - marginBottom - SAFETY;
  const titleHeight = titleLineCount * (titlePt * 23 + 200);
  const subtitleHeight = hasSubtitle ? (12 * 23 + 600) : 0;
  const englishLabelHeight = hasEnglishLabel ? (9 * 23 + 600) : 0;
  const metaHeight = metaLineCount * (10 * 23 + 100);
  const implicitParaHeight = 3 * 300;
  const contentHeight = titleHeight + subtitleHeight + englishLabelHeight + metaHeight + fixedHeight + implicitParaHeight;
  const remainingSpace = usableHeight - contentHeight;
  const safeRemaining = Math.max(remainingSpace, 400);
  const FOOTER_MIN = 800;
  const rawTop = Math.floor(safeRemaining * 0.45);
  const rawBottom = Math.floor(safeRemaining * 0.45);
  const bottomSpacing = Math.max(rawBottom, FOOTER_MIN);
  const topSpacing = Math.max(rawTop - Math.max(0, FOOTER_MIN - rawBottom), 400);
  const midSpacing = Math.max(safeRemaining - topSpacing - bottomSpacing, 0);
  return { topSpacing, midSpacing, bottomSpacing };
}

function buildCoverR1(config) {
  const padL = 1200, padR = 800;
  const availableWidth = 11906 - padL - padR - 300;
  const { titlePt, titleLines } = calcTitleLayout(config.title, availableWidth, 30, 22);
  const titleSize = titlePt * 2;
  const spacing = calcCoverSpacing({
    titleLineCount: titleLines.length, titlePt,
    hasSubtitle: !!config.subtitle, hasEnglishLabel: !!config.englishLabel,
    metaLineCount: (config.metaLines || []).length, fixedHeight: 400,
  });
  const accentLeft = { style: BorderStyle.SINGLE, size: 8, color: P.accent, space: 12 };
  const children = [];
  children.push(new Paragraph({ spacing: { before: spacing.topSpacing } }));
  if (config.englishLabel) {
    children.push(new Paragraph({
      indent: { left: padL, right: padR }, spacing: { after: 500 },
      border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: P.accent, space: 8 } },
      children: [new TextRun({
        text: config.englishLabel.split("").join("  "),
        size: 18, color: P.accent, font: { ascii: "Calibri", eastAsia: "SimHei" }, characterSpacing: 40,
      })],
    }));
  }
  for (let i = 0; i < titleLines.length; i++) {
    children.push(new Paragraph({
      indent: { left: padL },
      spacing: { after: i < titleLines.length - 1 ? 100 : 300, line: Math.ceil(titlePt * 23), lineRule: "atLeast" },
      children: [new TextRun({
        text: titleLines[i], size: titleSize, bold: true,
        color: P.titleColor, font: { eastAsia: "SimHei", ascii: "Arial" },
      })],
    }));
  }
  if (config.subtitle) {
    children.push(new Paragraph({
      indent: { left: padL }, spacing: { after: 800 },
      children: [new TextRun({
        text: config.subtitle, size: 24, color: P.subtitleColor,
        font: { eastAsia: "Microsoft YaHei", ascii: "Arial" },
      })],
    }));
  }
  for (const line of (config.metaLines || [])) {
    children.push(new Paragraph({
      indent: { left: padL + 200 }, spacing: { after: 80 },
      border: { left: accentLeft },
      children: [new TextRun({
        text: line, size: 24, color: P.metaColor,
        font: { eastAsia: "Microsoft YaHei", ascii: "Arial" },
      })],
    }));
  }
  children.push(new Paragraph({ spacing: { before: spacing.bottomSpacing } }));
  children.push(new Paragraph({
    indent: { left: padL, right: padR },
    border: { top: { style: BorderStyle.SINGLE, size: 2, color: P.accent, space: 8 } },
    spacing: { before: 200 },
    children: [
      new TextRun({ text: config.footerLeft || "", size: 16, color: P.footerColor, font: { ascii: "Arial" } }),
      new TextRun({ text: "                                        " }),
      new TextRun({ text: config.footerRight || "", size: 16, color: P.footerColor, font: { ascii: "Arial" } }),
    ],
  }));
  return [new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    layout: TableLayoutType.FIXED,
    borders: allNoBorders,
    rows: [new TableRow({
      height: { value: 16838, rule: "exact" },
      children: [new TableCell({
        shading: { type: ShadingType.CLEAR, fill: P.bg }, borders: noBorders,
        verticalAlign: "top",
        children,
      })],
    })],
  })];
}

// ── body helpers ───────────────────────────────────────────────────────────
function h1(text) {
  return new Paragraph({
    heading: HeadingLevel.HEADING_1, spacing: { before: 400, after: 160 },
    children: [new TextRun({ text, bold: true, size: 32, color: P.heading, font: { ascii: "Times New Roman", eastAsia: "SimHei" } })],
  });
}
function h2(text) {
  return new Paragraph({
    heading: HeadingLevel.HEADING_2, spacing: { before: 300, after: 120 },
    children: [new TextRun({ text, bold: true, size: 28, color: P.heading, font: { ascii: "Times New Roman", eastAsia: "SimHei" } })],
  });
}
function h3(text) {
  return new Paragraph({
    heading: HeadingLevel.HEADING_3, spacing: { before: 240, after: 100 },
    children: [new TextRun({ text, bold: true, size: 24, color: P.heading, font: { ascii: "Times New Roman", eastAsia: "SimHei" } })],
  });
}
function body(text, opts) {
  return new Paragraph({
    alignment: AlignmentType.JUSTIFIED,
    spacing: { line: 312, after: 120 },
    children: [new TextRun({ text, size: 22, color: P.body, font: { ascii: "Times New Roman", eastAsia: "SimSun" }, ...(opts || {}) })],
  });
}
function bodyRuns(runs) {
  return new Paragraph({
    alignment: AlignmentType.JUSTIFIED,
    spacing: { line: 312, after: 120 },
    children: runs,
  });
}
function run(text, o) {
  return new TextRun({ text, size: 22, color: P.body, font: { ascii: "Times New Roman", eastAsia: "SimSun" }, ...(o || {}) });
}
function ref(text) {
  return new Paragraph({
    spacing: { line: 276, after: 60 }, indent: { left: 360 },
    children: [new TextRun({ text, size: 19, color: "4A6070", font: { ascii: "Courier New", eastAsia: "SimSun" } })],
  });
}
function codeNote(text) {
  return new Paragraph({
    spacing: { line: 276, after: 100 }, indent: { left: 360 },
    children: [new TextRun({ text, size: 20, color: "3A4A56", font: { ascii: "Courier New", eastAsia: "SimSun" } })],
  });
}
function keepNextTitle(text) {
  return new Paragraph({
    keepNext: true, spacing: { before: 200, after: 80 },
    children: [new TextRun({ text, bold: true, size: 22, color: P.heading, font: { ascii: "Times New Roman", eastAsia: "SimHei" } })],
  });
}
const cellMargins = { top: 60, bottom: 60, left: 100, right: 100 };
const thin = { style: BorderStyle.SINGLE, size: 4, color: P.table.innerLine };

function cell(text, o) {
  const opts = o || {};
  return new TableCell({
    margins: cellMargins,
    borders: { top: thin, bottom: thin, left: thin, right: thin },
    shading: { type: ShadingType.CLEAR, fill: opts.fill || "FFFFFF" },
    verticalAlign: "top",
    children: (Array.isArray(text) ? text : [text]).map((t) =>
      typeof t === "string"
        ? new Paragraph({
            spacing: { line: 264 },
            children: [new TextRun({
              text: t, size: opts.size || 19, bold: !!opts.bold,
              color: opts.color || P.body, font: { ascii: "Times New Roman", eastAsia: "SimSun" },
            })],
          })
        : t),
  });
}
function cellText(t, o) { return cell(t, o); }

function headerRow(labels) {
  return new TableRow({
    tableHeader: true, cantSplit: true,
    children: labels.map((l) => new TableCell({
      margins: cellMargins,
      borders: { top: thin, bottom: thin, left: thin, right: thin },
      shading: { type: ShadingType.CLEAR, fill: P.table.headerBg },
      verticalAlign: "top",
      children: [new Paragraph({
        spacing: { line: 264 },
        children: [new TextRun({ text: l, bold: true, size: 19, color: P.table.headerText, font: { ascii: "Times New Roman", eastAsia: "SimHei" } })],
      })],
    })),
  });
}
function table(widths, rows) {
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    layout: TableLayoutType.FIXED,
    columnWidths: widths,
    rows,
  });
}

// ═════════════════════════════════════════════════════════════════════════
// CONTENT
// ═════════════════════════════════════════════════════════════════════════
const bodyChildren = [];

// 1 ─ Review scope and method
bodyChildren.push(h1("1. Review Scope and Method"));
bodyChildren.push(body("This report is the deliverable of the Phase B architecture review requested before Phase C begins. It inspects the actual repository artifacts — source code, Prisma schema, the seeded SQLite database, authentication and RBAC implementation, the audit writer, and the OR-Tools CP-SAT experiment scripts — and cross-checks them against the Phase A/B engineering report claims. Nothing was taken from the report on trust: every claim tested below was re-verified by running code against the live sandbox database or the experiment scripts."));
bodyChildren.push(body("Method. Each suspected defect was first confirmed by direct inspection (exact file and line references are given), then reproduced by a test where reproduction is meaningful, then corrected, and finally re-run. Corrections are claimed complete only where their reproducing test passes. Evidence of every run is listed in Section 13. The review deliberately did not rewrite the project: changes are surgical corrections to confirmed defects, plus documentation updates; no replacement skeleton was generated."));
bodyChildren.push(keepNextTitle("Artifacts inspected"));
bodyChildren.push(ref("prisma/schema.prisma (24 models), prisma/seed.ts, db/custom.db (migrated + seeded)"));
bodyChildren.push(ref("src/lib: auth/password.ts, auth/session.ts, rbac.ts, audit.ts, db.ts, i18n/dictionaries.ts"));
bodyChildren.push(ref("src/app/api: auth/login, auth/logout, auth/me, overview, locale, health"));
bodyChildren.push(ref("src/components/axiom: login-screen.tsx, app-shell.tsx (726 lines)"));
bodyChildren.push(ref("scripts/cpsat_experiment.py, scripts/report/* (Phase A report content)"));
bodyChildren.push(ref("docs/SPEC.md, docs/ARCHITECTURE.md, docs/PROGRESS.md, README.md, package.json, .env/.gitignore"));
bodyChildren.push(body("Severity scale. CRITICAL means exploitable now or corrupting data now; HIGH means a confirmed defect that would cause incorrect behavior or security exposure in production; MEDIUM means a confirmed integrity or consistency gap that Phase C/E must not build on silently; LOW means hygiene, documentation accuracy, or deferred-risk items. The register below is the complete list; verified-correct areas are listed as such rather than being padded into findings."));

// 2 ─ Findings summary
bodyChildren.push(h1("2. Findings Summary"));
bodyChildren.push(body("The review found no CRITICAL issues: authentication functions, the seeded database is coherent, no write APIs exist yet that could corrupt data, and teacher data cannot be modified through any route. However, seven HIGH findings were confirmed, all of which would have become production-relevant defects had Phase C been built on top of the Phase B state: a dead unique constraint on the timetable version table, an RBAC permission matrix that no route actually consulted, unconditionally exposed demo credentials, an unverified block/break scheduling semantics, an undefined canonical scheduling model, an ordinary index mistaken for collision prevention in design intent, and an imprecise fairness objective. All seven are corrected with passing tests."));
bodyChildren.push(keepNextTitle("Table 1. Severity distribution and disposition"));
bodyChildren.push(table([2600, 2400, 2400, 2500], [
  headerRow(["Severity", "Count", "Corrected in this review", "Documented / deferred"]),
  new TableRow({ cantSplit: true, children: [
    cell("CRITICAL", { bold: true, color: sevColor.CRITICAL }), cell("0", {}), cell("0", {}), cell("0", {}),
  ] }),
  new TableRow({ cantSplit: true, children: [
    cell("HIGH", { bold: true, color: sevColor.HIGH }), cell("7", {}),
    cell("7 (S1, S2, S3, C1, D1, SEC1, SEC2)", {}), cell("0", {}),
  ] }),
  new TableRow({ cantSplit: true, children: [
    cell("MEDIUM", { bold: true, color: sevColor.MEDIUM }), cell("12", {}),
    cell("9 (S4, C2, C4, D2, D3, D4, SEC3, SEC4, A3)", {}), cell("3 (C3, A1 partial, A2)", {}),
  ] }),
  new TableRow({ cantSplit: true, children: [
    cell("LOW", { bold: true, color: sevColor.LOW }), cell("8", {}),
    cell("4 (SEC8, A4, .env untracked, lint claim)", {}), cell("4 (D5, D6, D7, SEC5/SEC6)", {}),
  ] }),
  new TableRow({ cantSplit: true, children: [
    cell("Verified OK", { bold: true, color: sevColor.OK }), cell("3 areas", {}), cell("-", {}), cell("S5, SEC7, I1", {}),
  ] }),
]));
bodyChildren.push(body("Fourteen corrections were applied; each is mapped to its reproducing test in Section 9. Items marked documented/deferred are tracked in Section 12 (unresolved questions) and were deliberately not silently patched, because they require a human or product decision rather than an engineering one."));

// 3 ─ Scheduling semantics
bodyChildren.push(h1("3. Scheduling Semantics Findings"));
bodyChildren.push(h2("S1 (HIGH) — Weekly required periods, lesson sessions, and block lengths were not defined anywhere executable"));
bodyChildren.push(body("The distinction between weekly required periods, lesson sessions, and consecutive-period block lengths existed only as Prisma comments. No code defined whether TimetableLesson.periodIndex is the Period.orderIndex of the day (which includes the break as orderIndex 5 in the seed) or a teaching-only sequence number; nothing stated whether weeklyLessonsApproved counts sessions or periods when a block spans several periods; and nothing related Assignment.maxBlockLength to Subject.maxBlockLength. With multiple teachers teaching the same class-subject (represented as multiple Assignment rows, which the schema does support), per-row weekly counts had no stated meaning."));
bodyChildren.push(ref("prisma/schema.prisma:465-487 (pre-correction comments, TimetableLesson); prisma/seed.ts:42-52 (periods 1-9, break at 5)"));
bodyChildren.push(body("Correction: src/lib/scheduling/semantics.ts now states the canonical definitions as seven numbered rules and implements them as pure functions. Rule 3 fixes the count semantics: for every assignment the sum of lesson lengths equals weeklyLessonsApproved — weekly counts are periods, sessions are rows, so a four-period block consumes four weekly periods and is one session. Rule 1 makes periodIndex the Period.orderIndex of the first covered period, including breaks in the ordering. Tests: tests/review/scheduling-semantics.test.ts (rules 1-3)."));

bodyChildren.push(h2("S2 (HIGH) — Block/break integrity was never verified; blocks could cross a break"));
bodyChildren.push(body("The CP-SAT experiment that verified the engine choice modeled only single-period lessons on seven straight periods with no break, so none of the block policy was actually exercised even though SPEC and the report lean on it. Neither the schema nor any code prevented a length-2 block starting at teaching period 4 from covering the break at orderIndex 5, or a block from spanning a gap at the end of a day. This is precisely the failure mode the review was asked to check for: blocks crossing a break or unavailable period."));
bodyChildren.push(ref("scripts/cpsat_experiment.py:22,42-55 (pre-review: PERIODS 1..7, single-period lessons only)"));
bodyChildren.push(body("Correction (two layers, both verified): (a) semantics.ts rule 5 — blockPlacementIssues() rejects any placement whose covered orderIndexes do not exist, are not TEACHING, or are not strictly consecutive; (b) Experiment 1b added to scripts/cpsat_experiment.py — a block-aware CP-SAT model on the exact seeded day structure (teaching 1-4, break 5, teaching 6-9) where weekly requirements are enforced as sums of block lengths, and the independent validator re-checks every rule from raw placements. The experiment output shows validator PASS, 24 weekly periods placed as sums of block lengths, and the validator rejecting a deliberately injected break-crossing block (start 4, length 2). Tests: scheduling-semantics.test.ts rules 4-5; CP-SAT Experiment 1b exit code 0."));

bodyChildren.push(h2("S3 (HIGH) — An ordinary index was being relied on as collision prevention"));
bodyChildren.push(body("The suspicion in the review brief is confirmed: @@index([timetableId, dayIndex, periodIndex]) on TimetableLesson is an ordinary B-tree index for query performance. It does not prevent two lessons of the same class occupying the same (day, period), and it cannot express block overlaps at all (a length-2 block starting at period 3 collides with a lesson at period 4 while their index tuples differ). Nothing in the schema or code guarded slot collisions; the Phase E design would have had to invent it under pressure."));
bodyChildren.push(ref("prisma/schema.prisma:521 (the index, now with an explicit NOT-collision-prevention comment); pre-correction schema.prisma:487"));
bodyChildren.push(body("Correction: findOverlaps() and validateTimetableLessons() in semantics.ts detect pairwise overlaps of covered period ranges per class and per teacher, and rule 6 of ADR-011 fixes the contract. The schema comment now states plainly that the index is performance-only. For the PostgreSQL production target an EXCLUDE constraint over the covered period range is specified as a Phase C migration item (it cannot be expressed in Prisma, and SQLite lacks it entirely). Tests: scheduling-semantics.test.ts rule 6 (four overlap cases including adjacent-but-not-overlapping blocks across the break)."));

bodyChildren.push(h2("S4 (MEDIUM) — maxBlockLength policy was unenforced"));
bodyChildren.push(body("Assignment.maxBlockLength had no relation to Subject.maxBlockLength and no ceiling of 4 anywhere except comments; the schema header even referenced a zod single-source-of-truth file (src/lib/validation.ts) that did not exist. Correction: validation.ts now exists with the full enum catalogue and assignmentBlockPolicyIssues() enforcing 1..4 and the subject cap. Tests: validation.test.ts."));
bodyChildren.push(ref("prisma/schema.prisma:204,306-307 (pre-correction); src/lib/validation.ts:120-150; tests/review/validation.test.ts"));

bodyChildren.push(h2("S5 (VERIFIED OK) — Multiple teachers per class-subject are representable"));
bodyChildren.push(body("Assignment carries @@unique([classGroupId, subjectId, teacherId]) and its own weeklyLessonsApproved per row, so two teachers can share one class-subject with separate counts — exactly the required semantics; the multi-teacher representation itself needs no change. What was missing is now supplied by rule 1 of the semantics module: weekly counts are per assignment row, and the total periods a class receives of a subject is the sum over its assignments."));

// 4 ─ Scheduling correctness
bodyChildren.push(h1("4. Scheduling Correctness Findings"));
bodyChildren.push(h2("C1 (HIGH) — The fairness objective was mathematically imprecise"));
bodyChildren.push(body("The engineering report (section 8.4) describes a single weighted-sum objective that adds a fairness term: per-teacher normalized penalty p(t) with an auxiliary variable M >= p(t), minimized together with everything else. Inside one weighted sum, fairness is arbitrarily tradeable against other soft terms and the weights are undefined, so the guarantee the assignment demands — never maximize aggregate satisfaction while ignoring one overloaded teacher — is not actually established by that formulation."));
bodyChildren.push(ref("scripts/report/content_design.js:131 (report section 8.4 wording); docs/SPEC.md:58-59"));
bodyChildren.push(body("Correction (ADR-011): the objective is now a lexicographic hierarchy, stated precisely and verified. L0: hard feasibility — INFEASIBLE stops the run and reports the assumption core. L1: minimize M subject to M >= p(t) for every teacher t, where p(t) is that teacher's total soft penalty divided by their lesson count (max-min fairness over normalized penalties). L2: minimize the weighted sum of soft penalties subject to M == M*. L3: determinism — fixed workers and seed recorded in SolverRun.paramsJson. Experiment 4 added to scripts/cpsat_experiment.py demonstrates the difference on a minimal instance where the naive weighted sum admits a sum-optimal but unfair solution with max normalized penalty 1.0 (all penalty on one teacher), while the hierarchy provably yields 0.5/0.5 and the L2 tie-break preserves the L1 optimum. Experiment exit code 0; full output in the evidence file."));

bodyChildren.push(h2("C2 (MEDIUM) — Hard constraints could drift into the objective by convention only"));
bodyChildren.push(body("Nothing structural prevented a future Phase E implementation from expressing a hard rule as a large penalty. Correction: the contract is now explicit in two places — ADR-011 states hard constraints are model constraints and validator errors, never objective terms, and validateTimetableLessons() returns hard violations as errors that write paths must refuse, a separate channel from soft-penalty accounting. Tests: scheduling-semantics.test.ts asserts weekly-count, collision, break-crossing, and unknown-assignment violations all land in the error channel."));

bodyChildren.push(h2("C3 (MEDIUM, documented) — Assumption cores do not yet map back to administrative conflicts"));
bodyChildren.push(body("Experiment 3 verifies that sufficient_assumptions_for_infeasibility returns a sufficient subset (e.g. [lesson_0_required, lesson_2_required]) — the mechanism is real. But translating those variable indices into named administrative requirements (a specific assignment, constraint, or teacher demand) is a Phase E design obligation with no code today. This is recorded as a design gap with a mapping-contract deliverable in Phase E, not silently assumed away."));

bodyChildren.push(h2("C4 (MEDIUM) — Partial regeneration and locked-lesson semantics were undefined"));
bodyChildren.push(body("TimetableLesson.isLocked and SolverRun.scopeJson existed, but no semantics said what a lock binds, whether locked lessons survive regeneration verbatim, or how the regenerable scope is derived. Correction: rule 7 in semantics.ts plus two functions — selectRegenerableLessons() (regeneration scope excludes locked lessons; they enter the solver as fixed variables/solution hints) and lockInvariants() (every locked lesson of the predecessor must reappear identically in the successor, else the successor is invalid). Tests: scheduling-semantics.test.ts rule 7, including the moved-locked-lesson and dropped-locked-lesson violation cases."));

// 5 ─ Database integrity
bodyChildren.push(h1("5. Database Integrity Findings"));
bodyChildren.push(h2("D1 (HIGH) — The timetable version unique constraint never fired"));
bodyChildren.push(body("@@unique([academicYearId, scope, gradeId, classGroupId, versionLabel]) cannot enforce uniqueness for GRADE/CLASS rows: both SQLite and PostgreSQL treat NULLs as distinct inside unique indexes, so two CLASS-scope timetables with the same class and version label both insert successfully because gradeId is NULL on both. This is the exact class of ordinary-index misconception the review asked about, one table over: the intended collision prevention did not exist. The reproducing test in the pre-correction schema inserted the duplicate row successfully; the corrected schema rejects it with P2002."));
bodyChildren.push(ref("prisma/schema.prisma:482 (corrected constraint); pre-correction schema.prisma:462; tests/review/guards-db.integration.test.ts (duplicate CLASS-scope version rejected)"));
bodyChildren.push(body("Correction: Timetable gained scopeKey, a non-null canonical encoding of the scope triple (SCHOOL / GRADE:<id> / CLASS:<id>) built and validated by timetableScopeKey() in src/lib/validation.ts, and the unique constraint is now @@unique([academicYearId, scopeKey, versionLabel]). ADR-010 records the rule for all future multi-column uniques: never rely on nullable columns — a class of bug that behaves identically on PostgreSQL, so the fix is not SQLite-specific."));

bodyChildren.push(h2("D2 (MEDIUM) — AcademicYear.schoolId and Room.schoolId had no foreign keys"));
bodyChildren.push(body("Both columns were plain strings: the School model declared no relations at all, so referential integrity to the root tenant entity was absent and deleting a school left orphaned years and rooms. Correction: relations added with onDelete: Restrict (school deletion is an explicit, audited operation per ADR-001), verified live in the SQLite database (FOREIGN KEY constraints present) and by tests that insert an AcademicYear/Room with a bogus schoolId and expect P2003. Tests: guards-db.integration.test.ts."));
bodyChildren.push(ref("prisma/schema.prisma:141,287; python sqlite_master check in Section 13 evidence"));

bodyChildren.push(h2("D3 (MEDIUM) — Audit immutability was policy-only, and audit() swallowed every write failure"));
bodyChildren.push(body("Two related defects. First, the append-only guarantee lived only in comments — no DB-level guard, though no application path updated or deleted audit rows either (verified by a static scan now enforced as a test). Second, audit() caught and logged all write failures and let the request succeed, directly contradicting the report claim that every consequential operation must leave a record: a failing audit write during login would have produced an unaudited login. Correction: audit(ev, {critical: true}) rethrows, and the login/logout routes mark all auth events critical (fail-closed); non-critical events keep fire-and-forget so telemetry cannot break request paths. Tests: audit.test.ts (critical write failure throws; non-critical stays silent). The PostgreSQL production hardening (REVOKE UPDATE/DELETE on AuditLog, triggers) is listed in Section 12 for the Phase C migration."));
bodyChildren.push(ref("src/lib/audit.ts:28-50; src/app/api/auth/login/route.ts (critical: true on auth events); tests/review/audit.test.ts; tests/review/repo-hygiene.test.ts (no update/delete path)"));

bodyChildren.push(h2("D4 (MEDIUM) — Concurrency-safe mutation semantics were undefined"));
bodyChildren.push(body("SQLite serializes writers implicitly, so the sandbox cannot expose the race conditions PostgreSQL MVCC will. With zero timetable write APIs today this caused no corruption yet, but Phase C would have inherited no contract. Correction: ADR-010 defines the contract for every timetable mutation — inside a transaction, unique constraints act as serialization guards, validateTimetableLessons() runs before commit, and D1's scopeKey unique is the version-identity guard. The engine-difference test matrix is in Section 11."));

bodyChildren.push(h2("D5-D8 (LOW) — Deferred database items"));
bodyChildren.push(body("D5: no migration history exists (prisma db push only); the versioned-migrations path for PostgreSQL is a Phase C task and the report says so honestly. D6: nothing prevents two AcademicYear rows with isCurrent=true (partial unique indexes are not expressible in Prisma); a write-path guard is specified for Phase C. D7: seven soft references carry no FKs and would dangle after deletions — Timetable.publishedById, SolverRun.requestedById, ConstraintException.approvedById/revokedById, ClassGroup.homeroomTeacherId/defaultRoomId, Assignment.requiredRoomId/preferredRoomId, AcademicYear.copiedFromId — the Restrict-vs-SetNull-vs-validated-at-write policy needs a human decision (Section 12). D8: the login findFirst over OR[username, email] is ambiguous if one user's username equals another's email; a deterministic orderBy was added as a stopgap and full disambiguation is listed as unresolved."));

// 6 ─ Security
bodyChildren.push(h1("6. Security Findings"));
bodyChildren.push(h2("SEC1 (HIGH) — Demo credentials were unconditionally displayed and seeded"));
bodyChildren.push(body("The login screen rendered the demo credentials block in every environment, and the seed always created sysadmin/principal/ahmed.t/sara.t with fixed passwords; the UI note claimed they are removed in production, but no mechanism existed to remove them. In a production deployment this hands working SUPER_ADMIN credentials to anyone who can see the login page."));
bodyChildren.push(ref("src/components/axiom/login-screen.tsx:13-17,143-163 (pre-correction); prisma/seed.ts:245-255 (pre-correction)"));
bodyChildren.push(body("Correction: src/lib/demo-accounts.ts gates both paths — demoAccountsFor() returns an empty list in production unless AXIOM_DEMO_ACCOUNTS=1 explicitly re-enables it (staging), and returns nothing in development when AXIOM_DEMO_ACCOUNTS=0 (screenshot mode); shouldSeedDemoUsers() makes the seed refuse to create fixed-password users in production unless AXIOM_DEMO_SEED=1 is set (auditable operator choice). Tests: demo-accounts.test.ts (six cases covering both gates and both overrides)."));

bodyChildren.push(h2("SEC2 (HIGH) — The RBAC permission matrix was never consulted by any route"));
bodyChildren.push(body("rbac.ts stated that it is enforced on the backend for every API route, and the engineering report claimed the module is consulted by every route handler — but requirePermission() had zero callers (verified by grep across src/), and /api/overview did ad-hoc checks instead. The matrix was dead code; authorization was actually correct in behavior for the routes that exist, but the claimed enforcement mechanism did not exist, which is exactly the kind of gap Phase C would have multiplied."));
bodyChildren.push(ref("src/lib/rbac.ts:2-4,83-105 (pre-correction, including the dead guard); grep evidence: zero requirePermission/can() call sites outside rbac.ts"));
bodyChildren.push(body("Correction: src/lib/route-guards.ts (authenticateRequest + authorizeUser) is now the single entry point that applies the matrix, /api/overview uses it (TEACHER requires demands.read.own; ADMIN/SUPER_ADMIN require academic.read), and the dead requirePermission was deleted. ADR-013 obligates every future route to use the same guards. Tests: guards-db.integration.test.ts exercises 401 (no cookie), 401 (invalid token), 200+allowed/denied for teacher, super admin, and admin against the real database with real sessions."));

bodyChildren.push(h2("SEC3 (MEDIUM) — scrypt parameters below OWASP guidance, and synchronous hashing on the request path"));
bodyChildren.push(body("hashPassword used N=16384 (16 MiB), below the OWASP Password Storage Cheat Sheet minimum for scrypt of N=2^17 with r=8, p=1 (Argon2id is OWASP's first choice but requires a native dependency, which ADR-005 deliberately avoids); both claims verified against the OWASP cheat sheet and current secondary sources. Separately, scryptSync blocked the event loop for the KDF duration on every login attempt."));
bodyChildren.push(ref("src/lib/auth/password.ts:6 (pre-correction); OWASP Password Storage Cheat Sheet (scrypt: N=2^17, r=8, p=1)"));
bodyChildren.push(body("Correction: async scrypt with N=131072, r=8, p=1, a derived maxmem (Node's 32 MiB default would reject 2^17), and parameters still stored per-hash — so legacy N=16384 hashes continue to verify and rehash-on-login can migrate them later. Tests: password.test.ts verifies the roundtrip, the new parameters, that a legacy N=16384 hash string still verifies (the seeded accounts log in unchanged — also confirmed in the live smoke test), and that malformed stored hashes never throw."));

bodyChildren.push(h2("SEC4 (MEDIUM) — Login rate limiting keyed on a spoofable header with unbounded memory"));
bodyChildren.push(body("The limiter used the raw x-forwarded-for header verbatim as the bucket key (req.headers.get in the login route). That header is client-controlled: an attacker rotates it to bypass the limit entirely or to collide with other clients' buckets, and each distinct value grows an in-memory Map without bound (memory-exhaustion DoS)."));
bodyChildren.push(ref("src/app/api/auth/login/route.ts:43,20-40 (pre-correction)"));
bodyChildren.push(body("Correction: src/lib/rate-limit.ts — clientIpFromXff() takes the RIGHTMOST entry (the address appended by the trusted reverse proxy in front, per the Caddyfile deployment assumption documented in ADR-005); the failure map is swept and capped (default 5000 entries, evicting oldest). The limiter itself became a library so it is unit-testable and reusable. Known residual limitation, stated rather than hidden: with no proxy in front, the whole header is untrusted and all direct callers collapse toward one bucket; durable storage (Phase I) and a lockout policy remain open items. Tests: rate-limit.test.ts (seven cases including spoofed-rotation bounds and window expiry)."));

bodyChildren.push(h2("SEC5-SEC8 (LOW) and SEC7 (VERIFIED OK)"));
bodyChildren.push(body("SEC5: there is no CSRF token layer; SameSite=Lax is the current mitigation and the report says so honestly with a Phase C schedule — consistent, deferred. SEC6: a login timing side channel exists (no dummy verification when the user does not exist, enabling username enumeration), and the unauthenticated health endpoint exposes user and audit-log counts by design for monitoring — both listed in Section 12 for decision; .env was committed to git (it contains only DATABASE_URL, but the practice invites committing real secrets later) and is now untracked and ignored. SEC7 (verified OK): teachers cannot modify demands or administrative constraints — not through discipline but because zero write routes exist at all (verified by route inventory), and the object-level check in /api/overview correctly restricts a teacher to their own demands; session tokens are random 32-byte values stored only as sha256, revocable, HttpOnly, Secure in production. SEC8: Prisma logged every query in production too — now gated to development."));

// 7 ─ Architecture consistency
bodyChildren.push(h1("7. Architecture Consistency Findings"));
bodyChildren.push(h2("A1 (MEDIUM) — Verified contradictions between report, docs, and code"));
bodyChildren.push(body("Five concrete contradictions were confirmed. (a) The report, ADRs, and README all say 21 models; the schema has 24. (b) The report says the permission catalog has 24 permissions; rbac.ts has 23. (c) The schema header and report claim zod in the application layer is the single source of truth for String-encoded enums — the referenced file did not exist. (d) package.json contained next-auth and next-intl as dependencies while ADR-005 says No NextAuth dependency (avoided coupling) — neither is imported anywhere in src/. (e) PROGRESS claimed lint clean, but eslint reported 15 require() errors in the report-generation scripts at review time. Corrections: counts fixed in README/PROGRESS; src/lib/validation.ts created as the real single source; next-auth and next-intl removed (bun remove; verified no imports); .env untracked; eslint ignores added for one-off tooling so the lint-clean claim is true again (0 errors, 1 benign font warning that predates this review). The engineering report document itself is deliberately not rewritten — it is a Phase A reviewed artifact; this report supersedes its corrected claims, and docs/ARCHITECTURE.md records the deltas."));
bodyChildren.push(ref("scripts/report/content_arch.js:61 (21 models), content_design.js:85 (24 permissions), content_plan.js:34,46,81; docs/ARCHITECTURE.md ADR-005; package.json (pre-correction)"));
bodyChildren.push(h2("A2 (MEDIUM, documented) — Backup and restoration was claimed as implemented"));
bodyChildren.push(body("The report's section 5.3 states backup and restore to any previously published timetable version is implemented through the immutable Timetable rows plus the solver/audit trail. Nothing implements restore today: there is no restore operation, and Timetable rows are schema, not capability. This is an honesty defect in the report, not a code defect; the roadmap's Phase I acceptance criterion (restore drill recovers a published version end-to-end) remains the correct place to earn that claim. No code change was made; the claim is corrected here and in the repo-side docs."));
bodyChildren.push(ref("scripts/report/content_arch.js:77"));
bodyChildren.push(h2("A3 (MEDIUM) — One validation and authorization path for every timetable mutation"));
bodyChildren.push(body("No timetable mutation APIs exist yet, so the rule every mutation uses the same validation and authorization could not be violated yet — but also could not be honored. The pattern is now structural: route-guards (ADR-013) for authorization, validateTimetableLessons (ADR-010/011) for validation inside the transaction contract. Phase C reviewers should reject any new write route that bypasses either."));
bodyChildren.push(h2("A4 (LOW) — Scaffold leftovers"));
bodyChildren.push(body("src/app/api/route.ts was a leftover Hello, world! scaffold route — removed (with a hygiene test asserting its absence). examples/, mini-services/, and the tests/*.sh runtime-build scripts are template scaffolding whose cleanup is queued as a human decision in Section 12 (they are harmless but blur what is project code)."));

// 8 ─ i18n
bodyChildren.push(h1("8. Arabic and Internationalization"));
bodyChildren.push(h2("I1 (VERIFIED OK, with two cosmetic notes)"));
bodyChildren.push(body("The review checked the actual rendering behavior rather than claims. Direction is server-side: the locale cookie drives <html lang dir> in the root layout, verified in the earlier Phase B browser checks and re-inspected now (src/app/layout.tsx:28). Mixed-direction teacher text is isolated with <bdi> exactly as ADR-006 claims — confirmed at app-shell.tsx:533 (admin demands sample), 637 (teacher's own demand original text) and 639 (admin comment), with a CSS rule for bdi in globals.css. Numerals and dates are locale-aware through Intl.NumberFormat and Intl.DateTimeFormat with ar-EG/en-GB (app-shell.tsx:98-104), so Arabic-Indic numerals appear in Arabic and Latin numerals in English. Login inputs are dir=ltr inside the RTL form, which is correct for usernames and passwords."));
bodyChildren.push(body("Two cosmetic notes, not corrected: the login footer mixes a Latin year with an Arabic string in one line (login-screen.tsx:172), and the dictionary fallback t() returns the raw key on a missing translation at runtime — acceptable because the type system makes the English dictionary mirror the Arabic one at compile time. No defect found in RTL/LTR behavior, mixed-direction text handling, date formatting, numerals, or typography (IBM Plex Sans Arabic loads from CDN with a local fallback)."));

// 9 ─ Corrections and tests
bodyChildren.push(h1("9. Corrections and Reproducing Tests"));
bodyChildren.push(body("Fourteen corrections were applied. The table maps every correction to its reproducing test and current status; the suite runs with bun test tests/review/ (59 tests, 0 failures across 8 files) and the two Python experiments run to exit code 0. Per the review instruction, no correction is claimed complete without its test passing — the run outputs are in Section 13."));
bodyChildren.push(keepNextTitle("Table 2. Corrections and their reproducing tests"));
const corrections = [
  ["#", "Correction", "Reproducing test (status)", "Files"],
  ["1", "Canonical scheduling semantics: weekly periods vs sessions vs blocks; periodIndex = Period.orderIndex; sums rule; break contiguity; collision rule; lock rule", "scheduling-semantics.test.ts (18 assertions, pass)", "src/lib/scheduling/semantics.ts (new)"],
  ["2", "Block-aware CP-SAT experiment with seeded break structure + independent validator + break-crossing rejection", "scripts/cpsat_experiment.py Experiment 1b (exit 0, validator PASS)", "scripts/cpsat_experiment.py"],
  ["3", "Fairness lexicographic hierarchy (L0 feasibility, L1 min-max normalized penalty, L2 weighted sum, L3 determinism)", "scripts/cpsat_experiment.py Experiment 4 (exit 0: 1.0 -> 0.5)", "scripts/cpsat_experiment.py; ADR-011"],
  ["4", "Timetable scopeKey unique replaces NULL-dodging 5-column unique", "guards-db.integration.test.ts (P2002 on duplicate CLASS version)", "prisma/schema.prisma:465,482; validation.ts"],
  ["5", "School FKs for AcademicYear + Room (Restrict)", "guards-db.integration.test.ts (P2003 on bogus schoolId, both models)", "prisma/schema.prisma:141,287"],
  ["6", "RBAC applied: route-guards used by /api/overview; dead requirePermission removed", "guards-db.integration.test.ts (401/403/allow with real sessions)", "src/lib/route-guards.ts (new); overview route"],
  ["7", "Demo credentials gated (UI + seed)", "demo-accounts.test.ts (prod hidden; seed refuses; both overrides)", "src/lib/demo-accounts.ts (new); login-screen; seed.ts"],
  ["8", "Async scrypt at OWASP N=2^17 with legacy-hash compatibility", "password.test.ts (roundtrip; legacy N=16384 verifies; malformed safe)", "src/lib/auth/password.ts; login route"],
  ["9", "Rate limiter: rightmost XFF key + map sweeping + extracted library", "rate-limit.test.ts (7 cases)", "src/lib/rate-limit.ts (new); login route"],
  ["10", "Audit fail-closed critical events", "audit.test.ts (critical throws; non-critical silent)", "src/lib/audit.ts; login/logout routes"],
  ["11", "zod single source of truth actually created (enums, scopeKey, block policy)", "validation.test.ts (enums, scopeKey, block caps)", "src/lib/validation.ts (new)"],
  ["12", "Removed scaffold route, unused next-auth/next-intl, .env untracked", "repo-hygiene.test.ts (static assertions)", "package.json; .gitignore; git index"],
  ["13", "Prisma query logging gated to development", "repo-hygiene.test.ts (module exists) + smoke test (server healthy)", "src/lib/db.ts"],
  ["14", "Docs reconciled: 24 models / 23 permissions, lint claim restored, ADR-010..013, review log", "bun run lint (0 errors); PROGRESS.md review section", "README.md; docs/ARCHITECTURE.md; docs/PROGRESS.md"],
];
bodyChildren.push(table([500, 5100, 2600, 2200], corrections.map((row, idx) => idx === 0
  ? headerRow(row)
  : new TableRow({ cantSplit: true, children: row.map((t) => cell(t, { size: 18 })) }))));

// 10 ─ ADRs
bodyChildren.push(h1("10. Updated Architecture Decision Records"));
bodyChildren.push(body("Four ADRs were added and two amended; the operative content is below, and the full text lives in docs/ARCHITECTURE.md. These supersede the corresponding wording in the Phase A engineering report where they conflict (the fairness objective wording in report section 8.4 and the single-objective claim in section 8.4; the restore-is-implemented claim in section 5.3 is corrected by this review's finding A2 rather than by an ADR)."));
bodyChildren.push(h2("ADR-010 — Timetable version identity and concurrency-safe mutations"));
bodyChildren.push(body("Version identity is the non-null canonical scopeKey (SCHOOL, GRADE:<id>, CLASS:<id>) under @@unique([academicYearId, scopeKey, versionLabel]); never rely on nullable columns in multi-column uniques (NULLs are distinct on both SQLite and PostgreSQL). Every timetable mutation runs inside a transaction with unique constraints as serialization guards and validateTimetableLessons() before commit; slot collision prevention is validator-enforced with a PostgreSQL EXCLUDE constraint planned for the production migration; the (timetableId, dayIndex, periodIndex) index is performance-only."));
bodyChildren.push(h2("ADR-011 — Canonical scheduling semantics and optimization hierarchy"));
bodyChildren.push(body("The seven rules of src/lib/scheduling/semantics.ts are normative: weekly required periods are per-assignment period counts; a lesson session is one row spanning length consecutive teaching periods; sums of lengths equal weeklyLessonsApproved; blocks are capped at 4 and by subject/assignment policy; blocks never cover breaks, gaps, or non-consecutive orderIndexes; slots are collision-free per class/teacher/room; locked lessons are excluded from regeneration scope and must reappear verbatim. The optimization hierarchy is lexicographic — L0 feasibility, L1 min-max normalized teacher penalty, L2 weighted soft sum subject to the L1 optimum, L3 fixed recorded solver parameters — and hard constraints are model constraints and validator errors, never objective terms."));
bodyChildren.push(h2("ADR-012 — Audit: append-only plus fail-closed critical events"));
bodyChildren.push(body("AuditLog remains insert-only in application code (enforced by the repo hygiene test); PostgreSQL production adds REVOKE UPDATE/DELETE and/or triggers. Auth audit events are critical: a failed audit write fails the request instead of silently losing the record; non-critical events remain fire-and-forget."));
bodyChildren.push(h2("ADR-013 — Authorization entrypoint"));
bodyChildren.push(body("src/lib/route-guards.ts applies the rbac.ts permission matrix for every authenticated route; every timetable mutation follows the same authorization (guards) and validation (ADR-010 validator) path. New write routes that bypass the guards are review-rejected."));
bodyChildren.push(h2("Amendments"));
bodyChildren.push(body("ADR-004 gains the engine behavioral test matrix (Section 11) as a Phase C gate. ADR-005 gains the OWASP scrypt parameters with async parameter-aware verification, the rightmost-XFF rate-limit keying with its trusted-proxy assumption, and demo-credential env-gating; the NextAuth coupling note is now literally true (dependency removed)."));

// 11 ─ SQLite vs PostgreSQL matrix
bodyChildren.push(h1("11. SQLite vs PostgreSQL Behavioral Test Matrix"));
bodyChildren.push(body("These are the engine differences the review confirmed as relevant; the Phase C API test suite must run both engines green before any write API ships (the sandbox runs SQLite; a PostgreSQL instance must be provisioned for CI at that point)."));
bodyChildren.push(keepNextTitle("Table 3. Behavioral differences requiring tests"));
bodyChildren.push(table([2800, 3300, 3300], [
  headerRow(["Behavior", "SQLite (sandbox) — verified", "PostgreSQL (target) — required test"]),
  new TableRow({ cantSplit: true, children: [
    cell("NULLs inside UNIQUE indexes"),
    cell("Distinct — duplicates insertable (reproduced pre-fix)"),
    cell("Distinct — same; scopeKey unique already guards it; assert P2002 on both engines"),
  ] }),
  new TableRow({ cantSplit: true, children: [
    cell("Write concurrency"),
    cell("Single writer serialized; busy timeouts"),
    cell("MVCC — unique-violation retries and transaction-scope tests required"),
  ] }),
  new TableRow({ cantSplit: true, children: [
    cell("Constraint enforcement"),
    cell("FKs enforced per connection (verified in db push output)"),
    cell("Same via prisma migrate; plus EXCLUDE constraint for slot collisions (SQLite has no equivalent)"),
  ] }),
  new TableRow({ cantSplit: true, children: [
    cell("String-encoded enums/JSON"),
    cell("TEXT + zod validation (validation.ts)"),
    cell("Native ENUMs and jsonb per documented deltas; roundtrip of payloads required"),
  ] }),
  new TableRow({ cantSplit: true, children: [
    cell("DateTime storage"),
    cell("Text ISO with millisecond precision"),
    cell("timestamptz microsecond precision — boundary-date tests per academic year"),
  ] }),
  new TableRow({ cantSplit: true, children: [
    cell("Collation / case sensitivity"),
    cell("BINARY — case-sensitive ASCII"),
    cell("Collation-dependent; username/email uniqueness case behavior must be pinned"),
  ] }),
]));

// 12 ─ Unresolved questions
bodyChildren.push(h1("12. Unresolved Questions Requiring Human Decisions"));
bodyChildren.push(body("These are decisions the review deliberately did not make unilaterally. Each has a recommendation, but they require product or deployment owners."));
const uq = [
  ["1", "CSRF strategy: add a token-based layer with the first Phase C admin forms, or accept SameSite=Lax as sufficient for a single-school intranet?", "Recommend: token layer with Phase C (already scheduled in the report)"],
  ["2", "Approve PostgreSQL migration items: EXCLUDE constraint for slot collisions, REVOKE UPDATE/DELETE on AuditLog, partial unique index for single current academic year?", "Recommend: all three, as one reviewed Phase C migration"],
  ["3", "Soft-reference FK policy for the seven dangling-reference columns (publishedById, requestedById, approvedById/revokedById, homeroomTeacherId, defaultRoomId, required/preferredRoomId, copiedFromId): real FK with Restrict, SetNull, or validate-at-write?", "Recommend: FK+SetNull for actor refs (history preserved in audit), Restrict for requiredRoomId, validate-at-write for preferences"],
  ["4", "Health endpoint: is unauthenticated exposure of user/audit counts acceptable for monitoring, or should it sit behind the reverse proxy / require auth?", "Recommend: keep unauthenticated but move counts behind a verbose flag"],
  ["5", "Production bootstrap: allow AXIOM_DEMO_SEED=1 with forced password reset on first login, or require an env-provided admin password flow with no demo users at all?", "Recommend: env-provided bootstrap password only"],
  ["6", "Session policy: rotate on privilege-sensitive actions, absolute vs idle expiry (currently fixed 8h), and a server-side sweep for expired sessions?", "Recommend: rotation + sweep with Phase I hardening"],
  ["7", "Durable rate-limit store (DB or Redis) and account lockout policy — schedule before Phase C write APIs or with Phase I?", "Recommend: in-memory is acceptable until Phase C exposes write APIs, then DB-backed"],
  ["8", "Login timing equalization (dummy scrypt when the user does not exist) — implement now or fold into the Phase I lockout work?", "Recommend: fold into Phase I"],
  ["9", "Repository scaffolding: remove examples/, mini-services/, and the runtime-build shell scripts, or keep them as sandbox tooling?", "Recommend: remove or move out of the application repository"],
  ["10", "Phase E design sign-off for the assumption-core-to-administrative-language mapping contract (C3) and the exact soft-penalty weights for L2.", "Recommend: sign off during the Phase E design review with the fairness report format"],
];
bodyChildren.push(table([500, 7500, 2500], uq.map((row, idx) => idx === 0
  ? headerRow(row)
  : new TableRow({ cantSplit: true, children: row.map((t) => cell(t, { size: 18 })) }))));

// 13 ─ Verification evidence
bodyChildren.push(h1("13. Verification Evidence"));
bodyChildren.push(body("All commands were executed in the sandbox on 26 November 2026; outputs below are excerpts, complete transcripts are stored with the project (scripts/cpsat_experiment_output.txt, dev server log)."));
bodyChildren.push(codeNote("bun test tests/review/"));
bodyChildren.push(codeNote("  59 pass / 0 fail / 108 expect() calls / 8 files"));
bodyChildren.push(codeNote("python3 scripts/cpsat_experiment.py (exit 0)"));
bodyChildren.push(codeNote("  EXPERIMENT 1: independent validation: PASS"));
bodyChildren.push(codeNote("  EXPERIMENT 1b: block-aware: independent validation: PASS"));
bodyChildren.push(codeNote("  weekly periods placed=24 (sum of block lengths)"));
bodyChildren.push(codeNote("  validator rejects break-crossing block: YES"));
bodyChildren.push(codeNote("  EXPERIMENT 2: 1-worker and 8-worker: DETERMINISTIC (1 distinct solution x3 runs)"));
bodyChildren.push(codeNote("  EXPERIMENT 3: sufficient_assumptions=[lesson_0_required, lesson_2_required]"));
bodyChildren.push(codeNote("  EXPERIMENT 4: naive max=1.0 vs lexicographic max=0.5 — fairness improvement verified: YES"));
bodyChildren.push(codeNote("bun run lint: 0 errors, 1 pre-existing benign font warning"));
bodyChildren.push(body("Live smoke test against the running dev server after all corrections (the seeded accounts still log in, proving legacy-hash compatibility on the live path): health check returned 200 with counts (12 teachers, 9 subjects, 3 grades, 6 classes, 9 rooms, 54 assignments, 4 users); sysadmin and ahmed.t logins returned 200 — note ahmed.t's stored hash predates the parameter change and still verifies; the teacher's /api/overview response contains their own demands and no assignment snapshot or audit rows; unauthenticated /api/overview returns 401; logout returns ok:true; the audit table shows the new auth.login rows, one carrying ip=198.51.100.7 captured from an x-forwarded-for test header — the rightmost-entry keying working live. The SQLite master table was inspected and shows the new unique index (Timetable_academicYearId_scopeKey_versionLabel_key) and the two School foreign keys with ON DELETE RESTRICT."));

// 14 ─ Conclusion
bodyChildren.push(h1("14. Conclusion and Phase C Readiness"));
bodyChildren.push(body("Phase B's implementation is substantially honest: the parts that exist are real, the parts that do not are labeled as not existing, and the earlier verification work (engine suitability, determinism, infeasibility explanation, seeded data, authentication basics, RTL/i18n) re-verified cleanly. The defects found are the kind Phase B was always going to carry into a review: guarantees that were claimed in prose but not held in code (a unique constraint that never fired, an RBAC matrix no route consulted, demo credentials with no production gate, block semantics never exercised, a fairness objective without precise mathematics) plus one genuine data-integrity bug class (NULLs in unique indexes) that behaves identically on the production engine."));
bodyChildren.push(body("With the fourteen corrections and their 59 passing tests, the foundation now carries its guarantees in code and schema rather than in comments: the scheduling semantics are canonical and machine-checked, the timetable version identity is actually unique, authorization flows through one guard module, security parameters meet OWASP guidance with migration-safe legacy compatibility, audit failures on security events fail closed, and the optimization hierarchy is stated precisely and verified on a minimal instance. The unresolved questions in Section 12 are the honest residue — decisions with recommendations awaiting an owner, none of which block Phase C from starting on the corrected base. The review stops here as instructed: Phase C has not been begun."));

// ═════════════════════════════════════════════════════════════════════════
// DOCUMENT ASSEMBLY
// ═════════════════════════════════════════════════════════════════════════
const footer = new Footer({
  children: [new Paragraph({
    alignment: AlignmentType.CENTER,
    children: [new TextRun({ children: [PageNumber.CURRENT], size: 18, color: "888888" })],
  })],
});
const header = new Header({
  children: [new Paragraph({
    alignment: AlignmentType.RIGHT,
    border: { bottom: { style: BorderStyle.SINGLE, size: 2, color: P.table.innerLine, space: 4 } },
    children: [new TextRun({
      text: "AXIOM — Phase B Architecture Review", size: 16, color: "888888",
      font: { ascii: "Times New Roman", eastAsia: "SimSun" },
    })],
  })],
});

const doc = new Document({
  creator: "AXIOM engineering",
  title: "AXIOM — Phase B Architecture Review and Correction Report",
  styles: {
    default: {
      document: {
        run: { font: { ascii: "Times New Roman", eastAsia: "SimSun" }, size: 22, color: "000000" },
        paragraph: { spacing: { line: 312 } },
      },
    },
  },
  sections: [
    // ── cover section ──
    {
      properties: {
        page: { size: { width: 11906, height: 16838 }, margin: { top: 0, bottom: 0, left: 0, right: 0 } },
      },
      children: buildCoverR1({
        englishLabel: "PHASE B ARCHITECTURE REVIEW",
        title: "AXIOM Phase B Review",
        subtitle: "Findings, corrections, and updated architecture decisions before Phase C",
        metaLines: [
          "Scope: implementation, Prisma schema, seed, auth, RBAC, audit, CP-SAT experiments",
          "Register: 0 critical / 7 high / 12 medium / 8 low findings",
          "Corrections: 14 applied / 59 reproducing tests green",
          "Date: 26 November 2026 (Africa/Cairo)",
        ],
        footerLeft: "AXIOM — School Timetable Management Platform",
        footerRight: "Phase B Review",
      }),
    },
    // ── TOC section ──
    {
      properties: {
        type: SectionType.NEXT_PAGE,
        page: {
          size: { width: 11906, height: 16838 },
          margin: { top: 1440, bottom: 1440, left: 1701, right: 1417 },
        },
      },
      children: [
        new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { before: 480, after: 360 },
          children: [new TextRun({
            text: "Table of Contents", bold: true, size: 32,
            font: { eastAsia: "SimHei", ascii: "Times New Roman" },
          })],
        }),
        new TableOfContents("Table of Contents", { hyperlink: true, headingStyleRange: "1-3" }),
        new Paragraph({
          spacing: { before: 200 },
          children: [new TextRun({
            text: "Note: this table of contents is generated via field codes. To refresh page numbers after editing, right-click it and choose Update Field.",
            italics: true, size: 18, color: "888888",
          })],
        }),
      ],
    },
    // ── body section ──
    {
      properties: {
        type: SectionType.NEXT_PAGE,
        page: {
          size: { width: 11906, height: 16838 },
          margin: { top: 1440, bottom: 1440, left: 1701, right: 1417 },
          pageNumbers: { start: 1, formatType: NumberFormat.DECIMAL },
        },
      },
      headers: { default: header },
      footers: { default: footer },
      children: bodyChildren,
    },
  ],
});

Packer.toBuffer(doc).then((buf) => {
  fs.writeFileSync("/home/z/my-project/download/AXIOM_PhaseB_Review_Report.docx", buf);
  console.log("written:", buf.length, "bytes");
});
