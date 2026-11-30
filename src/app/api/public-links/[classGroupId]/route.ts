// AXIOM — /api/public-links/[classGroupId] (Wave 3, Phase I).
// PATCH: regenerate the token (old QR codes stop resolving; a NEW token is
// minted). DELETE: revoke (enabled=false + revokedAt). Both audited.
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authorizeRequest, assertSameOrigin } from "@/lib/route-guards";
import { parseJsonBody, auditTx } from "@/lib/api-helpers";
import { PublicLinkRegenerateSchema, PublicLinkRevokeSchema } from "@/lib/validation";
import { db } from "@/lib/db";
import { newPublicLinkToken, publicLinkView } from "@/lib/public/links";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ classGroupId: string }> };

export async function PATCH(req: NextRequest, ctx: Ctx) {
  const origin = assertSameOrigin(req);
  if (origin) return origin;
  const auth = await authorizeRequest(req, "publiclinks.manage");
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(req, PublicLinkRegenerateSchema);
  if (!body.ok) return body.response;
  const { classGroupId } = body.data;

  const result = await db.$transaction(async (tx) => {
    const existing = await tx.publicLink.findUnique({
      where: { classGroupId },
      include: { classGroup: { include: { grade: true } } },
    });
    if (!existing) throw Object.assign(new Error("not found"), { code: "NOT_FOUND" });
    const now = new Date();
    const updated = await tx.publicLink.update({
      where: { id: existing.id },
      data: {
        token: newPublicLinkToken(),
        enabled: true,
        revokedAt: null,
        // A regeneration must actually reactivate an expired link. Preserve
        // a future expiry, but discard an expiry that has already elapsed.
        expiresAt: existing.expiresAt && existing.expiresAt <= now ? null : existing.expiresAt,
        lastRegeneratedAt: now,
      },
      include: { classGroup: { include: { grade: true } } },
    });
    await auditTx(tx, {
      action: "publiclink.regenerate",
      actorUserId: auth.user.id,
      actorRole: auth.user.role,
      entityType: "publicLink",
      entityId: existing.id,
      after: { classGroupId },
    });
    return updated;
  }).catch((e: { code?: string }) =>
    e.code === "NOT_FOUND" ? NextResponse.json({ error: { code: "NOT_FOUND" } }, { status: 404 }) : null,
  );
  if (result instanceof NextResponse) return result;

  const base = (process.env.AXIOM_PUBLIC_BASE_URL?.replace(/\/+$/, "")) ?? new URL(req.url).origin;
  return NextResponse.json({ link: publicLinkView(result, result.classGroup, result.classGroup.grade, base) });
}

export async function DELETE(req: NextRequest, ctx: Ctx) {
  const origin = assertSameOrigin(req);
  if (origin) return origin;
  const auth = await authorizeRequest(req, "publiclinks.manage");
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(req, PublicLinkRevokeSchema);
  if (!body.ok) return body.response;
  const { classGroupId } = body.data;

  const result = await db.$transaction(async (tx) => {
    const existing = await tx.publicLink.findUnique({
      where: { classGroupId },
      include: { classGroup: { include: { grade: true } } },
    });
    if (!existing) throw Object.assign(new Error("not found"), { code: "NOT_FOUND" });
    const updated = await tx.publicLink.update({
      where: { id: existing.id },
      data: { enabled: false, revokedAt: new Date() },
      include: { classGroup: { include: { grade: true } } },
    });
    await auditTx(tx, {
      action: "publiclink.revoke",
      actorUserId: auth.user.id,
      actorRole: auth.user.role,
      entityType: "publicLink",
      entityId: existing.id,
      after: { classGroupId },
    });
    return updated;
  }).catch((e: { code?: string }) =>
    e.code === "NOT_FOUND" ? NextResponse.json({ error: { code: "NOT_FOUND" } }, { status: 404 }) : null,
  );
  if (result instanceof NextResponse) return result;

  const base = (process.env.AXIOM_PUBLIC_BASE_URL?.replace(/\/+$/, "")) ?? new URL(req.url).origin;
  return NextResponse.json({ link: publicLinkView(result, result.classGroup, result.classGroup.grade, base) });
}
