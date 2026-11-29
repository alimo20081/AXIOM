// AXIOM — PATCH/DELETE /api/classes/[id] (Phase C).
// PATCH: code/names/capacity/homeroom/default room/archived.
// DELETE: Restrict FKs (assignments, timetables) → friendly 409; classes
// without assignments are deletable (their public link cascades — config).
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authorizeRequest, assertSameOrigin } from "@/lib/route-guards";
import { jsonError, parseJsonBody, prismaErrorResponse, auditTx } from "@/lib/api-helpers";
import { ClassUpdateSchema } from "@/lib/validation";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

function classSnapshot(c: {
  code: string; nameAr: string; nameEn: string; capacity: number; orderIndex: number;
  archived: boolean; homeroomTeacherId: string | null; defaultRoomId: string | null;
}) {
  return {
    code: c.code, nameAr: c.nameAr, nameEn: c.nameEn, capacity: c.capacity,
    orderIndex: c.orderIndex, archived: c.archived,
    homeroomTeacherId: c.homeroomTeacherId, defaultRoomId: c.defaultRoomId,
  };
}

export async function PATCH(req: NextRequest, ctx: Ctx) {
  const origin = assertSameOrigin(req);
  if (origin) return origin;
  const auth = await authorizeRequest(req, "academic.write");
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(req, ClassUpdateSchema);
  if (!body.ok) return body.response;
  const patch = body.data;
  const { id } = await ctx.params;

  const result = await db
    .$transaction(async (tx) => {
      const existing = await tx.classGroup.findUnique({ where: { id } });
      if (!existing) {
        throw Object.assign(new Error("not found"), { response: jsonError("NOT_FOUND", 404) });
      }
      if (patch.homeroomTeacherId) {
        const t = await tx.teacher.findUnique({ where: { id: patch.homeroomTeacherId } });
        if (!t) {
          throw Object.assign(
            new Error("teacher not found"),
            { response: jsonError("FK_INVALID", 409, { message: "homeroomTeacherId does not exist" }) },
          );
        }
      }
      if (patch.defaultRoomId) {
        const r = await tx.room.findUnique({ where: { id: patch.defaultRoomId } });
        if (!r) {
          throw Object.assign(
            new Error("room not found"),
            { response: jsonError("FK_INVALID", 409, { message: "defaultRoomId does not exist" }) },
          );
        }
      }
      const updated = await tx.classGroup.update({
        where: { id },
        data: {
          ...(patch.code !== undefined ? { code: patch.code } : {}),
          ...(patch.nameAr !== undefined ? { nameAr: patch.nameAr } : {}),
          ...(patch.nameEn !== undefined ? { nameEn: patch.nameEn } : {}),
          ...(patch.capacity !== undefined ? { capacity: patch.capacity } : {}),
          ...(patch.orderIndex !== undefined ? { orderIndex: patch.orderIndex } : {}),
          ...(patch.archived !== undefined ? { archived: patch.archived } : {}),
          ...(patch.homeroomTeacherId !== undefined ? { homeroomTeacherId: patch.homeroomTeacherId } : {}),
          ...(patch.defaultRoomId !== undefined ? { defaultRoomId: patch.defaultRoomId } : {}),
        },
      });
      await auditTx(tx, {
        action: "classGroup.update",
        actorUserId: auth.user.id,
        actorRole: auth.user.role,
        entityType: "classGroup",
        entityId: id,
        before: classSnapshot(existing),
        after: classSnapshot(updated),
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
  const auth = await authorizeRequest(req, "academic.write");
  if (!auth.ok) return auth.response;

  const { id } = await ctx.params;

  const result = await db
    .$transaction(async (tx) => {
      const existing = await tx.classGroup.findUnique({ where: { id } });
      if (!existing) {
        throw Object.assign(new Error("not found"), { response: jsonError("NOT_FOUND", 404) });
      }
      const [assignments, timetables] = await Promise.all([
        tx.assignment.count({ where: { classGroupId: id } }),
        tx.timetable.count({ where: { classGroupId: id } }),
      ]);
      if (assignments > 0 || timetables > 0) {
        throw Object.assign(
          new Error("class has history"),
          {
            response: jsonError("CLASS_HAS_HISTORY", 409, {
              message: "This class has lesson assignments or timetables. Archive it instead.",
              assignments, timetables,
            }),
          },
        );
      }
      await tx.classGroup.delete({ where: { id } });
      await auditTx(tx, {
        action: "classGroup.delete",
        actorUserId: auth.user.id,
        actorRole: auth.user.role,
        entityType: "classGroup",
        entityId: id,
        before: classSnapshot(existing),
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
