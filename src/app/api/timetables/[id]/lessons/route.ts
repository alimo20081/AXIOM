// AXIOM — PUT /api/timetables/[id]/lessons (Phase F): the ONE mutation gate for
// manual draft edits. The client sends the COMPLETE desired lesson set; the
// server (never the frontend) enforces:
//   * only DRAFT/VALIDATED school-scope versions are editable
//     (PUBLISHED/ARCHIVED history is protected — 409 PROTECTED_VERSION);
//   * optimistic concurrency: baseChecksum must match (409 otherwise);
//   * the FULL validation pipeline (ADR-021: fresh dataset + TS canonical
//     validator + Python independent validator). Saves are allowed with
//     incomplete weekly totals (a draft is work-in-progress) but structural
//     violations (collisions, illegal placements) are REFUSED;
//   * teacherId is inherited from the assignment (rule 13 airtight);
//   * apply inside ONE transaction (delete removed, upsert kept, renumber
//     seq) + recompute checksum + status transitions + audit before/after.
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authorizeRequest, assertSameOrigin } from "@/lib/route-guards";
import { jsonError, parseJsonBody, auditTx } from "@/lib/api-helpers";
import { TimetableLessonsSaveSchema } from "@/lib/validation";
import { validateLessonSet, type LessonSetInput } from "@/lib/scheduling/validate-lesson-set";
import { timetableChecksum } from "@/lib/scheduling/dataset";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

type Ctx = { params: Promise<{ id: string }> };

class ConcurrentModificationError extends Error {
  constructor(public detail: string) {
    super(detail);
    this.name = "ConcurrentModificationError";
  }
}

