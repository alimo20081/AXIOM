"use client";

// AXIOM — shared building blocks for the administrative sections (Phase C).
// The single visible route is the app shell; sections are components under
// sections/*.tsx. Mutations go to the Phase C write APIs (DECISION-16) and the
// shell refetches /api/overview after every success (single source of truth).
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { t, type Locale } from "@/lib/i18n/dictionaries";

// ── overview payload types (mirror of GET /api/overview) ────────────────────
export type SessionUser = {
  id: string;
  username: string;
  role: "SUPER_ADMIN" | "ADMIN" | "TEACHER";
  displayName: string | null;
};

export type Availability = {
  unavailableDays: number[];
  unavailablePeriods: { day: number; periods: number[] }[];
};

export type SchoolInfo = {
  nameAr: string; nameEn: string; code: string; timezone: string;
  weekdaysJson: string; defaultLocale: string;
};

export type AcademicYearInfo = {
  id: string; name: string; status: string; isCurrent: boolean;
  startDate: string; endDate: string;
};

export type AcademicYearRow = AcademicYearInfo & {
  counts: { grades: number; assignments: number; timetables: number; demands: number };
};

export type PeriodRow = {
  id: string; academicYearId: string; orderIndex: number;
  nameAr: string; nameEn: string; startTime: string; endTime: string; kind: string;
};

export type ClassRow = {
  id: string; gradeId: string; academicYearId: string; code: string;
  nameAr: string; nameEn: string; capacity: number; orderIndex: number;
  archived: boolean; homeroomTeacherId: string | null; defaultRoomId: string | null;
  homeroomTeacher?: { id: string; fullNameAr: string; fullNameEn: string } | null;
  defaultRoom?: { id: string; code: string; nameAr: string; nameEn: string } | null;
};

export type GradeRow = {
  id: string; academicYearId: string; level: number; nameAr: string; nameEn: string;
  orderIndex: number; archived: boolean; classes: ClassRow[];
};

export type SubjectRow = {
  id: string; academicYearId: string; code: string; nameAr: string; nameEn: string;
  color: string; maxBlockLength: number; requiresSpecialRoom: boolean;
  archived: boolean; notes: string | null;
};

export type QualificationRow = {
  id: string; teacherId: string; subjectId: string; status: string;
  verifiedById: string | null; verifiedAt: string | null;
  subject: { id: string; code: string; nameAr: string; nameEn: string };
};

export type TeacherRow = {
  id: string; userId: string | null; code: string; fullNameAr: string; fullNameEn: string;
  status: string; maxWeeklyLessons: number | null; maxConsecutivePeriods: number | null;
  qualificationsJson: string | null; availabilityJson: string | null; notes: string | null;
  qualifications: QualificationRow[];
  user?: { username: string } | null;
};

export type RoomRow = {
  id: string; schoolId: string; code: string; nameAr: string; nameEn: string;
  type: string; capacity: number; equipmentJson: string | null;
  availabilityJson: string | null; isActive: boolean;
};

export type AssignmentRow = {
  id: string; academicYearId: string; classGroupId: string; subjectId: string;
  teacherId: string; weeklyLessonsApproved: number; weeklyLessonsRequested: number | null;
  maxBlockLength: number; requiredRoomId: string | null; preferredRoomId: string | null;
  status: string; notes: string | null;
  subject: SubjectRow;
  teacher: { id: string; code: string; fullNameAr: string; fullNameEn: string; status: string };
  classGroup: { id: string; code: string; nameAr: string; nameEn: string; gradeId: string };
  requiredRoom?: { id: string; code: string; nameAr: string; nameEn: string } | null;
  preferredRoom?: { id: string; code: string; nameAr: string; nameEn: string } | null;
};

export type ConstraintRow = {
  id: string; academicYearId: string; nameAr: string; nameEn: string | null;
  scope: string; targetJson: string | null; type: string; paramsJson: string;
  isHard: boolean; weight: number | null; active: boolean;
};

export type ExceptionRow = {
  id: string; constraintId: string; demandItemId: string | null; approvedById: string;
  reason: string; affectsJson: string; status: string;
  approvedAt: string; revokedAt: string | null; revokedById: string | null;
  constraint: { id: string; nameAr: string; nameEn: string | null; type: string; isHard: boolean };
  approvedBy?: { username: string } | null;
  revokedBy?: { username: string } | null;
  demandItem?: { id: string; category: string } | null;
};

export type AuditRow = {
  id: string; action: string; actorUserId: string | null; actorRole: string | null;
  entityType: string | null; entityId: string | null; createdAt: string;
};

export type Overview = {
  user: SessionUser;
  school?: SchoolInfo;
  academicYear?: AcademicYearInfo;
  academicYears?: AcademicYearRow[];
  periods?: PeriodRow[];
  grades?: GradeRow[];
  subjects?: SubjectRow[];
  teachers?: TeacherRow[];
  rooms?: RoomRow[];
  assignments?: AssignmentRow[];
  constraints?: ConstraintRow[];
  exceptions?: ExceptionRow[];
  demandsCount?: number;
  demandsSample?: { originalText: string; language: string; reviewStatus: string; submittedAt: string; teacher: { fullNameAr: string; fullNameEn: string } }[];
  myDemands?: { id: string; originalText: string; language: string; submittedAt: string; reviewStatus: string; adminComment: string | null }[];
  recentAudit?: AuditRow[];
};

