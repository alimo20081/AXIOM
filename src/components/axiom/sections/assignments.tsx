"use client";

// AXIOM — class×subject×teacher assignments with weekly lesson requirements
// (Phase C). Teacher selection only offers teachers with a VERIFIED
// qualification for the chosen subject (rule 13) — the API enforces it again;
// block length is capped by the subject's maxBlockLength (ADR-011).
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  apiMutate, ConfirmDialog, errorText, Field, FormDialog, PageHeader,
  StatusBadge, useForm, type AssignmentRow, type Ctx,
} from "@/components/axiom/shared";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

type AssignForm = {
  classGroupId: string; subjectId: string; teacherId: string;
  weeklyLessonsApproved: string; maxBlockLength: string;
  requiredRoomId: string; preferredRoomId: string; notes: string;
};

const EMPTY: AssignForm = {
  classGroupId: "", subjectId: "", teacherId: "",
  weeklyLessonsApproved: "5", maxBlockLength: "1",
  requiredRoomId: "none", preferredRoomId: "none", notes: "",
};

export function AssignmentsSection(ctx: Ctx) {
  const { tr, data, refresh, pick, fmtInt } = ctx;
  const grades = data.grades ?? [];
  const subjects = data.subjects ?? [];
  const teachers = data.teachers ?? [];
  const rooms = data.rooms ?? [];
  const assignments = data.assignments ?? [];

  const [filterClass, setFilterClass] = useState("all");
  const [filterSubject, setFilterSubject] = useState("all");

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const form = useForm<AssignForm>(EMPTY);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState<AssignmentRow | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const classes = useMemo(() => grades.flatMap((g) => g.classes), [grades]);

  // teachers with a VERIFIED qualification for the chosen subject (rule 13)
  const qualifiedTeachers = useMemo(() => {
    if (!form.form.subjectId) return [];
    return teachers.filter(
      (t) =>
        t.status !== "ARCHIVED" &&
        t.qualifications.some((q) => q.subjectId === form.form.subjectId && q.status === "VERIFIED"),
    );
  }, [teachers, form.form.subjectId]);

  const selectedSubject = subjects.find((s) => s.id === form.form.subjectId);
  const subjectCap = selectedSubject?.maxBlockLength ?? 4;

  const filtered = useMemo(
    () =>
      assignments.filter(
        (a) =>
          (filterClass === "all" || a.classGroupId === filterClass) &&
          (filterSubject === "all" || a.subjectId === filterSubject),
      ),
    [assignments, filterClass, filterSubject],
  );

  const totalWeekly = useMemo(
    () => filtered.reduce((sum, a) => sum + a.weeklyLessonsApproved, 0),
    [filtered],
  );

  const openCreate = () => {
    setEditingId(null);
    form.reset(EMPTY);
    setError(null);
    setDialogOpen(true);
  };
  const openEdit = (a: AssignmentRow) => {
    setEditingId(a.id);
    form.reset({
      classGroupId: a.classGroupId,
      subjectId: a.subjectId,
      teacherId: a.teacherId,
      weeklyLessonsApproved: String(a.weeklyLessonsApproved),
      maxBlockLength: String(a.maxBlockLength),
      requiredRoomId: a.requiredRoomId ?? "none",
      preferredRoomId: a.preferredRoomId ?? "none",
      notes: a.notes ?? "",
    });
    setError(null);
    setDialogOpen(true);
  };
  const submit = async () => {
    setBusy(true);
    setError(null);
    const payload = {
      ...(editingId ? {} : {
        academicYearId: data.academicYear?.id ?? "",
        classGroupId: form.form.classGroupId,
        subjectId: form.form.subjectId,
      }),
      teacherId: form.form.teacherId,
      weeklyLessonsApproved: Number(form.form.weeklyLessonsApproved),
      maxBlockLength: Number(form.form.maxBlockLength),
      requiredRoomId: form.form.requiredRoomId === "none" ? null : form.form.requiredRoomId,
      preferredRoomId: form.form.preferredRoomId === "none" ? null : form.form.preferredRoomId,
      ...(form.form.notes ? { notes: form.form.notes } : {}),
    };
    const res = editingId
      ? await apiMutate("PATCH", `/api/assignments/${editingId}`, payload)
      : await apiMutate("POST", "/api/assignments", payload);
    setBusy(false);
    if (!res.ok) {
      setError(errorText(tr, res.error));
      return;
    }
    setDialogOpen(false);
    await refresh();
  };
  const confirmDelete = async () => {
    if (!deleting) return;
    setBusy(true);
    setDeleteError(null);
    const res = await apiMutate("DELETE", `/api/assignments/${deleting.id}`);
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
        title={tr("nav.assignments")}
        subtitle={data.academicYear?.name}
        action={<Button size="sm" onClick={openCreate}>{tr("assignments.add")}</Button>}
      />
      {error ? (
        <div className="rounded-md border border-destructive/40 bg-destructive/10 text-destructive text-xs px-3 py-2">{error}</div>
      ) : null}

      <div className="flex flex-wrap gap-2 items-center">
        <Select value={filterClass} onValueChange={setFilterClass}>
          <SelectTrigger className="w-44"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{tr("assignments.allClasses")}</SelectItem>
            {classes.map((c) => (
              <SelectItem key={c.id} value={c.id}>{c.code} — {pick(c.nameAr, c.nameEn)}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={filterSubject} onValueChange={setFilterSubject}>
          <SelectTrigger className="w-44"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{tr("assignments.allSubjects")}</SelectItem>
            {subjects.map((s) => (
              <SelectItem key={s.id} value={s.id}>{pick(s.nameAr, s.nameEn)}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <span className="text-xs text-muted-foreground ms-auto tabular-nums">
          {tr("assignments.totalPeriods")}: {fmtInt.format(totalWeekly)}
        </span>
      </div>

      {filtered.length === 0 ? (
        <div className="rounded-md border p-4 text-sm text-muted-foreground">{tr("assignments.empty")}</div>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{tr("assignments.class")}</TableHead>
              <TableHead>{tr("assignments.subject")}</TableHead>
              <TableHead>{tr("assignments.teacher")}</TableHead>
              <TableHead className="text-center">{tr("assignments.weekly")}</TableHead>
              <TableHead className="text-center">{tr("assignments.block")}</TableHead>
              <TableHead>{tr("assignments.rooms")}</TableHead>
              <TableHead className="w-24">{tr("years.actions")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {filtered.map((a) => (
              <TableRow key={a.id} className={a.status === "DRAFT" ? "opacity-60" : undefined}>
                <TableCell dir="ltr" className="font-medium">{a.classGroup.code}</TableCell>
                <TableCell>{pick(a.subject.nameAr, a.subject.nameEn)}</TableCell>
                <TableCell>{pick(a.teacher.fullNameAr, a.teacher.fullNameEn)}</TableCell>
                <TableCell className="text-center tabular-nums">{a.weeklyLessonsApproved}</TableCell>
                <TableCell className="text-center tabular-nums">
                  {a.maxBlockLength > 1 ? `×${a.maxBlockLength}` : "—"}
                </TableCell>
                <TableCell className="text-xs">
                  {a.requiredRoom ? (
                    <StatusBadge label={`${tr("assignments.required")}: ${a.requiredRoom.code}`} tone="warn" />
                  ) : a.preferredRoom ? (
                    <span className="text-muted-foreground" dir="ltr">{tr("assignments.preferred")}: {a.preferredRoom.code}</span>
                  ) : (
                    "—"
                  )}
                </TableCell>
                <TableCell>
                  <div className="flex gap-1">
                    <Button size="sm" variant="ghost" className="h-7" onClick={() => openEdit(a)}>{tr("actions.edit")}</Button>
                    <Button size="sm" variant="ghost" className="h-7 text-destructive" onClick={() => { setDeleteError(null); setDeleting(a); }}>
                      {tr("actions.delete")}
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      <FormDialog
        open={dialogOpen}
        title={editingId ? tr("assignments.edit") : tr("assignments.add")}
        onClose={() => setDialogOpen(false)}
        onSubmit={submit}
        submitLabel={tr("actions.save")}
        busy={busy}
        tr={tr}
        wide
      >
        <div className="grid grid-cols-2 gap-3">
          {editingId ? null : (
            <Field label={tr("assignments.class")}>
              <Select
                value={form.form.classGroupId}
                onValueChange={(v) => form.set("classGroupId", v)}
              >
                <SelectTrigger><SelectValue placeholder={tr("common.select")} /></SelectTrigger>
                <SelectContent>
                  {classes.filter((c) => !c.archived).map((c) => (
                    <SelectItem key={c.id} value={c.id}>{c.code} — {pick(c.nameAr, c.nameEn)}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          )}
          <Field label={tr("assignments.subject")}>
            <Select
              value={form.form.subjectId}
              onValueChange={(v) => {
                form.set("subjectId", v);
                form.set("teacherId", ""); // teacher list depends on subject
                form.set("maxBlockLength", "1");
              }}
              disabled={editingId !== null}
            >
              <SelectTrigger><SelectValue placeholder={tr("common.select")} /></SelectTrigger>
              <SelectContent>
                {subjects.filter((s) => !s.archived).map((s) => (
                  <SelectItem key={s.id} value={s.id}>{pick(s.nameAr, s.nameEn)} ({s.code})</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        </div>
        <Field
          label={tr("assignments.teacher")}
          hint={form.form.subjectId ? tr("assignments.teacherQualifiedOnly") : tr("assignments.pickSubjectFirst")}
        >
          <Select
            value={form.form.teacherId}
            onValueChange={(v) => form.set("teacherId", v)}
            disabled={!form.form.subjectId || editingId !== null}
          >
            <SelectTrigger><SelectValue placeholder={tr("common.select")} /></SelectTrigger>
            <SelectContent>
              {qualifiedTeachers.length === 0 && form.form.subjectId ? (
                <div className="px-3 py-2 text-xs text-muted-foreground">{tr("assignments.noQualified")}</div>
              ) : null}
              {qualifiedTeachers.map((t) => (
                <SelectItem key={t.id} value={t.id}>{pick(t.fullNameAr, t.fullNameEn)} ({t.code})</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label={tr("assignments.weekly")} hint={tr("assignments.weeklyHint")}>
            <Input type="number" min={1} max={40} value={form.form.weeklyLessonsApproved} onChange={(e) => form.set("weeklyLessonsApproved", e.target.value)} dir="ltr" />
          </Field>
          <Field label={tr("assignments.block")} hint={tr("assignments.blockHint") + ` (1–${subjectCap})`}>
            <Input
              type="number" min={1} max={subjectCap}
              value={form.form.maxBlockLength}
              onChange={(e) => form.set("maxBlockLength", e.target.value)}
              dir="ltr"
              disabled={editingId !== null}
            />
          </Field>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label={tr("assignments.requiredRoom")}>
            <Select value={form.form.requiredRoomId} onValueChange={(v) => form.set("requiredRoomId", v)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="none">{tr("common.none")}</SelectItem>
                {rooms.filter((r) => r.isActive).map((r) => (
                  <SelectItem key={r.id} value={r.id}>{r.code} — {pick(r.nameAr, r.nameEn)}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label={tr("assignments.preferredRoom")}>
            <Select value={form.form.preferredRoomId} onValueChange={(v) => form.set("preferredRoomId", v)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="none">{tr("common.none")}</SelectItem>
                {rooms.filter((r) => r.isActive).map((r) => (
                  <SelectItem key={r.id} value={r.id}>{r.code} — {pick(r.nameAr, r.nameEn)}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        </div>
        <Field label={tr("subjects.notes")}>
          <Textarea value={form.form.notes} onChange={(e) => form.set("notes", e.target.value)} dir="auto" rows={2} />
        </Field>
        {error ? <div className="text-xs text-destructive">{error}</div> : null}
      </FormDialog>

      <ConfirmDialog
        open={deleting !== null}
        title={tr("assignments.deleteTitle")}
        message={deleteError ?? tr("assignments.deleteWarning")}
        confirmLabel={tr("actions.delete")}
        onConfirm={confirmDelete}
        onClose={() => setDeleting(null)}
        busy={busy}
        tr={tr}
      />
    </div>
  );
}
