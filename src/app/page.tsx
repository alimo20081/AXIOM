// AXIOM — single user-visible route (sandbox constraint). The page is a
// server component: it resolves the locale and the session server-side and
// renders either the login screen or the authenticated app shell.
import { cookies } from "next/headers";
import { getSessionUser } from "@/lib/auth/session";
import { LOCALE_COOKIE, isLocale, type Locale } from "@/lib/i18n/dictionaries";
import { LoginScreen } from "@/components/axiom/login-screen";
import { AppShell } from "@/components/axiom/app-shell";

export const dynamic = "force-dynamic";

export default async function Home() {
  const store = await cookies();
  const raw = store.get(LOCALE_COOKIE)?.value;
  const locale: Locale = isLocale(raw) ? raw : "ar";

  const user = await getSessionUser();
  if (!user) {
    return <LoginScreen locale={locale} />;
  }
  return <AppShell locale={locale} user={user} />;
}
