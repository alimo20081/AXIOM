"use client";

// AXIOM — teacher demand portal (Phase D). Teachers submit FREE TEXT (Arabic
// or English); the original text is stored VERBATIM and can never be edited
// or deleted by anyone (rule 17). AI interpretation runs at submission time
// and is shown as an ADVISORY structured preview with confidence indicators
// — it becomes scheduling rules only after administrative approval.
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import {
  apiMutate, errorText, WEEKDAYS_AR, WEEKDAYS_EN, type Ctx,
} from "@/components/axiom/shared";
import type { InterpretedItem } from "@/lib/ai/adapter";

type DemandRow = {
  id: string;
  originalText: string;
  language: string;
  submittedAt: string;
  reviewStatus: string;
  adminComment: string | null;
  aiStatus: string;
  aiConfidence: number | null;
  aiModel: string | null;
  aiInterpretationJson: string | null;
  items: { id: string; category: string; severity: string; active: boolean; payloadJson: string }[];
};

const DAY_NAMES_AR = ["الأحد", "الإثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"];

/** Human-readable summary of one structured item (bilingual by payload shape). */
export function itemSummary(item: InterpretedItem, locale: "ar" | "en"): string {
  const p = item.payload as Record<string, unknown>;
  const dayNames = locale === "ar" ? DAY_NAMES_AR : undefined;
  const nameOfDay = (d: number) => (dayNames ? dayNames[d] : WEEKDAYS_EN[d]);
  switch (item.category) {
    case "UNAVAILABILITY": {
      if (Array.isArray(p.days)) {
        return (locale === "ar" ? "غير متاح: " : "Unavailable: ") + (p.days as number[]).map(nameOfDay).join("، ");
      }
      if (typeof p.day === "number" && Array.isArray(p.periods)) {
        return locale === "ar"
          ? `غير متاح ${nameOfDay(p.day)} — الفترات ${(p.periods as number[]).join(", ")}`
          : `Unavailable ${nameOfDay(p.day)} — periods ${(p.periods as number[]).join(", ")}`;
      }
      return "UNAVAILABILITY";
    }
    case "DAY_PREFERENCE":
      return (locale === "ar" ? "تفضيل أيام: " : "Preferred days: ") + ((p.days as number[]) ?? []).map(nameOfDay).join("، ");
    case "PERIOD_PREFERENCE":
      return (locale === "ar" ? "تفضيل فترات: " : "Preferred periods: ") + ((p.periods as number[]) ?? []).join(", ");
    case "BLOCK_PREFERENCE":
      return locale === "ar" ? `تتابع حتى ${p.maxBlock} فترات` : `Blocks up to ${p.maxBlock} periods`;
    case "LESSON_COUNT_REQUEST": {
      const delta = (p.delta as number) ?? 0;
      const sign = delta > 0 ? "+" : "";
      const subj = p.subjectCode ? ` (${p.subjectCode})` : "";
      return locale === "ar" ? `${sign}${delta} حصة${subj}` : `${sign}${delta} lesson(s)${subj}`;
    }
    case "NOTE":
      return String(p.text ?? "");
    default:
      return item.category;
  }
}

function confidenceBadge(c: number) {
  const pct = Math.round(c * 100);
  return (
    <Badge variant={c >= 0.75 ? "secondary" : c >= 0.5 ? "outline" : "destructive"} className="text-[10px] tabular-nums" dir="ltr">
      {pct}%
    </Badge>
  );
}

