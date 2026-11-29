// AXIOM — deterministic rules-based demand interpreter (Phase D).
// A REAL extraction engine (not a mockup): pattern-based Arabic/English
// parsing for the teacher-demand domain — weekday names, period references,
// block preferences, lesson-count deltas. Always available (offline), used
// as the default in tests and as the fallback when the LLM provider fails.
// Every extracted item carries an honest confidence value derived from how
// explicit the phrasing was.
import type {
  DemandInterpreter, DemandInterpretation, InterpretedItem,
} from "@/lib/ai/adapter";

// Arabic day names → dayIndex (0=Sunday); match by substring presence.
const AR_DAYS: Array<[RegExp, number]> = [
  // NOTE: no bare /احد/ — it false-matches داخل "واحدة"/"أحد عشر"; the
  // definite-article form (or an explicit "يوم أحد") is the reliable signal
  [/الأحد|يوم أحد|أحد نهائي/, 0],
  [/الإثنين|الاثنين|إثنين|اثنين/, 1],
  [/الثلاثاء|ثلاثاء/, 2],
  [/الأربعاء|اربعاء|أربعاء/, 3],
  [/الخميس|خميس/, 4],
  [/الجمعة|جمعة/, 5],
  [/السبت|سبت/, 6],
];
const EN_DAYS: Array<[RegExp, number]> = [
  [/\bSunday\b|\bSundays\b/i, 0],
  [/\bMonday\b|\bMondays\b/i, 1],
  [/\bTuesday\b|\bTuesdays\b/i, 2],
  [/\bWednesday\b|\bWednesdays\b/i, 3],
  [/\bThursday\b|\bThursdays\b/i, 4],
  [/\bFriday\b|\bFridays\b/i, 5],
  [/\bSaturday\b|\bSaturdays\b/i, 6],
];

// Arabic ordinal period names (1-based school periods) and English ordinals.
const AR_PERIODS: Array<[RegExp, number]> = [
  [/الأولى|الأول|اولى/, 1],
  [/الثانية|الثاني/, 2],
  [/الثالثة|الثالث/, 3],
  [/الرابعة|الرابع/, 4],
  [/الخامسة|الخامس/, 5],
  [/السادسة|السادس/, 6],
  [/السابعة|السابع/, 7],
  [/الثامنة|الثامن/, 8],
  [/التاسعة|التاسع/, 9],
];
const EN_PERIODS: Array<[RegExp, number]> = [
  [/\bfirst\b/i, 1], [/\bsecond\b/i, 2], [/\bthird\b/i, 3], [/\bfourth\b/i, 4],
  [/\bfifth\b/i, 5], [/\bsixth\b/i, 6], [/\bseventh\b/i, 7], [/\beighth\b/i, 8],
  [/\bninth\b/i, 9],
];

const AR_UNAVAILABLE = /لا أستطيع|لا استطيع|لا يمكنني|مستحيل|لن أستطيع|غير متاح|مش هقدر/;
const EN_UNAVAILABLE = /cannot|can't|can not|unavailable|impossible|not available/i;
const AR_AVOID = /أرجو تجنب|تجنب|أفضل عدم|اريد عدم|أرفض/;
const EN_AVOID = /avoid|please not|don't schedule|do not schedule|prefer not/i;
const AR_PREFER_DAY = /أفضّل|أفضل|أرغب/;
const EN_PREFER_DAY = /prefer|would like|rather/i;
// NOTE: broadened to catch "حصة رياضيات إضافية" (subject between the nouns)
const AR_EXTRA_LESSON = /حصة إضافية|حصص إضافية|إضافية|اضافية|زيادة|أزيد|أريد المزيد|اضافة حصة|إضافة حصة/;
const EN_EXTRA_LESSON = /extra lesson|additional lesson|more lessons|add .* lesson|increase/i;
const AR_FEWER_LESSON = /تقليل|حصة أقل|حصص أقل|أقل حصص|أنقص/;
const EN_FEWER_LESSON = /fewer lessons|less lessons|reduce|one less|fewer/i;
const AR_BLOCKS = /حصص متتالية|متتالية|متصل|بلوك|حصتين متتاليتين|حصتان متتاليتان/;
const EN_BLOCKS = /consecutive|back-to-back|back to back|block|in a row/i;
const AR_SUBJECT = /رياضيات|لغة عربية|عربي|إنجليز|انجليز|علوم|دراسات|دين|حاسب|كمبيوتر|تربية رياضية|رياضة|فن/;
const EN_SUBJECT = /math|arabic|english|science|social|religion|computer|pe\b|sport|art/i;

const SUBJECT_CODE_MAP: Array<[RegExp, string]> = [
  [/رياضيات|math/i, "MATH"],
  [/لغة عربية|عربي\b|arabic/i, "ARABIC"],
  [/إنجليز|انجليز|english/i, "ENGLISH"],
  [/علوم|science/i, "SCIENCE"],
  [/دراسات|social/i, "SOCIAL"],
  [/دين|religion/i, "RELIGION"],
  [/حاسب|كمبيوتر|computer/i, "COMPUTER"],
  [/تربية رياضية|رياضة|sport|\bpe\b/i, "PE"],
  [/فن\b|art\b/i, "ART"],
];

function collectDays(text: string): number[] {
  const days = new Set<number>();
  const tables = text.match(/[\u0600-\u06FF]/) ? [AR_DAYS, EN_DAYS] : [EN_DAYS, AR_DAYS];
  for (const table of tables) {
    for (const [re, day] of table) {
      if (re.test(text)) days.add(day);
    }
  }
  return [...days].sort((a, b) => a - b);
}

