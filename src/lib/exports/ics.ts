// AXIOM — ICS calendar export (Wave 3, Phase I).
// Weekly recurring events (RRULE:FREQ=WEEKLY) for every lesson, anchored to
// each day of the school week with the period's start/end times and the
// school timezone. Text per RFC 5545 (folding, escaping).
import type { ExportGrid } from "./data";

function icsEscape(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
}

function fold(line: string): string {
  // RFC 5545 §3.1: lines longer than 75 octets fold with CRLF + space
  const parts: string[] = [];
  let current = "";
  for (const ch of line) {
    if (Buffer.byteLength(current + ch, "utf8") > 73) {
      parts.push(current);
      current = ch;
    } else {
      current += ch;
    }
  }
  parts.push(current);
  return parts.join("\r\n ");
}

/** Compute the first calendar date of each weekday index (0 = first school
 *  day) on/after `anchor`, using the school week (Sun–Thu default). */
function firstDateForWeekdayIndex(anchor: Date, weekdayIndex: number): Date {
  // anchor's day-of-week (0=Sun..6=Sat); school weekday i sits i days after
  // the week's start (the week starts on the first weekday = Sunday default)
  const anchorDow = anchor.getUTCDay();
  // week start = anchor minus (anchorDow - weekStartDow) mod 7; assume the
  // school week starts on Sunday (Egyptian default; weekdaysJson drives the
  // day COUNT, the anchor aligns dates)
  const daysFromSunday = anchorDow;
  const sunday = new Date(anchor.getTime() - daysFromSunday * 86_400_000);
  const d = new Date(sunday.getTime() + weekdayIndex * 86_400_000);
  return d;
}

function icsDateTime(date: Date, timeHHMM: string): string {
  const [hh, mm] = timeHHMM.split(":").map((v) => Number.parseInt(v, 10));
  const d = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), hh, mm, 0),
  );
  return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}T${String(d.getUTCHours()).padStart(2, "0")}${String(d.getUTCMinutes()).padStart(2, "0")}00Z`;
}

export function exportIcs(grid: ExportGrid, timezone = "Africa/Cairo"): string {
  const now = new Date();
  const stamp =
    `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, "0")}` +
    `${String(now.getUTCDate()).padStart(2, "0")}T${String(now.getUTCHours()).padStart(2, "0")}` +
    `${String(now.getUTCMinutes()).padStart(2, "0")}${String(now.getUTCSeconds()).padStart(2, "0")}Z`;

  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//AXIOM//Timetable//EN",
    "CALSCALE:GREGORIAN",
    `X-WR-CALNAME:${icsEscape(grid.title)}`,
    `X-WR-TIMEZONE:${icsEscape(timezone)}`,
  ];

  const anchor = new Date();
  let seq = 1;
  const periodByIndex = new Map(grid.periods.map((p) => [p.orderIndex, p]));
  for (const lesson of grid.lessons) {
    const startPeriod = periodByIndex.get(lesson.periodIndex);
    // the END period of a multi-period lesson
    const endPeriod = periodByIndex.get(lesson.periodIndex + lesson.length - 1) ?? startPeriod;
    if (!startPeriod || !endPeriod) continue;
    const dayDate = firstDateForWeekdayIndex(anchor, lesson.dayIndex);
    const dtStart = icsDateTime(dayDate, startPeriod.startTime);
    const dtEnd = icsDateTime(dayDate, endPeriod.endTime);
    const subject = grid.locale === "ar" ? lesson.subjectAr : lesson.subjectEn;
    const location = lesson.roomCode ? ` (${lesson.roomCode})` : "";
    const descriptionParts = [grid.subtitle];
    if (lesson.classAr && grid.title.includes("جدول المعلم")) {
      descriptionParts.push(grid.locale === "ar" ? lesson.classAr : lesson.classEn ?? "");
    }
    lines.push(
      "BEGIN:VEVENT",
      `UID:axiom-${seq}-${grid.generatedAt.replace(/[^a-zA-Z0-9]/g, "")}@axiom`,
      `DTSTAMP:${stamp}`,
      `DTSTART:${dtStart}`,
      `DTEND:${dtEnd}`,
      "RRULE:FREQ=WEEKLY",
      `SUMMARY:${icsEscape(subject + location)}`,
      `DESCRIPTION:${icsEscape(descriptionParts.join(" — "))}`,
      "END:VEVENT",
    );
    seq += 1;
  }
  lines.push("END:VCALENDAR");
  return lines.map(fold).join("\r\n") + "\r\n";
}