export type Health = {
  status: string; version: string; checks: { app: string; database: string };
  counts?: Record<string, number>; responseMs: number; time: string;
};

export type Ctx = {
  tr: (key: Parameters<typeof t>[1]) => string;
  locale: Locale;
  data: Overview;
  health: Health | null;
  user: SessionUser;
  fmtInt: Intl.NumberFormat;
  fmtDate: (iso?: string) => string;
  pick: (ar?: string | null, en?: string | null) => string;
  refresh: () => Promise<void>;
};

export const WEEKDAYS_AR = ["الأحد", "الإثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"];
export const WEEKDAYS_EN = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

// ── mutation client ───────────────────────────────────────────────────────────
export type ApiError = {
  code: string;
  message?: string;
  details?: Array<{ path?: string; message?: string } | string> | Record<string, unknown>;
};

export type MutateResult<T = unknown> =
  | { ok: true; data: T }
  | { ok: false; status: number; error: ApiError };

export async function apiMutate<T = unknown>(
  method: "POST" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
): Promise<MutateResult<T>> {
  try {
    const res = await fetch(path, {
      method,
      ...(body !== undefined
        ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }
        : {}),
    });
    if (res.ok) {
      return { ok: true, data: (await res.json()) as T };
    }
    const err = (await res.json().catch(() => null)) as { error?: ApiError } | null;
    return {
      ok: false,
      status: res.status,
      error: err?.error ?? { code: `HTTP_${res.status}` },
    };
  } catch {
    return { ok: false, status: 0, error: { code: "NETWORK" } };
  }
}

/** Human-friendly message for an API error (server codes, never guesses). */
export function errorText(tr: Ctx["tr"], e: ApiError): string {
  const suffix =
    e.message ?? (Array.isArray(e.details) && e.details.length > 0
      ? (e.details[0] as { message?: string })?.message ?? ""
      : "");
  const key = `error.${e.code}` as Parameters<typeof t>[1];
  const known = t("ar", key);
  if (known !== key) {
    return suffix ? `${known} — ${suffix}` : known;
  }
  return suffix || e.code;
}

// ── layout building blocks ───────────────────────────────────────────────────
export function PageHeader({ title, subtitle, action }: { title: string; subtitle?: string; action?: ReactNode }) {
  return (
    <div className="space-y-1 flex items-start justify-between gap-4">
      <div className="space-y-1">
        <h1 className="text-xl font-semibold">{title}</h1>
        {subtitle ? <p className="text-sm text-muted-foreground">{subtitle}</p> : null}
      </div>
      {action}
    </div>
  );
}

export function StatCard({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <Card>
      <CardContent className="p-4">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className="text-2xl font-bold mt-1 tabular-nums">{value}</p>
        {hint ? <p className="text-[11px] text-muted-foreground/70 mt-1">{hint}</p> : null}
      </CardContent>
    </Card>
  );
}

export function SectionCard({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <Card>
      <CardHeader className="pb-3 flex flex-row items-center justify-between gap-2">
        <CardTitle className="text-base">{title}</CardTitle>
        {action}
      </CardHeader>
      <CardContent className="space-y-3">{children}</CardContent>
    </Card>
  );
}

// ── forms ────────────────────────────────────────────────────────────────────
export type FieldProps = { label: string; children: ReactNode; hint?: string };

export function Field({ label, children, hint }: FieldProps) {
  return (
    <div className="space-y-1.5">
      <Label className="text-xs text-muted-foreground">{label}</Label>
      {children}
      {hint ? <p className="text-[11px] text-muted-foreground/70">{hint}</p> : null}
    </div>
  );
}

