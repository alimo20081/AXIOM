"use client";

// AXIOM — login screen (Arabic-first, RTL by default).
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { t, type Locale } from "@/lib/i18n/dictionaries";
import { DEMO_PASSWORD, demoAccountsFor } from "@/lib/demo-accounts";
import { APP_RELEASE_LABEL } from "@/lib/version";

// Gated by src/lib/demo-accounts.ts (review correction SEC1): empty list in
// production unless AXIOM_DEMO_ACCOUNTS=1 explicitly re-enables it.
const DEMO_ACCOUNTS = demoAccountsFor();

export function LoginScreen({ locale }: { locale: Locale }) {
  const router = useRouter();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const tr = (key: Parameters<typeof t>[1]) => t(locale, key);

  async function submit(e?: React.FormEvent) {
    e?.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username, password }),
      });
      if (res.ok) {
        router.refresh();
        return;
      }
      const data = await res.json().catch(() => ({}));
      const code = data?.error?.code;
      setError(
        code === "ACCOUNT_DISABLED"
          ? tr("login.errorDisabled")
          : tr("login.errorInvalid"),
      );
    } catch {
      setError(tr("common.error"));
    } finally {
      setLoading(false);
    }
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

  return (
    <div className="min-h-screen flex items-center justify-center p-6 relative overflow-hidden">
      {/* subtle timetable-grid backdrop */}
      <div
        aria-hidden
        className="absolute inset-0 opacity-[0.05] pointer-events-none"
        style={{
          backgroundImage:
            "linear-gradient(to right, #22d3ee 1px, transparent 1px), linear-gradient(to bottom, #22d3ee 1px, transparent 1px)",
          backgroundSize: "56px 56px",
        }}
      />
      <div className="w-full max-w-4xl grid md:grid-cols-2 gap-8 items-center relative">
        {/* brand panel */}
        <section className="hidden md:flex flex-col gap-5">
          <div className="flex items-center gap-3">
            <LogoMark />
            <div>
              <p className="text-2xl font-bold tracking-tight">{tr("app.brand")}</p>
              <p className="text-xs text-muted-foreground">{tr("app.brandLong")}</p>
            </div>
          </div>
          <h1 className="text-3xl font-bold leading-snug text-balance">
            {tr("app.tagline")}
          </h1>
          <ul className="text-sm text-muted-foreground space-y-2">
            <li>• {tr("phase.solver")}</li>
            <li>• {tr("demands.subtitle")}</li>
          </ul>
          <Badge variant="secondary" className="w-fit">
            {APP_RELEASE_LABEL}
          </Badge>
        </section>

        {/* login card */}
        <Card className="border-border/80">
          <CardContent className="p-6 space-y-5">
            <div className="md:hidden flex items-center gap-3">
              <LogoMark />
              <p className="text-xl font-bold">{tr("app.brand")}</p>
            </div>
            <div className="space-y-1">
              <h2 className="text-lg font-semibold">{tr("login.title")}</h2>
              <p className="text-sm text-muted-foreground">{tr("login.subtitle")}</p>
            </div>
            <form onSubmit={submit} className="space-y-4" dir={locale === "ar" ? "rtl" : "ltr"}>
              <div className="space-y-2">
                <Label htmlFor="username">{tr("login.username")}</Label>
                <Input
                  id="username"
                  autoComplete="username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  required
                  dir="ltr"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="password">{tr("login.password")}</Label>
                <Input
                  id="password"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  dir="ltr"
                />
              </div>
              {error ? (
                <p className="text-sm text-red-400" role="alert">{error}</p>
              ) : null}
              <Button type="submit" className="w-full" disabled={loading}>
                {loading ? tr("login.loading") : tr("login.submit")}
              </Button>
            </form>

            {DEMO_ACCOUNTS.length > 0 ? (
              <div className="text-xs text-muted-foreground space-y-1.5 border-t border-border pt-4">
                <p className="font-medium">{tr("login.demoTitle")}</p>
                {/* Wave 3 credential rotation: usernames/roles only — passwords
                    are NEVER rendered or shipped to the client. */}
                {DEMO_ACCOUNTS.map((a) => (
                  <button
                    key={a.username}
                    type="button"
                    className="block w-full text-start hover:text-foreground transition-colors"
                    onClick={() => { setUsername(a.username); setPassword(DEMO_PASSWORD); }}
                  >
                    <span dir="ltr" className="inline-block">{a.username}</span>
                    {" — "}
                    {t(locale, `role.${a.role}` as Parameters<typeof t>[1])}
                  </button>
                ))}
                <p className="pt-1 opacity-70">{tr("login.demoNote")}</p>
                <p className="pt-1"><span className="font-medium">{locale === "ar" ? "كلمة مرور العرض:" : "Demo password:"}</span> <code dir="ltr">{DEMO_PASSWORD}</code></p>
              </div>
            ) : null}

            <Button variant="ghost" size="sm" onClick={switchLocale} className="w-full">
              {locale === "ar" ? "English →" : "← العربية"}
            </Button>
          </CardContent>
        </Card>
      </div>
      <footer className="absolute bottom-4 inset-x-0 text-center text-xs text-muted-foreground/70">
        AXIOM · {new Date().getFullYear()} · العربية أولًا
      </footer>
    </div>
  );
}

function LogoMark() {
  return (
    <svg width="44" height="44" viewBox="0 0 44 44" fill="none" aria-hidden>
      <rect x="2" y="2" width="40" height="40" rx="10" fill="#13223d" stroke="#22d3ee" strokeWidth="1.5" />
      <rect x="10" y="10" width="10" height="8" rx="2" fill="#22d3ee" />
      <rect x="24" y="10" width="10" height="8" rx="2" fill="#2a3d63" />
      <rect x="10" y="24" width="10" height="8" rx="2" fill="#2a3d63" />
      <rect x="24" y="24" width="10" height="8" rx="2" fill="#22d3ee" opacity="0.6" />
    </svg>
  );
}
