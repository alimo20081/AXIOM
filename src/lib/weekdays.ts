// AXIOM — school weekday handling (Wave 3 correction).
// School.weekdaysJson stores DAY-OF-WEEK INDICES (e.g. [0,1,2,3,4] =
// Sunday–Thursday, the Egyptian default) — NOT display names. Display names
// are localized at render/export time from these indices.
export const WEEKDAY_NAMES_AR = [
  "الأحد", "الإثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت",
];
export const WEEKDAY_NAMES_EN = [
  "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday",
];

export type LocaleCode = "ar" | "en";

/** Parse School.weekdaysJson into valid day indices (0=Sunday..6=Saturday).
 *  Malformed JSON or invalid indices fall back to the Egyptian default. */
export function weekdayIndices(weekdaysJson: string | null | undefined): number[] {
  const fallback = [0, 1, 2, 3, 4];
  if (!weekdaysJson) return fallback;
  try {
    const parsed: unknown = JSON.parse(weekdaysJson);
    if (
      Array.isArray(parsed) &&
      parsed.length >= 1 &&
      parsed.length <= 7 &&
      parsed.every((d) => typeof d === "number" && Number.isInteger(d) && d >= 0 && d <= 6)
    ) {
      return [...(parsed as number[])].sort((a, b) => a - b);
    }
  } catch {
    // fall through
  }
  return fallback;
}

/** Localized weekday display names for the school week. */
export function weekdayNames(
  weekdaysJson: string | null | undefined,
  locale: LocaleCode,
): string[] {
  const indices = weekdayIndices(weekdaysJson);
  return indices.map((i) => (locale === "ar" ? WEEKDAY_NAMES_AR : WEEKDAY_NAMES_EN)[i]);
}
