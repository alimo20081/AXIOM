// AXIOM — POST /api/teachers — create a teacher (Phase C).
// code unique (P2002 → 409). Availability uses the canonical structured
// format (DECISION-18) validated by AvailabilitySchema, then serialized.
// Free-text qualifications (degrees) are display metadata ONLY — the
// eligibility gate for scheduling is TeacherQualification (rule 13).
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authorizeRequest, assertSameOrigin } from "@/lib/route-guards";
import { jsonError, parseJsonBody, prismaErrorResponse, auditTx } from "@/lib/api-helpers";
import { serializeAvailability, TeacherCreateSchema } from "@/lib/validation";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const origin = assertSameOrigin(req);
  if (origin) return origin;
  const auth = await authorizeRequest(req, "teachers.manage");
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(req, TeacherCreateSchema);
  if (!body.ok) return body.response;
  const d = body.data;

  const created = await db
    .$transaction(async (tx) => {
      const teacher = await tx.teacher.create({
        data: {
          code: d.code,
          fullNameAr: d.fullNameAr,
          fullNameEn: d.fullNameEn,
          status: d.status ?? "ACTIVE",
          maxWeeklyLessons: d.maxWeeklyLessons ?? null,
          maxConsecutivePeriods: d.maxConsecutivePeriods ?? null,
          ...(d.availability !== undefined
            ? { availabilityJson: serializeAvailability(d.availability) }
            : {}),
          ...(d.qualifications !== undefined
            ? { qualificationsJson: JSON.stringify(d.qualifications) }
            : {}),
          notes: d.notes ?? null,
        },
      });
      await auditTx(tx, {
        action: "teacher.create",
        actorUserId: auth.user.id,
        actorRole: auth.user.role,
        entityType: "teacher",
        entityId: teacher.id,
        after: {
          code: teacher.code, fullNameAr: teacher.fullNameAr,
          status: teacher.status, maxWeeklyLessons: teacher.maxWeeklyLessons,
        },
      });
      return teacher;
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
