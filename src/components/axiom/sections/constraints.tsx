"use client";

// AXIOM — administrative constraints & protected exceptions (Phase C).
// Constraints are the fixed policy layer (rule 26 — never silently overridden);
// structured params per type (zod on the server). Exceptions are explicit,
// audited decisions with a mandatory reason (rule 27); revocation is the only
// removal flow (no delete) — and physical constraints can never be excepted
// (rule 28, enforced by the Phase E solver's hard model, not by these rows).
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import {
  apiMutate, ConfirmDialog, errorText, Field, FormDialog, PageHeader,
  StatusBadge, useForm, type ConstraintRow, type Ctx, type ExceptionRow,
} from "@/components/axiom/shared";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

const SCOPES = ["SCHOOL", "GRADE", "CLASS", "TEACHER", "SUBJECT", "ROOM"] as const;
const TYPES = [
  "MAX_WEEKLY_LOAD", "MAX_DAILY_LESSONS", "MIN_DAILY_LESSONS",
  "MAX_CONSECUTIVE_PERIODS", "FORBIDDEN_SLOT", "MANDATORY_ROOM",
  "SUBJECT_DISTRIBUTION", "OTHER",
] as const;

type TargetMap = Record<string, string[]>; // one id list keyed by scope noun
type ParamsForm = { maxLessons: string; minLessons: string; maxPeriods: string; maxPerDay: string; days: string; periods: string; roomIds: string[]; description: string };
type ExceptionTargets = { teacherIds: string[]; classIds: string[]; gradeIds: string[]; subjectIds: string[]; roomIds: string[] };
const EMPTY_PARAMS: ParamsForm = { maxLessons: "", minLessons: "", maxPeriods: "", maxPerDay: "", days: "", periods: "", roomIds: [], description: "" };
const EMPTY_EXCEPTION_TARGETS: ExceptionTargets = { teacherIds: [], classIds: [], gradeIds: [], subjectIds: [], roomIds: [] };

function parseParamsForm(type: string, json: string): ParamsForm {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json || "{}");
  } catch {
    return EMPTY_PARAMS;
  }
  const root = parsed && typeof parsed === "object" && !Array.isArray(parsed)
    ? parsed as Record<string, unknown>
    : {};
  const nested = root.params;
  const p = type === "OTHER" && nested && typeof nested === "object" && !Array.isArray(nested)
    ? nested as Record<string, unknown>
    : root;
  const str = (key: string) => p[key] == null ? "" : String(p[key]);
  return {
    maxLessons: str("maxLessons"), minLessons: str("minLessons"), maxPeriods: str("maxPeriods"),
    maxPerDay: str("maxPerDay"), days: Array.isArray(p.days) ? p.days.join(", ") : "",
    periods: Array.isArray(p.periods) ? p.periods.join(", ") : "",
    roomIds: Array.isArray(p.roomIds) ? p.roomIds.filter((x): x is string => typeof x === "string") : [],
    description: typeof p.description === "string" ? p.description : "",
  };
}

function buildConstraintParams(type: string, form: ParamsForm): Record<string, unknown> {
  const integer = (value: string) => {
    const n = Number(value);
    if (!value.trim() || !Number.isInteger(n)) throw new Error("Required integer");
    return n;
  };
  const integerList = (value: string) => {
    const list = value.split(",").map((x) => x.trim()).filter(Boolean).map(Number);
    if (list.length === 0 || list.some((x) => !Number.isInteger(x))) throw new Error("Invalid number list");
    return [...new Set(list)];
  };
  switch (type) {
    case "MAX_WEEKLY_LOAD":
    case "MAX_DAILY_LESSONS": return { type, maxLessons: integer(form.maxLessons) };
    case "MIN_DAILY_LESSONS": return { type, minLessons: integer(form.minLessons) };
    case "MAX_CONSECUTIVE_PERIODS": return { type, maxPeriods: integer(form.maxPeriods) };
    case "FORBIDDEN_SLOT": return { type, periods: integerList(form.periods), ...(form.days.trim() ? { days: integerList(form.days) } : {}) };
    case "MANDATORY_ROOM":
      if (form.roomIds.length === 0) throw new Error("Select a room");
      return { type, roomIds: form.roomIds };
    case "SUBJECT_DISTRIBUTION": return { type, maxPerDay: integer(form.maxPerDay) };
    case "OTHER":
      if (!form.description.trim()) throw new Error("Description required");
      return { type, params: { description: form.description.trim() } };
    default: throw new Error("Unsupported constraint type");
  }
}
type ConstraintForm = {
  nameAr: string; nameEn: string; scope: string; type: string;
  isHard: boolean; weight: string; active: boolean;
};