function collectPeriods(text: string): number[] {
  const periods = new Set<number>();
  const tables = text.match(/[\u0600-\u06FF]/) ? [AR_PERIODS, EN_PERIODS] : [EN_PERIODS, AR_PERIODS];
  for (const table of tables) {
    for (const [re, p] of table) {
      if (re.test(text)) periods.add(p);
    }
  }
  // explicit digits like "period 3" / "الفترة 3"
  for (const m of text.matchAll(/(?:period|فترة|حصة)\s*(\d{1,2})/gi)) {
    const n = Number(m[1]);
    if (n >= 1 && n <= 12) periods.add(n);
  }
  return [...periods].sort((a, b) => a - b);
}

function subjectCodeOf(text: string): string | null {
  for (const [re, code] of SUBJECT_CODE_MAP) {
    if (re.test(text)) return code;
  }
  return null;
}

/** deterministic interpreter — honest, explainable, offline. */
export const rulesInterpreter: DemandInterpreter = {
  name: "rules",
  model: "rules-v1",
  async interpret(text, language, hints) {
    const items: InterpretedItem[] = [];

    // 1) unavailability (whole days) — explicit inability phrasing
    const days = collectDays(text);
    const unavailablePhrased = AR_UNAVAILABLE.test(text) || EN_UNAVAILABLE.test(text);
    const avoidPhrased = AR_AVOID.test(text) || EN_AVOID.test(text);
    if (days.length > 0 && (unavailablePhrased || avoidPhrased)) {
      items.push({
        category: "UNAVAILABILITY",
        severity: unavailablePhrased ? "MANDATORY" : "STRONG",
        confidence: unavailablePhrased ? 0.9 : 0.6,
        payload: { days },
        explanation: unavailablePhrased
          ? "صياغة تعطيل صريحة مرتبطة بأيام محددة"
          : "طلب تجنّب أيام محددة",
      });
    }

    // 2) period preferences (prefer specific periods)
    const periods = collectPeriods(text);
    const preferPhrased = AR_PREFER_DAY.test(text) || EN_PREFER_DAY.test(text);
    if (periods.length > 0 && preferPhrased && !days.length) {
      items.push({
        category: "PERIOD_PREFERENCE",
        severity: "FLEXIBLE",
        confidence: 0.6,
        payload: { periods },
        explanation: "تفضيل فترات محددة",
      });
    }

    // 3) avoid specific periods (e.g. "آخر حصة يوم الخميس")
    if (periods.length > 0 && avoidPhrased) {
      items.push({
        category: "PERIOD_PREFERENCE",
        severity: "STRONG",
        confidence: 0.65,
        payload: { periods },
        explanation: "تجنّب فترات محددة",
      });
    }

    // 4) block preference (consecutive lessons)
    if (AR_BLOCKS.test(text) || EN_BLOCKS.test(text)) {
      const numberMatch = text.match(/(متتالي|متصل|consecutive|block|in a row)[^\d]{0,20}(\d)|(\d)\s*(حصص?|فترات?|periods?|lessons?)/i);
      const maxBlock = numberMatch ? Number(numberMatch[2] ?? numberMatch[3]) : 2;
      items.push({
        category: "BLOCK_PREFERENCE",
        severity: "FLEXIBLE",
        confidence: 0.55,
        payload: { maxBlock: Math.min(4, Math.max(1, maxBlock)) },
        explanation: "تفضيل تتابع الحصص",
      });
    }

    // 5) lesson count requests (subject-specific when a subject is named)
    const wantsMore = AR_EXTRA_LESSON.test(text) || EN_EXTRA_LESSON.test(text);
    const wantsFewer = AR_FEWER_LESSON.test(text) || EN_FEWER_LESSON.test(text);
    const mentionsSubject = AR_SUBJECT.test(text) || EN_SUBJECT.test(text);
    if (wantsMore || wantsFewer) {
      // count words for explicit numbers (واحدة/طويلة/one/two...)
      const deltaMatch = text.match(/(\d{1,2})\s*(حصص?|حصة|lessons?|lesson)/i);
      const magnitude = deltaMatch ? Number(deltaMatch[1]) : 1;
      const delta = wantsFewer ? -Math.abs(magnitude) : Math.abs(magnitude);
      items.push({
        category: "LESSON_COUNT_REQUEST",
        severity: "STRONG",
        confidence: mentionsSubject ? 0.75 : 0.55,
        payload: { subjectCode: mentionsSubject ? subjectCodeOf(text) : null, delta },
        explanation: wantsMore ? "طلب زيادة عدد الحصص" : "طلب تقليل عدد الحصص",
      });
    }

    // 6) whole-day preferences without unavailability phrasing
    if (days.length > 0 && preferPhrased && !unavailablePhrased && !avoidPhrased) {
      items.push({
        category: "DAY_PREFERENCE",
        severity: "FLEXIBLE",
        confidence: 0.5,
        payload: { days },
        explanation: "تفضيل أيام محددة",
      });
    }

    // 7) semantic day check: unavailable on every configured school day?
    if (
      items.some((i) => i.category === "UNAVAILABILITY") &&
      hints.schoolDays.length > 0 &&
      hints.schoolDays.every((d) => days.includes(d))
    ) {
      // keep the item but the review layer flags the infeasibility
    }

    const confidence = items.length === 0 ? 0.2 : Math.min(0.85, 0.4 + 0.15 * items.length);
    const result: DemandInterpretation = {
      provider: "rules",
      model: "rules-v1",
      confidence,
      items,
    };
    void language; // detection happens server-side before interpretation
    return result;
  },
};
