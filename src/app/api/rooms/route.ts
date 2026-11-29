// AXIOM — POST /api/rooms — create a room/facility (Phase C).
// code unique (P2002 → 409). Availability uses the canonical structured
// format (DECISION-18) validated by AvailabilitySchema, then serialized.
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authorizeRequest, assertSameOrigin } from "@/lib/route-guards";
import { jsonError, parseJsonBody, prismaErrorResponse, auditTx } from "@/lib/api-helpers";
import { serializeAvailability, RoomCreateSchema } from "@/lib/validation";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const origin = assertSameOrigin(req);
  if (origin) return origin;
  const auth = await authorizeRequest(req, "rooms.manage");
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(req, RoomCreateSchema);
  if (!body.ok) return body.response;
  const d = body.data;

  const created = await db
    .$transaction(async (tx) => {
      const school = await tx.school.findFirst();
      if (!school) {
        throw Object.assign(
          new Error("no school"),
          { response: jsonError("NO_SCHOOL", 409, { message: "No school exists configured" }) },
        );
      }
      const room = await tx.room.create({
        data: {
          schoolId: school.id,
          code: d.code,
          nameAr: d.nameAr,
          nameEn: d.nameEn,
          type: d.type ?? "CLASSROOM",
          capacity: d.capacity,
          ...(d.equipment !== undefined ? { equipmentJson: JSON.stringify(d.equipment) } : {}),
          ...(d.availability !== undefined
            ? { availabilityJson: serializeAvailability(d.availability) }
            : {}),
          isActive: d.isActive ?? true,
        },
      });
      await auditTx(tx, {
        action: "room.create",
        actorUserId: auth.user.id,
        actorRole: auth.user.role,
        entityType: "room",
        entityId: room.id,
        after: {
          code: room.code, nameAr: room.nameAr, type: room.type,
          capacity: room.capacity, isActive: room.isActive,
        },
      });
      return room;
    })
    .catch((e: unknown) => {
      const mapped = prismaErrorResponse(e);
      return mapped ?? ((e as { response?: NextResponse }).response ?? null);
    });

  if (created instanceof NextResponse || created === null) {
    return created ?? jsonError("INTERNAL", 500);
  }
  return NextResponse.json(created, { status: 201 });
}
