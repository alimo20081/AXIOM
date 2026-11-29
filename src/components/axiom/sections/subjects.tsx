"use client";

// AXIOM — subject management (Phase C): code/names/color/block cap/special
// room/archive. Block cap is 1..4 (zod + DB CHECK); shrinking below placed
// lesson lengths is blocked server-side with an explanation.
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Checkbox } from "@/components/ui/checkbox";
import {
  apiMutate, ConfirmDialog, errorText, Field, FormDialog, PageHeader,
  StatusBadge, useForm, type Ctx, type SubjectRow,
} from "@/components/axiom/shared";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

type SubjectForm = {
  code: string; nameAr: string; nameEn: string; color: string;
  maxBlockLength: string; requiresSpecialRoom: boolean; notes: string;
};

export function SubjectsSection(ctx: Ctx) {
  const { tr, data, refresh, fmtInt } = ctx;
  const subjects = data.subjects ?? [];

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const form = useForm<SubjectForm>({
    code: "", nameAr: "", nameEn: "", color: "#3AAFA9",
    maxBlockLength: "1", requiresSpecialRoom: false, notes: "",
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState<SubjectRow | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const openCreate = () => {
    setEditingId(null);
    form.reset({ code: "", nameAr: "", nameEn: "", color: "#3AAFA9", maxBlockLength: "1", requiresSpecialRoom: false, notes: "" });
    setError(null);
    setDialogOpen(true);
  };
  const openEdit = (s: SubjectRow) => {
    setEditingId(s.id);
    form.reset({
      code: s.code, nameAr: s.nameAr, nameEn: s.nameEn, color: s.color,
      maxBlockLength: String(s.maxBlockLength),
      requiresSpecialRoom: s.requiresSpecialRoom,
      notes: s.notes ?? "",
    });
    setError(null);
    setDialogOpen(true);
  };
  const submit = async () => {
    setBusy(true);
    setError(null);
    const payload = {
      code: form.form.code,
      nameAr: form.form.nameAr,
      nameEn: form.form.nameEn,
      color: form.form.color,
      maxBlockLength: Number(form.form.maxBlockLength),
      requiresSpecialRoom: form.form.requiresSpecialRoom,
      ...(form.form.notes ? { notes: form.form.notes } : {}),
    };
    const res = editingId
      ? await apiMutate("PATCH", `/api/subjects/${editingId}`, payload)
      : await apiMutate("POST", "/api/subjects", { academicYearId: data.academicYear?.id ?? "", ...payload });
    setBusy(false);
    if (!res.ok) {
      setError(errorText(tr, res.error));
      return;
    }
    setDialogOpen(false);
    await refresh();
  };
  const toggleArchive = async (s: SubjectRow) => {
    const res = await apiMutate("PATCH", `/api/subjects/${s.id}`, { archived: !s.archived });
    if (!res.ok) setError(errorText(tr, res.error));
    await refresh();
  };
  const confirmDelete = async () => {
    if (!deleting) return;
    setBusy(true);
    setDeleteError(null);
    const res = await apiMutate("DELETE", `/api/subjects/${deleting.id}`);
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
        title={tr("nav.subjects")}
        subtitle={data.academicYear?.name}
        action={<Button size="sm" onClick={openCreate}>{tr("subjects.add")}</Button>}
      />
      {error ? (
        <div className="rounded-md border border-destructive/40 bg-destructive/10 text-destructive text-xs px-3 py-2">{error}</div>
      ) : null}
      {subjects.length === 0 ? (
        <div className="rounded-md border p-4 text-sm text-muted-foreground">{tr("subjects.empty")}</div>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{tr("subjects.code")}</TableHead>
              <TableHead>{tr("subjects.name")}</TableHead>
              <TableHead className="text-center">{tr("subjects.block")}</TableHead>
              <TableHead className="text-center">{tr("subjects.special")}</TableHead>
              <TableHead className="w-40">{tr("years.actions")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {subjects.map((s) => (
              <TableRow key={s.id} className={s.archived ? "opacity-60" : undefined}>
                <TableCell dir="ltr" className="font-medium">
                  <span className="inline-flex items-center gap-2">
                    <span className="inline-block w-3 h-3 rounded-sm border" style={{ backgroundColor: s.color }} aria-hidden />
                    {s.code}
                  </span>
                </TableCell>
                <TableCell>{ctx.pick(s.nameAr, s.nameEn)}</TableCell>
                <TableCell className="text-center tabular-nums">{fmtInt.format(s.maxBlockLength)}</TableCell>
                <TableCell className="text-center">
                  {s.requiresSpecialRoom ? <StatusBadge label={tr("subjects.specialYes")} tone="warn" /> : "—"}
                </TableCell>
                <TableCell>
                  <div className="flex gap-1">
                    <Button size="sm" variant="ghost" className="h-7" onClick={() => openEdit(s)}>{tr("actions.edit")}</Button>
                    <Button size="sm" variant="ghost" className="h-7" onClick={() => toggleArchive(s)}>
                      {s.archived ? tr("actions.restore") : tr("actions.archive")}
                    </Button>
                    <Button size="sm" variant="ghost" className="h-7 text-destructive" onClick={() => { setDeleteError(null); setDeleting(s); }}>
                      {tr("actions.delete")}
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      <p className="text-xs text-muted-foreground">{tr("subjects.blockHint")}</p>

      <FormDialog
        open={dialogOpen}
        title={editingId ? tr("subjects.edit") : tr("subjects.add")}
        onClose={() => setDialogOpen(false)}
        onSubmit={submit}
        submitLabel={tr("actions.save")}
        busy={busy}
        tr={tr}
      >
        <div className="grid grid-cols-2 gap-3">
          <Field label={tr("subjects.code")}>
            <Input value={form.form.code} onChange={(e) => form.set("code", e.target.value)} dir="ltr" placeholder="MATH" />
          </Field>
          <Field label={tr("subjects.color")}>
            <div className="flex items-center gap-2">
              <input
                type="color"
                className="h-9 w-12 rounded border bg-transparent"
                value={form.form.color}
                onChange={(e) => form.set("color", e.target.value)}
                aria-label={tr("subjects.color")}
              />
              <Input value={form.form.color} onChange={(e) => form.set("color", e.target.value)} dir="ltr" />
            </div>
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
          <Field label={tr("subjects.block")} hint={tr("subjects.blockHint")}>
            <Input type="number" min={1} max={4} value={form.form.maxBlockLength} onChange={(e) => form.set("maxBlockLength", e.target.value)} dir="ltr" />
          </Field>
          <label className="flex items-center gap-2 text-sm self-end pb-2">
            <Checkbox
              checked={form.form.requiresSpecialRoom}
              onCheckedChange={(v) => form.set("requiresSpecialRoom", v === true)}
            />
            {tr("subjects.special")}
          </label>
        </div>
        <Field label={tr("subjects.notes")}>
          <Textarea value={form.form.notes} onChange={(e) => form.set("notes", e.target.value)} dir="auto" rows={2} />
        </Field>
        {error ? <div className="text-xs text-destructive">{error}</div> : null}
      </FormDialog>

      <ConfirmDialog
        open={deleting !== null}
        title={tr("subjects.deleteTitle")}
        message={deleteError ?? tr("subjects.deleteWarning")}
        confirmLabel={tr("actions.delete")}
        onConfirm={confirmDelete}
        onClose={() => setDeleting(null)}
        busy={busy}
        tr={tr}
      />
    </div>
  );
}
