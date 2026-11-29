"use client";

// AXIOM — teacher's own timetable (Phase G + Wave 3 Phase H): the teacher's
// lessons from the CURRENTLY PUBLISHED state (drafts never leak). Wave 3
// adds: today's timeline with upcoming-lesson highlighting, free-period
// indication, print, and server-side PDF/XLSX/ICS exports.
import { useEffect, useMemo, useState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import type { Ctx } from "@/components/axiom/shared";

type MyLesson = {
  dayIndex: number;
  periodIndex: number;
  length: number;
  subject: { code: string; nameAr: string; nameEn: string; color: string };
  classGroup: { code: string; nameAr: string; nameEn: string };
  room: { code: string } | null;
};

const DAY_AR = ["الأحد", "الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"];
const DAY_EN = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function MyTimetableSection({ ctx }: { ctx: Ctx }) {
  const { tr, locale, pick, data } = ctx;
  const [lessons, setLessons] = useState<MyLesson[] | null>(null);
  const [error, setError] = useState(false);
  const [stale, setStale] = useState(false); // served from the offline cache
  const [offline, setOffline] = useState(false);
  const [exporting, setExporting] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/my-timetable")
      .then((r) => {
        // the service worker flags stale-cache responses (offline mode)
        setStale(r.headers.get("x-axiom-sw") === "stale");
        return r.ok ? r.json() : Promise.reject(new Error("x"));
      })
      .then((d: { lessons: MyLesson[] }) => setLessons(d.lessons))
      .catch(() => setError(true));
  }, []);

  useEffect(() => {
    const update = () => setOffline(!navigator.onLine);
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);

  const periods = data.periods ?? [];
  const schoolDays = useMemo<number[]>(() => {
    try {
      const d = JSON.parse(data.school?.weekdaysJson ?? "[0,1,2,3,4]");
      return Array.isArray(d) ? [...(d as number[])].sort((a, b) => a - b) : [0, 1, 2, 3, 4];
    } catch {
      return [0, 1, 2, 3, 4];
    }
  }, [data.school]);

  const byCell = useMemo(() => {
    const map = new Map<string, MyLesson>();
    for (const l of lessons ?? []) {
      map.set(`${l.dayIndex}|${l.periodIndex}`, l);
    }
    return map;
  }, [lessons]);

  // today's lessons (school timezone; day 0 = Sunday per the stored week)
  const now = new Date();
  const todayDow = now.getDay(); // 0=Sun..6=Sat
  const todayLessons = useMemo(
    () => (lessons ?? []).filter((l) => l.dayIndex === todayDow).sort((a, b) => a.periodIndex - b.periodIndex),
    [lessons, todayDow],
  );
  const currentPeriod = periods.find((p) => {
    const [sh, sm] = p.startTime.split(":").map(Number);
    const [eh, em] = p.endTime.split(":").map(Number);
    const mins = now.getHours() * 60 + now.getMinutes();
    return mins >= sh * 60 + sm && mins < eh * 60 + em;
  });
  const nextLesson = todayLessons.find((l) => {
    const p = periods.find((pp) => pp.orderIndex === l.periodIndex);
    if (!p) return false;
    const [sh, sm] = p.startTime.split(":").map(Number);
    return sh * 60 + sm > now.getHours() * 60 + now.getMinutes();
  });

  async function downloadExport(format: "pdf" | "xlsx" | "ics") {
    setExporting(format);
    setExportError(null);
    try {
      const res = await fetch(`/api/exports/my-timetable?format=${format}&locale=${locale}`);
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        const code = (body as { error?: { code?: string; message?: string } } | null)?.error;
        setExportError(code?.message ?? code?.code ?? `export failed (${res.status})`);
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `axiom-timetable.${format}`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      setExportError(tr("common.error"));
    } finally {
      setExporting(null);
    }
  }

  if (error) {
    return <p className="text-sm text-muted-foreground">{tr("common.error")}</p>;
  }
  if (lessons === null) {
    return <p className="text-sm text-muted-foreground">{tr("common.loading")}</p>;
  }
  if (lessons.length === 0) {
    return (
      <div className="space-y-3">
        <h1 className="text-xl font-semibold">{tr("nav.myTimetable")}</h1>
        <div className="rounded-lg border p-6 text-center">
          <p className="text-sm text-muted-foreground">{tr("myTimetable.empty")}</p>
        </div>
      </div>
    );
  }

  const lessonChip = (l: MyLesson) => (
    <div
      className="rounded-md px-2 py-1.5 text-white text-[11px] leading-tight"
      style={{ background: l.subject.color }}
    >
      <span className="block font-medium truncate">
        {pick(l.subject.nameAr, l.subject.nameEn)}
        {l.length > 1 ? ` ×${l.length}` : ""}
      </span>
      <span className="block truncate opacity-80">
        {l.classGroup.code}
        {l.room ? ` · ${l.room.code}` : ""}
      </span>
    </div>
  );

  const periodTime = (orderIndex: number) => periods.find((p) => p.orderIndex === orderIndex);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-semibold">{tr("nav.myTimetable")}</h1>
        <div className="flex flex-wrap gap-2 print:hidden">
          <Button variant="outline" size="sm" onClick={() => downloadExport("pdf")} disabled={exporting !== null}>
            {exporting === "pdf" ? tr("export.loading") : tr("export.pdf")}
          </Button>
          <Button variant="outline" size="sm" onClick={() => downloadExport("xlsx")} disabled={exporting !== null}>
            {exporting === "xlsx" ? tr("export.loading") : tr("export.xlsx")}
          </Button>
          <Button variant="outline" size="sm" onClick={() => downloadExport("ics")} disabled={exporting !== null}>
            {tr("export.ics")}
          </Button>
          <Button variant="outline" size="sm" onClick={() => window.print()}>
            {tr("export.print")}
          </Button>
        </div>
      </div>
      {exportError ? <p className="text-xs text-red-400" role="alert">{exportError}</p> : null}
      {(offline || stale) && lessons && lessons.length > 0 ? (
        <p className="text-xs text-amber-400" role="status" aria-live="polite">
          {locale === "ar" ? "بدون اتصال — يُعرض آخر جدول متزامن." : "Offline — showing the last synchronized timetable."}
        </p>
      ) : null}
      <p className="text-xs text-muted-foreground">{tr("myTimetable.publishedOnly")}</p>

      {/* today */}
      <Card>
        <CardContent className="p-4 space-y-3">
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="text-base font-semibold">{tr("today.title")}</h2>
            <span className="text-xs text-muted-foreground">
              {locale === "ar" ? DAY_AR[todayDow] : DAY_EN[todayDow]}
            </span>
          </div>
          {todayLessons.length === 0 ? (
            <p className="text-sm text-muted-foreground">{tr("today.empty")}</p>
          ) : (
            <div className="space-y-1.5">
              {todayLessons.map((l) => {
                const p = periodTime(l.periodIndex);
                const isNow = currentPeriod && l.periodIndex <= currentPeriod.orderIndex && currentPeriod.orderIndex < l.periodIndex + l.length;
                const isNext = nextLesson === l;
                return (
                  <div
                    key={`${l.dayIndex}|${l.periodIndex}`}
                    className={`flex items-center gap-3 rounded-lg border p-2 ${isNow ? "border-cyan-500/60 bg-cyan-500/10" : isNext ? "border-cyan-500/30" : ""}`}
                  >
                    <span className="text-xs text-muted-foreground tabular-nums shrink-0" dir="ltr">
                      {p ? `${p.startTime}` : ""}
                    </span>
                    <div className="min-w-0 flex-1">{lessonChip(l)}</div>
                    {isNow ? (
                      <Badge>{locale === "ar" ? "الآن" : "now"}</Badge>
                    ) : isNext ? (
                      <Badge variant="outline">{tr("today.upcoming")}</Badge>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {/* weekly grid */}
      <Card>
        <CardContent className="p-3">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] border-separate border-spacing-0 text-xs">
              <thead>
                <tr>
                  <th className="w-20" />
                  {schoolDays.map((d) => (
                    <th
                      key={d}
                      className={`border-b p-1 text-start font-medium ${d === todayDow ? "text-cyan-400" : "text-muted-foreground"}`}
                    >
                      {locale === "ar" ? DAY_AR[d] : DAY_EN[d]}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {periods.map((p) => (
                  <tr key={p.orderIndex}>
                    <td className="border-b p-1 text-muted-foreground whitespace-nowrap" dir="ltr">
                      {p.kind === "BREAK"
                        ? tr("editor.break")
                        : `${p.orderIndex} · ${p.startTime}–${p.endTime}`}
                    </td>
                    {schoolDays.map((d) => {
                      const l = byCell.get(`${d}|${p.orderIndex}`);
                      if (p.kind === "BREAK") {
                        return (
                          <td key={d} className="border-b bg-secondary/40 p-1 text-center text-muted-foreground">
                            {tr("editor.break")}
                          </td>
                        );
                      }
                      return (
                        <td key={d} className="border-b p-0.5 align-top">
                          {l ? (
                            <div
                              className="rounded-md px-1.5 py-0.5 text-white text-[11px]"
                              style={{ background: l.subject.color, minHeight: `${l.length * 2}rem` }}
                            >
                              <span className="block truncate">
                                {pick(l.subject.nameAr, l.subject.nameEn)}
                                {l.length > 1 ? ` ×${l.length}` : ""}
                              </span>
                              <span className="block truncate opacity-80 text-[10px]">
                                {l.classGroup.code}
                                {l.room ? ` · ${l.room.code}` : ""}
                              </span>
                            </div>
                          ) : (
                            <span className="block text-center text-muted-foreground/40">—</span>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

function Badge({ children, variant = "secondary" }: { children: React.ReactNode; variant?: string }) {
  return (
    <span
      className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-medium whitespace-nowrap ${
        variant === "outline" ? "border border-cyan-500/40 text-cyan-300" : "bg-cyan-500/20 text-cyan-300"
      }`}
    >
      {children}
    </span>
  );
}
