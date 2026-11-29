// AXIOM — POST /api/timetables/[id]/validate (Phase G): independent validation
// gate. A timetable can be marked VALIDATED only when the FULL validation
// pipeline passes against a FRESH dataset (structural AND strict — every
// assignment's weekly periods exactly placed, every rule satisfied).
// Published/archived versions are protected (409).
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authorizeRequest, assertSameOrigin } from "@/lib/route-guards";
import { jsonError, auditTx } from "@/lib/api-helpers";
import { validateLessonSet } from "@/lib/scheduling/validate-lesson-set";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

type Ctx = { params: Promise<{ id: string }> };

export async function POST(req: NextRequest, ctx: Ctx) {
  const origin = assertSameOrigin(req);
  if (origin) return origin;
  const auth = await authorizeRequest(req, "timetable.publish");
  if (!auth.ok) return auth.response;

  const { id } = await ctx.params;
  const tt = await db.timetable.findUnique({
    where: { id },
    include: { lessons: true },
  });
  if (!tt) return jsonError("NOT_FOUND", 404);
  if (tt.status === "PUBLISHED" || tt.status === "ARCHIVED") {
    return jsonError("PROTECTED_VERSION", 409, {
      message: `This version is ${tt.status} — its validated state is history.`,
    });
  }

  const verdict = await validateLessonSet(
    tt.academicYearId,
    tt.lessons.map((l) => ({
      id: l.id,
      assignmentId: l.assignmentId,
      dayIndex: l.dayIndex,
      periodIndex: l.periodIndex,
      length: l.length,
      roomId: l.roomId,
      isLocked: l.isLocked,
    })),
  );

  if (!verdict.strictPassed) {
    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_FAILED",
          message: "Independent validation did not pass — the version stays a draft.",
          verdict,
        },
      },
      { status: 422 },
    );
  }

  const updated = await db.$transaction(async (tx) => {
    const row = await tx.timetable.update({
      where: { id },
      data: { status: "VALIDATED" },
    });
    await auditTx(tx, {
      action: "timetable.validate",
      actorUserId: auth.user.id,
      actorRole: auth.user.role,
      entityType: "timetable",
      entityId: id,
      before: { status: tt.status, versionLabel: tt.versionLabel },
      after: { status: "VALIDATED", versionLabel: tt.versionLabel, checksum: tt.checksum },
    });
    return row;
  });

  return NextResponse.json({
    timetable: { id: updated.id, status: updated.status, versionLabel: updated.versionLabel },
    verdict,
  });
}
