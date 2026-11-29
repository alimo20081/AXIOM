"use client";

// AXIOM — manual timetable editor (Phase F; ADR-021).
//
// The editing UX for one SCHOOL-scope draft version:
//   * views: class / teacher / room grids (rows = periods incl. breaks,
//     columns = school days; RTL renders right-to-left automatically);
//   * drag & drop lessons between cells (@dnd-kit); locked lessons are
//     pinned (unlock first — a lock means "regeneration must not move it");
//   * resize blocks within policy (1..min(assignment, subject) cap) via the
//     lesson popover; lock/unlock; delete (unplace);
//   * unscheduled-lessons panel (assignments with unplaced periods) —
//     drag an assignment chip onto an empty cell to place a session;
//   * undo/redo (client stacks; every mutation is validated server-side on
//     save — the frontend NEVER enforces scheduling rules itself);
//   * live conflict previews: every local change triggers a debounced POST
//     /preview which runs the REAL validation pipeline (TS + Python
//     independent validator) and renders: structural conflicts (red —
//     refused on save), incomplete placements (amber — drafts may be
//     incomplete, VALIDATION requires completion), soft warnings (grey);
//   * save: PUT the complete lesson set with the base checksum (optimistic
//     concurrency → 409 CONCURRENT_MODIFICATION when the draft moved on).
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  DndContext, DragOverlay, PointerSensor, useDraggable, useDroppable,
  useSensor, useSensors, type DragEndEvent, type DragStartEvent,
} from "@dnd-kit/core";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import {
  Popover, PopoverContent, PopoverTrigger,
} from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import type { Ctx } from "@/components/axiom/shared";
import type { DictKey } from "@/lib/i18n/dictionaries";

type LessonRow = {
  id?: string;
  assignmentId: string;
  dayIndex: number;
  periodIndex: number;
  length: number;
  roomId: string | null;
  isLocked: boolean;
  // local display context (from the version detail)
  subjectCode: string;
  subjectNameAr: string;
  subjectNameEn: string;
  color: string;
  teacherId: string;
  teacherNameEn: string;
  classId: string;
  classCode: string;
  roomIdLabel?: string | null;
};

type Verdict = {
  strictPassed: boolean;
  strictErrors: Array<{ code: string; message: string }>;
  structuralPassed: boolean;
  structuralErrors: Array<{ code: string; message: string }>;
  warnings: Array<{ code: string; message: string }>;
  datasetErrors: Array<{ code: string; message: string }>;
  placement: Array<{ assignmentId: string; required: number; placed: number }>;
};

