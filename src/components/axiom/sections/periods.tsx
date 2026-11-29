"use client";

// AXIOM — period & break configuration (Phase C). The canonical orderIndex
// (1..N including breaks, ADR-011) is editable; up/down reordering sends the
// full new order through POST /api/periods/reorder (atomic renormalization).
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  apiMutate, ConfirmDialog, errorText, Field, FormDialog, PageHeader,
  StatusBadge, useForm, type Ctx, type PeriodRow,
} from "@/components/axiom/shared";
import { Input } from "@/components/ui/input";

type PeriodForm = {
  orderIndex: string; nameAr: string; nameEn: string;
  startTime: string; endTime: string; kind: string;
};

export function PeriodsSection(ctx: Ctx) {
  const { tr, data, refresh } = ctx;
  const periods = data.periods ?? [];

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const form = useForm<PeriodForm>({
    orderIndex: "", nameAr: "", nameEn: "", startTime: "08:00", endTime: "08:45", kind: "TEACHING",
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState<PeriodRow | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const nextIndex = (periods.at(-1)?.orderIndex ?? 0) + 1;

  const openCreate = () => {
    setEditingId(null);
    form.reset({
      orderIndex: String(nextIndex),
      nameAr: "", nameEn: "",
      startTime: "08:00", endTime: "08:45", kind: "TEACHING",
    });
    setError(null);
    setDialogOpen(true);
  };
  const openEdit = (p: PeriodRow) => {
    setEditingId(p.id);
    form.reset({
      orderIndex: String(p.orderIndex),
      nameAr: p.nameAr, nameEn: p.nameEn,
      startTime: p.startTime, endTime: p.endTime, kind: p.kind,
    });
    setError(null);
    setDialogOpen(true);
  };
  const submit = async () => {
    setBusy(true);
    setError(null);
    const payload = {
      orderIndex: Number(form.form.orderIndex),
      nameAr: form.form.nameAr,
      nameEn: form.form.nameEn,
      startTime: form.form.startTime,
      endTime: form.form.endTime,
      kind: form.form.kind,
    };
    const res = editingId
      ? await apiMutate("PATCH", `/api/periods/${editingId}`, payload)
      : await apiMutate("POST", "/api/periods", {
          academicYearId: data.academicYear?.id ?? "",
          ...payload,
        });
    setBusy(false);
    if (!res.ok) {
      setError(errorText(tr, res.error));
      return;
    }
    setDialogOpen(false);
    await refresh();
  };
  const move = async (p: PeriodRow, dir: -1 | 1) => {
    const idx = periods.findIndex((x) => x.id === p.id);
    const target = idx + dir;
    if (target < 0 || target >= periods.length) return;
    const ordered = [...periods];
    [ordered[idx], ordered[target]] = [ordered[target], ordered[idx]];
    const res = await apiMutate("POST", "/api/periods/reorder", {
      academicYearId: p.academicYearId,
      orderedIds: ordered.map((x) => x.id),
    });
    if (!res.ok) setError(errorText(tr, res.error));
    await refresh();
  };
  const confirmDelete = async () => {
    if (!deleting) return;
    setBusy(true);
    setDeleteError(null);
    const res = await apiMutate("DELETE", `/api/periods/${deleting.id}`);
    setBusy(false);
    if (!res.ok) {
      setDeleteError(errorText(tr, res.error));
      return;
    }
    setDeleting(null);
    await refresh();
  };

  return (
    <div className="space-y-4">
      <PageHeader
        title={tr("nav.periods")}
        subtitle={data.academicYear?.name}
        action={<Button size="sm" onClick={openCreate}>{tr("periods.add")}</Button>}
      />
      {error ? (
        <div className="rounded-md border border-destructive/40 bg-destructive/10 text-destructive text-xs px-3 py-2">{error}</div>
      ) : null}
      {periods.length === 0 ? (
        <div className="rounded-md border p-4 text-sm text-muted-foreground">{tr("periods.empty")}</div>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-14">{tr("period.order")}</TableHead>
              <TableHead>{tr("period.name")}</TableHead>
              <TableHead>{tr("period.from")}</TableHead>
              <TableHead>{tr("period.to")}</TableHead>
              <TableHead>{tr("period.kind")}</TableHead>
              <TableHead className="w-36">{tr("years.actions")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {periods.map((p, i) => (
              <TableRow key={p.id} className={p.kind === "BREAK" ? "bg-muted/40" : undefined}>
                <TableCell className="font-medium tabular-nums">{p.orderIndex}</TableCell>
                <TableCell>{ctx.pick(p.nameAr, p.nameEn)}</TableCell>
                <TableCell className="tabular-nums" dir="ltr">{p.startTime}</TableCell>
                <TableCell className="tabular-nums" dir="ltr">{p.endTime}</TableCell>
                <TableCell>
                  <StatusBadge
                    label={p.kind === "BREAK" ? tr("period.break") : tr("period.teaching")}
                    tone={p.kind === "BREAK" ? "warn" : "ok"}
                  />
                </TableCell>
                <TableCell>
                  <div className="flex gap-1">
                    <Button size="sm" variant="ghost" className="h-7 px-2" disabled={i === 0} onClick={() => move(p, -1)}>↑</Button>
                    <Button size="sm" variant="ghost" className="h-7 px-2" disabled={i === periods.length - 1} onClick={() => move(p, 1)}>↓</Button>
                    <Button size="sm" variant="ghost" className="h-7" onClick={() => openEdit(p)}>{tr("actions.edit")}</Button>
                    <Button size="sm" variant="ghost" className="h-7 text-destructive" onClick={() => { setDeleteError(null); setDeleting(p); }}>
                      {tr("actions.delete")}
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      <p className="text-xs text-muted-foreground">{tr("periods.hint")}</p>

      <FormDialog
        open={dialogOpen}
        title={editingId ? tr("periods.edit") : tr("periods.add")}
        onClose={() => setDialogOpen(false)}
        onSubmit={submit}
        submitLabel={tr("actions.save")}
        busy={busy}
        tr={tr}
      >
        <div className="grid grid-cols-2 gap-3">
          <Field label={tr("period.order")} hint={tr("periods.orderHint")}>
            <Input type="number" min={1} value={form.form.orderIndex} onChange={(e) => form.set("orderIndex", e.target.value)} dir="ltr" />
          </Field>
          <Field label={tr("period.kind")}>
            <Select value={form.form.kind} onValueChange={(v) => form.set("kind", v)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="TEACHING">{tr("period.teaching")}</SelectItem>
                <SelectItem value="BREAK">{tr("period.break")}</SelectItem>
              </SelectContent>
            </Select>
          </Field>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label={tr("classes.nameArLabel")}>
            <Input value={form.form.nameAr} onChange={(e) => form.set("nameAr", e.target.value)} dir="rtl" />
          </Field>
          <Field label={tr("classes.nameEnLabel")}>
            <Input value={form.form.nameEn} onChange={(e) => form.set("nameEn", e.target.value)} dir="ltr" />
          </Field>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label={tr("period.from")} hint="HH:MM">
            <Input value={form.form.startTime} onChange={(e) => form.set("startTime", e.target.value)} dir="ltr" placeholder="08:00" />
          </Field>
          <Field label={tr("period.to")} hint="HH:MM">
            <Input value={form.form.endTime} onChange={(e) => form.set("endTime", e.target.value)} dir="ltr" placeholder="08:45" />
          </Field>
        </div>
        {error ? <div className="text-xs text-destructive">{error}</div> : null}
      </FormDialog>

      <ConfirmDialog
        open={deleting !== null}
        title={tr("periods.deleteTitle")}
        message={deleteError ?? tr("periods.deleteWarning")}
        confirmLabel={tr("actions.delete")}
        onConfirm={confirmDelete}
        onClose={() => setDeleting(null)}
        busy={busy}
        tr={tr}
      />
    </div>
  );
}