export function MyDemandsSection(ctx: Ctx) {
  const { tr, locale, fmtDate, refresh } = ctx;
  const [demands, setDemands] = useState<DemandRow[] | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [justSubmitted, setJustSubmitted] = useState<{ interpretation: { provider: string; confidence: number; items: InterpretedItem[] } | null; aiFailed: boolean } | null>(null);

  const load = useCallback(() => {
    fetch("/api/demands")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("demands"))))
      .then((d: { demands: DemandRow[] }) => setDemands(d.demands))
      .catch(() => setDemands([]));
  }, []);

  useEffect(load, [load]);

  const submit = async () => {
    setBusy(true);
    setError(null);
    setJustSubmitted(null);
    const res = await apiMutate<{ demand: DemandRow; interpretation: { provider: string; confidence: number; items: InterpretedItem[] } | null }>(
      "POST",
      "/api/demands",
      { originalText: text.trim() },
    );
    setBusy(false);
    if (!res.ok) {
      setError(errorText(tr, res.error));
      return;
    }
    setText("");
    setJustSubmitted({ interpretation: res.data.interpretation, aiFailed: !res.data.interpretation });
    load();
    await refresh();
  };

  const charCount = text.trim().length;

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <h1 className="text-xl font-semibold">{tr("demands.title")}</h1>
        <p className="text-sm text-muted-foreground">{tr("demands.subtitle")}</p>
      </div>

      {/* submission form */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">{tr("demands.compose")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-xs text-muted-foreground">{tr("demands.composeHint")}</p>
          <Textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            dir="auto"
            rows={4}
            maxLength={4000}
            placeholder={tr("demands.placeholder")}
          />
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-muted-foreground tabular-nums" dir="ltr">{charCount}/4000</span>
            <Button size="sm" onClick={submit} disabled={busy || charCount < 1}>
              {tr("demands.submit")}
            </Button>
          </div>
          {error ? (
            <div className="rounded-md border border-destructive/40 bg-destructive/10 text-destructive text-xs px-3 py-2">{error}</div>
          ) : null}
        </CardContent>
      </Card>

      {/* interpretation preview right after submission */}
      {justSubmitted ? (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">{tr("demands.aiPreview")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {justSubmitted.aiFailed || !justSubmitted.interpretation ? (
              <p className="text-sm text-muted-foreground">{tr("demands.aiFailed")}</p>
            ) : (
              <>
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <span>{tr("demands.aiProvider")}</span>
                  <Badge variant="outline" dir="ltr">{justSubmitted.interpretation.provider}</Badge>
                  <span className="ms-2">{tr("demands.aiOverall")}</span>
                  {confidenceBadge(justSubmitted.interpretation.confidence)}
                </div>
                {justSubmitted.interpretation.items.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{tr("demands.aiNoItems")}</p>
                ) : (
                  <ul className="space-y-1.5">
                    {justSubmitted.interpretation.items.map((item, i) => (
                      <li key={i} className="flex items-center gap-2 text-sm rounded-md border px-2.5 py-1.5">
                        <span>{itemSummary(item, locale)}</span>
                        {confidenceBadge(item.confidence)}
                        <Badge variant="outline" className="text-[10px] ms-auto">{tr(`demands.severity.${item.severity}` as Parameters<typeof tr>[0])}</Badge>
                      </li>
                    ))}
                  </ul>
                )}
                <p className="text-[11px] text-muted-foreground/70">{tr("demands.aiAdvisory")}</p>
              </>
            )}
          </CardContent>
        </Card>
      ) : null}

      {/* previously submitted demands */}
      {demands === null ? (
        <p className="text-sm text-muted-foreground">{tr("common.loading")}</p>
      ) : demands.length === 0 ? (
        <div className="rounded-lg border p-6 text-center">
          <p className="text-sm text-muted-foreground">{tr("demands.empty")}</p>
        </div>
      ) : (
        <div className="space-y-3">
          {demands.map((d) => {
            const interp = d.aiInterpretationJson
              ? (JSON.parse(d.aiInterpretationJson) as { provider: string; confidence: number; items: InterpretedItem[] })
              : null;
            return (
              <Card key={d.id}>
                <CardContent className="p-4 space-y-2">
                  <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                    <span>{fmtDate(d.submittedAt)}</span>
                    <span dir="ltr">{d.language.toUpperCase()}</span>
                  </div>
                  <p className="text-sm" dir="auto"><bdi>{d.originalText}</bdi></p>
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant={d.reviewStatus === "APPROVED" ? "secondary" : d.reviewStatus === "REJECTED" ? "destructive" : "outline"} className="text-xs">
                      {tr(`demands.status.${d.reviewStatus}` as Parameters<typeof tr>[0])}
                    </Badge>
                    {interp ? confidenceBadge(interp.confidence) : null}
                    {d.items.length > 0 ? (
                      <Badge variant="outline" className="text-xs">{tr("demands.approvedItems")}: {d.items.filter((i) => i.active).length}</Badge>
                    ) : null}
                  </div>
                  {d.adminComment ? (
                    <p className="text-xs text-muted-foreground border-t pt-2" dir="auto"><bdi>{d.adminComment}</bdi></p>
                  ) : null}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
      <p className="text-xs text-muted-foreground">{tr("demands.immutableNote")}</p>
      <span className="hidden">{WEEKDAYS_AR.length + WEEKDAYS_EN.length}</span>
    </div>
  );
}
