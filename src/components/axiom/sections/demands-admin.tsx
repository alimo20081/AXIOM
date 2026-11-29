"use client";

// AXIOM — administrator demand review (Phase D). Shows the ORIGINAL text
// (immutable, verbatim), the AI interpretation with confidence indicators,
// and lets the administrator EDIT the structured items before approving.
// Conflict detection runs SERVER-SIDE (via the conflicts preview endpoint)
// against active hard administrative constraints; approving a conflicting
// item requires an explicit, audited exception reason (rule 27). Rejection
// requires an explanatory comment. AI output NEVER becomes an active
// scheduling rule without this explicit approval (rule 29).
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import {
  apiMutate, errorText, Field, FormDialog, PageHeader, StatusBadge,
  useForm, type Ctx,
} from "@/components/axiom/shared";
import { itemSummary } from "@/components/axiom/sections/my-demands";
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
  reviewer?: { username: string } | null;
  teacher: { id: string; code: string; fullNameAr: string; fullNameEn: string };
  items: { id: string; category: string; severity: string; active: boolean; payloadJson: string }[];
};

type Conflict = {
  code: string;
  hard: boolean;
  constraintId: string | null;
  params: Record<string, number | string>;
};

const CATEGORIES = ["UNAVAILABILITY", "DAY_PREFERENCE", "PERIOD_PREFERENCE", "BLOCK_PREFERENCE", "LESSON_COUNT_REQUEST", "NOTE"] as const;
const SEVERITIES = ["MANDATORY", "STRONG", "FLEXIBLE", "INFO"] as const;

function conflictText(tr: Ctx["tr"], c: Conflict): string {
  if (c.code === "WORKLOAD_EXCEEDED") {
    return `${tr("demands.conflictWorkload")} (${c.params.current}+${c.params.delta} > ${c.params.cap})`;
  }
  if (c.code === "ALL_DAYS_UNAVAILABLE") {
    return `${tr("demands.conflictAllDays")} (${c.params.days})`;
  }
  return c.code;
}

