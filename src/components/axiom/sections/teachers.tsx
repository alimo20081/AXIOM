"use client";

// AXIOM — teacher management (Phase C): identity, workload caps, availability
// (canonical structured format, DECISION-18), free-text qualifications, status
// (ACTIVE/ON_LEAVE/ARCHIVED — archiving is the removal flow, ADR-015), and the
// subject-eligibility gate (TeacherQualification, rule 13) with per-subject
// verify/reject/delete.
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  apiMutate, AvailabilityEditor, ConfirmDialog, errorText, Field, FormDialog,
  PageHeader, StatusBadge, parseAvailability, useForm,
  type Availability, type Ctx, type TeacherRow,
} from "@/components/axiom/shared";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

type TeacherForm = {
  code: string; fullNameAr: string; fullNameEn: string; status: string;
  maxWeeklyLessons: string; maxConsecutivePeriods: string; notes: string;
};
type QualForm = { subjectId: string; status: string };

function statusTone(status: string): "ok" | "warn" | "muted" {
  return status === "ACTIVE" ? "ok" : status === "ON_LEAVE" ? "warn" : "muted";
}

export function TeachersSection(ctx: Ctx) {
  const { tr, data, refresh, pick, fmtInt } = ctx;
  const teachers = data.teachers ?? [];
  const subjects = data.subjects ?? [];

  // main teacher dialog
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const form = useForm<TeacherForm>({
    code: "", fullNameAr: "", fullNameEn: "", status: "ACTIVE",
    maxWeeklyLessons: "", maxConsecutivePeriods: "", notes: "",
  });
  const [availability, setAvailability] = useState<Availability>({ unavailableDays: [], unavailablePeriods: [] });
  const [qualificationsText, setQualificationsText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState<TeacherRow | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // qualifications dialog
  const [qualOpen, setQualOpen] = useState(false);
  const [qualTeacher, setQualTeacher] = useState<TeacherRow | null>(null);
  const qualForm = useForm<QualForm>({ subjectId: "", status: "PENDING" });
  const [qualError, setQualError] = useState<string | null>(null);
  const [qualBusy, setQualBusy] = useState(false);
  const [qualDelete, setQualDelete] = useState<{ id: string; label: string } | null>(null);
  const [qualDeleteError, setQualDeleteError] = useState<string | null>(null);

  const openCreate = () => {
    setEditingId(null);
    form.reset({
      code: "", fullNameAr: "", fullNameEn: "", status: "ACTIVE",
      maxWeeklyLessons: "25", maxConsecutivePeriods: "", notes: "",
    });
    setAvailability({ unavailableDays: [], unavailablePeriods: [] });
    setQualificationsText("");
    setError(null);
    setDialogOpen(true);
  };
  const openEdit = (t: TeacherRow) => {
    setEditingId(t.id);
    form.reset({
      code: t.code, fullNameAr: t.fullNameAr, fullNameEn: t.fullNameEn,
      status: t.status,
      maxWeeklyLessons: t.maxWeeklyLessons ? String(t.maxWeeklyLessons) : "",
      maxConsecutivePeriods: t.maxConsecutivePeriods ? String(t.maxConsecutivePeriods) : "",
      notes: t.notes ?? "",
    });
    setAvailability(parseAvailability(t.availabilityJson));
    try {
      const q = t.qualificationsJson ? (JSON.parse(t.qualificationsJson) as Array<{ degree: string; field: string }>) : [];
      setQualificationsText(q.map((x) => `${x.degree} — ${x.field}`).join("\n"));
    } catch {
      setQualificationsText("");
    }
    setError(null);
    setDialogOpen(true);
  };
  const submit = async () => {
    setBusy(true);
    setError(null);
    const qualifications = qualificationsText
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .map((line) => {
        const [degree, ...rest] = line.split("—").map((s) => s.trim());
        return { degree, field: rest.join(" ") || degree };
      })
      .slice(0, 20);
    const payload = {
      code: form.form.code,
      fullNameAr: form.form.fullNameAr,
      fullNameEn: form.form.fullNameEn,
      status: form.form.status,
      maxWeeklyLessons: form.form.maxWeeklyLessons ? Number(form.form.maxWeeklyLessons) : null,
      maxConsecutivePeriods: form.form.maxConsecutivePeriods ? Number(form.form.maxConsecutivePeriods) : null,
      availability,
      ...(qualifications.length > 0 ? { qualifications } : {}),
      ...(form.form.notes ? { notes: form.form.notes } : {}),
    };
    const res = editingId
      ? await apiMutate("PATCH", `/api/teachers/${editingId}`, payload)
      : await apiMutate("POST", "/api/teachers", payload);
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
    const res = await apiMutate("DELETE", `/api/teachers/${deleting.id}`);
    setBusy(false);
    if (!res.ok) {
      setDeleteError(errorText(tr, res.error));
      return;
    }
    setDeleting(null);
    await refresh();
  };

  // qualifications management
  const openQualifications = (t: TeacherRow) => {
    setQualTeacher(t);
    qualForm.reset({ subjectId: "", status: "PENDING" });
    setQualError(null);
    setQualOpen(true);
  };
  const addQualification = async () => {
    if (!qualTeacher || !qualForm.form.subjectId) return;
    setQualBusy(true);
    setQualError(null);
    const res = await apiMutate("POST", "/api/teacher-qualifications", {
      teacherId: qualTeacher.id,
      subjectId: qualForm.form.subjectId,
      ...(qualForm.form.status !== "PENDING" ? { status: qualForm.form.status } : {}),
    });
    setQualBusy(false);
    if (!res.ok) {
      setQualError(errorText(tr, res.error));
      return;
    }
    qualForm.reset({ subjectId: "", status: "PENDING" });
    await refresh();
  };
  const setQualStatus = async (qualId: string, status: string) => {
    setQualError(null);
    const res = await apiMutate("PATCH", `/api/teacher-qualifications/${qualId}`, { status });
    if (!res.ok) setQualError(errorText(tr, res.error));
    await refresh();
  };
  const confirmDeleteQual = async () => {
    if (!qualDelete) return;
    setQualBusy(true);
    setQualDeleteError(null);
    const res = await apiMutate("DELETE", `/api/teacher-qualifications/${qualDelete.id}`);
    setQualBusy(false);
    if (!res.ok) {
      setQualDeleteError(errorText(tr, res.error));
      return;
    }
    setQualDelete(null);
    await refresh();
  };

  const qualLabel = useMemo(() => {
    const map = new Map<string, TeacherRow["qualifications"]>();
    for (const t of teachers) map.set(t.id, t.qualifications);
    return map;
  }, [teachers]);

  return (
    <div className="space-y-4">
      <PageHeader
        title={tr("nav.teachers")}
        subtitle={data.academicYear?.name}
        action={<Button size="sm" onClick={openCreate}>{tr("teachers.add")}</Button>}
      />
      {error ? (
        <div className="rounded-md border border-destructive/40 bg-destructive/10 text-destructive text-xs px-3 py-2">{error}</div>
      ) : null}
      {teachers.length === 0 ? (
        <div className="rounded-md border p-4 text-sm text-muted-foreground">{tr("teachers.empty")}</div>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{tr("teachers.code")}</TableHead>
              <TableHead>{tr("teachers.name")}</TableHead>
              <TableHead className="text-center">{tr("teachers.maxLoad")}</TableHead>
              <TableHead className="text-center">{tr("teachers.availability")}</TableHead>
              <TableHead className="text-center">{tr("teachers.qualifications")}</TableHead>
              <TableHead>{tr("teachers.status")}</TableHead>
              <TableHead className="w-44">{tr("years.actions")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {teachers.map((t) => {
              const av = parseAvailability(t.availabilityJson);
              const hasAv = av.unavailableDays.length + av.unavailablePeriods.length > 0;
              const verified = t.qualifications.filter((q) => q.status === "VERIFIED").length;
              return (
                <TableRow key={t.id} className={t.status === "ARCHIVED" ? "opacity-60" : undefined}>
                  <TableCell dir="ltr" className="font-medium">{t.code}</TableCell>
                  <TableCell>
                    <div>
                      {pick(t.fullNameAr, t.fullNameEn)}
                      {t.user ? (
                        <span className="text-[11px] text-muted-foreground ms-2" dir="ltr">@{t.user.username}</span>
                      ) : null}
                    </div>
                  </TableCell>
                  <TableCell className="text-center tabular-nums">
                    {t.maxWeeklyLessons ? fmtInt.format(t.maxWeeklyLessons) : "—"}
                  </TableCell>
                  <TableCell className="text-center">
                    {hasAv ? <StatusBadge label={tr("teachers.availabilitySet")} tone="warn" /> : "—"}
                  </TableCell>
                  <TableCell className="text-center">
                    <span className="tabular-nums text-xs">
                      {verified}/{t.qualifications.length}
                    </span>
                  </TableCell>
                  <TableCell>
                    <StatusBadge label={tr(`teachers.statuses.${t.status}` as Parameters<typeof tr>[0])} tone={statusTone(t.status)} />
                  </TableCell>
                  <TableCell>
                    <div className="flex gap-1">
                      <Button size="sm" variant="ghost" className="h-7" onClick={() => openEdit(t)}>{tr("actions.edit")}</Button>
                      <Button size="sm" variant="ghost" className="h-7" onClick={() => openQualifications(t)}>{tr("teachers.qualifications")}</Button>
                      <Button size="sm" variant="ghost" className="h-7 text-destructive" onClick={() => { setDeleteError(null); setDeleting(t); }}>
                        {tr("actions.delete")}
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
      <p className="text-xs text-muted-foreground">{tr("teachers.qualHint")}</p>

      {/* main teacher dialog */}
      <FormDialog
        open={dialogOpen}
        title={editingId ? tr("teachers.edit") : tr("teachers.add")}
        onClose={() => setDialogOpen(false)}
        onSubmit={submit}
        submitLabel={tr("actions.save")}
        busy={busy}
        tr={tr}
        wide
      >
        <div className="grid grid-cols-2 gap-3">
          <Field label={tr("teachers.code")}>
            <Input value={form.form.code} onChange={(e) => form.set("code", e.target.value)} dir="ltr" placeholder="T13" />
          </Field>
          <Field label={tr("teachers.status")}>
            <Select value={form.form.status} onValueChange={(v) => form.set("status", v)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {["ACTIVE", "ON_LEAVE", "ARCHIVED"].map((s) => (
                  <SelectItem key={s} value={s}>{tr(`teachers.statuses.${s}` as Parameters<typeof tr>[0])}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label={tr("teachers.nameArLabel")}>
            <Input value={form.form.fullNameAr} onChange={(e) => form.set("fullNameAr", e.target.value)} dir="rtl" />
          </Field>
          <Field label={tr("teachers.nameEnLabel")}>
            <Input value={form.form.fullNameEn} onChange={(e) => form.set("fullNameEn", e.target.value)} dir="ltr" />
          </Field>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label={tr("teachers.maxLoad")} hint={tr("teachers.maxLoadHint")}>
            <Input type="number" min={1} max={60} value={form.form.maxWeeklyLessons} onChange={(e) => form.set("maxWeeklyLessons", e.target.value)} dir="ltr" />
          </Field>
          <Field label={tr("teachers.maxConsec")}>
            <Input type="number" min={1} max={8} value={form.form.maxConsecutivePeriods} onChange={(e) => form.set("maxConsecutivePeriods", e.target.value)} dir="ltr" />
          </Field>
        </div>
        <Field label={tr("teachers.availability")} hint={tr("teachers.availabilityHint")}>
          <AvailabilityEditor value={availability} onChange={setAvailability} periods={data.periods ?? []} tr={tr} locale={ctx.locale} />
        </Field>
        <Field label={tr("teachers.degrees")} hint={tr("teachers.degreesHint")}>
          <Textarea value={qualificationsText} onChange={(e) => setQualificationsText(e.target.value)} dir="rtl" rows={2} placeholder={"بكالوريوس تربية — رياضيات"} />
        </Field>
        <Field label={tr("teachers.notes")}>
          <Textarea value={form.form.notes} onChange={(e) => form.set("notes", e.target.value)} dir="auto" rows={2} />
        </Field>
        {error ? <div className="text-xs text-destructive">{error}</div> : null}
      </FormDialog>

      {/* qualifications dialog */}
      <FormDialog
        open={qualOpen}
        title={qualTeacher ? `${tr("teachers.qualificationsFor")} ${pick(qualTeacher.fullNameAr, qualTeacher.fullNameEn)}` : ""}
        onClose={() => setQualOpen(false)}
        onSubmit={addQualification}
        submitLabel={tr("teachers.addQualification")}
        busy={qualBusy}
        tr={tr}
        wide
      >
        <div className="space-y-2">
          {(qualTeacher ? (qualLabel.get(qualTeacher.id) ?? []) : []).length === 0 ? (
            <p className="text-sm text-muted-foreground">{tr("teachers.noQualifications")}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{tr("teachers.subject")}</TableHead>
                  <TableHead>{tr("teachers.status")}</TableHead>
                  <TableHead className="w-40">{tr("years.actions")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(qualTeacher ? qualLabel.get(qualTeacher.id) ?? [] : []).map((q) => (
                  <TableRow key={q.id}>
                    <TableCell>{pick(q.subject.nameAr, q.subject.nameEn)} <span className="text-xs text-muted-foreground" dir="ltr">({q.subject.code})</span></TableCell>
                    <TableCell>
                      <StatusBadge
                        label={tr(`teachers.qualStatuses.${q.status}` as Parameters<typeof tr>[0])}
                        tone={q.status === "VERIFIED" ? "ok" : q.status === "REJECTED" ? "bad" : "warn"}
                      />
                    </TableCell>
                    <TableCell>
                      <div className="flex gap-1">
                        {q.status !== "VERIFIED" ? (
                          <Button size="sm" variant="ghost" className="h-7" onClick={() => setQualStatus(q.id, "VERIFIED")}>{tr("actions.verify")}</Button>
                        ) : (
                          <Button size="sm" variant="ghost" className="h-7" onClick={() => setQualStatus(q.id, "PENDING")}>{tr("actions.unverify")}</Button>
                        )}
                        <Button size="sm" variant="ghost" className="h-7 text-destructive" onClick={() => { setQualDeleteError(null); setQualDelete({ id: q.id, label: pick(q.subject.nameAr, q.subject.nameEn) }); }}>
                          {tr("actions.delete")}
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          {qualError ? <div className="text-xs text-destructive">{qualError}</div> : null}
        </div>
        <div className="border-t pt-3 space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <Field label={tr("teachers.subject")}>
              <Select value={qualForm.form.subjectId} onValueChange={(v) => qualForm.set("subjectId", v)}>
                <SelectTrigger><SelectValue placeholder={tr("common.select")} /></SelectTrigger>
                <SelectContent>
                  {subjects.filter((s) => !s.archived).map((s) => (
                    <SelectItem key={s.id} value={s.id}>{pick(s.nameAr, s.nameEn)} ({s.code})</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field label={tr("teachers.status")}>
              <Select value={qualForm.form.status} onValueChange={(v) => qualForm.set("status", v)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="PENDING">{tr("teachers.qualStatuses.PENDING")}</SelectItem>
                  <SelectItem value="VERIFIED">{tr("teachers.qualStatuses.VERIFIED")}</SelectItem>
                </SelectContent>
              </Select>
            </Field>
          </div>
        </div>
      </FormDialog>

      <ConfirmDialog
        open={deleting !== null}
        title={tr("teachers.deleteTitle")}
        message={deleteError ?? tr("teachers.deleteWarning")}
        confirmLabel={tr("actions.delete")}
        onConfirm={confirmDelete}
        onClose={() => setDeleting(null)}
        busy={busy}
        tr={tr}
      />

      <ConfirmDialog
        open={qualDelete !== null}
        title={tr("teachers.deleteQualTitle")}
        message={qualDeleteError ?? tr("teachers.deleteQualWarning")}
        confirmLabel={tr("actions.delete")}
        onConfirm={confirmDeleteQual}
        onClose={() => setQualDelete(null)}
        busy={qualBusy}
        tr={tr}
      />
    </div>
  );
}
