"use client";

// AXIOM — administrator dashboard (Phase C): live configuration summary,
// teacher workload preview (approved weekly periods per teacher), and quick
// health — all real data from /api/overview, no mock numbers.
import {
  PageHeader, StatCard, StatusBadge, WEEKDAYS_AR, WEEKDAYS_EN,
  type Ctx,
} from "@/components/axiom/shared";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

export function OverviewSection(ctx: Ctx) {
  const { tr, data, health, fmtInt, pick, locale } = ctx;
  const days: number[] = data.school ? JSON.parse(data.school.weekdaysJson) : [];
  const names = locale === "ar" ? WEEKDAYS_AR : WEEKDAYS_EN;
  const teachers = data.teachers ?? [];
  const assignments = data.assignments ?? [];
  const constraints = data.constraints ?? [];
  const exceptions = data.exceptions ?? [];

  // approved weekly periods per teacher (rule 11 / ADR-011 semantics)
  const workload = teachers
    .filter((t) => t.status !== "ARCHIVED")
    .map((t) => {
      const approved = assignments
        .filter((a) => a.teacherId === t.id && a.status === "ACTIVE")
        .reduce((sum, a) => sum + a.weeklyLessonsApproved, 0);
      return { teacher: t, approved, cap: t.maxWeeklyLessons };
    })
    .sort((a, b) => b.approved - a.approved);

  const overCap = workload.filter((w) => w.cap !== null && w.approved > (w.cap ?? 0));
  const teachingPeriods = (data.periods ?? []).filter((p) => p.kind === "TEACHING");
  const totalWeeklyPeriods =
    teachingPeriods.length * days.length * (data.grades ?? []).length; // per-class upper bound info only

  return (
    <div className="space-y-6">
      <PageHeader title={tr("overview.title")} subtitle={tr("overview.subtitle")} />
      <div className="grid grid-cols-2 lg:grid-cols-3 gap-4">
        <StatCard label={tr("overview.statTeachers")} value={fmtInt.format(teachers.length)} hint={`${teachers.filter((t) => t.status === "ACTIVE").length} ${tr("teachers.active")}`} />
        <StatCard label={tr("overview.statGrades")} value={fmtInt.format((data.grades ?? []).length)} />
        <StatCard label={tr("overview.statClasses")} value={fmtInt.format((data.grades ?? []).reduce((a, g) => a + g.classes.length, 0))} />
        <StatCard label={tr("overview.statSubjects")} value={fmtInt.format((data.subjects ?? []).length)} />
        <StatCard label={tr("overview.statRooms")} value={fmtInt.format((data.rooms ?? []).length)} />
        <StatCard label={tr("overview.statAssignments")} value={fmtInt.format(assignments.length)} hint={tr("assignments.totalPeriods") + ": " + fmtInt.format(assignments.reduce((s, a) => s + a.weeklyLessonsApproved, 0))} />
      </div>

      <div className="grid md:grid-cols-2 gap-4">
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm font-medium text-muted-foreground">{tr("common.school")}</CardTitle></CardHeader>
          <CardContent className="space-y-2 text-sm">
            <p className="font-medium">{pick(data.school?.nameAr, data.school?.nameEn)}</p>
            <div className="flex justify-between text-muted-foreground">
              <span>{tr("overview.schoolDays")}</span>
              <span>{days.map((d) => names[d]).join(" · ")}</span>
            </div>
            <div className="flex justify-between text-muted-foreground">
              <span>{tr("overview.currentYear")}</span>
              <span>{data.academicYear?.name ?? tr("overview.noYear")}</span>
            </div>
            <div className="flex justify-between text-muted-foreground">
              <span>{tr("overview.periodStructure")}</span>
              <span className="tabular-nums">
                {teachingPeriods.length} + {(data.periods ?? []).filter((p) => p.kind === "BREAK").length}
              </span>
            </div>
            <div className="flex justify-between text-muted-foreground">
              <span dir="ltr">Timezone</span>
              <span dir="ltr">{data.school?.timezone}</span>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm font-medium text-muted-foreground">{tr("health.title")}</CardTitle></CardHeader>
          <CardContent className="space-y-2 text-sm">
            <div className="flex justify-between">
              <span className="text-muted-foreground">{tr("health.db")}</span>
              <Badge variant={health?.checks.database === "ok" ? "secondary" : "destructive"}>
                {health ? (health.status === "ok" ? tr("health.ok") : tr("health.unavailable")) : "…"}
              </Badge>
            </div>
            <div className="flex justify-between text-muted-foreground">
              <span>{tr("app.version")}</span>
              <span dir="ltr">{health?.version ?? "—"}</span>
            </div>
            <div className="flex justify-between text-muted-foreground">
              <span dir="ltr">API</span>
              <span dir="ltr">{health ? `${health.responseMs} ms` : "—"}</span>
            </div>
            <div className="flex justify-between text-muted-foreground">
              <span>{tr("nav.constraints")}</span>
              <span className="tabular-nums">
                {constraints.length} · {tr("constraints.exceptions")}: {exceptions.length}
              </span>
            </div>
            <div className="flex justify-between text-muted-foreground">
              <span>{tr("nav.demands")}</span>
              <span className="tabular-nums">{data.demandsCount ?? 0}</span>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* workload preview */}
      <Card>
        <CardHeader className="pb-2 flex flex-row items-center justify-between gap-2">
          <CardTitle className="text-base">{tr("overview.workload")}</CardTitle>
          {overCap.length > 0 ? (
            <StatusBadge label={tr("overview.overCap")} tone="bad" />
          ) : (
            <StatusBadge label={tr("overview.withinCaps")} tone="ok" />
          )}
        </CardHeader>
        <CardContent>
          {workload.length === 0 ? (
            <p className="text-sm text-muted-foreground">{tr("teachers.empty")}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{tr("teachers.name")}</TableHead>
                  <TableHead className="text-center">{tr("overview.approvedPeriods")}</TableHead>
                  <TableHead className="text-center">{tr("teachers.maxLoad")}</TableHead>
                  <TableHead className="w-40">{tr("overview.load")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {workload.map(({ teacher, approved, cap }) => {
                  const pct = cap ? Math.min(100, Math.round((approved / cap) * 100)) : null;
                  const over = cap !== null && approved > cap;
                  return (
                    <TableRow key={teacher.id}>
                      <TableCell>{pick(teacher.fullNameAr, teacher.fullNameEn)} <span className="text-xs text-muted-foreground" dir="ltr">({teacher.code})</span></TableCell>
                      <TableCell className={`text-center tabular-nums font-medium ${over ? "text-destructive" : ""}`}>{fmtInt.format(approved)}</TableCell>
                      <TableCell className="text-center tabular-nums text-muted-foreground">{cap ? fmtInt.format(cap) : "—"}</TableCell>
                      <TableCell>
                        {pct !== null ? (
                          <div className="h-2 rounded-full bg-secondary overflow-hidden" dir="ltr">
                            <div
                              className={`h-full ${over ? "bg-destructive" : "bg-primary"}`}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        ) : "—"}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
          <p className="text-[11px] text-muted-foreground/70 mt-2">
            {tr("overview.workloadNote") + (totalWeeklyPeriods > 0 ? ` (${fmtInt.format(totalWeeklyPeriods)})` : "")}
          </p>
        </CardContent>
      </Card>

      {/* period structure */}
      <PeriodTable ctx={ctx} />
    </div>
  );
}

function PeriodTable({ ctx }: { ctx: Ctx }) {
  const { tr, data, pick } = ctx;
  if (!data.periods?.length) return null;
  return (
    <Card>
      <CardHeader><CardTitle className="text-base">{tr("overview.periodStructure")}</CardTitle></CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-14">{tr("period.order")}</TableHead>
              <TableHead>{tr("period.name")}</TableHead>
              <TableHead>{tr("period.from")}</TableHead>
              <TableHead>{tr("period.to")}</TableHead>
              <TableHead>{tr("period.kind")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.periods.map((p) => (
              <TableRow key={p.id} className={p.kind === "BREAK" ? "bg-muted/40" : undefined}>
                <TableCell className="tabular-nums">{p.orderIndex}</TableCell>
                <TableCell>{pick(p.nameAr, p.nameEn)}</TableCell>
                <TableCell className="tabular-nums" dir="ltr">{p.startTime}</TableCell>
                <TableCell className="tabular-nums" dir="ltr">{p.endTime}</TableCell>
                <TableCell>{p.kind === "BREAK" ? tr("period.break") : tr("period.teaching")}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
