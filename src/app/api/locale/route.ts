// AXIOM — POST /api/locale — set the UI locale cookie (ar | en).
// RTL/LTR is applied server-side in the root layout from this cookie.
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { LOCALE_COOKIE, isLocale } from "@/lib/i18n/dictionaries";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth/session";

export const dynamic = "force-dynamic";

const schema = z.object({ locale: z.string().min(2).max(5) });

export async function POST(req: NextRequest) {
  let body: { locale: string };
  try {
    body = schema.parse(await req.json());
  } catch {
    return NextResponse.json({ error: { code: "INVALID_INPUT" } }, { status: 400 });
  }
  if (!isLocale(body.locale)) {
    return NextResponse.json({ error: { code: "UNSUPPORTED_LOCALE" } }, { status: 400 });
  }
  const user = await getSessionUser(req);
  if (user) {
    // persist the preference for signed-in users too
    await db.user.update({ where: { id: user.id }, data: { locale: body.locale } });
  }
  const res = NextResponse.json({ locale: body.locale });
  res.cookies.set(LOCALE_COOKIE, body.locale, {
    path: "/",
    maxAge: 60 * 60 * 24 * 365,
    sameSite: "lax",
  });
  return res;
}
