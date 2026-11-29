"use client";

// AXIOM — settings (Wave 3, Phase H): account info, interface language,
// notification preferences (backend-enforced), session info. Teachers can
// never edit protected account fields or their own permissions/role.
import { useEffect, useState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { Ctx } from "@/components/axiom/shared";
import { useNotifications } from "@/components/axiom/sections/notifications";

type Pref = { category: string; enabled: boolean; mutedUntil: string | null };

export function SettingsSection({ ctx, onLocaleChange }: { ctx: Ctx; onLocaleChange: () => void }) {
  const { tr, locale, user, fmtDate } = ctx;
  const { unread, load } = useNotifications();
  const [prefs, setPrefs] = useState<Pref[] | null>(null);
  const [providers, setProviders] = useState<Array<{ name: string; configured: boolean }>>([]);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    fetch("/api/notifications/preferences")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("x"))))
      .then((d: { preferences: Pref[]; pushProviders: Array<{ name: string; configured: boolean }> }) => {
        setPrefs(d.preferences);
        setProviders(d.pushProviders ?? []);
      })
      .catch(() => setPrefs([]));
  }, []);

  async function updatePref(category: string, patch: { enabled?: boolean; mutedUntil?: Date | null }) {
    setBusy(true);
    setSaved(false);
    try {
      const res = await fetch("/api/notifications/preferences", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ category, ...patch }),
      });
      if (res.ok) {
        const d = (await res.json()) as { preferences: Pref[] };
        setPrefs(d.preferences);
        setSaved(true);
        await load();
      }
    } finally {
      setBusy(false);
    }
  }

  async function switchLocale() {
    const next = locale === "ar" ? "en" : "ar";
    await fetch("/api/locale", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ locale: next }),
    });
    onLocaleChange();
  }

  const prefLabel = (c: string) => {
    const key = `settings.pref.${c}` as Parameters<typeof tr>[1];
    const v = tr(key);
    return v === key ? c : v;
  };

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">{tr("settings.title")}</h1>

      <Card>
        <CardContent className="p-4 space-y-3">
          <h2 className="text-base font-semibold">{tr("settings.account")}</h2>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
            <dt className="text-muted-foreground">{locale === "ar" ? "اسم المستخدم" : "Username"}</dt>
            <dd dir="ltr">{user.username}</dd>
            <dt className="text-muted-foreground">{locale === "ar" ? "الدور" : "Role"}</dt>
            <dd>{tr(`role.${user.role}` as Parameters<typeof tr>[1])}</dd>
            <dt className="text-muted-foreground">{tr("settings.language")}</dt>
            <dd>{locale === "ar" ? "العربية" : "English"}</dd>
          </dl>
          <div>
            <Button variant="outline" size="sm" onClick={switchLocale}>
              {locale === "ar" ? "English →" : "← العربية"}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">{tr("settings.languageHint")}</p>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-4 space-y-3">
          <h2 className="text-base font-semibold">{tr("settings.notifPrefs")}</h2>
          <p className="text-xs text-muted-foreground">{tr("settings.notifPrefsHint")}</p>
          {prefs === null ? (
            <p className="text-sm text-muted-foreground">{tr("common.loading")}</p>
          ) : (
            <div className="space-y-2">
              {prefs.map((p) => {
                const muted = p.mutedUntil !== null && new Date(p.mutedUntil).getTime() > Date.now();
                return (
                  <div
                    key={p.category}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-2.5"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-medium">{prefLabel(p.category)}</p>
                      {muted ? (
                        <p className="text-[11px] text-amber-400">
                          {tr("settings.notifMutedUntil")}: {fmtDate(p.mutedUntil ?? undefined)}
                        </p>
                      ) : null}
                    </div>
                    <div className="flex items-center gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={busy}
                        onClick={() => updatePref(p.category, { mutedUntil: muted ? null : new Date(Date.now() + 7 * 86_400_000) })}
                      >
                        {muted ? tr("settings.notifUnmute") : tr("settings.notifMute")}
                      </Button>
                      <Button
                        variant={p.enabled ? "destructive" : "default"}
                        size="sm"
                        disabled={busy}
                        onClick={() => updatePref(p.category, { enabled: !p.enabled })}
                      >
                        {p.enabled ? "✕" : "✓"}
                      </Button>
                    </div>
                  </div>
                );
              })}
              {saved ? <p className="text-xs text-cyan-400">✓</p> : null}
            </div>
          )}
          <p className="text-[11px] text-muted-foreground">
            {tr("settings.deviceHint")}
            {providers.length > 0
              ? ` · Push: ${providers.map((pv) => `${pv.name}${pv.configured ? "" : " (unconfigured)"}`).join(", ")}`
              : ""}
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