export function TimetableEditor({ ctx, timetableId }: { ctx: Ctx; timetableId: string }) {
  const { tr, locale, pick, data, refresh } = ctx;
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [versionLabel, setVersionLabel] = useState("");
  const [status, setStatus] = useState("DRAFT");
  const [baseChecksum, setBaseChecksum] = useState("");
  const [lessons, setLessons] = useState<LessonRow[]>([]);
  const [dirty, setDirty] = useState(false);
  const [verdict, setVerdict] = useState<Verdict | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [view, setView] = useState<"class" | "teacher" | "room">("class");
  const [classId, setClassId] = useState<string>("");
  const [teacherId, setTeacherId] = useState<string>("");
  const [roomId, setRoomId] = useState<string>("");
  const [dragging, setDragging] = useState<{ label: string; color: string } | null>(null);
  const undoStack = useRef<LessonRow[][]>([]);
  const redoStack = useRef<LessonRow[][]>([]);
  const previewTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const periods = data.periods ?? [];
  const allClasses = useMemo(
    () => (data.grades ?? []).flatMap((g) => g.classes),
    [data.grades],
  );
  const schoolDays = useMemo<number[]>(() => {
    try {
      const d = JSON.parse(data.school?.weekdaysJson ?? "[0,1,2,3,4]");
      return Array.isArray(d) ? [...(d as number[])].sort((a, b) => a - b) : [0, 1, 2, 3, 4];
    } catch {
      return [0, 1, 2, 3, 4];
    }
  }, [data.school]);

  const assignmentById = useMemo(
    () => new Map((data.assignments ?? []).map((a) => [a.id, a])),
    [data.assignments],
  );

  // ── live preview (debounced) ────────────────────────────────────────────
  const runPreview = useCallback((rows: Array<{
    id?: string;
    assignmentId: string;
    dayIndex: number;
    periodIndex: number;
    length: number;
    roomId: string | null;
    isLocked: boolean;
  }>) => {
    if (previewTimer.current) clearTimeout(previewTimer.current);
    previewTimer.current = setTimeout(async () => {
      setPreviewing(true);
      try {
        const res = await fetch(`/api/timetables/${timetableId}/preview`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            lessons: rows.map((l) => ({
              id: l.id,
              assignmentId: l.assignmentId,
              dayIndex: l.dayIndex,
              periodIndex: l.periodIndex,
              length: l.length,
              roomId: l.roomId,
              isLocked: l.isLocked,
            })),
          }),
        });
        if (res.ok) {
          const payload = (await res.json()) as { verdict: Verdict };
          setVerdict(payload.verdict);
        }
      } finally {
        setPreviewing(false);
      }
    }, 500);
  }, [timetableId]);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetch(`/api/timetables/${timetableId}`);
      if (!res.ok) throw new Error("load failed");
      const payload = (await res.json()) as {
        timetable: {
          versionLabel: string; status: string; checksum: string | null;
          lessons: Array<{
            id: string; assignmentId: string; dayIndex: number; periodIndex: number;
            length: number; roomId: string | null; isLocked: boolean;
            assignment: {
              classGroupId: string; teacherId: string;
              subject: { code: string; nameAr: string; nameEn: string; color: string };
              teacher: { fullNameEn: string };
              classGroup: { code: string };
            };
            room: { code: string } | null;
          }>;
        };
      };
      const tt = payload.timetable;
      setVersionLabel(tt.versionLabel);
      setStatus(tt.status);
      setBaseChecksum(tt.checksum ?? "");
      setLessons(tt.lessons.map((l) => ({
        id: l.id,
        assignmentId: l.assignmentId,
        dayIndex: l.dayIndex,
        periodIndex: l.periodIndex,
        length: l.length,
        roomId: l.roomId,
        isLocked: l.isLocked,
        subjectCode: l.assignment.subject.code,
        subjectNameAr: l.assignment.subject.nameAr,
        subjectNameEn: l.assignment.subject.nameEn,
        color: l.assignment.subject.color,
        teacherId: l.assignment.teacherId,
        teacherNameEn: l.assignment.teacher.fullNameEn,
        classId: l.assignment.classGroupId,
        classCode: l.assignment.classGroup.code,
        roomIdLabel: l.room?.code ?? null,
      })));
      setDirty(false);
      undoStack.current = [];
      redoStack.current = [];
      // initial live verdict (the panel never shows a stale "validating…")
      runPreview(
        tt.lessons.map((l) => ({
          id: l.id,
          assignmentId: l.assignmentId,
          dayIndex: l.dayIndex,
          periodIndex: l.periodIndex,
          length: l.length,
          roomId: l.roomId,
          isLocked: l.isLocked,
        })),
      );
    } catch {
      setLoadError(tr("common.error"));
    } finally {
      setLoading(false);
    }
  }, [timetableId, tr, runPreview]);

  useEffect(() => {
    void load();
  }, [load]);

  // default selections once data is present
  useEffect(() => {
    if (!classId && allClasses.length > 0) {
      setClassId(allClasses[0].id);
    }
    if (!teacherId && (data.teachers ?? []).length > 0) setTeacherId((data.teachers ?? [])[0].id);
    if (!roomId && (data.rooms ?? []).length > 0) setRoomId((data.rooms ?? [])[0].id);
  }, [allClasses, data.teachers, data.rooms, classId, teacherId, roomId]);

  const mutate = useCallback((next: LessonRow[], pushUndo = true) => {
    setLessons((prev) => {
      if (pushUndo) {
        undoStack.current.push(prev);
        if (undoStack.current.length > 100) undoStack.current.shift();
        redoStack.current = [];
      }
      return next;
    });
    setDirty(true);
    runPreview(next);
  }, [runPreview]);

  const undo = useCallback(() => {
    const prev = undoStack.current.pop();
    if (!prev) return;
    setLessons((cur) => {
      redoStack.current.push(cur);
      return prev;
    });
    setDirty(true);
    runPreview(prev);
  }, [runPreview]);

  const redo = useCallback(() => {
    const next = redoStack.current.pop();
    if (!next) return;
    setLessons((cur) => {
      undoStack.current.push(cur);
      return next;
    });
    setDirty(true);
    runPreview(next);
  }, [runPreview]);

  const moveLesson = useCallback((
    lessonKey: string, day: number, period: number, fromUnscheduled?: string,
  ) => {
    if (fromUnscheduled) {
      // place a NEW session of the given assignment (length 1)
      const a = assignmentById.get(fromUnscheduled);
      if (!a) return;
      const subj = (data.subjects ?? []).find((s) => s.id === a.subjectId);
      const room = a.requiredRoomId ?? a.preferredRoomId ?? null;
      const cls = allClasses.find((c) => c.id === a.classGroupId);
      mutate([...lessons, {
        assignmentId: fromUnscheduled,
        dayIndex: day,
        periodIndex: period,
        length: 1,
        roomId: room,
        isLocked: false,
        subjectCode: subj?.code ?? "",
        subjectNameAr: subj?.nameAr ?? "",
        subjectNameEn: subj?.nameEn ?? "",
        color: subj?.color ?? "#3AAFA9",
        teacherId: a.teacherId,
        teacherNameEn: a.teacher.fullNameEn,
        classId: a.classGroupId,
        classCode: cls?.code ?? "",
      }]);
      return;
    }
    mutate(lessons.map((l) =>
      (l.id ?? `${l.assignmentId}|${l.dayIndex}|${l.periodIndex}`) === lessonKey
        ? { ...l, dayIndex: day, periodIndex: period }
        : l,
    ));
  }, [lessons, mutate, assignmentById, data.subjects, allClasses]);

  const keyOf = (l: LessonRow) => l.id ?? `${l.assignmentId}|${l.dayIndex}|${l.periodIndex}`;

  const setLength = useCallback((lessonKey: string, length: number) => {
    mutate(lessons.map((l) => (keyOf(l) === lessonKey ? { ...l, length } : l)));
  }, [lessons, mutate]);

  const toggleLock = useCallback((lessonKey: string) => {
    mutate(lessons.map((l) => (keyOf(l) === lessonKey ? { ...l, isLocked: !l.isLocked } : l)));
  }, [lessons, mutate]);

  const deleteLesson = useCallback((lessonKey: string) => {
    mutate(lessons.filter((l) => keyOf(l) !== lessonKey));
  }, [lessons, mutate]);

  const save = useCallback(async () => {
    setSaving(true);
    setSaveError(null);
    try {
      const res = await fetch(`/api/timetables/${timetableId}/lessons`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          baseChecksum,
          lessons: lessons.map((l) => ({
            id: l.id,
            assignmentId: l.assignmentId,
            dayIndex: l.dayIndex,
            periodIndex: l.periodIndex,
            length: l.length,
            roomId: l.roomId,
            isLocked: l.isLocked,
          })),
        }),
      });
      if (res.status === 409) {
        setSaveError(tr("editor.concurrentEdit"));
        return;
      }
      if (!res.ok) {
        const payload = await res.json().catch(() => null);
        setSaveError(payload?.error?.message ?? tr("common.error"));
        return;
      }
      const payload = (await res.json()) as {
        timetable: { checksum: string; status: string };
        verdict: Verdict;
      };
      setBaseChecksum(payload.timetable.checksum);
      setStatus(payload.timetable.status);
      setVerdict(payload.verdict);
      setDirty(false);
      undoStack.current = [];
      redoStack.current = [];
      await refresh();
    } finally {
      setSaving(false);
    }
  }, [timetableId, baseChecksum, lessons, tr, refresh]);

  // ── view filters ────────────────────────────────────────────────────────
  const visibleLessons = useMemo(() => {
    if (view === "class") return lessons.filter((l) => l.classId === classId);
    if (view === "teacher") return lessons.filter((l) => l.teacherId === teacherId);
    return lessons.filter((l) => l.roomId === roomId);
  }, [lessons, view, classId, teacherId, roomId]);

  const unscheduled = useMemo(() => {
    if (!verdict) return [];
    return verdict.placement
      .filter((p) => p.placed < p.required)
      .map((p) => {
        const a = assignmentById.get(p.assignmentId);
        const subj = (data.subjects ?? []).find((s) => s.id === a?.subjectId);
        const cls = allClasses.find((c) => c.id === a?.classGroupId);
        const teacher = (data.teachers ?? []).find((t) => t.id === a?.teacherId);
        return {
          assignmentId: p.assignmentId,
          remaining: p.required - p.placed,
          label: `${cls?.code ?? ""} · ${pick(subj?.nameAr, subj?.nameEn)} · ${teacher?.fullNameEn ?? ""}`,
          color: subj?.color ?? "#3AAFA9",
        };
      });
  }, [verdict, assignmentById, data.subjects, allClasses, data.teachers, pick]);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));

  const onDragStart = (e: DragStartEvent) => {
    const d = e.active.data.current as { label?: string; color?: string } | undefined;
    setDragging({
      label: d?.label ?? "",
      color: d?.color ?? "#3AAFA9",
    });
  };

  const onDragEnd = (e: DragEndEvent) => {
    setDragging(null);
    const over = e.over?.data.current as { day: number; period: number } | undefined;
    if (!over) return;
    const active = e.active.data.current as {
      lessonKey?: string; unscheduled?: string; locked?: boolean;
    } | undefined;
    if (!active) return;
    if (active.locked) return; // locked lessons are pinned — unlock first
    moveLesson(active.lessonKey ?? "", over.day, over.period, active.unscheduled);
  };

  if (loading) {
    return <p className="text-sm text-muted-foreground">{tr("common.loading")}</p>;
  }
  if (loadError) {
    return (
      <div className="space-y-2">
        <p className="text-sm text-muted-foreground">{loadError}</p>
        <Button variant="outline" size="sm" onClick={() => void load()}>{tr("common.retry")}</Button>
      </div>
    );
  }

  const picker = view === "class"
    ? (
      <Select value={classId} onValueChange={setClassId}>
        <SelectTrigger className="w-44"><SelectValue /></SelectTrigger>
        <SelectContent>
          {allClasses.map((c) => (
            <SelectItem key={c.id} value={c.id}>{c.code}</SelectItem>
          ))}
        </SelectContent>
      </Select>
    )
    : view === "teacher"
      ? (
        <Select value={teacherId} onValueChange={setTeacherId}>
          <SelectTrigger className="w-56"><SelectValue /></SelectTrigger>
          <SelectContent>
            {(data.teachers ?? []).map((t) => (
              <SelectItem key={t.id} value={t.id}>
                {t.fullNameEn} ({t.code})
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )
      : (
        <Select value={roomId} onValueChange={setRoomId}>
          <SelectTrigger className="w-44"><SelectValue /></SelectTrigger>
          <SelectContent>
            {(data.rooms ?? []).map((r) => (
              <SelectItem key={r.id} value={r.id}>{r.code}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-lg font-semibold">
          {tr("editor.title")} · {versionLabel}
        </h2>
        <Badge variant="secondary">{tr(`timetables.status.${status}` as never)}</Badge>
        {dirty ? <Badge variant="outline">{tr("editor.dirty")}</Badge> : null}
        <div className="ms-auto flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={undo} disabled={undoStack.current.length === 0}>
            {tr("editor.undo")}
          </Button>
          <Button variant="outline" size="sm" onClick={redo} disabled={redoStack.current.length === 0}>
            {tr("editor.redo")}
          </Button>
          <Button size="sm" onClick={() => void save()} disabled={saving || !dirty}>
            {saving ? tr("editor.saving") : tr("editor.save")}
          </Button>
        </div>
      </div>
      <p className="text-xs text-muted-foreground">{tr("editor.dragHint")}</p>

      <div className="flex flex-wrap items-center gap-2">
        <div className="flex gap-1">
          {(["class", "teacher", "room"] as const).map((v) => (
            <Button key={v} size="sm" variant={view === v ? "default" : "outline"} onClick={() => setView(v)}>
              {tr(`editor.view.${v}`)}
            </Button>
          ))}
        </div>
        {picker}
      </div>

      {saveError ? (
        <div className="rounded-md border border-destructive/40 bg-destructive/10 p-2 text-sm text-destructive">
          {saveError}
        </div>
      ) : null}

      <DndContext sensors={sensors} onDragStart={onDragStart} onDragEnd={onDragEnd}>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] border-separate border-spacing-0 text-xs">
            <thead>
              <tr>
                <th className="w-20" />
                {schoolDays.map((d) => (
                  <th key={d} className="border-b p-1 text-start font-medium text-muted-foreground">
                    {dayName(d, locale)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {periods.map((p) => {
                if (p.kind === "BREAK") {
                  return (
                    <tr key={p.orderIndex}>
                      <td className="border-b p-1 text-muted-foreground whitespace-nowrap" dir="ltr">
                        {p.startTime}–{p.endTime}
                      </td>
                      {schoolDays.map((d) => (
                        <td key={d} className="border-b bg-secondary/40 p-1 text-center text-muted-foreground">
                          {tr("editor.break")}
                        </td>
                      ))}
                    </tr>
                  );
                }
                return (
                  <tr key={p.orderIndex}>
                    <td className="border-b p-1 text-muted-foreground whitespace-nowrap" dir="ltr">
                      {p.startTime}–{p.endTime}
                    </td>
                    {schoolDays.map((d) => (
                      <td key={d} className="border-b p-0.5 align-top">
                        <Cell
                          day={d}
                          period={p.orderIndex}
                          lessons={visibleLessons}
                          tr={tr}
                          onLength={setLength}
                          onToggleLock={toggleLock}
                          onDelete={deleteLesson}
                        />
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* unscheduled panel */}
        <div className="mt-4">
          <h3 className="text-sm font-semibold mb-1">{tr("editor.unscheduled")}</h3>
          <p className="text-xs text-muted-foreground mb-2">{tr("editor.unscheduledHint")}</p>
          <div className="flex flex-wrap gap-2">
            {unscheduled.length === 0 ? (
              <p className="text-xs text-muted-foreground">—</p>
            ) : unscheduled.map((u) => (
              <UnscheduledChip key={u.assignmentId} item={u} />
            ))}
          </div>
        </div>

        <DragOverlay dropAnimation={null}>
          {dragging ? (
            <div
              className="rounded-md px-2 py-1 text-xs text-white shadow-lg"
              style={{ background: dragging.color }}
            >
              {dragging.label}
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>

      {/* live verdict */}
      <Card>
        <CardContent className="p-3 space-y-2">
          <div className="flex items-center gap-2 text-sm font-semibold">
            {tr("editor.verdict")}
            {previewing ? (
              <span className="text-xs font-normal text-muted-foreground">{tr("editor.previewing")}</span>
            ) : verdict?.structuralPassed ? (
              <Badge variant="secondary">{tr("editor.verdictOK")}</Badge>
            ) : null}
          </div>
          {verdict ? (
            <div className="space-y-2 text-xs">
              {verdict.datasetErrors.length > 0 ? (
                <div className="rounded-md border border-destructive/40 bg-destructive/10 p-2 text-destructive space-y-1">
                  {verdict.datasetErrors.map((e, i) => (
                    <p key={i}>{e.message}</p>
                  ))}
                </div>
              ) : null}
              {verdict.structuralErrors.length > 0 ? (
                <div className="rounded-md border border-destructive/40 bg-destructive/10 p-2 text-destructive space-y-1">
                  <p className="font-semibold">{tr("editor.verdictIssues")}</p>
                  {verdict.structuralErrors.slice(0, 12).map((e, i) => (
                    <p key={i}>{e.message}</p>
                  ))}
                </div>
              ) : null}
              {verdict.strictErrors.length > verdict.structuralErrors.length ? (
                <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-amber-700 dark:text-amber-400 space-y-1">
                  <p className="font-semibold">{tr("editor.verdictIncomplete")}</p>
                  {verdict.placement.filter((p) => p.placed < p.required).slice(0, 8).map((p) => {
                    const a = assignmentById.get(p.assignmentId);
                    const cls = allClasses.find((c) => c.id === a?.classGroupId);
                    const subj = (data.subjects ?? []).find((s) => s.id === a?.subjectId);
                    return (
                      <p key={p.assignmentId}>
                        {cls?.code} · {pick(subj?.nameAr, subj?.nameEn)}: {p.placed}/{p.required}
                      </p>
                    );
                  })}
                </div>
              ) : verdict.strictPassed ? (
                <Badge variant="secondary">{tr("editor.verdictStrict")}</Badge>
              ) : null}
              {verdict.warnings.length > 0 ? (
                <div className="rounded-md border p-2 space-y-1 text-muted-foreground">
                  <p className="font-semibold">{tr("editor.warnings")}</p>
                  {verdict.warnings.slice(0, 6).map((w, i) => (
                    <p key={i}>{w.message}</p>
                  ))}
                </div>
              ) : null}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">{tr("editor.previewing")}</p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function dayName(d: number, locale: string): string {
  const en = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const ar = ["الأحد", "الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"];
  return locale === "ar" ? ar[d] : en[d];
}

// ── one grid cell (droppable) ─────────────────────────────────────────────

function Cell({
  day, period, lessons, tr, onLength, onToggleLock, onDelete,
}: {
  day: number;
  period: number;
  lessons: LessonRow[];
  tr: (k: DictKey) => string;
  onLength: (key: string, length: number) => void;
  onToggleLock: (key: string) => void;
  onDelete: (key: string) => void;
}) {
  const { setNodeRef, isOver } = useDroppable({
    id: `cell-${day}-${period}`,
    data: { day, period },
  });
  const starting = lessons.filter(
    (l) => l.dayIndex === day && l.periodIndex === period,
  );
  return (
    <div
      ref={setNodeRef}
      className={`min-h-10 rounded-sm p-0.5 space-y-0.5 ${isOver ? "outline-2 outline-dashed outline-ring" : ""}`}
    >
      {starting.map((l) => (
        <LessonChip
          key={l.id ?? `${l.assignmentId}-${l.dayIndex}-${l.periodIndex}`}
          lesson={l}
          tr={tr}
          onLength={onLength}
          onToggleLock={onToggleLock}
          onDelete={onDelete}
        />
      ))}
    </div>
  );
}

function LessonChip({
  lesson, tr, onLength, onToggleLock, onDelete,
}: {
  lesson: LessonRow;
  tr: (k: DictKey) => string;
  onLength: (key: string, length: number) => void;
  onToggleLock: (key: string) => void;
  onDelete: (key: string) => void;
}) {
  const key = lesson.id ?? `${lesson.assignmentId}-${lesson.dayIndex}-${lesson.periodIndex}`;
  const [open, setOpen] = useState(false);
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: `lesson-${key}`,
    data: {
      lessonKey: key,
      locked: lesson.isLocked,
      label: labelOf(lesson),
      color: lesson.color,
    },
    disabled: lesson.isLocked,
  });
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <div
          ref={setNodeRef}
          {...attributes}
          {...listeners}
          onContextMenu={(e) => {
            e.preventDefault();
            setOpen(true);
          }}
          className={`rounded-md px-1.5 py-0.5 text-white text-[11px] leading-tight ${lesson.isLocked ? "cursor-not-allowed" : "cursor-grab"} select-none ${isDragging ? "opacity-40" : ""} border border-white/10`}
          style={{ background: lesson.color, minHeight: `${lesson.length * 2.2}rem` }}
        >
          <div className="flex items-center justify-between gap-1">
            <span className="truncate">
              {lesson.subjectCode}
              {lesson.length > 1 ? ` ×${lesson.length}` : ""}
            </span>
            {lesson.isLocked ? <span aria-label="locked">🔒</span> : null}
          </div>
          <span className="block truncate opacity-80 text-[10px]">
            {lesson.classCode}
            {lesson.roomIdLabel ? ` · ${lesson.roomIdLabel}` : ""}
          </span>
        </div>
      </PopoverTrigger>
      <PopoverContent className="w-56 text-xs space-y-2" align="start">
        <p className="font-semibold">{labelOf(lesson)}</p>
        <div className="flex items-center justify-between">
          <span className="text-muted-foreground">{tr("editor.resize")}</span>
          <div className="flex gap-1">
            {[1, 2, 3, 4].map((n) => (
              <Button
                key={n}
                size="sm"
                variant={lesson.length === n ? "default" : "outline"}
                className="h-6 w-6 p-0"
                onClick={() => onLength(key, n)}
              >
                {n}
              </Button>
            ))}
          </div>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-muted-foreground">
            {lesson.isLocked ? tr("editor.unlock") : tr("editor.lock")}
          </span>
          <Switch checked={lesson.isLocked} onCheckedChange={() => onToggleLock(key)} />
        </div>
        <Button variant="destructive" size="sm" className="w-full" onClick={() => onDelete(key)}>
          {tr("editor.unscheduled")}
        </Button>
      </PopoverContent>
    </Popover>
  );
}

function labelOf(lesson: LessonRow): string {
  return `${lesson.classCode} · ${lesson.subjectCode} · ${lesson.teacherNameEn}`;
}

function UnscheduledChip({
  item,
}: {
  item: { assignmentId: string; remaining: number; label: string; color: string };
}) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: `unscheduled-${item.assignmentId}`,
    data: { unscheduled: item.assignmentId, label: item.label, color: item.color },
  });
  return (
    <div
      ref={setNodeRef}
      {...attributes}
      {...listeners}
      className={`rounded-md px-2 py-1 text-xs text-white ${isDragging ? "opacity-40" : "cursor-grab"} select-none border border-white/10`}
      style={{ background: item.color }}
      title={item.label}
    >
      {item.label} (+{item.remaining})
    </div>
  );
}
