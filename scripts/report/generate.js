// AXIOM Engineering Report — main assembly (docx skill: R1 cover, DM-1 palette,
// 3-section structure: cover / front matter (TOC, Roman) / body (Arabic)).
const {
  Document, Packer, Paragraph, TextRun, Header, Footer, PageNumber,
  AlignmentType, HeadingLevel, NumberFormat, SectionType, TableOfContents,
  PageBreak, LevelFormat,
} = require("docx");
const fs = require("fs");

const { P, FONT, h1, h2, para, bullet } = require("./helpers");
const { buildCoverR1 } = require("./cover");
const { researchSection } = require("./content_research");
const { architectureSection, technologySection, databaseSection } = require("./content_arch");
const { apiSection, securitySection, schedulingSection, arabicUxSection } = require("./content_design");
const { roadmapSection, phaseBSection, conclusionSection, appendixSection } = require("./content_plan");

// ── Executive summary ────────────────────────────────────────────────────────
function executiveSummary() {
  const c = [];
  c.push(h1("1. Executive Summary"));
  c.push(para([
    { text: "AXIOM is a production-oriented school timetable management platform for a single Egyptian school per installation: Arabic-first with complete RTL support, English as a secondary language, Sunday\u2013Thursday school days by default, and every structural aspect (days, periods, breaks, academic years, grades, classes, subjects, teachers, rooms) configurable by administrators. This report delivers the pre-implementation research with cited sources, the system architecture, the technology and database designs, the API and MCP tool contracts, the security and privacy design, the scheduling engine design, an Arabic-first UX architecture, a phased roadmap with acceptance criteria, and \u2014 as required \u2014 a runnable Phase B skeleton in the accompanying repository, together with an exact account of what that skeleton does and does not do." },
  ]));
  c.push(para([
    { text: "Headline technical decisions, each with evidence: ", bold: true },
    { text: "(1) the scheduling engine is Google OR-Tools CP-SAT, executed in a separate Python service \u2014 selected after comparison with Timefold, FET, and custom heuristics, and verified in this sandbox by three experiments: a full small-school instance solved to OPTIMAL in 0.112 s with all hard constraints re-validated by an independent checker; determinism observed across repeated single- and multi-worker runs on OR-Tools 9.15; and the assumptions mechanism returning a sufficient core ([lesson_0_required, lesson_2_required]) that explains infeasibility instead of failing silently. (2) The application is a Next.js 16 modular monolith with domain modules, deliberately avoiding premature microservices. (3) The AI layer interprets teacher demands and explains conflicts but never constructs timetables and never bypasses constraints; it integrates through an MCP server whose tools are permission-gated and audited \u2014 consistent with the MCP specification\u2019s own warning that tool annotations are untrustworthy as a security boundary." },
  ]));
  c.push(para([
    { text: "The Phase B skeleton delivered in the repository is real and tested: a 21-model database schema migrated and seeded with an Egyptian demo school; scrypt-based authentication with opaque revocable sessions; a backend-enforced RBAC matrix; an append-only audit trail already recording live login events; an Arabic-default RTL/LTR interface whose direction switch was verified in-browser; and a health probe reporting application, database, and data counts. Phase C\u2013H functionality (configuration write APIs, demand review, the solver service, the timetable editor, publishing, QR pages, notifications, exports, Android packaging) is intentionally not implemented yet; Section 11 lists each gap and the phase that owns it, and Section 12 names the next milestone with acceptance criteria." },
  ]));
  return c;
}

// ── Cover config (R1, DM-1 Deep Cyan) ───────────────────────────────────────
const coverConfig = {
  title: "AXIOM School Timetable Management Platform",
  subtitle: "Research, architecture, and the Phase B foundation \u2014 Arabic-first scheduling, without the chaos",
  englishLabel: "ENGINEERING REPORT",
  metaLines: [
    "Deliverable: research \u00b7 architecture \u00b7 database \u00b7 API/MCP \u00b7 security \u00b7 Phase B skeleton",
    "Deployment model: single school (Egypt) \u00b7 Sunday\u2013Thursday default week",
    "Scheduling engine: Google OR-Tools CP-SAT \u2014 verified experimentally in sandbox",
    "Prepared 26 November 2026 \u00b7 Version 0.1.0-phaseB",
  ],
  footerLeft: "AXIOM Engineering Report",
  footerRight: "Internal working document",
  palette: { bg: P.bg, accent: P.accent, ...P.cover },
};

