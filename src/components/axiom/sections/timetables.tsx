"use client";

// AXIOM — timetables section (Phase F/G): version list, manual editor
// launcher, independent validation, publishing (school/classes/grades),
// restore (new draft from any version), and version comparison.
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "sonner";
import type { Ctx } from "@/components/axiom/shared";
import { TimetableEditor } from "@/components/axiom/editor/timetable-editor";

type VersionRow = {
  id: string;
  scope: string;
  scopeKey: string;
  versionLabel: string;
  status: string;
  generatedBy: string;
  checksum: string | null;
  publishedAt: string | null;
  createdAt: string;
  lessonCount: number;
  grade: { id: string; level: number } | null;
  classGroup: { id: string; code: string } | null;
  parentTimetable: { id: string; versionLabel: string } | null;
};

type DiffResult = {
  a: { id: string; versionLabel: string; status: string; scope: string };
  b: { id: string; versionLabel: string; status: string; scope: string };
  diff: {
    added: Array<{ dayIndex: number; periodIndex: number; length: number }>;
    removed: Array<{ dayIndex: number; periodIndex: number; length: number }>;
    moved: Array<{ assignmentId: string; from: { dayIndex: number; periodIndex: number }; to: { dayIndex: number; periodIndex: number } }>;
    unchanged: number;
  };
};

