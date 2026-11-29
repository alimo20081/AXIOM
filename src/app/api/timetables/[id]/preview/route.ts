// AXIOM — POST /api/timetables/[id]/preview (Phase F): hypothetical lesson-set
// validation for the editor's conflict previews. Read-only (no writes, no
// audit) but authenticated (timetable.edit) — a preview is an edit-intent.
// Runs the SAME validation pipeline as the save route (ADR-021): fresh
// dataset → TS canonical validator + Python independent validator → merged
// verdict. The frontend can never bypass backend scheduling rules.
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authorizeRequest, assertSameOrigin } from "@/lib/route-guards";
import { jsonError, parseJsonBody } from "@/lib/api-helpers";
import { TimetablePreviewSchema } from "@/lib/validation";
import { validateLessonSet } from "@/lib/scheduling/validate-lesson-set";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

type Ctx = { params: Promise<{ id: string }> };

export async function POST(req: NextRequest, ctx: Ctx) {
  const origin = assertSameOrigin(req);
  if (origin) return origin;
  const auth = await authorizeRequest(req, "timetable.edit");
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(req, TimetablePreviewSchema);
  if (!body.ok) return body.response;

  const { id } = await ctx.params;
  const tt = await db.timetable.findUnique({
    where: { id },
    select: { id: true, academicYearId: true, status: true },
  });
  if (!tt) return jsonError("NOT_FOUND", 404);

  const verdict = await validateLessonSet(tt.academicYearId, body.data.lessons);
  return NextResponse.json({ verdict });
}
