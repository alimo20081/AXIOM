// AXIOM — POST /api/timetables/[id]/restore (Phase G): create a NEW draft
// derived from an existing version. The source is NEVER mutated (published
// history is protected); the new draft records parentTimetableId lineage.
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authorizeRequest, assertSameOrigin } from "@/lib/route-guards";
import { jsonError, auditTx } from "@/lib/api-helpers";
import { createDraftTimetable } from "@/lib/scheduling/versioning";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

type Ctx = { params: Promise<{ id: string }> };

export async function POST(req: NextRequest, ctx: Ctx) {
  const origin = assertSameOrigin(req);
  if (origin) return origin;
  const auth = await authorizeRequest(req, "timetable.edit");
  if (!auth.ok) return auth.response;

  const { id } = await ctx.params;
  const source = await db.timetable.findUnique({
    where: { id },
    include: { lessons: true },
  });
  if (!source) return jsonError("NOT_FOUND", 404);

  // audit D27: a restore must revalidate against the CURRENT configuration
  // — lessons referencing dissolved/inactive assignments would fail the
  // composite FK with a raw 500. Refuse with a structured, actionable 409
  // instead (the restored draft is never VALIDATED; validation is the
  // publish gate and runs against the current configuration).
  const currentAssignments = await db.assignment.findMany({
    where: { academicYearId: source.academicYearId, status: "ACTIVE" },
    select: { id: true },
  });
  const currentIds = new Set(currentAssignments.map((a) => a.id));
  const staleLessons = source.lessons.filter((l) => !currentIds.has(l.assignmentId));
  if (staleLessons.length > 0) {
    return jsonError("RESTORE_INCONSISTENT", 409, {
      message:
        `This version contains ${staleLessons.length} lesson(s) whose assignments no longer exist ` +
        `(assignments: ${[...new Set(staleLessons.map((l) => l.assignmentId))].join(", ")}) — ` +
        `the configuration changed since it was created; edit a current draft instead.`,
      staleAssignmentIds: [...new Set(staleLessons.map((l) => l.assignmentId))],
    });
  }

  const draft = await db.$transaction(async (tx) => {
    const created = await createDraftTimetable(tx, {
      academicYearId: source.academicYearId,
      lessons: source.lessons.map((l) => ({
        assignmentId: l.assignmentId,
        academicYearId: source.academicYearId,
        dayIndex: l.dayIndex,
        periodIndex: l.periodIndex,
        length: l.length,
        roomId: l.roomId,
        teacherId: l.teacherId,
        isLocked: l.isLocked,
        source: "MANUAL",
      })),
      generatedBy: "MANUAL",
      parentTimetableId: source.id,
    });
    await auditTx(tx, {
      action: "timetable.restore",
      actorUserId: auth.user.id,
      actorRole: auth.user.role,
      entityType: "timetable",
      entityId: created.id,
      before: { sourceId: source.id, sourceVersion: source.versionLabel, sourceStatus: source.status },
      after: { newDraftId: created.id, versionLabel: created.versionLabel },
    });
    return created;
  });

  return NextResponse.json({
    timetable: {
      id: draft.id,
      versionLabel: draft.versionLabel,
      status: draft.status,
      parentTimetableId: source.id,
    },
  });
}
