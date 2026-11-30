// AXIOM — GET/POST /api/public-links (Wave 3, Phase I; ADR-026).
// Admin-only (publiclinks.manage). GET lists every class with its link state;
// POST creates a link or updates the expiry of an active link. Revoked or
// expired links require the explicit regenerate endpoint so old QR tokens
// cannot be silently reused.
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authorizeRequest, assertSameOrigin } from "@/lib/route-guards";
import { parseJsonBody, auditTx } from "@/lib/api-helpers";
import { PublicLinkUpsertSchema } from "@/lib/validation";
import { db } from "@/lib/db";
import { linkIsActive, newPublicLinkToken, publicLinkView } from "@/lib/public/links";

export const dynamic = "force-dynamic";

function publicBase(req: NextRequest): string {
  // The deployment's public origin: AXIOM_PUBLIC_BASE_URL when configured
  // (behind a proxy), else the request's own origin.
  const configured = process.env.AXIOM_PUBLIC_BASE_URL?.replace(/\/+$/, "");
  if (configured) return configured;
  return new URL(req.url).origin;
}

export async function GET(req: NextRequest) {
  const auth = await authorizeRequest(req, "publiclinks.manage");
  if (!auth.ok) return auth.response;

  const links = await db.publicLink.findMany({
    include: { classGroup: { include: { grade: true } } },
    orderBy: { createdAt: "asc" },
  });
  const base = publicBase(req);
  return NextResponse.json({
    links: links.map((l) => publicLinkView(l, l.classGroup, l.classGroup.grade, base)),
    activeCount: links.filter((l) => linkIsActive(l)).length,
  });
}

export async function POST(req: NextRequest) {
  const origin = assertSameOrigin(req);
  if (origin) return origin;
  const auth = await authorizeRequest(req, "publiclinks.manage");
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(req, PublicLinkUpsertSchema);
  if (!body.ok) return body.response;
  const { classGroupId, expiresAt } = body.data;

  const cls = await db.classGroup.findUnique({
    where: { id: classGroupId },
    include: { grade: true },
  });
  if (!cls) return NextResponse.json({ error: { code: "CLASS_NOT_FOUND" } }, { status: 404 });

  const result = await db.$transaction(async (tx) => {
    const existing = await tx.publicLink.findUnique({ where: { classGroupId } });
    if (existing) {
      if (!linkIsActive(existing)) return { kind: "regeneration_required" as const };

      const updated = await tx.publicLink.update({
        where: { id: existing.id },
        data: { expiresAt: expiresAt ?? existing.expiresAt },
        include: { classGroup: { include: { grade: true } } },
      });
      await auditTx(tx, {
        action: "publiclink.upsert",
        actorUserId: auth.user.id,
        actorRole: auth.user.role,
        entityType: "publicLink",
        entityId: existing.id,
        after: { classGroupId, outcome: "EXISTING_ACTIVE" },
      });
      return { kind: "link" as const, link: updated };
    }

    const created = await tx.publicLink.create({
      data: {
        classGroupId,
        token: newPublicLinkToken(),
        expiresAt: expiresAt ?? null,
      },
      include: { classGroup: { include: { grade: true } } },
    });
    await auditTx(tx, {
      action: "publiclink.create",
      actorUserId: auth.user.id,
      actorRole: auth.user.role,
      entityType: "publicLink",
      entityId: created.id,
      after: { classGroupId },
    });
    return { kind: "link" as const, link: created };
  });

  if (result.kind === "regeneration_required") {
    return NextResponse.json(
      { error: { code: "LINK_REGENERATION_REQUIRED" } },
      { status: 409 },
    );
  }

  return NextResponse.json({
    link: publicLinkView(result.link, cls, cls.grade, publicBase(req)),
  });
}
