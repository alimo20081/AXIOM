"use client";

// AXIOM — notification center (Wave 3, Phase H): list, unread count, mark
// read / mark all read, empty + loading + error states, entity navigation.
import { useCallback, useEffect, useState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import type { Ctx } from "@/components/axiom/shared";

export type NotificationRow = {
  id: string;
  category: string;
  titleAr: string;
  titleEn: string;
  bodyAr: string | null;
  bodyEn: string | null;
  entityType: string | null;
  entityId: string | null;
  readAt: string | null;
  createdAt: string;
};

export function useNotifications() {
  const [items, setItems] = useState<NotificationRow[] | null>(null);
  const [unread, setUnread] = useState(0);
  const [error, setError] = useState(false);

  const load = useCallback(() => {
    return fetch("/api/notifications")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("x"))))
      .then((d: { notifications: NotificationRow[]; unreadCount: number }) => {
        setItems(d.notifications);
        setUnread(d.unreadCount);
        setError(false);
      })
      .catch(() => setError(true));
  }, []);

  useEffect(() => {
    load();
    const timer = setInterval(load, 30_000); // light poll while the portal is open
    return () => clearInterval(timer);
  }, [load]);

  const markRead = useCallback(async (ids?: string[]) => {
    await fetch("/api/notifications/mark-read", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(ids ? { ids } : { all: true }),
    });
    await load();
  }, [load]);

  return { items, unread, error, load, markRead };
}

export function NotificationsSection({ ctx }: { ctx: Ctx }) {
  const { tr, locale, pick, fmtDate } = ctx;
  const { items, unread, error, markRead } = useNotifications();
  const [busy, setBusy] = useState(false);

  async function onMark(ids?: string[]) {
    setBusy(true);
    try {
      await markRead(ids);
    } finally {
      setBusy(false);
    }
  }

  const categoryLabel = (c: string) => {
    const key = `notif.category.${c}` as Parameters<typeof tr>[1];
    const v = tr(key);
    return v === key ? c : v;
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-semibold">
          {tr("notif.title")}
          {unread > 0 ? (
            <span className="ms-2 inline-flex items-center rounded-full bg-cyan-500/20 px-2 py-0.5 text-xs text-cyan-300">
              {unread} {tr("notif.unread")}
            </span>
          ) : null}
        </h1>
        {unread > 0 ? (
          <Button variant="outline" size="sm" disabled={busy} onClick={() => onMark()}>
            {tr("notif.markAll")}
          </Button>
        ) : null}
      </div>

      {error ? <p className="text-sm text-muted-foreground">{tr("common.error")}</p> : null}
      {items === null && !error ? <p className="text-sm text-muted-foreground">{tr("common.loading")}</p> : null}
      {items !== null && items.length === 0 ? (
        <div className="rounded-lg border p-8 text-center">
          <p className="text-sm text-muted-foreground">{tr("notif.empty")}</p>
        </div>
      ) : null}

      <div className="space-y-2">
        {(items ?? []).map((n) => (
          <Card key={n.id} className={n.readAt ? "opacity-70" : ""}>
            <CardContent className="p-3 space-y-1">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-medium leading-snug">
                    {n.readAt ? "" : ""}
                    {pick(n.titleAr, n.titleEn)}
                  </p>
                  {pick(n.bodyAr, n.bodyEn) ? (
                    <p className="text-xs text-muted-foreground">{pick(n.bodyAr, n.bodyEn)}</p>
                  ) : null}
                </div>
                {!n.readAt ? (
                  <span className="mt-1 size-2 shrink-0 rounded-full bg-cyan-400" aria-label={tr("notif.unread")} />
                ) : null}
              </div>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-[10px] text-muted-foreground">
                  <span className="rounded bg-secondary px-1.5 py-0.5">{categoryLabel(n.category)}</span>
                  <span>{fmtDate(n.createdAt)}</span>
                </div>
                <div className="flex items-center gap-2">
                  {n.entityType === "timetable" ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        window.dispatchEvent(new CustomEvent("axiom:navigate", { detail: "myTimetable" }));
                      }}
                    >
                      {tr("notif.openTimetable")}
                    </Button>
                  ) : null}
                  {!n.readAt ? (
                    <Button variant="ghost" size="sm" disabled={busy} onClick={() => onMark([n.id])}>
                      {tr("notif.markRead")}
                    </Button>
                  ) : null}
                </div>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}
