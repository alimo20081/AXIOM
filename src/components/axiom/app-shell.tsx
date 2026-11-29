"use client";

// AXIOM — authenticated application shell (single visible route).
// Real data comes from /api/overview and /api/health; management sections
// (Phase C) call the write APIs and trigger a refresh of the overview data.
// Sections that belong to later phases render honest "planned" states, never
// fake interactions. Section implementations live in sections/*.tsx.
import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { t, type DictKey, type Locale } from "@/lib/i18n/dictionaries";
import {
  type Ctx, type Health, type Overview, type SessionUser,
} from "@/components/axiom/shared";
import { OverviewSection } from "@/components/axiom/sections/overview";
import { AcademicSection } from "@/components/axiom/sections/academic";
import { PeriodsSection } from "@/components/axiom/sections/periods";
import { SubjectsSection } from "@/components/axiom/sections/subjects";
import { TeachersSection } from "@/components/axiom/sections/teachers";
import { RoomsSection } from "@/components/axiom/sections/rooms";
import { AssignmentsSection } from "@/components/axiom/sections/assignments";
import { ConstraintsSection } from "@/components/axiom/sections/constraints";
import { DemandsAdminSection } from "@/components/axiom/sections/demands-admin";
import { MyDemandsSection } from "@/components/axiom/sections/my-demands";
import { MyTimetableSection } from "@/components/axiom/sections/my-timetable";
import { NotificationsSection, useNotifications } from "@/components/axiom/sections/notifications";
import { SettingsSection } from "@/components/axiom/sections/settings";
import { SharingSection } from "@/components/axiom/sections/sharing";
import { NativePushBridge } from "@/components/axiom/native-push-bridge";
import { SolverSection } from "@/components/axiom/sections/solver";
import { TimetablesSection } from "@/components/axiom/sections/timetables";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

const ADMIN_SECTIONS = [
  "overview", "academic", "periods", "teachers", "subjects", "rooms",
  "assignments", "constraints", "demands", "conflicts", "timetables",
  "solver", "sharing", "audit", "system",
] as const;

const TEACHER_SECTIONS = [
  "myTimetable", "myDemands", "notifications", "settings",
] as const;

type SectionId = (typeof ADMIN_SECTIONS)[number] | (typeof TEACHER_SECTIONS)[number];

const NAV_KEY: Record<string, DictKey> = {
  overview: "nav.overview", academic: "nav.academic", teachers: "nav.teachers",
  subjects: "nav.subjects", rooms: "nav.rooms", periods: "nav.periods",
  assignments: "nav.assignments", constraints: "nav.constraints",
  demands: "nav.demands", conflicts: "nav.conflicts", timetables: "nav.timetables",
  solver: "nav.solver", sharing: "nav.sharing", audit: "nav.audit", system: "nav.system",
  myTimetable: "nav.myTimetable", myDemands: "nav.myDemands",
  notifications: "nav.notifications", settings: "nav.settings",
};

