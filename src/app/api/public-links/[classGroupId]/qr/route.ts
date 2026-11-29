// AXIOM — GET /api/public-links/[classGroupId]/qr (Wave 3, Phase I).
// Server-side QR generation (SVG) of the class's CURRENT public URL. The
// QR encodes the REAL resolvable URL (verified by decode tests) — never a
// decorative image. Admin-only (publiclinks.manage).
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import QRCode from "qrcode";
import { authorizeRequest } from "@/lib/route-guards";
import { db } from "@/lib/db";
import { linkIsActive } from "@/lib/public/links";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ classGroupId: string }> };

export async function GET(req: NextRequest, ctx: Ctx) {
  const auth = await authorizeRequest(req, "publiclinks.manage");
  if (!auth.ok) return auth.response;
  const { classGroupId } = await ctx.params;

  const link = await db.publicLink.findUnique({ where: { classGroupId } });
  if (!link || !linkIsActive(link)) {
    return NextResponse.json(
      { error: { code: "LINK_INACTIVE", message: "Generate the public link first — no active link for this class." } },
      { status: 404 },
    );
  }

  const base = (process.env.AXIOM_PUBLIC_BASE_URL?.replace(/\/+$/, "")) ?? new URL(req.url).origin;
  const url = `${base}/public/t/${link.token}`;

  const svg = await QRCode.toString(url, {
    type: "svg",
    margin: 2,
    errorCorrectionLevel: "M",
    color: { dark: "#0f172a", light: "#ffffff" },
  });

  return new NextResponse(svg, {
    status: 200,
    headers: {
      "content-type": "image/svg+xml; charset=utf-8",
      "cache-control": "private, no-store",
      "x-qr-url": url,
    },
  });
}