// ── Footers (distinct colors as post-processing markers: 807060=Roman, 808080=Arabic) ──
const romanFooter = new Footer({
  children: [new Paragraph({
    alignment: AlignmentType.CENTER,
    children: [new TextRun({ children: [PageNumber.CURRENT], size: 18, color: "807060", font: FONT })],
  })],
});
const arabicFooter = new Footer({
  children: [new Paragraph({
    alignment: AlignmentType.CENTER,
    children: [new TextRun({ children: [PageNumber.CURRENT], size: 18, color: "808080", font: FONT })],
  })],
});

const bodyHeader = new Header({
  children: [new Paragraph({
    alignment: AlignmentType.CENTER,
    children: [new TextRun({ text: "AXIOM \u2014 Engineering Report (Phase A/B)", size: 18, color: "888888", font: FONT })],
  })],
});

// ── Front matter: TOC ───────────────────────────────────────────────────────
const frontMatter = [
  new Paragraph({
    alignment: AlignmentType.CENTER,
    spacing: { before: 480, after: 360 },
    children: [new TextRun({ text: "Table of Contents", bold: true, size: 32, font: FONT, color: P.primary })],
  }),
  new TableOfContents("Table of Contents", { hyperlink: true, headingStyleRange: "1-3" }),
  new Paragraph({
    spacing: { before: 200 },
    children: [new TextRun({
      text: "Note: this Table of Contents is generated via field codes. After editing, right-click it and select \u201cUpdate Field\u201d to refresh page numbers.",
      italics: true, size: 18, color: "888888", font: FONT,
    })],
  }),
];

// ── Body content ─────────────────────────────────────────────────────────────
const body = [
  ...executiveSummary(),
  ...researchSection(),
  ...architectureSection(),
  ...technologySection(),
  ...databaseSection(),
  ...apiSection(),
  ...securitySection(),
  ...schedulingSection(),
  ...arabicUxSection(),
  ...roadmapSection(),
  ...phaseBSection(),
  ...conclusionSection(),
  ...appendixSection(),
];

const pgSize = { width: 11906, height: 16838 };
const pgMargin = { top: 1440, bottom: 1440, left: 1701, right: 1417 };

const doc = new Document({
  features: { updateFields: true },
  styles: {
    default: {
      document: {
        run: { font: FONT, size: 24, color: P.body },
        paragraph: { spacing: { line: 312 } },
      },
      heading1: {
        run: { font: FONT, size: 32, bold: true, color: P.primary },
        paragraph: { spacing: { before: 400, after: 180, line: 312 }, outlineLevel: 0 },
      },
      heading2: {
        run: { font: FONT, size: 28, bold: true, color: P.primary },
        paragraph: { spacing: { before: 280, after: 140, line: 312 }, outlineLevel: 1 },
      },
      heading3: {
        run: { font: FONT, size: 24, bold: true, color: P.primary },
        paragraph: { spacing: { before: 220, after: 110, line: 312 }, outlineLevel: 2 },
      },
    },
  },
  sections: [
    { // Section 1 — cover, margin 0, no header/footer
      properties: { page: { size: pgSize, margin: { top: 0, bottom: 0, left: 0, right: 0 } } },
      children: buildCoverR1(coverConfig),
    },
    { // Section 2 — front matter (TOC), Roman numerals
      properties: {
        type: SectionType.NEXT_PAGE,
        page: { size: pgSize, margin: pgMargin, pageNumbers: { start: 1, formatType: NumberFormat.UPPER_ROMAN } },
      },
      footers: { default: romanFooter },
      children: frontMatter,
    },
    { // Section 3 — body, Arabic numerals restarting at 1
      properties: {
        type: SectionType.NEXT_PAGE,
        page: { size: pgSize, margin: pgMargin, pageNumbers: { start: 1, formatType: NumberFormat.DECIMAL } },
      },
      headers: { default: bodyHeader },
      footers: { default: arabicFooter },
      children: body,
    },
  ],
});

const OUT = "/home/z/my-project/download/AXIOM_Engineering_Report.docx";
Packer.toBuffer(doc).then((buf) => {
  fs.writeFileSync(OUT, buf);
  console.log("WROTE", OUT, (buf.length / 1024).toFixed(0) + " KB");
});