export function FormDialog({
  open, title, onClose, onSubmit, submitLabel, busy, children, wide, tr,
}: {
  open: boolean; title: string; onClose: () => void; onSubmit: () => void;
  submitLabel: string; busy: boolean; children: ReactNode; wide?: boolean; tr: Ctx["tr"];
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => (o ? undefined : onClose())}>
      <DialogContent className={wide ? "max-w-2xl" : "max-w-lg"} dir="auto">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(ev) => {
            ev.preventDefault();
            onSubmit();
          }}
        >
          {children}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              {tr("actions.cancel")}
            </Button>
            <Button type="submit" disabled={busy}>
              {submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function ConfirmDialog({
  open, title, message, confirmLabel, onConfirm, onClose, busy, tr,
}: {
  open: boolean; title: string; message: string; confirmLabel: string;
  onConfirm: () => void; onClose: () => void; busy: boolean; tr: Ctx["tr"];
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => (o ? undefined : onClose())}>
      <DialogContent className="max-w-md" dir="auto">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">{message}</p>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
            {tr("actions.cancel")}
          </Button>
          <Button type="button" variant="destructive" onClick={onConfirm} disabled={busy}>
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Inline error banner for API failures (shows the server's reason). */
export function ErrorBanner({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <div className="rounded-md border border-destructive/40 bg-destructive/10 text-destructive text-xs px-3 py-2" role="alert">
      {message}
    </div>
  );
}

/** Status + action badges shown per row. */
export function StatusBadge({ label, tone }: { label: string; tone: "ok" | "warn" | "muted" | "bad" }) {
  const variant = tone === "ok" ? "secondary" : tone === "bad" ? "destructive" : "outline";
  return (
    <Badge variant={variant} className={tone === "muted" ? "opacity-60 font-normal" : ""}>
      {label}
    </Badge>
  );
}

/** Parse the canonical availability JSON (DECISION-18) or return empty. */
export function parseAvailability(json: string | null | undefined): Availability {
  if (!json) return { unavailableDays: [], unavailablePeriods: [] };
  try {
    const parsed = JSON.parse(json) as Partial<Availability>;
    return {
      unavailableDays: Array.isArray(parsed.unavailableDays) ? parsed.unavailableDays : [],
      unavailablePeriods: Array.isArray(parsed.unavailablePeriods) ? parsed.unavailablePeriods : [],
    };
  } catch {
    return { unavailableDays: [], unavailablePeriods: [] };
  }
}

/** Availability editor: whole-day switches + per-day period checkboxes. */
export function AvailabilityEditor({
  value, onChange, periods, tr, locale,
}: {
  value: Availability;
  onChange: (a: Availability) => void;
  periods: PeriodRow[];
  tr: Ctx["tr"];
  locale: Locale;
}) {
  const weekdays = locale === "ar" ? WEEKDAYS_AR : WEEKDAYS_EN;
  const teachingPeriods = periods.filter((p) => p.kind === "TEACHING");
  const periodsFor = (day: number) =>
    value.unavailablePeriods.find((e) => e.day === day)?.periods ?? [];
  const toggleDay = (day: number, wholeDay: boolean) => {
    const unavailableDays = wholeDay
      ? [...new Set([...value.unavailableDays, day])]
      : value.unavailableDays.filter((d) => d !== day);
    // a whole-day entry and a partial entry for the same day are contradictory
    const unavailablePeriods = wholeDay
      ? value.unavailablePeriods.filter((e) => e.day !== day)
      : value.unavailablePeriods;
    onChange({ unavailableDays, unavailablePeriods });
  };
  const togglePeriod = (day: number, period: number, on: boolean) => {
    const current = periodsFor(day);
    const periods_ = on
      ? [...new Set([...current, period])].sort((a, b) => a - b)
      : current.filter((p) => p !== period);
    const unavailablePeriods = [
      ...value.unavailablePeriods.filter((e) => e.day !== day),
      ...(periods_.length > 0 ? [{ day, periods: periods_ }] : []),
    ].sort((a, b) => a.day - b.day);
    onChange({ unavailableDays: value.unavailableDays, unavailablePeriods });
  };
  return (
    <div className="space-y-2 max-h-64 overflow-auto rounded-md border p-3">
      {teachingPeriods.length === 0 ? (
        <p className="text-xs text-muted-foreground">{tr("availability.needPeriods")}</p>
      ) : (
        [0, 1, 2, 3, 4, 5, 6].map((day) => {
          const wholeDay = value.unavailableDays.includes(day);
          return (
            <div key={day} className="flex flex-wrap items-center gap-2 text-sm">
              <label className="flex items-center gap-1.5 w-24 shrink-0">
                <input
                  type="checkbox"
                  className="accent-primary"
                  checked={wholeDay}
                  onChange={(e) => toggleDay(day, e.target.checked)}
                />
                <span>{weekdays[day]}</span>
              </label>
              {!wholeDay ? (
                <div className="flex flex-wrap gap-1.5">
                  {teachingPeriods.map((p) => (
                    <label
                      key={p.id}
                      className="flex items-center gap-1 text-xs border rounded px-1.5 py-0.5 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        className="accent-primary"
                        checked={periodsFor(day).includes(p.orderIndex)}
                        onChange={(e) => togglePeriod(day, p.orderIndex, e.target.checked)}
                      />
                      <span className="tabular-nums">{p.orderIndex}</span>
                    </label>
                  ))}
                </div>
              ) : (
                <span className="text-xs text-muted-foreground">{tr("availability.wholeDay")}</span>
              )}
            </div>
          );
        })
      )}
    </div>
  );
}

/** Controlled form state helper: patch one field of the form object. */
export function useForm<T extends object>(initial: T) {
  const [form, setForm] = useState<T>(initial);
  const set = <K extends keyof T>(key: K, value: T[K]) =>
    setForm((f) => ({ ...f, [key]: value }));
  return { form, setForm, set, reset: (next: T) => setForm(next) };
}

export { Input };
