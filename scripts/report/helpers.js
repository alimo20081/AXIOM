// AXIOM report — shared builders (docx-js). English engineering report.
// Palette DM-1 (Deep Cyan) per docx skill design-system (tech/AI report).
const {
  Paragraph, TextRun, Table, TableRow, TableCell, ImageRun,
  AlignmentType, HeadingLevel, WidthType, BorderStyle, ShadingType,
} = require("docx");
const fs = require("fs");

const P = {
  bg: "162235", accent: "37DCF2",
  cover: { titleColor: "FFFFFF", subtitleColor: "B0B8C0", metaColor: "90989F", footerColor: "687078" },
  table: { headerBg: "1B6B7A", headerText: "FFFFFF", accentLine: "1B6B7A", innerLine: "C8DDE2", surface: "EDF3F5" },
  primary: "162235", body: "000000", secondary: "506070",
};

const FONT = { ascii: "Times New Roman", hAnsi: "Times New Roman", eastAsia: "Times New Roman" };
const FONT_AR = { ascii: "Times New Roman", hAnsi: "Times New Roman", cs: "IBM Plex Sans Arabic", eastAsia: "Times New Roman" };

function safeText(v, ph) {
  if (v === undefined || v === null || v === "" || String(v) === "NaN" || String(v) === "undefined") {
    return ph || "\u3010value\u3011";
  }
  return String(v);
}

function h1(text) {
  return new Paragraph({
    heading: HeadingLevel.HEADING_1, keepNext: true,
    spacing: { before: 400, after: 180, line: 312 },
    children: [new TextRun({ text, bold: true, color: P.primary, font: FONT, size: 32 })],
  });
}
function h2(text) {
  return new Paragraph({
    heading: HeadingLevel.HEADING_2, keepNext: true,
    spacing: { before: 280, after: 140, line: 312 },
    children: [new TextRun({ text, bold: true, color: P.primary, font: FONT, size: 28 })],
  });
}
function h3(text) {
  return new Paragraph({
    heading: HeadingLevel.HEADING_3, keepNext: true,
    spacing: { before: 220, after: 110, line: 312 },
    children: [new TextRun({ text, bold: true, color: P.primary, font: FONT, size: 24 })],
  });
}

// body paragraph — English report: justified, no CJK indent, 1.3x spacing
function para(text, opts = {}) {
  const runs = Array.isArray(text)
    ? text.map((r) => new TextRun({
        text: r.text, bold: !!r.bold, italics: !!r.italics,
        size: r.size || 24, color: r.color || P.body, font: r.arabic ? FONT_AR : FONT,
        superScript: !!r.sup,
      }))
    : [new TextRun({ text, size: 24, color: P.body, font: FONT })];
  return new Paragraph({
    alignment: opts.align || AlignmentType.JUSTIFIED,
    spacing: { after: opts.after ?? 120, line: 312 },
    children: runs,
  });
}
function bullet(text) {
  return new Paragraph({
    bullet: { level: 0 },
    alignment: AlignmentType.LEFT,
    spacing: { after: 80, line: 312 },
    children: [new TextRun({ text, size: 24, color: P.body, font: FONT })],
  });
}

// generic data table with header row (Horizontal-Only style, DM-1 tokens)
function dataTable(caption, headers, rows, widths) {
  const out = [];
  if (caption) {
    out.push(new Paragraph({
      keepNext: true, spacing: { before: 160, after: 80, line: 312 },
      children: [new TextRun({ text: caption, bold: true, size: 21, color: P.primary, font: FONT })],
    }));
  }
  const colWidths = widths || headers.map(() => Math.floor(100 / headers.length));
  const mkCell = (text, isHeader, w) => new TableCell({
    width: { size: w, type: WidthType.PERCENTAGE },
    shading: isHeader ? { type: ShadingType.CLEAR, fill: P.table.headerBg } : undefined,
    margins: { top: 60, bottom: 60, left: 110, right: 110 },
    children: [new Paragraph({
      alignment: AlignmentType.LEFT,
      spacing: { line: 276 },
      children: [new TextRun({
        text: safeText(text, "\u2014"), bold: !!isHeader, size: isHeader ? 20 : 19,
        color: isHeader ? P.table.headerText : P.body, font: FONT,
      })],
    })],
  });
  out.push(new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: {
      top: { style: BorderStyle.SINGLE, size: 4, color: P.table.accentLine },
      bottom: { style: BorderStyle.SINGLE, size: 4, color: P.table.accentLine },
      left: { style: BorderStyle.NONE }, right: { style: BorderStyle.NONE },
      insideHorizontal: { style: BorderStyle.SINGLE, size: 1, color: P.table.innerLine },
      insideVertical: { style: BorderStyle.NONE },
    },
    rows: [
      new TableRow({
        tableHeader: true, cantSplit: true,
        children: headers.map((t, i) => mkCell(t, true, colWidths[i])),
      }),
      ...rows.map((r) => new TableRow({
        cantSplit: true,
        children: r.map((t, i) => mkCell(t, false, colWidths[i])),
      })),
    ],
  }));
  return out;
}

// PNG dimensions from IHDR (no external deps)
function pngSize(buf) {
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

let figN = 0;
function figure(path, captionText, displayWidth = 580) {
  figN += 1;
  const buf = fs.readFileSync(path);
  const { width, height } = pngSize(buf);
  const h = Math.round(displayWidth * (height / width));
  return [
    new Paragraph({
      alignment: AlignmentType.CENTER, keepNext: true,
      spacing: { before: 160, after: 60 },
      children: [new ImageRun({ data: buf, transformation: { width: displayWidth, height: h }, type: "png" })],
    }),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 200, line: 312 },
      children: [new TextRun({ text: `Figure ${figN}: ${captionText}`, italics: true, size: 20, color: P.secondary, font: FONT })],
    }),
  ];
}

// source reference marker
function src(n) { return { text: ` [S${n}]`, size: 24, color: "1B6B7A", bold: false }; }

module.exports = { P, FONT, FONT_AR, safeText, h1, h2, h3, para, bullet, dataTable, figure, pngSize, src };