export function DemandsAdminSection(ctx: Ctx) {
  const { tr, locale, pick, fmtDate, refresh } = ctx;
  const [demands, setDemands] = useState<DemandRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  // review dialog state
  const [reviewing, setReviewing] = useState<DemandRow | null>(null);
  const [items, setItems] = useState<InterpretedItem[]>([]);
  const [comment, setComment] = useState("");
  const [conflicts, setConflicts] = useState<Conflict[] | null>(null);
  const [exceptionReason, setExceptionReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);

  const load = useCallback(() => {
    fetch("/api/demands")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("demands"))))
      .then((d: { demands: DemandRow[] }) => setDemands(d.demands))
      .catch(() => setDemands([]));
  }, []);

  useEffect(load, [load]);

  const openReview = (d: DemandRow) => {
    setReviewing(d);
    setComment(d.adminComment ?? "");
    setExceptionReason("");
    setConflicts(null);
    setDialogError(null);
    const interp = d.aiInterpretationJson
      ? (JSON.parse(d.aiInterpretationJson) as { items: InterpretedItem[] })
      : null;
    setItems(
      interp?.items?.length
        ? interp.items
        : [{ category: "NOTE", severity: "INFO", confidence: 0.3, payload: { text: "" } }],
    );
  };

  const setItem = (i: number, patch: Partial<InterpretedItem>) => {
    setItems((arr) => arr.map((x, idx) => (idx === i ? { ...x, ...patch } : x)));
  };
  const setPayloadText = (i: number, text: string) => {
    setItems((arr) =>
      arr.map((x, idx) => {
        if (idx !== i) return x;
        try {
          return { ...x, payload: JSON.parse(text) };
        } catch {
          return x;
        }
      }),
    );
  };
  const payloadText = (item: InterpretedItem) => JSON.stringify(item.payload);

  const addItem = () => {
    setItems((arr) => [...arr, { category: "NOTE", severity: "INFO", confidence: 0.3, payload: { text: "" } }]);
  };
  const removeItem = (i: number) => {
    setItems((arr) => arr.filter((_, idx) => idx !== i));
  };

  const reInterpret = async () => {
    if (!reviewing) return;
    setBusy(true);
    setDialogError(null);
    const res = await apiMutate<{ demand: DemandRow; interpretation: { items: InterpretedItem[] } }>(
      "POST",
      `/api/demands/${reviewing.id}/interpret`,
    );
    setBusy(false);
    if (!res.ok) {
      setDialogError(errorText(tr, res.error));
      return;
    }
    setItems(res.data.interpretation.items.length > 0 ? res.data.interpretation.items : items);
    load();
  };

  const checkConflicts = async () => {
    if (!reviewing) return;
    setBusy(true);
    setDialogError(null);
    const res = await apiMutate<{ conflicts: Conflict[] }>(
      "POST",
      `/api/demands/${reviewing.id}/conflicts`,
      items,
    );
    setBusy(false);
    if (!res.ok) {
      setDialogError(errorText(tr, res.error));
      return;
    }
    setConflicts(res.data.conflicts);
  };

  const submitReview = async (action: "APPROVE" | "REJECT") => {
    if (!reviewing) return;
    setBusy(true);
    setDialogError(null);
    const res = await apiMutate("PATCH", `/api/demands/${reviewing.id}/review`, {
      action,
      ...(comment.trim() ? { comment: comment.trim() } : {}),
      ...(action === "APPROVE" ? { items } : {}),
      ...(action === "APPROVE" && conflicts && conflicts.length > 0 && exceptionReason.trim()
        ? { exceptionReason: exceptionReason.trim() }
        : {}),
    });
    setBusy(false);
    if (!res.ok) {
      setDialogError(errorText(tr, res.error));
      return;
    }
    setReviewing(null);
    load();
    await refresh();
  };

  const pending = (demands ?? []).filter((d) => d.reviewStatus === "PENDING");
  const reviewed = (demands ?? []).filter((d) => d.reviewStatus !== "PENDING");

  return (
    <div className="space-y-6">
      <PageHeader title={tr("nav.demands")} subtitle={tr("demands.reviewSubtitle")} />

      {error ? (
        <div className="rounded-md border border-destructive/40 bg-destructive/10 text-destructive text-xs px-3 py-2">{error}</div>
      ) : null}

      {/* pending review queue */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">{tr("demands.pendingQueue")} <Badge variant="outline" className="ms-2 tabular-nums">{pending.length}</Badge></CardTitle>
        </CardHeader>
        <CardContent>
          {demands === null ? (
            <p className="text-sm text-muted-foreground">{tr("common.loading")}</p>
          ) : pending.length === 0 ? (
            <p className="text-sm text-muted-foreground">{tr("demands.noPending")}</p>
          ) : (
            <div className="space-y-3">
              {pending.map((d) => {
                const interp = d.aiInterpretationJson
                  ? (JSON.parse(d.aiInterpretationJson) as { provider: string; confidence: number; items: InterpretedItem[] })
                  : null;
                return (
                  <div key={d.id} className="rounded-lg border p-3 space-y-2">
                    <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground flex-wrap">
                      <span className="font-medium text-foreground">{pick(d.teacher.fullNameAr, d.teacher.fullNameEn)} <span dir="ltr">({d.teacher.code})</span></span>
                      <span className="flex items-center gap-2 flex-wrap">
                        {fmtDate(d.submittedAt)}
                        <Badge variant="outline" dir="ltr">{d.language.toUpperCase()}</Badge>
                        {interp ? (
                          <Badge variant="outline" className="tabular-nums" dir="ltr">
                            AI {Math.round((interp.confidence ?? 0) * 100)}% · {interp.items.length}
                          </Badge>
                        ) : (
                          <Badge variant="destructive" className="text-xs">{tr(`demands.aiStatus.${d.aiStatus}` as Parameters<typeof tr>[0])}</Badge>
                        )}
                      </span>
                    </div>
                    <p className="text-sm" dir="auto"><bdi>{d.originalText}</bdi></p>
                    <Button size="sm" variant="outline" className="h-7" onClick={() => openReview(d)}>
                      {tr("demands.review")}
                    </Button>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {/* review history */}
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">{tr("demands.reviewHistory")}</CardTitle></CardHeader>
        <CardContent>
          {demands === null || reviewed.length === 0 ? (
            <p className="text-sm text-muted-foreground">{tr("demands.noReviewed")}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{tr("teachers.name")}</TableHead>
                  <TableHead>{tr("demands.original")}</TableHead>
                  <TableHead>{tr("audit.actor")}</TableHead>
                  <TableHead>{tr("demands.status")}</TableHead>
                  <TableHead>{tr("demands.approvedItems")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {reviewed.map((d) => (
                  <TableRow key={d.id}>
                    <TableCell className="text-sm">{pick(d.teacher.fullNameAr, d.teacher.fullNameEn)}</TableCell>
                    <TableCell className="text-xs max-w-64 truncate" dir="auto"><bdi>{d.originalText}</bdi></TableCell>
                    <TableCell className="text-xs" dir="ltr">{d.reviewer?.username ?? "—"}</TableCell>
                    <TableCell>
                      <StatusBadge
                        label={tr(`demands.status.${d.reviewStatus}` as Parameters<typeof tr>[0])}
                        tone={d.reviewStatus === "APPROVED" ? "ok" : "bad"}
                      />
                    </TableCell>
                    <TableCell className="text-center tabular-nums">{d.items.filter((i) => i.active).length}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {/* review dialog */}
      <FormDialog
        open={reviewing !== null}
        title={tr("demands.reviewTitle")}
        onClose={() => setReviewing(null)}
        onSubmit={() => submitReview("APPROVE")}
        submitLabel={tr("demands.approve")}
        busy={busy}
        tr={tr}
        wide
      >
        {reviewing ? (
          <>
            {/* original text — immutable, shown verbatim */}
            <div className="rounded-md border bg-muted/30 p-3 space-y-1">
              <p className="text-xs text-muted-foreground">{tr("demands.original")} <Badge variant="outline" className="ms-1" dir="ltr">{reviewing.language.toUpperCase()}</Badge></p>
              <p className="text-sm" dir="auto"><bdi>{reviewing.originalText}</bdi></p>
              <p className="text-[11px] text-muted-foreground/70">{tr("demands.immutableNote")}</p>
            </div>

            {/* AI interpretation — advisory, editable */}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-muted-foreground">
                  {tr("demands.aiItems")} {reviewing.aiModel ? <Badge variant="outline" dir="ltr" className="text-[10px]">{reviewing.aiModel}</Badge> : null}
                </span>
                <Button type="button" size="sm" variant="ghost" className="h-7" onClick={reInterpret} disabled={busy}>
                  {tr("demands.reInterpret")}
                </Button>
              </div>
              {items.length === 0 ? (
                <p className="text-sm text-muted-foreground">{tr("demands.aiNoItems")}</p>
              ) : (
                <div className="space-y-2">
                  {items.map((item, i) => (
                    <div key={`${i}:${item.category}:${payloadText(item)}`} className="rounded-md border p-2.5 space-y-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant={item.confidence >= 0.75 ? "secondary" : item.confidence >= 0.5 ? "outline" : "destructive"} className="text-[10px] tabular-nums" dir="ltr">
                          {Math.round(item.confidence * 100)}%
                        </Badge>
                        <span className="text-xs text-muted-foreground flex-1 min-w-0 truncate" dir="auto">{itemSummary(item, locale)}</span>
                        <Button type="button" size="sm" variant="ghost" className="h-6 text-destructive px-2" onClick={() => removeItem(i)}>×</Button>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <Select value={item.category} onValueChange={(v) => setItem(i, { category: v as InterpretedItem["category"] })}>
                          <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                          <SelectContent>
                            {CATEGORIES.map((c) => (
                              <SelectItem key={c} value={c}>{tr(`demands.category.${c}` as Parameters<typeof tr>[0])}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <Select value={item.severity} onValueChange={(v) => setItem(i, { severity: v as InterpretedItem["severity"] })}>
                          <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                          <SelectContent>
                            {SEVERITIES.map((s) => (
                              <SelectItem key={s} value={s}>{tr(`demands.severity.${s}` as Parameters<typeof tr>[0])}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      <Input
                        className="font-mono text-xs"
                        dir="ltr"
                        defaultValue={payloadText(item)}
                        onBlur={(e) => setPayloadText(i, e.target.value)}
                        placeholder="payload JSON"
                      />
                      {item.explanation ? (
                        <p className="text-[11px] text-muted-foreground" dir="auto">{item.explanation}</p>
                      ) : null}
                    </div>
                  ))}
                  <Button type="button" size="sm" variant="outline" className="h-7" onClick={addItem}>{tr("demands.addItem")}</Button>
                </div>
              )}
              <p className="text-[11px] text-muted-foreground/70">{tr("demands.editItemsNote")}</p>
            </div>

            {/* conflict check */}
            <div className="space-y-2">
              <Button type="button" size="sm" variant="outline" onClick={checkConflicts} disabled={busy}>
                {tr("demands.checkConflicts")}
              </Button>
              {conflicts !== null ? (
                conflicts.length === 0 ? (
                  <StatusBadge label={tr("demands.noConflicts")} tone="ok" />
                ) : (
                  <div className="space-y-1.5">
                    {conflicts.map((c, i) => (
                      <div key={i} className="rounded-md border border-destructive/40 bg-destructive/10 text-destructive text-xs px-3 py-2" role="alert">
                        {conflictText(tr, c)}
                      </div>
                    ))}
                    <Field label={tr("demands.exceptionReason")} hint={tr("demands.exceptionReasonHint")}>
                      <Textarea value={exceptionReason} onChange={(e) => setExceptionReason(e.target.value)} dir="auto" rows={2} />
                    </Field>
                  </div>
                )
              ) : null}
            </div>

            {/* review comment */}
            <Field label={tr("demands.comment")} hint={tr("demands.commentHint")}>
              <Textarea value={comment} onChange={(e) => setComment(e.target.value)} dir="auto" rows={2} />
            </Field>

            {dialogError ? (
              <div className="rounded-md border border-destructive/40 bg-destructive/10 text-destructive text-xs px-3 py-2">{dialogError}</div>
            ) : null}

            <div className="flex justify-end gap-2 border-t pt-3">
              <Button type="button" variant="destructive" disabled={busy} onClick={() => submitReview("REJECT")}>
                {tr("demands.reject")}
              </Button>
            </div>
          </>
        ) : null}
      </FormDialog>
    </div>
  );
}