export function AppShell({ locale, user }: { locale: Locale; user: SessionUser }) {
  const router = useRouter();
  const [data, setData] = useState<Overview | null>(null);
  const [health, setHealth] = useState<Health | null>(null);
  const [error, setError] = useState(false);
  const [section, setSection] = useState<SectionId>(
    user.role === "TEACHER" ? "myTimetable" : "overview",
  );

  const tr = useCallback((key: DictKey) => t(locale, key), [locale]);

  const loadOverview = useCallback(() => {
    return fetch("/api/overview")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("overview"))))
      .then((d: Overview) => {
        setData(d);
        setError(false);
      })
      .catch(() => setError(true));
  }, []);

  useEffect(() => {
    loadOverview();
    fetch("/api/health").then((r) => r.json()).then(setHealth).catch(() => undefined);
  }, [loadOverview]);

  const refresh = useCallback(async () => {
    await loadOverview();
  }, [loadOverview]);

  const isTeacher = user.role === "TEACHER";
  const sections = isTeacher ? TEACHER_SECTIONS : ADMIN_SECTIONS;

  // notification bell (Wave 3): unread count + jump to the notification center
  const notif = useNotifications();

  // in-app navigation events from notifications ("axiom:navigate")
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<string>).detail;
      if (typeof detail === "string") {
        const candidates = isTeacher ? TEACHER_SECTIONS : ADMIN_SECTIONS;
        if ((candidates as readonly string[]).includes(detail)) setSection(detail as SectionId);
      }
    };
    window.addEventListener("axiom:navigate", handler);
    return () => window.removeEventListener("axiom:navigate", handler);
  }, [isTeacher]);

  const pick = useCallback(
    (ar?: string | null, en?: string | null) =>
      locale === "ar" ? (ar ?? en ?? "—") : (en ?? ar ?? "—"),
    [locale],
  );

  const fmtInt = useMemo(
    () => new Intl.NumberFormat(locale === "ar" ? "ar-EG" : "en-GB"),
    [locale],
  );
  const fmtDate = useCallback(
    (iso?: string) => {
      if (!iso) return "—";
      return new Intl.DateTimeFormat(locale === "ar" ? "ar-EG" : "en-GB", {
        dateStyle: "medium", timeStyle: "short",
      }).format(new Date(iso));
    },
    [locale],
  );

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" });
    router.refresh();
  }

  async function switchLocale() {
    const next: Locale = locale === "ar" ? "en" : "ar";
    await fetch("/api/locale", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ locale: next }),
    });
    router.refresh();
  }

  if (error) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-4 p-6">
        <p className="text-muted-foreground">{tr("common.error")}</p>
        <Button variant="outline" onClick={() => router.refresh()}>{tr("common.retry")}</Button>
      </div>
    );
  }

  const ctx: Ctx = {
    tr, locale, user, health,
    data: data ?? ({} as Overview),
    fmtInt, fmtDate, pick, refresh,
  };

  const schoolName = data?.school ? pick(data.school.nameAr, data.school.nameEn) : "";

  return (
    <div className="min-h-screen flex flex-col">
      <NativePushBridge />
      {/* header */}
      <header className="border-b border-border bg-card/60 backdrop-blur sticky top-0 z-10">
        <div className="max-w-7xl mx-auto w-full px-4 h-16 flex items-center gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <svg width="30" height="30" viewBox="0 0 44 44" fill="none" aria-hidden>
              <rect x="2" y="2" width="40" height="40" rx="10" fill="#13223d" stroke="#22d3ee" strokeWidth="1.5" />
              <rect x="10" y="10" width="10" height="8" rx="2" fill="#22d3ee" />
              <rect x="24" y="24" width="10" height="8" rx="2" fill="#22d3ee" opacity="0.6" />
            </svg>
            <div className="min-w-0">
              <p className="font-bold leading-none">{tr("app.brand")} <span className="text-muted-foreground font-normal text-xs">AXIOM</span></p>
              <p className="text-xs text-muted-foreground truncate">{schoolName || tr("common.loading")}</p>
            </div>
          </div>
          <div className="ms-auto flex items-center gap-2">
            <Badge variant="outline" className="hidden sm:inline-flex text-xs font-normal">
              {tr(`role.${user.role}` as DictKey)}
            </Badge>
            <Badge variant="secondary" className="hidden md:inline-flex text-xs font-normal" dir="ltr">
              {user.username}
            </Badge>
            <Button
              variant="ghost"
              size="sm"
              className="relative"
              aria-label={tr("nav.notifications")}
              title={tr("nav.notifications")}
              onClick={() => setSection("notifications")}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
                <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
              </svg>
              {notif.unread > 0 ? (
                <span className="absolute -top-0.5 -end-0.5 min-w-4 h-4 px-1 rounded-full bg-cyan-500 text-[10px] leading-4 text-white text-center font-semibold">
                  {notif.unread > 99 ? "99+" : notif.unread}
                </span>
              ) : null}
            </Button>
            <Button variant="ghost" size="sm" onClick={switchLocale}>
              {locale === "ar" ? "EN" : "ع"}
            </Button>
            <Button variant="outline" size="sm" onClick={logout}>{tr("app.logout")}</Button>
          </div>
        </div>
      </header>

      <div className="flex-1 max-w-7xl w-full mx-auto flex gap-6 px-4 py-6">
        {/* sidebar — appears on the right in RTL automatically */}
        <nav aria-label={tr("app.brandLong")} className="hidden md:block w-56 shrink-0">
          <ul className="space-y-1 sticky top-24">
            {sections.map((s) => {
              const active = section === s;
              const restricted = s === "audit" && user.role !== "SUPER_ADMIN";
              if (restricted) return null;
              return (
                <li key={s}>
                  <button
                    type="button"
                    onClick={() => setSection(s)}
                    aria-current={active ? "page" : undefined}
                    className={`w-full text-start rounded-md px-3 py-2 text-sm transition-colors ${
                      active
                        ? "bg-accent text-accent-foreground border border-ring/40"
                        : "text-muted-foreground hover:text-foreground hover:bg-secondary/60"
                    }`}
                  >
                    {tr(NAV_KEY[s])}
                    {["demands", "conflicts", "timetables", "solver"].includes(s) ? (
                      <span className="opacity-60 ms-1 text-xs">·{phaseOf(s)}</span>
                    ) : null}
                  </button>
                </li>
              );
            })}
          </ul>
        </nav>

        {/* main */}
        <main className="flex-1 min-w-0 space-y-6">
          {!data ? (
            <div className="space-y-4">
              <Skeleton className="h-8 w-64" />
              <div className="grid grid-cols-2 lg:grid-cols-3 gap-4">
                {Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-24" />)}
              </div>
              <Skeleton className="h-48" />
            </div>
          ) : (
            renderSection(section, ctx, () => router.refresh())
          )}
        </main>
      </div>
    </div>
  );
}