export async function PUT(req: NextRequest, ctx: Ctx) {
  const origin = assertSameOrigin(req);
  if (origin) return origin;
  const auth = await authorizeRequest(req, "timetable.edit");
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(req, TimetableLessonsSaveSchema);
  if (!body.ok) return body.response;
  const { lessons, baseChecksum } = body.data;

  const { id } = await ctx.params;
  const tt = await db.timetable.findUnique({
    where: { id },
    include: { lessons: true },
  });
  if (!tt) return jsonError("NOT_FOUND", 404);
  if (tt.status === "PUBLISHED" || tt.status === "ARCHIVED") {
    return jsonError("PROTECTED_VERSION", 409, {
      message: `This version is ${tt.status} — published history is never mutated. Create a new draft from it (restore) instead.`,
    });
  }
  if (tt.scope !== "SCHOOL") {
    return jsonError("NOT_EDITABLE_SCOPE", 409, {
      message: "Only the SCHOOL-scope working draft is editable.",
    });
  }
  if (tt.checksum && tt.checksum !== baseChecksum) {
    return jsonError("CONCURRENT_MODIFICATION", 409, {
      message: "This draft changed since you loaded it — reload and reapply your edits.",
    });
  }

  // validation pipeline (identical to the preview route)
  const verdict = await validateLessonSet(tt.academicYearId, lessons);
  if (!verdict.structuralPassed) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_FAILED",
          message: "The lesson set has structural violations — nothing was saved.",
          verdict,
        },
      },
      { status: 422 },
    );
  }
  if (verdict.datasetErrors.length > 0) {
    return NextResponse.json(
      {
        error: {
          code: "DATASET_ERRORS",
          message: "Scheduling configuration errors block this draft — fix these first.",
          verdict,
        },
      },
      { status: 422 },
    );
  }

  // apply inside ONE transaction. Implementation note: lessons are
  // delete-and-recreated WITH their payload ids (nothing references a
  // TimetableLesson row, and re-numbering `seq` in place would trip the
  // (timetableId, assignmentId, seq) unique constraint transiently).
  const before = tt.lessons.map((l) => ({
    assignmentId: l.assignmentId, dayIndex: l.dayIndex, periodIndex: l.periodIndex,
    length: l.length, roomId: l.roomId, isLocked: l.isLocked,
  }));
  const assignments = await db.assignment.findMany({
    where: { academicYearId: tt.academicYearId, status: "ACTIVE" },
    select: { id: true, academicYearId: true, teacherId: true },
  });
  const assignmentById = new Map(assignments.map((a) => [a.id, a]));

  let updated;
  try {
    updated = await db.$transaction(async (tx) => {
    // audit D28: optimistic concurrency re-verified INSIDE the transaction,
    // AFTER the first write takes the database write lock. Two concurrent
    // saves from the same base both passed the outer check (validateLessonSet
    // takes seconds); the deleteMany below acquires the SQLite RESERVED
    // lock, so the re-read afterwards sees the first save's committed
    // checksum and the second transaction refuses (rolling the delete back
    // — the transaction is atomic).
    await tx.timetableLesson.deleteMany({ where: { timetableId: tt.id } });
    const fresh = await tx.timetable.findUnique({
      where: { id: tt.id },
      select: { checksum: true, status: true },
    });
    if (!fresh) {
      throw new ConcurrentModificationError("This draft no longer exists.");
    }
    if (fresh.status === "PUBLISHED" || fresh.status === "ARCHIVED") {
      throw new ConcurrentModificationError(
        `This version is ${fresh.status} — published history is never mutated.`,
      );
    }
    if (tt.checksum && fresh.checksum !== tt.checksum) {
      throw new ConcurrentModificationError(
        "This draft changed since you loaded it — reload and reapply your edits.",
      );
    }
    // insert the payload set (ordered by assignment/day/period for seq)
    const ordered = [...(lessons as LessonSetInput[])].sort(
      (a, b) =>
        a.assignmentId < b.assignmentId ? -1 : a.assignmentId > b.assignmentId ? 1
          : a.dayIndex - b.dayIndex || a.periodIndex - b.periodIndex,
    );
    const seqByAssignment = new Map<string, number>();
    for (const l of ordered) {
      const a = assignmentById.get(l.assignmentId);
      if (!a) continue; // unknown assignments were refused by validation
      const seq = seqByAssignment.get(l.assignmentId) ?? 0;
      seqByAssignment.set(l.assignmentId, seq + 1);
      await tx.timetableLesson.create({
        data: {
          ...(l.id ? { id: l.id } : {}),
          timetableId: tt.id,
          assignmentId: l.assignmentId,
          academicYearId: tt.academicYearId,
          dayIndex: l.dayIndex,
          periodIndex: l.periodIndex,
          length: l.length,
          roomId: l.roomId ?? null,
          teacherId: a.teacherId,
          isLocked: l.isLocked ?? false,
          source: "MANUAL",
          seq,
        },
      });
    }
    const checksum = timetableChecksum(
      ordered.map((l) => ({
        assignmentId: l.assignmentId,
        dayIndex: l.dayIndex,
        periodIndex: l.periodIndex,
        length: l.length,
        roomId: l.roomId ?? null,
        teacherId: assignmentById.get(l.assignmentId)?.teacherId ?? null,
      })),
    );
    const changed = checksum !== tt.checksum;
    // content change resets VALIDATED → DRAFT (a VALIDATED flag always
    // refers to the exact validated content)
    const nextStatus = changed && tt.status === "VALIDATED" ? "DRAFT" : tt.status;
    const updatedRow = await tx.timetable.update({
      where: { id: tt.id },
      data: {
        checksum,
        status: nextStatus,
        generatedBy: tt.generatedBy === "SOLVER" || tt.generatedBy === "PARTIAL_REGEN"
          ? "MANUAL"
          : tt.generatedBy,
      },
    });
    await auditTx(tx, {
      action: "timetable.lessons.save",
      actorUserId: auth.user.id,
      actorRole: auth.user.role,
      entityType: "timetable",
      entityId: tt.id,
      before: { versionLabel: tt.versionLabel, lessons: before.length, checksum: tt.checksum },
      after: {
        versionLabel: tt.versionLabel,
        lessons: ordered.length,
        checksum,
        status: nextStatus,
        structuralValid: verdict.structuralPassed,
        strictValid: verdict.strictPassed,
      },
    });
    return updatedRow;
    });
  } catch (e) {
    if (e instanceof ConcurrentModificationError) {
      return jsonError("CONCURRENT_MODIFICATION", 409, { message: e.detail });
    }
    throw e;
  }

  return NextResponse.json({
    timetable: {
      id: updated.id,
      versionLabel: updated.versionLabel,
      status: updated.status,
      checksum: updated.checksum,
      generatedBy: updated.generatedBy,
    },
    verdict,
  });
}
