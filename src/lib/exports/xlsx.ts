// AXIOM — XLSX export (Wave 3, Phase I).
// exceljs workbook from export grids: one sheet per grid, RTL sheet view
// for Arabic, subject colors as cell fills, merged multi-period cells.
import ExcelJS from "exceljs";
import type { ExportGrid } from "./data";

export async function exportXlsxBytes(grids: ExportGrid[]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "AXIOM";
  for (let gi = 0; gi < grids.length; gi++) {
    const grid = grids[gi];
    const sheetName = (grid.title.replace(/[\\/?*[\]:]/g, " ").trim() || `Sheet ${gi + 1}`).slice(0, 31);
    const ws = wb.addWorksheet(sheetName, {
      views: grid.locale === "ar" ? [{ rightToLeft: true }] : [{ rightToLeft: false }],
    });

    // title + subtitle rows
    const titleRow = ws.addRow([grid.title]);
    titleRow.font = { bold: true, size: 14 };
    ws.addRow([grid.subtitle]).font = { size: 10, color: { argb: "FF475569" } };
    ws.addRow([]);

    // header: periods column + weekdays
    const header = ws.addRow([
      grid.locale === "ar" ? "الحصة" : "Period",
      ...grid.weekdays,
    ]);
    header.font = { bold: true };
    header.eachCell((cell) => {
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE2E8F0" } };
      cell.alignment = { horizontal: "center", vertical: "middle" };
    });

    const dayCount = grid.weekdays.length;
    const byCell = new Map<string, (typeof grid.lessons)[number]>();
    for (const l of grid.lessons) {
      for (let k = 0; k < l.length; k++) {
        byCell.set(`${l.dayIndex}:${l.periodIndex + k}`, l);
      }
    }
    const mergeRequests: Array<{ from: { r: number; c: number }; to: { r: number; c: number } }> = [];

    for (const p of grid.periods) {
      const rowIndex = ws.rowCount + 1;
      if (p.isBreak) {
        const row = ws.addRow([`${p.nameAr} / ${p.nameEn}`]);
        row.font = { bold: true, size: 9, color: { argb: "FF64748B" } };
        for (let c = 2; c <= dayCount + 1; c++) {
          row.getCell(c).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF1F5F9" } };
        }
        continue;
      }
      const row = ws.addRow([`${p.orderIndex}  ${p.startTime}–${p.endTime}`]);
      row.font = { bold: true, size: 9 };
      row.getCell(1).alignment = { horizontal: "center", vertical: "middle" };
      for (let dayIndex = 0; dayIndex < dayCount; dayIndex++) {
        const col = dayIndex + 2; // 1-based after period col
        const lesson = byCell.get(`${dayIndex}:${p.orderIndex}`);
        const cell = row.getCell(col);
        if (!lesson) {
          cell.value = "—";
          cell.alignment = { horizontal: "center", vertical: "middle" };
          cell.font = { color: { argb: "FF94A3B8" }, size: 9 };
          continue;
        }
        const label = grid.locale === "ar" ? lesson.subjectAr : lesson.subjectEn;
        const extra: string[] = [];
        if (lesson.length > 1 && lesson.periodIndex === p.orderIndex) {
          extra.push(grid.locale === "ar" ? `${lesson.length} حصص` : `${lesson.length} periods`);
        }
        if (lesson.roomCode) extra.push(lesson.roomCode);
        if (grid.lessons.length > 0 && lesson.classAr && grid.title.startsWith("جدول المعلم")) {
          extra.push(grid.locale === "ar" ? lesson.classAr ?? "" : lesson.classEn ?? "");
        }
        cell.value = extra.length > 0 ? `${label}\n${extra.join(" · ")}` : label;
        cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
        const hex = (lesson.color ?? "#64748b").replace("#", "").toUpperCase();
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: `22${hex}` } };
      }
    }

    // merge vertical runs of multi-period lessons
    for (const l of grid.lessons) {
      if (l.length <= 1) continue;
      const headerRowIndex = 4; // title, subtitle, blank, header
      const periodIndexOf = new Map(grid.periods.map((p, i) => [p.orderIndex, i]));
      const r0 = periodIndexOf.get(l.periodIndex);
      if (r0 === undefined) continue;
      const row0 = headerRowIndex + 1 + r0;
      const row1 = row0 + l.length - 1;
      if (row1 > ws.rowCount) continue;
      mergeRequests.push({
        from: { r: row0, c: l.dayIndex + 2 },
        to: { r: row1, c: l.dayIndex + 2 },
      });
    }
    for (const m of mergeRequests) {
      try {
        ws.mergeCells(m.from.r, m.from.c, m.to.r, m.to.c);
      } catch {
        // overlapping merge request (shouldn't happen with collision-free data)
      }
    }

    // column widths + borders
    ws.getColumn(1).width = 16;
    for (let c = 2; c <= dayCount + 1; c++) ws.getColumn(c).width = 22;
    ws.eachRow((row) => {
      row.eachCell({ includeEmpty: true }, (cell) => {
        cell.border = {
          top: { style: "thin", color: { argb: "FFCBD5E1" } },
          left: { style: "thin", color: { argb: "FFCBD5E1" } },
          bottom: { style: "thin", color: { argb: "FFCBD5E1" } },
          right: { style: "thin", color: { argb: "FFCBD5E1" } },
        };
      });
    });

    if (grid.footer) {
      ws.addRow([]);
      ws.addRow([grid.footer]).font = { size: 9, color: { argb: "FF64748B" } };
    }
    ws.pageSetup = { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 1 };
  }
  const data = await wb.xlsx.writeBuffer();
  return Buffer.from(data);
}
