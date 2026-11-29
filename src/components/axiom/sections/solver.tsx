"use client";

// AXIOM — solver section (Phase E): generate timetables through the real
// CP-SAT engine, inspect run history, and read infeasibility explanations.
// Partial regeneration (E6): pick classes + a baseline version.
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { Ctx } from "@/components/axiom/shared";

type RunRow = {
  id: string;
  status: string;
  resultStatus: string | null;
  objectiveValue: number | null;
  softPenalty: number | null;
  durationMs: number | null;
  createdAt: string;
  paramsJson: string;
  logJson: string | null;
  timetable: { id: string; versionLabel: string; status: string } | null;
};

type ExplanationElement = {
  id: string;
  type: string;
  messageEn: string;
  messageAr: string | null;
};

export function SolverSection({ ctx }: { ctx: Ctx }) {
  const { tr, locale, pick, data, refresh, fmtDate } = ctx;
  const [runs, setRuns] = useState<RunRow[]>([]);
  const [versions, setVersions] = useState<
    { id: string; versionLabel: string; status: string }[]
  >([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [datasetErrors, setDatasetErrors] = useState<
    { code: string; message: string }[]
  >([]);
  const [explanation, setExplanation] = useState<{
    summaryEn: string;
    summaryAr: string | null;
    elements: ExplanationElement[];
    note?: string;
  } | null>(null);
  const [timeBudget, setTimeBudget] = useState("15");
  const [regenClasses, setRegenClasses] = useState<Record<string, boolean>>({});
  const [baseline, setBaseline] = useState("none");

  const loadRuns = useCallback(async () => {
    const res = await fetch("/api/solver/runs");
    if (res.ok) {
      const payload = (await res.json()) as { runs: RunRow[] };
      setRuns(payload.runs);
    }
    const vres = await fetch("/api/timetables");
    if (vres.ok) {
      const payload = (await vres.json()) as {
        timetables: { id: string; versionLabel: string; status: string }[];
      };
      setVersions(payload.timetables);
    }
  }, []);

  useEffect(() => {
    void loadRuns();
  }, [loadRuns]);

  const allClasses = (data.grades ?? []).flatMap((g) => g.classes);

  const generate = useCallback(
    async (scope: { kind: "FULL" } | { kind: "CLASSES"; ids: string[] }) => {
      setBusy(true);
      setError(null);
      setDatasetErrors([]);
      setExplanation(null);
      try {
        const res = await fetch("/api/solver/runs", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            maxTimeSeconds: parseInt(timeBudget, 10) || 15,
            ...(scope.kind === "CLASSES" ? { scope } : {}),
            ...(baseline !== "none" ? { baselineTimetableId: baseline } : {}),
          }),
        });
        const payload = await res.json();
        if (res.ok) {
          if (payload.status === "INFEASIBLE" && payload.explanation) {
            setExplanation(payload.explanation);
          }
          await loadRuns();
          await refresh();
        } else {
          const err = payload?.error ?? {};
          setError(err.message ?? payload?.message ?? tr("common.error"));
          if (err.datasetErrors) setDatasetErrors(err.datasetErrors);
          if (payload?.explanation) setExplanation(payload.explanation);
          if (payload?.error?.explanation) setExplanation(payload.error.explanation);
        }
      } catch {
        setError(tr("common.error"));
      } finally {
        setBusy(false);
      }
    },
    [timeBudget, baseline, loadRuns, refresh, tr],
  );

  const selectedClassIds = Object.entries(regenClasses)
    .filter(([, v]) => v)
    .map(([k]) => k);

  const statusBadge = (s: string | null) => {
    const key = s ? `solver.status.${s}` : "solver.status.UNKNOWN";
    const variant =
      s === "OPTIMAL" ? "secondary" : s === "FEASIBLE" ? "secondary"
        : s === "INFEASIBLE" || s === "ERROR" ? "destructive" : "outline";
    return <Badge variant={variant}>{tr(key as never)}</Badge>;
  };

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h1 className="text-xl font-semibold">{tr("solver.title")}</h1>
        <p className="text-sm text-muted-foreground">{tr("solver.subtitle")}</p>
      </div>

      <Card>
        <CardContent className="p-4 space-y-3">
          <div className="flex flex-wrap items-center gap-3">
            <Button onClick={() => void generate({ kind: "FULL" })} disabled={busy}>
              {busy ? tr("solver.generating") : tr("solver.generate")}
            </Button>
            <div className="flex items-center gap-1">
              <Label className="text-xs text-muted-foreground">{tr("solver.timeBudget")}</Label>
              <Select value={timeBudget} onValueChange={setTimeBudget}>
                <SelectTrigger className="w-20"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {["10", "15", "20"].map((s) => (
                    <SelectItem key={s} value={s}>{s}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-2 border-t pt-3">
            <p className="text-sm font-medium">{tr("solver.regenerate")}</p>
            <p className="text-xs text-muted-foreground">{tr("solver.regenerateHint")}</p>
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-1">
                <Label className="text-xs text-muted-foreground">{tr("solver.baseline")}</Label>
                <Select value={baseline} onValueChange={setBaseline}>
                  <SelectTrigger className="w-28"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">{tr("solver.none")}</SelectItem>
                    {versions.map((v) => (
                      <SelectItem key={v.id} value={v.id}>
                        {v.versionLabel} · {tr(`timetables.status.${v.status}` as never)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <Button
                variant="outline"
                disabled={busy || selectedClassIds.length === 0}
                onClick={() => void generate({ kind: "CLASSES", ids: selectedClassIds })}
              >
                {tr("solver.regenerate")}
              </Button>
            </div>
            <div className="flex flex-wrap gap-2">
              {allClasses.map((c) => (
                <label key={c.id} className="flex items-center gap-1 text-xs">
                  <Checkbox
                    checked={!!regenClasses[c.id]}
                    onCheckedChange={(v) =>
                      setRegenClasses((prev) => ({ ...prev, [c.id]: v === true }))
                    }
                  />
                  {c.code}
                </label>
              ))}
            </div>
          </div>

          {error ? (
            <div className="rounded-md border border-destructive/40 bg-destructive/10 p-2 text-sm text-destructive">
              {error}
            </div>
          ) : null}
          {datasetErrors.length > 0 ? (
            <div className="rounded-md border border-destructive/40 bg-destructive/10 p-2 text-xs text-destructive space-y-1">
              <p className="font-semibold">{tr("solver.datasetErrors")}</p>
              {datasetErrors.map((e, i) => (
                <p key={i}>{e.message}</p>
              ))}
            </div>
          ) : null}
          {explanation ? (
            <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-xs space-y-1">
              <p className="font-semibold">{tr("solver.explanation")}</p>
              <p>{pick(explanation.summaryAr, explanation.summaryEn)}</p>
              <ul className="list-disc ps-4 space-y-0.5">
                {explanation.elements.map((e) => (
                  <li key={e.id}>
                    {pick(e.messageAr, e.messageEn)}
                  </li>
                ))}
              </ul>
              {explanation.note ? (
                <p className="text-muted-foreground">{tr("solver.explanationNote")}</p>
              ) : null}
            </div>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardContent>
          <h2 className="text-sm font-semibold mb-2">{tr("solver.runs")}</h2>
          {runs.length === 0 ? (
            <p className="text-sm text-muted-foreground">{tr("solver.noRuns")}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{tr("solver.run")}</TableHead>
                  <TableHead>{tr("solver.status")}</TableHead>
                  <TableHead>{tr("timetables.version")}</TableHead>
                  <TableHead>{tr("solver.totalPenalty")}</TableHead>
                  <TableHead>{tr("solver.wallTime")}</TableHead>
                  <TableHead>{tr("demands.submittedAt")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {runs.map((r) => {
                  const log = r.logJson ? JSON.parse(r.logJson) : null;
                  return (
                    <TableRow key={r.id}>
                      <TableCell className="font-mono text-xs" dir="ltr">
                        {r.id.slice(-6)}
                      </TableCell>
                      <TableCell>
                        {statusBadge(r.resultStatus ?? (r.status === "COMPLETED" ? "UNKNOWN" : r.status === "FAILED" ? "ERROR" : "UNKNOWN"))}
                      </TableCell>
                      <TableCell className="text-xs">
                        {r.timetable ? r.timetable.versionLabel : "—"}
                      </TableCell>
                      <TableCell className="text-xs tabular-nums">
                        {r.softPenalty ?? "—"}
                        {log?.objective?.fairnessM != null
                          ? ` · M* ${log.objective.fairnessM}`
                          : ""}
                      </TableCell>
                      <TableCell className="text-xs tabular-nums">
                        {r.durationMs != null ? `${(r.durationMs / 1000).toFixed(1)}s` : "—"}
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {fmtDate(r.createdAt)}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
