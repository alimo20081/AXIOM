// AXIOM — PATCH/DELETE /api/rooms/[id] (Phase C).
// PATCH: identity/type/capacity/equipment/availability/isActive (isActive=false
// is the soft-removal flow — rooms are never deleted while referenced).
// DELETE: Restrict FKs (mandatory-room assignments, placed lessons) → friendly
// 409; default-room/preferred-room references evaporate (SetNull, ADR-015).
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authorizeRequest, assertSameOrigin } from "@/lib/route-guards";
import { jsonError, parseJsonBody, prismaErrorResponse, auditTx } from "@/lib/api-helpers";
import { serializeAvailability, RoomUpdateSchema } from "@/lib/validation";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

function roomSnapshot(r: {
  code: string; nameAr: string; nameEn: string; type: string; capacity: number;
  equipmentJson: string | null; availabilityJson: string | null; isActive: boolean;
}) {
  return {
    code: r.code, nameAr: r.nameAr, nameEn: r.nameEn, type: r.type,
    capacity: r.capacity, equipmentJson: r.equipmentJson,
    availabilityJson: r.availabilityJson, isActive: r.isActive,
  };
}

export async function PATCH(req: NextRequest, ctx: Ctx) {
  const origin = assertSameOrigin(req);
  if (origin) return origin;
  const auth = await authorizeRequest(req, "rooms.manage");
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(req, RoomUpdateSchema);
  if (!body.ok) return body.response;
  const patch = body.data;
  const { id } = await ctx.params;

  const result = await db
    .$transaction(async (tx) => {
      const existing = await tx.room.findUnique({ where: { id } });
      if (!existing) {
        throw Object.assign(new Error("not found"), { response: jsonError("NOT_FOUND", 404) });
      }
      const updated = await tx.room.update({
        where: { id },
        data: {
          ...(patch.code !== undefined ? { code: patch.code } : {}),
          ...(patch.nameAr !== undefined ? { nameAr: patch.nameAr } : {}),
          ...(patch.nameEn !== undefined ? { nameEn: patch.nameEn } : {}),
          ...(patch.type !== undefined ? { type: patch.type } : {}),
          ...(patch.capacity !== undefined ? { capacity: patch.capacity } : {}),
          ...(patch.equipment !== undefined ? { equipmentJson: JSON.stringify(patch.equipment) } : {}),
          ...(patch.availability !== undefined ? { availabilityJson: serializeAvailability(patch.availability) } : {}),
          ...(patch.isActive !== undefined ? { isActive: patch.isActive } : {}),
        },
      });
      await auditTx(tx, {
        action: "room.update",
        actorUserId: auth.user.id,
        actorRole: auth.user.role,
        entityType: "room",
        entityId: id,
        before: roomSnapshot(existing),
        after: roomSnapshot(updated),
      });
      return updated;
    })
    .catch((e: unknown) => {
      const mapped = prismaErrorResponse(e);
      return mapped ?? ((e as { response?: NextResponse }).response ?? null);
    });

  if (result instanceof NextResponse || result === null) {
    return result ?? jsonError("INTERNAL", 500);
  }
  return NextResponse.json(result);
}

export async function DELETE(req: NextRequest, ctx: Ctx) {
  const origin = assertSameOrigin(req);
  if (origin) return origin;
  const auth = await authorizeRequest(req, "rooms.manage");
  if (!auth.ok) return auth.response;

  const { id } = await ctx.params;

  const result = await db
    .$transaction(async (tx) => {
      const existing = await tx.room.findUnique({ where: { id } });
      if (!existing) {
        throw Object.assign(new Error("not found"), { response: jsonError("NOT_FOUND", 404) });
      }
      const [requiredBy, lessons] = await Promise.all([
        tx.assignment.count({ where: { requiredRoomId: id } }),
        tx.timetableLesson.count({ where: { roomId: id } }),
      ]);
      if (requiredBy > 0 || lessons > 0) {
        throw Object.assign(
          new Error("room has history"),
          {
            response: jsonError("ROOM_HAS_HISTORY", 409, {
              message: "This room is mandatory for assignments or referenced by placed lessons. Deactivate it instead.",
              requiredBy, lessons,
            }),
          },
        );
      }
      await tx.room.delete({ where: { id } }); // default/preferred references SetNull
      await auditTx(tx, {
        action: "room.delete",
        actorUserId: auth.user.id,
        actorRole: auth.user.role,
        entityType: "room",
        entityId: id,
        before: roomSnapshot(existing),
      });
      return { ok: true };
    })
    .catch((e: unknown) => {
      const mapped = prismaErrorResponse(e);
      return mapped ?? ((e as { response?: NextResponse }).response ?? null);
    });

  if (result instanceof NextResponse || result === null) {
    return result ?? jsonError("INTERNAL", 500);
  }
  return NextResponse.json({ ok: true });
}