function phaseOf(s: string) {
  return s === "demands" ? "D" : s === "conflicts" ? "H" : "E";
}

function renderSection(section: SectionId, ctx: Ctx, onLocaleChange: () => void) {
  switch (section) {
    case "overview": return <OverviewSection {...ctx} />;
    case "academic": return <AcademicSection {...ctx} />;
    case "periods": return <PeriodsSection {...ctx} />;
    case "subjects": return <SubjectsSection {...ctx} />;
    case "teachers": return <TeachersSection {...ctx} />;
    case "rooms": return <RoomsSection {...ctx} />;
    case "assignments": return <AssignmentsSection {...ctx} />;
    case "constraints": return <ConstraintsSection {...ctx} />;
    case "demands": return <DemandsAdminSection {...ctx} />;
    case "conflicts": return <PlannedSection phase="H" navKey="nav.conflicts" descKey="phase.conflicts" tr={ctx.tr} />;
    case "timetables": return <TimetablesSection ctx={ctx} />;
    case "solver": return <SolverSection ctx={ctx} />;
    case "sharing": return <SharingSection ctx={ctx} />;
    case "audit": return <AuditSection {...ctx} />;
    case "system": return <SystemSection {...ctx} />;
    case "myTimetable": return <MyTimetableSection ctx={ctx} />;
    case "myDemands": return <MyDemandsSection {...ctx} />;
    case "notifications": return <NotificationsSection ctx={ctx} />;
    case "settings": return <SettingsSection ctx={ctx} onLocaleChange={onLocaleChange} />;
    default: return null;
  }
}

// ── shared small sections (kept here: no state, no API) ──────────────────────
function PlannedSection({ phase, navKey, descKey, tr }: {
  phase: string; navKey: DictKey; descKey: DictKey; tr: (k: DictKey) => string;
}) {
  return (
    <div className="space-y-3">
      <h1 className="text-xl font-semibold">{tr(navKey)}</h1>
      <div className="rounded-lg border border-dashed p-6 text-center space-y-2">
        <p className="text-sm text-muted-foreground">{tr(descKey)}</p>
        <p className="text-xs text-muted-foreground/70">
          {tr("phase.planned")} · {tr("phase.phase")} {phase}
        </p>
      </div>
    </div>
  );
}

function EmptyState({ titleKey, noteKey, tr }: {
  titleKey: DictKey; noteKey: DictKey; tr: (k: DictKey) => string;
}) {
  return (
    <div className="space-y-3">
      <h1 className="text-xl font-semibold">{tr(titleKey)}</h1>
      <div className="rounded-lg border p-6 text-center">
        <p className="text-sm text-muted-foreground">{tr(noteKey)}</p>
      </div>
    </div>
  );
}

function AuditSection(ctx: Ctx) {
  const { tr, data, fmtDate } = ctx;
  const rows = data.recentAudit ?? [];
  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <h1 className="text-xl font-semibold">{tr("audit.title")}</h1>
        <p className="text-sm text-muted-foreground">{tr("audit.subtitle")}</p>
      </div>
      <Card>
        <CardContent>
          {rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">{tr("audit.empty")}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{tr("audit.time")}</TableHead>
                  <TableHead>{tr("audit.action")}</TableHead>
                  <TableHead>{tr("audit.actor")}</TableHead>
                  <TableHead>{tr("audit.entity")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((a) => (
                  <TableRow key={a.id}>
                    <TableCell className="text-xs text-muted-foreground">{fmtDate(a.createdAt)}</TableCell>
                    <TableCell className="font-mono text-xs" dir="ltr">{a.action}</TableCell>
                    <TableCell className="text-xs" dir="ltr">{a.actorUserId ? a.actorUserId.slice(-6) : tr("audit.system")}</TableCell>
                    <TableCell className="text-xs text-muted-foreground" dir="ltr">{a.entityType ?? "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function SystemSection(ctx: Ctx) {
  const { tr, health, fmtInt } = ctx;
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">{tr("nav.system")}</h1>
      <Card>
        <CardContent className="p-4 space-y-2 text-sm">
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
          {health?.counts ? (
            <div className="pt-2 border-t space-y-1">
              {Object.entries(health.counts).map(([k, v]) => (
                <div key={k} className="flex justify-between text-xs text-muted-foreground">
                  <span dir="ltr">{k}</span>
                  <span className="tabular-nums">{fmtInt.format(v)}</span>
                </div>
              ))}
            </div>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}

function SettingsSectionPlaceholderRemoved() {
  return null;
}
void SettingsSectionPlaceholderRemoved;