const EMPTY: ConstraintForm = {
  nameAr: "", nameEn: "", scope: "SCHOOL", type: "MAX_WEEKLY_LOAD",
  isHard: true, weight: "", active: true,
};

export function ConstraintsSection(ctx: Ctx) {
  const { tr, data, refresh, pick, fmtDate } = ctx;
  const constraints = data.constraints ?? [];
  const exceptions = data.exceptions ?? [];
  const grades = data.grades ?? [];
  const classes = useMemo(() => grades.flatMap((g) => g.classes), [grades]);
  const subjects = data.subjects ?? [];
  const teachers = data.teachers ?? [];
  const rooms = data.rooms ?? [];

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const form = useForm<ConstraintForm>(EMPTY);
  const [targetIds, setTargetIds] = useState<string[]>([]);
  const [paramsForm, setParamsForm] = useState<ParamsForm>(EMPTY_PARAMS)
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState<ConstraintRow | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // exception dialog
  const [excOpen, setExcOpen] = useState(false);
  const [excConstraint, setExcConstraint] = useState<ConstraintRow | null>(null);
  const excForm = useForm<{ reason: string }>({ reason: "" });
  const [excTargets, setExcTargets] = useState<ExceptionTargets>(EMPTY_EXCEPTION_TARGETS);
  const [excError, setExcError] = useState<string | null>(null);
  const [excBusy, setExcBusy] = useState(false);
  const [revoking, setRevoking] = useState<ExceptionRow | null>(null);
  const [revokeError, setRevokeError] = useState<string | null>(null);
  const revokeForm = useForm<{ reason: string }>({ reason: "" });

  const scopeNoun = (scope: string) =>
    scope === "GRADE" ? "grades" : scope === "CLASS" ? "classes" :
    scope === "TEACHER" ? "teachers" : scope === "SUBJECT" ? "subjects" :
    scope === "ROOM" ? "rooms" : null;

  const targetOptions = useMemo(() => {
    const noun = scopeNoun(form.form.scope);
    if (!noun) return [];
    if (noun === "grades") return grades.map((g) => ({ id: g.id, label: pick(g.nameAr, g.nameEn) }));
    if (noun === "classes") return classes.map((c) => ({ id: c.id, label: c.code }));
    if (noun === "teachers") return teachers.map((t) => ({ id: t.id, label: pick(t.fullNameAr, t.fullNameEn) }));
    if (noun === "subjects") return subjects.map((s) => ({ id: s.id, label: pick(s.nameAr, s.nameEn) }));
    if (noun === "rooms") return rooms.map((r) => ({ id: r.id, label: r.code }));
    return [];
  }, [form.form.scope, grades, classes, teachers, subjects, rooms, pick]);

  const openCreate = () => {
    setEditingId(null);
    form.reset(EMPTY);
    setTargetIds([]);
    setParamsForm(EMPTY_PARAMS);
    setError(null);
    setDialogOpen(true);
  };
  const openEdit = (c: ConstraintRow) => {
    setEditingId(c.id);
    form.reset({
      nameAr: c.nameAr, nameEn: c.nameEn ?? "",
      scope: c.scope, type: c.type,
      isHard: c.isHard, weight: c.weight ? String(c.weight) : "",
      active: c.active,
    });
    const target = c.targetJson ? (JSON.parse(c.targetJson) as TargetMap) : null;
    const noun = scopeNoun(c.scope);
    setTargetIds(target && noun ? target[noun] ?? [] : []);
    setParamsForm(parseParamsForm(c.type, c.paramsJson));
    setError(null);
    setDialogOpen(true);
  };

  const submit = async () => {
    setBusy(true);
    setError(null);
    let params: unknown;
    try {
      params = buildConstraintParams(form.form.type, paramsForm);
    } catch {
      setBusy(false);
      setError(tr("constraints.invalidParams"));
      return;
    }
    const noun = scopeNoun(form.form.scope);
    const target =
      noun && targetIds.length > 0 ? { [noun]: targetIds } : noun ? { [noun]: [] } : null;
    const payload = {
      nameAr: form.form.nameAr,
      ...(form.form.nameEn ? { nameEn: form.form.nameEn } : {}),
      ...(editingId ? {} : { scope: form.form.scope }),
      ...(target && targetIds.length > 0 ? { target } : {}),
      params,
      isHard: form.form.isHard,
      ...(!form.form.isHard ? { weight: Number(form.form.weight || "1") } : {}),
      active: form.form.active,
    };
    const res = editingId
      ? await apiMutate("PATCH", `/api/constraints/${editingId}`, payload)
      : await apiMutate("POST", "/api/constraints", { academicYearId: data.academicYear?.id ?? "", ...payload });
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
    const res = await apiMutate("DELETE", `/api/constraints/${deleting.id}`);
    setBusy(false);
    if (!res.ok) {
      setDeleteError(errorText(tr, res.error));
      return;
    }
    setDeleting(null);
    await refresh();
  };
  const toggleActive = async (c: ConstraintRow) => {
    const res = await apiMutate("PATCH", `/api/constraints/${c.id}`, { active: !c.active });
    if (!res.ok) setError(errorText(tr, res.error));
    await refresh();
  };

  const openException = (c: ConstraintRow) => {
    setExcConstraint(c);
    excForm.reset({ reason: "" });
    setExcTargets(EMPTY_EXCEPTION_TARGETS);
    setExcError(null);
    setExcOpen(true);
  };
  const submitException = async () => {
    if (!excConstraint) return;
    setExcBusy(true);
    setExcError(null);
    const affects = Object.fromEntries(Object.entries(excTargets).filter(([, ids]) => ids.length > 0));
    if (Object.keys(affects).length === 0) {
      setExcBusy(false);
      setExcError(tr("constraints.invalidAffects"));
      return;
    }
    const res = await apiMutate("POST", "/api/constraint-exceptions", {
      constraintId: excConstraint.id,
      reason: excForm.form.reason,
      affects,
    });
    setExcBusy(false);
    if (!res.ok) {
      setExcError(errorText(tr, res.error));
      return;
    }
    setExcOpen(false);
    await refresh();
  };
  const submitRevoke = async () => {
    if (!revoking) return;
    setExcBusy(true);
    setRevokeError(null);
    const res = await apiMutate("PATCH", `/api/constraint-exceptions/${revoking.id}`, {
      reason: revokeForm.form.reason,
    });
    setExcBusy(false);
    if (!res.ok) {
      setRevokeError(errorText(tr, res.error));
      return;
    }
    setRevoking(null);
    await refresh();
  };

  const targetSummary = (c: ConstraintRow) => {
    if (!c.targetJson) return "—";
    try {
      const target = JSON.parse(c.targetJson) as TargetMap;
      const noun = scopeNoun(c.scope);
      if (!noun) return "—";
      const ids = target[noun] ?? [];
      const byId = new Map(targetOptions.map((o) => [o.id, o.label]));
      // fall back to raw ids when the option list has changed
      return ids
        .map((id) => {
          const src =
            noun === "grades" ? grades : noun === "classes" ? classes :
            noun === "teachers" ? teachers : noun === "subjects" ? subjects : rooms;
          const found = (src as Array<{ id: string; code?: string }>).find((x) => x.id === id);
          if (noun === "grades") {
            const g = grades.find((x) => x.id === id);
            return g ? pick(g.nameAr, g.nameEn) : id;
          }
          if (noun === "classes") return (found as { code: string }).code;
          if (noun === "teachers") {
            const t = teachers.find((x) => x.id === id);
            return t ? pick(t.fullNameAr, t.fullNameEn) : id;
          }
          if (noun === "subjects") {
            const s = subjects.find((x) => x.id === id);
            return s ? pick(s.nameAr, s.nameEn) : id;
          }
          if (found) return (found as { code: string }).code;
          return byId.get(id) ?? id;
        })
        .join("، ");
    } catch {
      return "—";
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title={tr("nav.constraints")}
        subtitle={data.academicYear?.name}
        action={<Button size="sm" onClick={openCreate}>{tr("constraints.add")}</Button>}
      />
      {error ? (
        <div className="rounded-md border border-destructive/40 bg-destructive/10 text-destructive text-xs px-3 py-2">{error}</div>
      ) : null}

      {/* ── constraints ── */}
      {constraints.length === 0 ? (
        <div className="rounded-md border p-4 text-sm text-muted-foreground">{tr("constraints.empty")}</div>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{tr("constraints.name")}</TableHead>
              <TableHead>{tr("constraints.type")}</TableHead>
              <TableHead>{tr("constraints.target")}</TableHead>
              <TableHead className="text-center">{tr("constraints.mode")}</TableHead>
              <TableHead className="text-center">{tr("constraints.state")}</TableHead>
              <TableHead className="w-56">{tr("years.actions")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {constraints.map((c) => (
              <TableRow key={c.id} className={!c.active ? "opacity-60" : undefined}>
                <TableCell className="font-medium">{pick(c.nameAr, c.nameEn)}</TableCell>
                <TableCell className="text-xs">{tr(`constraints.types.${c.type}` as Parameters<typeof tr>[0])}</TableCell>
                <TableCell className="text-xs text-muted-foreground max-w-48 truncate">
                  {c.scope === "SCHOOL" ? tr("constraints.scopes.SCHOOL") : targetSummary(c)}
                </TableCell>
                <TableCell className="text-center">
                  {c.isHard ? (
                    <StatusBadge label={tr("constraints.hard")} tone="bad" />
                  ) : (
                    <StatusBadge label={`${tr("constraints.soft")} · ${c.weight ?? "—"}`} tone="warn" />
                  )}
                </TableCell>
                <TableCell className="text-center">
                  <StatusBadge label={c.active ? tr("constraints.active") : tr("constraints.inactive")} tone={c.active ? "ok" : "muted"} />
                </TableCell>
                <TableCell>
                  <div className="flex gap-1">
                    <Button size="sm" variant="ghost" className="h-7" onClick={() => openEdit(c)}>{tr("actions.edit")}</Button>
                    <Button size="sm" variant="ghost" className="h-7" onClick={() => toggleActive(c)}>
                      {c.active ? tr("actions.deactivate") : tr("actions.activate")}
                    </Button>
                    <Button size="sm" variant="ghost" className="h-7" onClick={() => openException(c)}>{tr("constraints.addException")}</Button>
                    <Button size="sm" variant="ghost" className="h-7 text-destructive" onClick={() => { setDeleteError(null); setDeleting(c); }}>
                      {tr("actions.delete")}
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      <p className="text-xs text-muted-foreground">{tr("constraints.hint")}</p>

      {/* ── exceptions ── */}
      <div className="space-y-3">
        <h2 className="text-base font-semibold">{tr("constraints.exceptions")}</h2>
        {exceptions.length === 0 ? (
          <div className="rounded-md border p-4 text-sm text-muted-foreground">{tr("constraints.noExceptions")}</div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{tr("constraints.name")}</TableHead>
                <TableHead>{tr("constraints.exceptionReason")}</TableHead>
                <TableHead>{tr("constraints.approvedBy")}</TableHead>
                <TableHead>{tr("common.status")}</TableHead>
                <TableHead className="w-24">{tr("years.actions")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {exceptions.map((e) => (
                <TableRow key={e.id} className={e.status === "REVOKED" ? "opacity-60" : undefined}>
                  <TableCell className="text-sm">{pick(e.constraint.nameAr, e.constraint.nameEn)}</TableCell>
                  <TableCell className="text-xs max-w-64">{e.reason}</TableCell>
                  <TableCell className="text-xs">
                    <span dir="ltr">{e.approvedBy?.username ?? "—"}</span>
                    <div className="text-muted-foreground">{fmtDate(e.approvedAt)}</div>
                  </TableCell>
                  <TableCell>
                    <StatusBadge
                      label={e.status === "ACTIVE" ? tr("constraints.active") : tr("constraints.revoked")}
                      tone={e.status === "ACTIVE" ? "ok" : "muted"}
                    />
                  </TableCell>
                  <TableCell>
                    {e.status === "ACTIVE" ? (
                      <Button
                        size="sm" variant="ghost" className="h-7 text-destructive"
                        onClick={() => { setRevokeError(null); revokeForm.reset({ reason: "" }); setRevoking(e); }}
                      >
                        {tr("actions.revoke")}
                      </Button>
                    ) : (
                      <span className="text-xs text-muted-foreground">
                        {e.revokedBy?.username ? `@${e.revokedBy.username}` : ""}
                      </span>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>

      {/* ── constraint dialog ── */}
      <FormDialog
        open={dialogOpen}
        title={editingId ? tr("constraints.edit") : tr("constraints.add")}
        onClose={() => setDialogOpen(false)}
        onSubmit={submit}
        submitLabel={tr("actions.save")}
        busy={busy}
        tr={tr}
        wide
      >
        <div className="grid grid-cols-2 gap-3">
          <Field label={tr("classes.nameArLabel")}>
            <Input value={form.form.nameAr} onChange={(e) => form.set("nameAr", e.target.value)} dir="rtl" />
          </Field>
          <Field label={tr("classes.nameEnLabel")}>
            <Input value={form.form.nameEn} onChange={(e) => form.set("nameEn", e.target.value)} dir="ltr" />
          </Field>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label={tr("constraints.scope")}>
            <Select
              value={form.form.scope}
              onValueChange={(v) => { form.set("scope", v); setTargetIds([]); }}
              disabled={editingId !== null}
            >
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {SCOPES.map((s) => (
                  <SelectItem key={s} value={s}>{tr(`constraints.scopes.${s}` as Parameters<typeof tr>[0])}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label={tr("constraints.type")}>
            <Select
              value={form.form.type}
              onValueChange={(v) => { form.set("type", v); setParamsForm(EMPTY_PARAMS); }}
              disabled={editingId !== null}
            >
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {TYPES.map((t) => (
                  <SelectItem key={t} value={t}>{tr(`constraints.types.${t}` as Parameters<typeof tr>[0])}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        </div>
        {form.form.scope !== "SCHOOL" ? (
          <Field label={tr("constraints.target")}>
            <div className="flex flex-wrap gap-1.5 max-h-28 overflow-auto rounded-md border p-2">
              {targetOptions.length === 0 ? (
                <span className="text-xs text-muted-foreground">{tr("constraints.noTargets")}</span>
              ) : (
                targetOptions.map((o) => (
                  <label key={o.id} className="flex items-center gap-1 text-xs border rounded px-1.5 py-0.5 cursor-pointer">
                    <input
                      type="checkbox"
                      className="accent-primary"
                      checked={targetIds.includes(o.id)}
                      onChange={(e) =>
                        setTargetIds((ids) =>
                          e.target.checked ? [...ids, o.id] : ids.filter((x) => x !== o.id),
                        )
                      }
                    />
                    <span>{o.label}</span>
                  </label>
                ))
              )}
            </div>
          </Field>
        ) : null}
        <div className="space-y-3 rounded-md border p-3">
          <p className="text-sm font-medium">{tr("constraints.params")}</p>
          {form.form.type === "MAX_WEEKLY_LOAD" || form.form.type === "MAX_DAILY_LESSONS" ? <Field label={tr("constraints.maxLessons")}><Input type="number" min={1} max={60} value={paramsForm.maxLessons} onChange={(e) => setParamsForm((p) => ({ ...p, maxLessons: e.target.value }))} dir="ltr" /></Field> : null}
          {form.form.type === "MIN_DAILY_LESSONS" ? <Field label={tr("constraints.minLessons")}><Input type="number" min={0} max={12} value={paramsForm.minLessons} onChange={(e) => setParamsForm((p) => ({ ...p, minLessons: e.target.value }))} dir="ltr" /></Field> : null}
          {form.form.type === "MAX_CONSECUTIVE_PERIODS" ? <Field label={tr("constraints.maxPeriods")}><Input type="number" min={1} max={8} value={paramsForm.maxPeriods} onChange={(e) => setParamsForm((p) => ({ ...p, maxPeriods: e.target.value }))} dir="ltr" /></Field> : null}
          {form.form.type === "SUBJECT_DISTRIBUTION" ? <Field label={tr("constraints.maxPerDay")}><Input type="number" min={1} max={8} value={paramsForm.maxPerDay} onChange={(e) => setParamsForm((p) => ({ ...p, maxPerDay: e.target.value }))} dir="ltr" /></Field> : null}
          {form.form.type === "FORBIDDEN_SLOT" ? <div className="grid grid-cols-2 gap-3"><Field label={tr("constraints.periodsList")} hint={tr("constraints.listHint")}><Input value={paramsForm.periods} onChange={(e) => setParamsForm((p) => ({ ...p, periods: e.target.value }))} dir="auto" placeholder="1, 2, 5" /></Field><Field label={tr("constraints.daysList")} hint={tr("constraints.daysHint")}><Input value={paramsForm.days} onChange={(e) => setParamsForm((p) => ({ ...p, days: e.target.value }))} dir="auto" placeholder="0, 3" /></Field></div> : null}
          {form.form.type === "MANDATORY_ROOM" ? <Field label={tr("constraints.roomsList")}><div className="flex flex-wrap gap-2">{rooms.map((room) => <label key={room.id} className="flex items-center gap-1.5 rounded border px-2 py-1 text-xs"><input type="checkbox" checked={paramsForm.roomIds.includes(room.id)} onChange={(e) => setParamsForm((p) => ({ ...p, roomIds: e.target.checked ? [...p.roomIds, room.id] : p.roomIds.filter((id) => id !== room.id) }))} /><span>{pick(room.nameAr, room.nameEn)} ({room.code})</span></label>)}</div></Field> : null}
          {form.form.type === "OTHER" ? <Field label={tr("constraints.description")} hint={tr("constraints.otherHint")}><Textarea value={paramsForm.description} onChange={(e) => setParamsForm((p) => ({ ...p, description: e.target.value }))} dir="auto" rows={3} /></Field> : null}
        </div>
        <div className="grid grid-cols-2 gap-3 items-end">
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={form.form.isHard} onCheckedChange={(v) => form.set("isHard", v === true)} />
            {tr("constraints.hardToggle")}
          </label>
          {form.form.isHard ? null : (
            <Field label={tr("constraints.weight")}>
              <Input type="number" min={1} max={100} value={form.form.weight} onChange={(e) => form.set("weight", e.target.value)} dir="ltr" />
            </Field>
          )}
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={form.form.active} onCheckedChange={(v) => form.set("active", v === true)} />
            {tr("constraints.activeToggle")}
          </label>
        </div>
        {error ? <div className="text-xs text-destructive">{error}</div> : null}
      </FormDialog>

      {/* ── exception dialog ── */}
      <FormDialog
        open={excOpen}
        title={tr("constraints.addException")}
        onClose={() => setExcOpen(false)}
        onSubmit={submitException}
        submitLabel={tr("actions.save")}
        busy={excBusy}
        tr={tr}
      >
        <p className="text-xs text-muted-foreground">
          {excConstraint ? pick(excConstraint.nameAr, excConstraint.nameEn) : ""}
        </p>
        <Field label={tr("constraints.exceptionReason")} hint={tr("constraints.reasonHint")}>
          <Textarea value={excForm.form.reason} onChange={(e) => excForm.set("reason", e.target.value)} dir="auto" rows={3} />
        </Field>
        <Field label={tr("constraints.exceptionAffects")} hint={tr("constraints.affectsHint")}>
          <div className="space-y-2 max-h-64 overflow-auto rounded-md border p-2">
            {([
              ["teacherIds", tr("constraints.exceptionTeachers"), teachers.map((x) => ({ id: x.id, label: pick(x.fullNameAr, x.fullNameEn) }))],
              ["classIds", tr("constraints.exceptionClasses"), classes.map((x) => ({ id: x.id, label: x.code }))],
              ["gradeIds", tr("constraints.exceptionGrades"), grades.map((x) => ({ id: x.id, label: pick(x.nameAr, x.nameEn) }))],
              ["subjectIds", tr("constraints.exceptionSubjects"), subjects.map((x) => ({ id: x.id, label: pick(x.nameAr, x.nameEn) }))],
              ["roomIds", tr("constraints.exceptionRooms"), rooms.map((x) => ({ id: x.id, label: `${pick(x.nameAr, x.nameEn)} (${x.code})` }))],
            ] as const).map(([key, label, options]) => <div key={key} className="space-y-1"><p className="text-xs font-medium">{label}</p><div className="flex flex-wrap gap-1.5">{options.map((option) => <label key={option.id} className="flex items-center gap-1 rounded border px-2 py-1 text-xs"><input type="checkbox" checked={excTargets[key].includes(option.id)} onChange={(e) => setExcTargets((current) => ({ ...current, [key]: e.target.checked ? [...current[key], option.id] : current[key].filter((id) => id !== option.id) }))} /><span>{option.label}</span></label>)}</div></div>)}
          </div>
        </Field>
        {excError ? <div className="text-xs text-destructive">{excError}</div> : null}
      </FormDialog>

      {/* ── revoke dialog ── */}
      <FormDialog
        open={revoking !== null}
        title={tr("constraints.revokeTitle")}
        onClose={() => setRevoking(null)}
        onSubmit={submitRevoke}
        submitLabel={tr("actions.revoke")}
        busy={excBusy}
        tr={tr}
      >
        <Field label={tr("constraints.revokeReason")} hint={tr("constraints.reasonHint")}>
          <Textarea value={revokeForm.form.reason} onChange={(e) => revokeForm.set("reason", e.target.value)} dir="auto" rows={3} />
        </Field>
        {revokeError ? <div className="text-xs text-destructive">{revokeError}</div> : null}
      </FormDialog>

      <ConfirmDialog
        open={deleting !== null}
        title={tr("constraints.deleteTitle")}
        message={deleteError ?? tr("constraints.deleteWarning")}
        confirmLabel={tr("actions.delete")}
        onConfirm={confirmDelete}
        onClose={() => setDeleting(null)}
        busy={busy}
        tr={tr}
      />
    </div>
  );
}

