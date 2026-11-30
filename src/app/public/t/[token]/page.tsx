// AXIOM — public class timetable page (Wave 3, Phase I; ADR-026).
// Read-only, mobile-first, Arabic-first (RTL) with English (LTR) support.
//
// PUBLIC SAFETY: this page renders ONLY the whitelisted payload built by
// resolvePublicTimetable (src/lib/public/links.ts) — an explicit field
// whitelist, never a serialized model. No teacher names, no private data,
// no administrative information is ever referenced here.
// Access is rate-limited per IP.
import { cookies, headers } from "next/headers";
import { LOCALE_COOKIE, isLocale, type Locale, t } from "@/lib/i18n/dictionaries";
import { db } from "@/lib/db";
import { resolvePublicTimetable } from "@/lib/public/links";
import { WEEKDAY_NAMES_AR, WEEKDAY_NAMES_EN } from "@/lib/weekdays";
import { clientIpFromXff, isRateLimited, recordRateFailure, sweepRateMap } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

export default async function PublicTimetablePage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;

  // per-IP rate limit (shared in-memory limiter; resets on restart — KNOWN_ISSUES)
  const h = await headers();
  const ip = clientIpFromXff(h.get("x-forwarded-for"));
  const windows = (globalThis as { __publicLinkWindows?: Map<string, { count: number; windowStart: number }> });
  windows.__publicLinkWindows ??= new Map();
  const opts = { windowMs: 60_000, max: 30 };
  if (isRateLimited(windows.__publicLinkWindows, ip, opts)) {
    return (
      <main className="min-h-screen flex items-center justify-center p-6">
        <p className="text-muted-foreground"> Too many requests — حاول لاحقًا</p>
      </main>
    );
  }
  recordRateFailure(windows.__publicLinkWindows, ip, opts);
  sweepRateMap(windows.__publicLinkWindows, opts);

  const store = await cookies();
  const raw = store.get(LOCALE_COOKIE)?.value;
  const locale: Locale = isLocale(raw) ? raw : "ar";
  const tr = (key: Parameters<typeof t>[1]) => t(locale, key);

  const resolved = await db.$transaction((tx) => resolvePublicTimetable(tx, token));
  const { payload, state } = resolved;

  if (!payload) {
    const message =
      state === "REVOKED"
        ? locale === "ar" ? "تم إلغاء هذا الرابط من قبل الإدارة." : "The administration revoked this link."
        : state === "EXPIRED"
          ? locale === "ar" ? "انتهت صلاحية هذا الرابط." : "This link has expired."
          : state === "UNPUBLISHED"
            ? locale === "ar" ? "لا يوجد جدول منشور لهذه الفصل بعد." : "No timetable has been published for this class yet."
            : locale === "ar" ? "هذا الرابط غير صحيح أو لم يعد متاحًا." : "This link is invalid or no longer available.";
    return (
      <main className="min-h-screen flex items-center justify-center p-6" dir={locale === "ar" ? "rtl" : "ltr"}>
        <div className="text-center space-y-3 max-w-sm">
          <h1 className="text-xl font-bold">{tr("app.brand")} — {payload ? "" : ""}{locale === "ar" ? "الجدول العام" : "Public timetable"}</h1>
          <p className="text-muted-foreground">{message}</p>
        </div>
      </main>
    );
  }

  const dayNames = payload.weekdayIndices.map(
    (i) => (locale === "ar" ? WEEKDAY_NAMES_AR : WEEKDAY_NAMES_EN)[i],
  );
  const dayCount = dayNames.length;
  const maxPeriod = payload.periods.length > 0
    ? Math.max(...payload.periods.map((p) => p.orderIndex))
    : 0;
  void maxPeriod;
  const byCell = new Map<string, typeof payload.lessons[number]>();
  for (const l of payload.lessons) {
    for (let k = 0; k < l.length; k++) {
      byCell.set(`${l.dayIndex}:${l.periodIndex + k}`, l);
    }
  }
  const fmtDateTime = (iso: string) =>
    new Intl.DateTimeFormat(locale === "ar" ? "ar-EG" : "en-GB", {
      dateStyle: "full", timeStyle: "short",
    }).format(new Date(iso));

  return (
    <main className="min-h-screen p-4 sm:p-6 max-w-5xl mx-auto" dir={locale === "ar" ? "rtl" : "ltr"}>
      <header className="mb-5 space-y-1">
        <p className="text-xs text-cyan-400 font-medium tracking-wide">{tr("app.brand")} · {locale === "ar" ? payload.school.nameAr : payload.school.nameEn}</p>
        <h1 className="text-2xl font-bold leading-tight">
          {locale === "ar" ? payload.class.nameAr : payload.class.nameEn}
          <span className="text-muted-foreground text-base font-normal">
            {" — "}{locale === "ar" ? payload.grade.nameAr : payload.grade.nameEn}
          </span>
        </h1>
        <p className="text-xs text-muted-foreground">
          {locale === "ar" ? "العام الدراسي" : "Academic year"}: {payload.academicYear.name}
          {payload.publishedAt ? ` · ${locale === "ar" ? "آخر تحديث" : "last update"}: ${fmtDateTime(payload.publishedAt)}` : ""}
        </p>
      </header>

      <div className="overflow-x-auto rounded-xl border border-border">
        <table className="w-full text-sm border-collapse">
          <thead>
            <tr className="bg-muted/50">
              <th className="p-2 border-b border-border text-start font-medium text-muted-foreground w-20">
                {locale === "ar" ? "الحصة" : "Period"}
              </th>
              {dayNames.map((day, di) => (
                <th key={di} className="p-2 border-b border-border text-start font-medium">
                  {day}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {payload.periods.map((p) => (
              <tr key={p.orderIndex} className={p.isBreak ? "bg-muted/30" : ""}>
                <td className="p-2 border-b border-border/50 align-top">
                  {p.isBreak ? (
                    <span className="text-muted-foreground text-xs">
                      {locale === "ar" ? p.nameAr : p.nameEn}
                      <span className="block text-[10px] opacity-70" dir="ltr">{p.startTime}–{p.endTime}</span>
                    </span>
                  ) : (
                    <span>
                      <span className="font-medium" dir="ltr">{p.orderIndex}</span>
                      <span className="block text-[10px] text-muted-foreground" dir="ltr">{p.startTime}–{p.endTime}</span>
                    </span>
                  )}
                </td>
                {Array.from({ length: dayCount }, (_, di) => {
                  if (p.isBreak) {
                    return <td key={di} className="p-2 border-b border-border/50 bg-muted/20" aria-hidden />;
                  }
                  const lesson = byCell.get(`${di}:${p.orderIndex}`);
                  if (!lesson) {
                    return (
                      <td key={di} className="p-2 border-b border-border/50 text-muted-foreground/50 text-center text-xs">
                        —
                      </td>
                    );
                  }
                  return (
                    <td key={di} className="p-2 border-b border-border/50">
                      <div
                        className="rounded-md px-2 py-1.5 leading-tight"
                        style={{
                          backgroundColor: `${lesson.subjectColor}22`,
                          borderInlineStart: `3px solid ${lesson.subjectColor}`,
                        }}
                      >
                        <span className="font-medium block">
                          {locale === "ar" ? lesson.subjectNameAr : lesson.subjectNameEn}
                        </span>
                        {lesson.length > 1 ? (
                          <span className="text-[10px] text-muted-foreground">
                            {locale === "ar" ? `${lesson.length} حصص` : `${lesson.length} periods`}
                          </span>
                        ) : null}
                        {lesson.roomCode ? (
                          <span className="text-[10px] text-muted-foreground block" dir="ltr">{lesson.roomCode}</span>
                        ) : null}
                      </div>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <footer className="mt-4 text-center text-[11px] text-muted-foreground/70">
        {locale === "ar"
          ? "عرض للقراءة فقط — بدون حساب. الجدول المنشور فقط يظهر هنا."
          : "Read-only view — no account required. Only the published timetable is shown here."}
      </footer>
    </main>
  );
}