export function TimetablesSection({ ctx }: { ctx: Ctx }) {
  const { tr, data, fmtDate } = ctx;
  const [versions, setVersions] = useState<VersionRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [publishDialog, setPublishDialog] = useState<{ id: string } | null>(null);
  const [publishMode, setPublishMode] = useState<"SCHOOL" | "GRADES" | "CLASSES">("SCHOOL");
  const [publishSelection, setPublishSelection] = useState<Record<string, boolean>>({});
  const [compareDialog, setCompareDialog] = useState<{ a: string; otherId: string; result: DiffResult | null } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/timetables");
      if (res.ok) {
        const payload = (await res.json()) as { timetables: VersionRow[] };
        setVersions(payload.timetables);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (editingId) return;
    void load();
  }, [editingId, load]);

  const act = useCallback(async (id: string, action: string, body?: unknown) => {
    setBusyId(id);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/timetables/${id}/${action}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      const payload = await res.json();
      if (!res.ok) {
        setError(payload?.error?.message ?? tr("common.error"));
        if (payload?.error?.conflicts) {
          setError(
            (payload.error.message ?? "") + " " + payload.error.conflicts.slice(0, 3).join(" · "),
          );
        }
        return null;
      }
      await load();
      await ctx.refresh();
      return payload;
    } catch {
      setError(tr("common.error"));
      return null;
    } finally {
      setBusyId(null);
    }
  }, [load, ctx, tr]);

  const validate = async (id: string) => {
    const payload = await act(id, "validate");
    if (payload) toast.success(tr("timetables.validatedNotice"));
  };

  const publish = async () => {
    if (!publishDialog) return;
    const ids =
      publishMode === "SCHOOL"
        ? undefined
        : Object.entries(publishSelection)
            .filter(([, v]) => v)
            .map(([k]) => k);
    if (publishMode !== "SCHOOL" && (!ids || ids.length === 0)) {
      setError(tr("solver.selectClasses"));
      return;
    }
    const payload = await act(publishDialog.id, "publish", { mode: publishMode, ids });
    if (payload) {
      toast.success(tr("timetables.publishedNotice"));
      setPublishDialog(null);
      setPublishSelection({});
    }
  };

  const restore = async (id: string) => {
    const payload = await act(id, "restore");
    if (payload) {
      toast.success(payload.timetable.versionLabel);
      setEditingId(payload.timetable.id);
    }
  };

  const compare = async (a: string, otherId: string) => {
    setCompareDialog({ a, otherId, result: null });
    const res = await fetch(`/api/timetables/${a}/compare?otherId=${otherId}`);
    if (res.ok) {
      const payload = (await res.json()) as DiffResult;
      setCompareDialog({ a, otherId, result: payload });
    }
  };

  const allClasses = (data.grades ?? []).flatMap((g) => g.classes);

  if (editingId) {
    return (
      <div className="space-y-3">
        <Button variant="ghost" size="sm" onClick={() => setEditingId(null)}>
          ← {tr("editor.back")}
        </Button>
        <TimetableEditor ctx={ctx} timetableId={editingId} />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h1 className="text-xl font-semibold">{tr("timetables.title")}</h1>
        <p className="text-sm text-muted-foreground">{tr("timetables.subtitle")}</p>
      </div>

      {error ? (
        <div className="rounded-md border border-destructive/40 bg-destructive/10 p-2 text-sm text-destructive">
          {error}
        </div>
      ) : null}
      {notice ? (
        <div className="rounded-md border border-emerald-500/40 bg-emerald-500/10 p-2 text-sm">
          {notice}
        </div>
      ) : null}

      <Card>
        <CardContent>
          {loading ? (
            <p className="text-sm text-muted-foreground">{tr("common.loading")}</p>
          ) : versions.length === 0 ? (
            <p className="text-sm text-muted-foreground">{tr("timetables.noVersions")}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{tr("timetables.version")}</TableHead>
                  <TableHead>{tr("timetables.status")}</TableHead>
                  <TableHead>{tr("timetables.generatedBy")}</TableHead>
                  <TableHead>{tr("timetables.lessons")}</TableHead>
                  <TableHead>{tr("timetables.publishedAt")}</TableHead>
                  <TableHead>{tr("timetables.created")}</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {versions.map((v) => (
                  <TableRow key={v.id}>
                    <TableCell className="text-xs font-medium">
                      {v.scope === "SCHOOL"
                        ? v.versionLabel
                        : `${v.classGroup?.code ?? v.grade?.level ?? v.scopeKey.split(":")[0]} · ${v.versionLabel}`}
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant={
                          v.status === "PUBLISHED" ? "default"
                            : v.status === "ARCHIVED" ? "outline"
                              : "secondary"
                        }
                      >
                        {tr(`timetables.status.${v.status}` as never)}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-xs">{v.generatedBy}</TableCell>
                    <TableCell className="text-xs tabular-nums">{v.lessonCount}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {v.publishedAt ? fmtDate(v.publishedAt) : "—"}
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {fmtDate(v.createdAt)}
                    </TableCell>
                    <TableCell className="space-x-1 whitespace-nowrap">
                      {(v.status === "DRAFT" || v.status === "VALIDATED") ? (
                        <>
                          <Button
                            size="sm" variant="outline"
                            onClick={() => setEditingId(v.id)}
                            disabled={busyId === v.id}
                          >
                            {tr("timetables.edit")}
                          </Button>
                          {v.status === "DRAFT" ? (
                            <Button
                              size="sm" variant="outline"
                              onClick={() => void validate(v.id)}
                              disabled={busyId === v.id}
                            >
                              {tr("timetables.validate")}
                            </Button>
                          ) : null}
                          {v.status === "VALIDATED" ? (
                            <Button
                              size="sm"
                              onClick={() => {
                                setPublishMode("SCHOOL");
                                setPublishSelection({});
                                setPublishDialog({ id: v.id });
                              }}
                              disabled={busyId === v.id}
                            >
                              {tr("timetables.publish")}
                            </Button>
                          ) : null}
                        </>
                      ) : null}
                      <Button
                        size="sm" variant="ghost"
                        onClick={() => void restore(v.id)}
                        disabled={busyId === v.id}
                      >
                        {tr("timetables.restore")}
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {/* publish dialog */}
      <Dialog open={!!publishDialog} onOpenChange={(o) => !o && setPublishDialog(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{tr("timetables.publish")}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="flex gap-1">
              {(["SCHOOL", "GRADES", "CLASSES"] as const).map((m) => (
                <Button
                  key={m}
                  size="sm"
                  variant={publishMode === m ? "default" : "outline"}
                  onClick={() => setPublishMode(m)}
                >
                  {tr(
                    (m === "SCHOOL" ? "timetables.publishSchool"
                      : m === "GRADES" ? "timetables.publishGrades"
                        : "timetables.publishClasses") as never,
                  )}
                </Button>
              ))}
            </div>
            {publishMode !== "SCHOOL" ? (
              <div className="max-h-56 overflow-y-auto rounded-md border p-2 space-y-1">
                {(publishMode === "GRADES"
                  ? (data.grades ?? []).map((g) => ({
                      id: g.id,
                      label: tr("editor.view.class") + " " + (g.nameEn ?? g.level),
                    }))
                  : allClasses.map((c) => ({ id: c.id, label: c.code }))
                ).map((item) => (
                  <label key={item.id} className="flex items-center gap-2 text-sm">
                    <Checkbox
                      checked={!!publishSelection[item.id]}
                      onCheckedChange={(v) =>
                        setPublishSelection((prev) => ({ ...prev, [item.id]: v === true }))
                      }
                    />
                    {item.label}
                  </label>
                ))}
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">
                {tr("timetables.publishSchool")}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPublishDialog(null)}>
              {tr("common.cancel")}
            </Button>
            <Button onClick={() => void publish()}>
              {tr("timetables.publish")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* compare dialog (invoked from a version's context below) */}
      <Dialog open={!!compareDialog} onOpenChange={(o) => !o && setCompareDialog(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{tr("timetables.diff")}</DialogTitle>
          </DialogHeader>
          {compareDialog?.result ? (
            <div className="space-y-2 text-sm">
              <p className="text-xs text-muted-foreground">
                {compareDialog.result.a.versionLabel} ↔ {compareDialog.result.b.versionLabel}
              </p>
              <div className="grid grid-cols-4 gap-2 text-center">
                <div className="rounded-md border p-2">
                  <p className="text-lg font-semibold tabular-nums">
                    {compareDialog.result.diff.added.length}
                  </p>
                  <p className="text-xs text-muted-foreground">{tr("timetables.diff.added")}</p>
                </div>
                <div className="rounded-md border p-2">
                  <p className="text-lg font-semibold tabular-nums">
                    {compareDialog.result.diff.removed.length}
                  </p>
                  <p className="text-xs text-muted-foreground">{tr("timetables.diff.removed")}</p>
                </div>
                <div className="rounded-md border p-2">
                  <p className="text-lg font-semibold tabular-nums">
                    {compareDialog.result.diff.moved.length}
                  </p>
                  <p className="text-xs text-muted-foreground">{tr("timetables.diff.moved")}</p>
                </div>
                <div className="rounded-md border p-2">
                  <p className="text-lg font-semibold tabular-nums">
                    {compareDialog.result.diff.unchanged}
                  </p>
                  <p className="text-xs text-muted-foreground">{tr("timetables.diff.unchanged")}</p>
                </div>
              </div>
              {compareDialog.result.diff.moved.length > 0 ? (
                <div className="max-h-40 overflow-y-auto text-xs space-y-1">
                  {compareDialog.result.diff.moved.slice(0, 12).map((m, i) => (
                    <p key={i} className="font-mono" dir="ltr">
                      {m.assignmentId.slice(-6)}: {m.from.dayIndex}/{m.from.periodIndex} → {m.to.dayIndex}/{m.to.periodIndex}
                    </p>
                  ))}
                </div>
              ) : null}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">{tr("common.loading")}</p>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
