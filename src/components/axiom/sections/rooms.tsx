"use client";

// AXIOM — room & facility management (Phase C): type/capacity/equipment/
// availability/active. Deleting referenced rooms is blocked server-side with
// the reason; deactivation (isActive=false) is the soft-removal flow.
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  apiMutate, AvailabilityEditor, ConfirmDialog, errorText, Field, FormDialog,
  PageHeader, StatusBadge, parseAvailability, useForm, type Availability, type Ctx, type RoomRow,
} from "@/components/axiom/shared";
import { Input } from "@/components/ui/input";

type RoomForm = {
  code: string; nameAr: string; nameEn: string; type: string;
  capacity: string; equipment: string; isActive: boolean;
};

export function RoomsSection(ctx: Ctx) {
  const { tr, data, refresh } = ctx;
  const rooms = data.rooms ?? [];

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const form = useForm<RoomForm>({
    code: "", nameAr: "", nameEn: "", type: "CLASSROOM", capacity: "40", equipment: "", isActive: true,
  });
  const [availability, setAvailability] = useState<Availability>({ unavailableDays: [], unavailablePeriods: [] });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState<RoomRow | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const openCreate = () => {
    setEditingId(null);
    form.reset({ code: "", nameAr: "", nameEn: "", type: "CLASSROOM", capacity: "40", equipment: "", isActive: true });
    setAvailability({ unavailableDays: [], unavailablePeriods: [] });
    setError(null);
    setDialogOpen(true);
  };
  const openEdit = (r: RoomRow) => {
    setEditingId(r.id);
    form.reset({
      code: r.code, nameAr: r.nameAr, nameEn: r.nameEn, type: r.type,
      capacity: String(r.capacity),
      equipment: r.equipmentJson ? (JSON.parse(r.equipmentJson) as string[]).join(", ") : "",
      isActive: r.isActive,
    });
    setAvailability(parseAvailability(r.availabilityJson));
    setError(null);
    setDialogOpen(true);
  };
  const submit = async () => {
    setBusy(true);
    setError(null);
    const equipment = form.form.equipment
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0)
      .slice(0, 30);
    const payload = {
      code: form.form.code,
      nameAr: form.form.nameAr,
      nameEn: form.form.nameEn,
      type: form.form.type,
      capacity: Number(form.form.capacity),
      equipment,
      availability,
      isActive: form.form.isActive,
    };
    const res = editingId
      ? await apiMutate("PATCH", `/api/rooms/${editingId}`, payload)
      : await apiMutate("POST", "/api/rooms", payload);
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
    const res = await apiMutate("DELETE", `/api/rooms/${deleting.id}`);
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
        title={tr("nav.rooms")}
        action={<Button size="sm" onClick={openCreate}>{tr("rooms.add")}</Button>}
      />
      {error ? (
        <div className="rounded-md border border-destructive/40 bg-destructive/10 text-destructive text-xs px-3 py-2">{error}</div>
      ) : null}
      {rooms.length === 0 ? (
        <div className="rounded-md border p-4 text-sm text-muted-foreground">{tr("rooms.empty")}</div>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{tr("rooms.code")}</TableHead>
              <TableHead>{tr("rooms.name")}</TableHead>
              <TableHead>{tr("rooms.type")}</TableHead>
              <TableHead className="text-center">{tr("rooms.capacity")}</TableHead>
              <TableHead>{tr("teachers.availability")}</TableHead>
              <TableHead className="text-center">{tr("rooms.state")}</TableHead>
              <TableHead className="w-40">{tr("years.actions")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rooms.map((r) => {
              const av = parseAvailability(r.availabilityJson);
              const hasAvailability =
                av.unavailableDays.length + av.unavailablePeriods.length > 0;
              return (
                <TableRow key={r.id} className={!r.isActive ? "opacity-60" : undefined}>
                  <TableCell dir="ltr" className="font-medium">{r.code}</TableCell>
                  <TableCell>{ctx.pick(r.nameAr, r.nameEn)}</TableCell>
                  <TableCell>{tr(`rooms.types.${r.type}` as Parameters<typeof tr>[0])}</TableCell>
                  <TableCell className="text-center tabular-nums">{r.capacity}</TableCell>
                  <TableCell className="text-xs text-muted-foreground">
                    {hasAvailability ? <StatusBadge label={tr("rooms.availabilitySet")} tone="warn" /> : "—"}
                  </TableCell>
                  <TableCell className="text-center">
                    <StatusBadge
                      label={r.isActive ? tr("teachers.active") : tr("rooms.inactive")}
                      tone={r.isActive ? "ok" : "muted"}
                    />
                  </TableCell>
                  <TableCell>
                    <div className="flex gap-1">
                      <Button size="sm" variant="ghost" className="h-7" onClick={() => openEdit(r)}>{tr("actions.edit")}</Button>
                      <Button size="sm" variant="ghost" className="h-7 text-destructive" onClick={() => { setDeleteError(null); setDeleting(r); }}>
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

      <FormDialog
        open={dialogOpen}
        title={editingId ? tr("rooms.edit") : tr("rooms.add")}
        onClose={() => setDialogOpen(false)}
        onSubmit={submit}
        submitLabel={tr("actions.save")}
        busy={busy}
        tr={tr}
      >
        <div className="grid grid-cols-2 gap-3">
          <Field label={tr("rooms.code")}>
            <Input value={form.form.code} onChange={(e) => form.set("code", e.target.value)} dir="ltr" placeholder="R101" />
          </Field>
          <Field label={tr("rooms.type")}>
            <Select value={form.form.type} onValueChange={(v) => form.set("type", v)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {["CLASSROOM", "SCIENCE_LAB", "COMPUTER_LAB", "SPORTS", "LIBRARY", "OTHER"].map((t) => (
                  <SelectItem key={t} value={t}>{tr(`rooms.types.${t}` as Parameters<typeof tr>[0])}</SelectItem>
                ))}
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
          <Field label={tr("rooms.capacity")}>
            <Input type="number" min={1} max={500} value={form.form.capacity} onChange={(e) => form.set("capacity", e.target.value)} dir="ltr" />
          </Field>
          <Field label={tr("rooms.equipment")} hint={tr("rooms.equipmentHint")}>
            <Input value={form.form.equipment} onChange={(e) => form.set("equipment", e.target.value)} dir="ltr" placeholder="projector, lab kits" />
          </Field>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="accent-primary"
            checked={form.form.isActive}
            onChange={(e) => form.set("isActive", e.target.checked)}
          />
          {tr("rooms.activeToggle")}
        </label>
        <Field label={tr("teachers.availability")} hint={tr("rooms.availabilityHint")}>
          <AvailabilityEditor value={availability} onChange={setAvailability} periods={data.periods ?? []} tr={tr} locale={ctx.locale} />
        </Field>
        {error ? <div className="text-xs text-destructive">{error}</div> : null}
      </FormDialog>

      <ConfirmDialog
        open={deleting !== null}
        title={tr("rooms.deleteTitle")}
        message={deleteError ?? tr("rooms.deleteWarning")}
        confirmLabel={tr("actions.delete")}
        onConfirm={confirmDelete}
        onClose={() => setDeleting(null)}
        busy={busy}
        tr={tr}
      />
    </div>
  );
}
