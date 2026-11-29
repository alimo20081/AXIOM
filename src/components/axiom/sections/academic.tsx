"use client";

// AXIOM — academic structure management (Phase C): academic years (create,
// edit, archive, switch current, delete) and grades & classes (create, edit,
// archive, delete). Every action calls the real write API; the server is the
// single source of validation (errors render from server codes, never guesses).
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  apiMutate, ConfirmDialog, errorText, Field, FormDialog, PageHeader,
  StatusBadge, useForm, type AcademicYearRow, type Ctx, type GradeRow,
} from "@/components/axiom/shared";
import { Input } from "@/components/ui/input";

type YearForm = { name: string; startDate: string; endDate: string; isCurrent: boolean };
const EMPTY_YEAR: YearForm = { name: "", startDate: "", endDate: "", isCurrent: false };

function yearStatusLabel(y: AcademicYearRow, tr: Ctx["tr"]) {
  return y.status === "ACTIVE" ? tr("years.statusActive") : y.status === "ARCHIVED" ? tr("years.statusArchived") : tr("years.statusDraft");
}

export function AcademicSection(ctx: Ctx) {
  const { tr, data, refresh } = ctx;
  const years = data.academicYears ?? [];

  // ── year dialog state ──
  const [yearOpen, setYearOpen] = useState(false);
  const [editingYearId, setEditingYearId] = useState<string | null>(null);
  const yearForm = useForm<YearForm>(EMPTY_YEAR);
  const [yearError, setYearError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [deleteYear, setDeleteYear] = useState<AcademicYearRow | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const openCreateYear = () => {
    setEditingYearId(null);
    yearForm.reset(EMPTY_YEAR);
    setYearError(null);
    setYearOpen(true);
  };
  const openEditYear = (y: AcademicYearRow) => {
    setEditingYearId(y.id);
    yearForm.reset({
      name: y.name,
      startDate: y.startDate.slice(0, 10),
      endDate: y.endDate.slice(0, 10),
      isCurrent: y.isCurrent,
    });
    setYearError(null);
    setYearOpen(true);
  };
  const submitYear = async () => {
    setBusy(true);
    setYearError(null);
    const payload = {
      name: yearForm.form.name,
      startDate: yearForm.form.startDate,
      endDate: yearForm.form.endDate,
      ...(yearForm.form.isCurrent ? { isCurrent: true } : {}),
    };
    const res = editingYearId
      ? await apiMutate("PATCH", `/api/academic-years/${editingYearId}`, payload)
      : await apiMutate("POST", "/api/academic-years", payload);
    setBusy(false);
    if (!res.ok) {
      setYearError(errorText(tr, res.error));
      return;
    }
    setYearOpen(false);
    await refresh();
  };
  const switchCurrent = async (y: AcademicYearRow) => {
    setYearError(null);
    const res = await apiMutate("PATCH", `/api/academic-years/${y.id}`, { isCurrent: true });
    if (!res.ok) setYearError(errorText(tr, res.error));
    await refresh();
  };
  const confirmDeleteYear = async () => {
    if (!deleteYear) return;
    setBusy(true);
    setDeleteError(null);
    const res = await apiMutate("DELETE", `/api/academic-years/${deleteYear.id}`);
    setBusy(false);
    if (!res.ok) {
      setDeleteError(errorText(tr, res.error));
      return;
    }
    setDeleteYear(null);
    await refresh();
  };
  const archiveYear = async (y: AcademicYearRow) => {
    const res = await apiMutate("PATCH", `/api/academic-years/${y.id}`, { status: "ARCHIVED" });
    if (!res.ok) setYearError(errorText(tr, res.error));
    await refresh();
  };

  return (
    <div className="space-y-6">
      <PageHeader title={tr("nav.academic")} subtitle={data.academicYear?.name} />

      {/* ── academic years ── */}
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-base font-semibold">{tr("years.title")}</h2>
          <Button size="sm" onClick={openCreateYear}>{tr("years.add")}</Button>
        </div>
        {yearError ? (
          <div className="rounded-md border border-destructive/40 bg-destructive/10 text-destructive text-xs px-3 py-2">
            {yearError}
          </div>
        ) : null}
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{tr("years.name")}</TableHead>
              <TableHead>{tr("years.range")}</TableHead>
              <TableHead>{tr("years.status")}</TableHead>
              <TableHead className="text-center">{tr("years.current")}</TableHead>
              <TableHead className="text-center">{tr("years.counts")}</TableHead>
              <TableHead className="w-40">{tr("years.actions")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {years.map((y) => (
              <TableRow key={y.id} className={y.isCurrent ? "bg-accent/30" : undefined}>
                <TableCell className="font-medium" dir="ltr">{y.name}</TableCell>
                <TableCell className="text-xs text-muted-foreground tabular-nums" dir="ltr">
                  {y.startDate.slice(0, 10)} → {y.endDate.slice(0, 10)}
                </TableCell>
                <TableCell><StatusBadge label={yearStatusLabel(y, tr)} tone={y.status === "ACTIVE" ? "ok" : y.status === "ARCHIVED" ? "muted" : "warn"} /></TableCell>
                <TableCell className="text-center">
                  {y.isCurrent ? (
                    <StatusBadge label={tr("years.currentYes")} tone="ok" />
                  ) : (
                    <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => switchCurrent(y)}>
                      {tr("years.setCurrent")}
                    </Button>
                  )}
                </TableCell>
                <TableCell className="text-xs text-muted-foreground text-center tabular-nums">
                  {tr("academic.grades")} {y.counts.grades} · {tr("overview.statAssignments")} {y.counts.assignments}
                </TableCell>
                <TableCell>
                  <div className="flex gap-1">
                    <Button size="sm" variant="ghost" className="h-7" onClick={() => openEditYear(y)}>{tr("actions.edit")}</Button>
                    {y.status !== "ARCHIVED" ? (
                      <Button size="sm" variant="ghost" className="h-7" onClick={() => archiveYear(y)}>{tr("actions.archive")}</Button>
                    ) : null}
                    <Button size="sm" variant="ghost" className="h-7 text-destructive" onClick={() => { setDeleteError(null); setDeleteYear(y); }}>
                      {tr("actions.delete")}
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      {/* ── grades & classes (current year) ── */}
      <GradesClassesEditor ctx={ctx} />

      {/* dialogs */}
      <FormDialog
        open={yearOpen}
        title={editingYearId ? tr("years.edit") : tr("years.add")}
        onClose={() => setYearOpen(false)}
        onSubmit={submitYear}
        submitLabel={tr("actions.save")}
        busy={busy}
        tr={tr}
      >
        <Field label={tr("years.name")}>
          <Input value={yearForm.form.name} onChange={(e) => yearForm.set("name", e.target.value)} dir="ltr" placeholder="2027–2028" />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label={tr("years.start")}>
            <Input type="date" value={yearForm.form.startDate} onChange={(e) => yearForm.set("startDate", e.target.value)} dir="ltr" />
          </Field>
          <Field label={tr("years.end")}>
            <Input type="date" value={yearForm.form.endDate} onChange={(e) => yearForm.set("endDate", e.target.value)} dir="ltr" />
          </Field>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="accent-primary"
            checked={yearForm.form.isCurrent}
            onChange={(e) => yearForm.set("isCurrent", e.target.checked)}
          />
          {tr("years.makeCurrent")}
        </label>
      </FormDialog>

      <ConfirmDialog
        open={deleteYear !== null}
        title={tr("years.deleteTitle")}
        message={deleteError ?? tr("years.deleteWarning")}
        confirmLabel={tr("actions.delete")}
        onConfirm={confirmDeleteYear}
        onClose={() => setDeleteYear(null)}
        busy={busy}
        tr={tr}
      />
    </div>
  );
}

// ── grades & classes of the current year ─────────────────────────────────────
type GradeForm = { level: string; nameAr: string; nameEn: string };
type ClassForm = { code: string; nameAr: string; nameEn: string; capacity: string; homeroomTeacherId: string; defaultRoomId: string };

function GradesChildrenEditorNull() { return null; }

function GradesClassesEditor({ ctx }: { ctx: Ctx }) {
  const { tr, data, locale, pick, refresh } = ctx;
  const grades = data.grades ?? [];
  const teachers = data.teachers ?? [];
  const rooms = data.rooms ?? [];

  const [gradeOpen, setGradeOpen] = useState(false);
  const [editingGradeId, setEditingGradeId] = useState<string | null>(null);
  const gradeForm = useForm<GradeForm>({ level: "", nameAr: "", nameEn: "" });
  const [gradeError, setGradeError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [classOpen, setClassOpen] = useState(false);
  const [classGradeId, setClassGradeId] = useState<string | null>(null);
  const [editingClassId, setEditingClassId] = useState<string | null>(null);
  const classForm = useForm<ClassForm>({ code: "", nameAr: "", nameEn: "", capacity: "40", homeroomTeacherId: "none", defaultRoomId: "none" });
  const [classError, setClassError] = useState<string | null>(null);

  const openCreateGrade = () => {
    setEditingGradeId(null);
    gradeForm.reset({ level: String((grades.at(-1)?.level ?? 0) + 1), nameAr: "", nameEn: "" });
    setGradeError(null);
    setGradeOpen(true);
  };
  const openEditGrade = (g: GradeRow) => {
    setEditingGradeId(g.id);
    gradeForm.reset({ level: String(g.level), nameAr: g.nameAr, nameEn: g.nameEn });
    setGradeError(null);
    setGradeOpen(true);
  };
  const submitGrade = async () => {
    if (!data.academicYear) return;
    setBusy(true);
    setGradeError(null);
    const payload = {
      level: Number(gradeForm.form.level),
      nameAr: gradeForm.form.nameAr,
      nameEn: gradeForm.form.nameEn,
    };
    const res = editingGradeId
      ? await apiMutate("PATCH", `/api/grades/${editingGradeId}`, payload)
      : await apiMutate("POST", "/api/grades", { academicYearId: data.academicYear.id, ...payload });
    setBusy(false);
    if (!res.ok) {
      setGradeError(errorText(tr, res.error));
      return;
    }
    setGradeOpen(false);
    await refresh();
  };

  const openCreateClass = (gradeId: string) => {
    const grade = grades.find((g) => g.id === gradeId);
    setEditingClassId(null);
    setClassGradeId(gradeId);
    const nextNum = (grade?.classes.length ?? 0) + 1;
    classForm.reset({
      code: `${grade?.level ?? ""}/${nextNum}`,
      nameAr: "", nameEn: "",
      capacity: "40", homeroomTeacherId: "none", defaultRoomId: "none",
    });
    setClassError(null);
    setClassOpen(true);
  };
  const openEditClass = (gradeId: string, cls: GradeRow["classes"][number]) => {
    setEditingClassId(cls.id);
    setClassGradeId(gradeId);
    classForm.reset({
      code: cls.code,
      nameAr: cls.nameAr,
      nameEn: cls.nameEn,
      capacity: String(cls.capacity),
      homeroomTeacherId: cls.homeroomTeacherId ?? "none",
      defaultRoomId: cls.defaultRoomId ?? "none",
    });
    setClassError(null);
    setClassOpen(true);
  };
  const submitClass = async () => {
    if (!classGradeId) return;
    setBusy(true);
    setClassError(null);
    const payload = {
      code: classForm.form.code,
      nameAr: classForm.form.nameAr,
      nameEn: classForm.form.nameEn,
      capacity: Number(classForm.form.capacity),
      homeroomTeacherId: classForm.form.homeroomTeacherId === "none" ? null : classForm.form.homeroomTeacherId,
      defaultRoomId: classForm.form.defaultRoomId === "none" ? null : classForm.form.defaultRoomId,
    };
    const res = editingClassId
      ? await apiMutate("PATCH", `/api/classes/${editingClassId}`, payload)
      : await apiMutate("POST", "/api/classes", { gradeId: classGradeId, ...payload });
    setBusy(false);
    if (!res.ok) {
      setClassError(errorText(tr, res.error));
      return;
    }
    setClassOpen(false);
    await refresh();
  };
  const toggleArchive = async (id: string, archived: boolean, kind: "grade" | "class") => {
    const res = await apiMutate("PATCH", `/api/${kind === "grade" ? "grades" : "classes"}/${id}`, { archived: !archived });
    if (!res.ok) setClassError(errorText(tr, res.error));
    await refresh();
  };

  const teacherLabel = useMemo(
    () => (id: string) => {
      const t = teachers.find((x) => x.id === id);
      return t ? pick(t.fullNameAr, t.fullNameEn) : "—";
    },
    [teachers, pick],
  );
  const roomLabel = useMemo(
    () => (id: string) => {
      const r = rooms.find((x) => x.id === id);
      return r ? `${r.code}` : "—";
    },
    [rooms],
  );

  if (!data.academicYear) {
    return (
      <div className="rounded-md border p-4 text-sm text-muted-foreground">
        {tr("years.needCurrent")}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-base font-semibold">{tr("academic.grades")}</h2>
        <Button size="sm" onClick={openCreateGrade}>{tr("grades.add")}</Button>
      </div>
      {classError ? (
        <div className="rounded-md border border-destructive/40 bg-destructive/10 text-destructive text-xs px-3 py-2">
          {classError}
        </div>
      ) : null}
      {grades.length === 0 ? (
        <div className="rounded-md border p-4 text-sm text-muted-foreground">{tr("grades.empty")}</div>
      ) : (
        <div className="space-y-3">
          {grades.map((g) => (
            <div key={g.id} className={`rounded-lg border p-3 space-y-2 ${g.archived ? "opacity-60" : ""}`}>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-semibold">{pick(g.nameAr, g.nameEn)}</span>
                  <StatusBadge label={locale === "ar" ? `الصف ${g.level}` : `Grade ${g.level}`} tone="muted" />
                  {g.archived ? <StatusBadge label={tr("grades.archived")} tone="muted" /> : null}
                  <span className="text-xs text-muted-foreground">{g.classes.length} {tr("academic.classes")}</span>
                </div>
                <div className="flex gap-1">
                  <Button size="sm" variant="ghost" className="h-7" onClick={() => openEditGrade(g)}>{tr("actions.edit")}</Button>
                  <Button
                    size="sm" variant="ghost" className="h-7"
                    onClick={() => toggleArchive(g.id, g.archived, "grade")}
                  >
                    {g.archived ? tr("actions.restore") : tr("actions.archive")}
                  </Button>
                  <Button size="sm" variant="ghost" className="h-7" onClick={() => openCreateClass(g.id)}>{tr("classes.add")}</Button>
                </div>
              </div>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{tr("classes.code")}</TableHead>
                    <TableHead>{tr("classes.name")}</TableHead>
                    <TableHead>{tr("classes.capacity")}</TableHead>
                    <TableHead>{tr("classes.homeroom")}</TableHead>
                    <TableHead>{tr("classes.defaultRoom")}</TableHead>
                    <TableHead className="w-28">{tr("years.actions")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {g.classes.map((c) => (
                    <TableRow key={c.id} className={c.archived ? "opacity-60" : undefined}>
                      <TableCell dir="ltr" className="font-medium tabular-nums">{c.code}</TableCell>
                      <TableCell>{pick(c.nameAr, c.nameEn)}</TableCell>
                      <TableCell className="tabular-nums">{c.capacity}</TableCell>
                      <TableCell className="text-sm">{c.homeroomTeacherId ? teacherLabel(c.homeroomTeacherId) : "—"}</TableCell>
                      <TableCell dir="ltr" className="text-sm">{c.defaultRoomId ? roomLabel(c.defaultRoomId) : "—"}</TableCell>
                      <TableCell>
                        <div className="flex gap-1">
                          <Button size="sm" variant="ghost" className="h-7" onClick={() => openEditClass(g.id, c)}>{tr("actions.edit")}</Button>
                          <Button
                            size="sm" variant="ghost" className="h-7"
                            onClick={() => toggleArchive(c.id, c.archived, "class")}
                          >
                            {c.archived ? tr("actions.restore") : tr("actions.archive")}
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          ))}
        </div>
      )}

      <FormDialog
        open={gradeOpen}
        title={editingGradeId ? tr("grades.edit") : tr("grades.add")}
        onClose={() => setGradeOpen(false)}
        onSubmit={submitGrade}
        submitLabel={tr("actions.save")}
        busy={busy}
        tr={tr}
      >
        <Field label={tr("grades.level")}>
          <Input type="number" min={1} max={14} value={gradeForm.form.level} onChange={(e) => gradeForm.set("level", e.target.value)} dir="ltr" />
        </Field>
        <Field label={tr("grades.nameArLabel")}>
          <Input value={gradeForm.form.nameAr} onChange={(e) => gradeForm.set("nameAr", e.target.value)} dir="rtl" />
        </Field>
        <Field label={tr("grades.nameEnLabel")}>
          <Input value={gradeForm.form.nameEn} onChange={(e) => gradeForm.set("nameEn", e.target.value)} dir="ltr" />
        </Field>
        {gradeError ? <div className="text-xs text-destructive">{gradeError}</div> : null}
      </FormDialog>

      <FormDialog
        open={classOpen}
        title={editingClassId ? tr("classes.edit") : tr("classes.add")}
        onClose={() => setClassOpen(false)}
        onSubmit={submitClass}
        submitLabel={tr("actions.save")}
        busy={busy}
        tr={tr}
      >
        <div className="grid grid-cols-2 gap-3">
          <Field label={tr("classes.code")}>
            <Input value={classForm.form.code} onChange={(e) => classForm.set("code", e.target.value)} dir="ltr" />
          </Field>
          <Field label={tr("classes.capacity")}>
            <Input type="number" min={1} max={200} value={classForm.form.capacity} onChange={(e) => classForm.set("capacity", e.target.value)} dir="ltr" />
          </Field>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label={tr("classes.nameArLabel")}>
            <Input value={classForm.form.nameAr} onChange={(e) => classForm.set("nameAr", e.target.value)} dir="rtl" />
          </Field>
          <Field label={tr("classes.nameEnLabel")}>
            <Input value={classForm.form.nameEn} onChange={(e) => classForm.set("nameEn", e.target.value)} dir="ltr" />
          </Field>
        </div>
        <Field label={tr("classes.homeroom")}>
          <Select value={classForm.form.homeroomTeacherId} onValueChange={(v) => classForm.set("homeroomTeacherId", v)}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="none">{tr("common.none")}</SelectItem>
              {teachers.filter((t) => t.status === "ACTIVE").map((t) => (
                <SelectItem key={t.id} value={t.id}>{pick(t.fullNameAr, t.fullNameEn)} ({t.code})</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field label={tr("classes.defaultRoom")}>
          <Select value={classForm.form.defaultRoomId} onValueChange={(v) => classForm.set("defaultRoomId", v)}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="none">{tr("common.none")}</SelectItem>
              {rooms.filter((r) => r.isActive).map((r) => (
                <SelectItem key={r.id} value={r.id}>{r.code} — {pick(r.nameAr, r.nameEn)}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        {classError ? <div className="text-xs text-destructive">{classError}</div> : null}
      </FormDialog>
    </div>
  );
}
