// AXIOM — GET/POST /api/public-links (Wave 3, Phase I; ADR-026).
// Admin-only (publiclinks.manage). GET lists every class with its link state;
// POST creates-or-reactivates the link for a class (idempotent: an existing
// ACTIVE link is returned as-is; a revoked/expired link is re-activated with
// a FRESH token only when explicitly regenerated).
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
    if (existing && existing.enabled && existing.revokedAt === null) {
      // reactivate semantics: keep the token; optionally update expiry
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
      return updated;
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
    return created;
  });

  return NextResponse.json({
    link: publicLinkView(result, cls, cls.grade, publicBase(req)),
  });
}
