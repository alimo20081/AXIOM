// AXIOM — PATCH /api/demands/[id]/review (Phase D): administrative review.
// ADMIN only (demands.review). The admin may EDIT the structured item list
// before approving (rule 17: teachers cannot edit; the ORIGINAL text is
// immutable for everyone). Semantics:
//   REJECT  — an explanatory comment is MANDATORY (rejection with explanations);
//   APPROVE — the (possibly edited) item list becomes DemandItem rows with
//             active=true (included in the scheduling dataset). Items are
//             payload-validated per category; NOTE items are informational
//             only and stay active=false.
// Conflict policy (rule 27): before approving, the server runs conflict
// detection against ACTIVE HARD administrative constraints (MAX_WEEKLY_LOAD,
// all-school-days unavailability). If conflicts exist, an exceptionReason is
// MANDATORY and audited ConstraintException rows are created (linked to the
// offending items via demandItemId). Physical constraints (teacher/room
// collisions) are NOT exceptable here (rule 28) — they are Phase E solver
// hard constraints.
// Already-reviewed demands cannot be re-reviewed (immutable decision history).
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authorizeRequest, assertSameOrigin } from "@/lib/route-guards";
import { jsonError, parseJsonBody, auditTx } from "@/lib/api-helpers";
import {
  DemandItemPayloadSchemas, DemandReviewSchema, type DemandItemCategory,
} from "@/lib/validation";
import { detectDemandConflicts } from "@/lib/demands/conflicts";
import { notifyUsers } from "@/lib/notifications/service";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(req: NextRequest, ctx: Ctx) {
  const origin = assertSameOrigin(req);
  if (origin) return origin;
  const auth = await authorizeRequest(req, "demands.review");
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(req, DemandReviewSchema);
  if (!body.ok) return body.response;
  const review = body.data;
  const { id } = await ctx.params;

  const result = await db
    .$transaction(async (tx) => {
      const demand = await tx.teacherDemand.findUnique({
        where: { id },
        include: { items: true, teacher: true },
      });
      if (!demand) {
        throw Object.assign(new Error("not found"), { response: jsonError("NOT_FOUND", 404) });
      }
      if (demand.reviewStatus !== "PENDING") {
        throw Object.assign(
          new Error("already reviewed"),
          {
            response: jsonError("ALREADY_REVIEWED", 409, {
              message: "This demand was already reviewed — review decisions are an immutable audit trail.",
              reviewStatus: demand.reviewStatus,
            }),
          },
        );
      }

      if (review.action === "REJECT") {
        const updated = await tx.teacherDemand.update({
          where: { id },
          data: {
            reviewStatus: "REJECTED",
            reviewerId: auth.user.id,
            reviewedAt: new Date(),
            adminComment: review.comment ?? null,
          },
        });
        await auditTx(tx, {
          action: "demand.reject",
          actorUserId: auth.user.id,
          actorRole: auth.user.role,
          entityType: "teacherDemand",
          entityId: id,
          after: { comment: review.comment ?? null, teacherCode: demand.teacher.code },
        });
        // Wave 3 (Phase H): notify the teacher inside the same transaction
        if (demand.teacher.userId) {
          await notifyUsers(tx, {
            userIds: [demand.teacher.userId],
            category: "DEMAND_REVIEWED",
            titleAr: "تمت مراجعة طلبك",
            titleEn: "Your demand has been reviewed",
            bodyAr: "تم رفض طلبك — راجع تعليق الإدارة.",
            bodyEn: "Your demand was rejected — see the administration's comment.",
            entityType: "demand",
            entityId: id,
            dedupKey: `demand-review:${id}`,
          });
        }
        return updated;
      }

      // APPROVE — validate every item payload per category (single source of
      // truth), then run conflict detection against active hard constraints.
      const items = review.items ?? [];
      const problems: string[] = [];
      for (const [i, item] of items.entries()) {
        const schema = DemandItemPayloadSchemas[item.category as DemandItemCategory];
        if (!schema) {
          problems.push(`items[${i}]: unknown category`);
          continue;
        }
        if (!schema.safeParse(item.payload).success) {
          problems.push(`items[${i}] (${item.category}): payload failed validation`);
        }
      }
      if (problems.length > 0) {
        throw Object.assign(
          new Error("invalid items"),
          { response: jsonError("VALIDATION_ERROR", 400, problems.map((message) => ({ path: "items", message }))) },
        );
      }

      const [school, constraints, assignments] = await Promise.all([
        tx.school.findFirst(),
        tx.adminConstraint.findMany({
          where: { academicYearId: demand.academicYearId, active: true, isHard: true },
        }),
        tx.assignment.findMany({
          where: { academicYearId: demand.academicYearId, teacherId: demand.teacherId, status: "ACTIVE" },
          select: { weeklyLessonsApproved: true },
        }),
      ]);
      const schoolDays: number[] = school ? JSON.parse(school.weekdaysJson) : [];
      const workload = assignments.reduce((sum, a) => sum + a.weeklyLessonsApproved, 0);
      const conflicts = detectDemandConflicts({
        teacherId: demand.teacherId,
        items,
        teacherWorkload: workload,
        teacherMaxWeeklyLessons: demand.teacher.maxWeeklyLessons,
        schoolDays,
        constraints: constraints.map((c) => ({
          id: c.id, type: c.type, scope: c.scope, isHard: c.isHard, active: c.active,
          targetJson: c.targetJson, paramsJson: c.paramsJson,
        })),
      });

      if (conflicts.length > 0 && !review.exceptionReason) {
        throw Object.assign(
          new Error("conflicts need reason"),
          {
            response: jsonError("EXCEPTION_REASON_REQUIRED", 409, {
              message: "Approving this demand conflicts with active hard constraints — an explicit exception reason is required (rule 27).",
              conflicts,
            }),
          },
        );
      }

      // materialize the approved structured items (replacing any previous ones)
      await tx.demandItem.deleteMany({ where: { demandId: id } });
      const createdItems = await Promise.all(
        items.map((item) =>
          tx.demandItem.create({
            data: {
              demandId: id,
              category: item.category,
              severity: item.severity,
              payloadJson: JSON.stringify(item.payload),
              // NOTE items are informational; only real rules join the dataset
              active: item.category !== "NOTE",
            },
          }),
        ),
      );

      // audited exceptions for hard-constraint conflicts (rule 27)
      const conflictItems = createdItems.filter((ci) =>
        conflicts.some((c) => {
          if (c.code === "WORKLOAD_EXCEEDED" && ci.category === "LESSON_COUNT_REQUEST") return true;
          if (c.code === "ALL_DAYS_UNAVAILABLE" && ci.category === "UNAVAILABILITY") return true;
          return false;
        }),
      );
      for (const conflict of conflicts) {
        if (!conflict.constraintId) continue;
        await tx.constraintException.create({
          data: {
            constraintId: conflict.constraintId,
            demandItemId: conflictItems[0]?.id ?? null,
            approvedById: auth.user.id,
            reason: review.exceptionReason ?? "demand approval conflict",
            affectsJson: JSON.stringify({
              teacherId: demand.teacherId, teacherCode: demand.teacher.code,
              demandId: id, conflict,
            }),
            status: "ACTIVE",
          },
        });
      }

      const updated = await tx.teacherDemand.update({
        where: { id },
        data: {
          reviewStatus: "APPROVED",
          reviewerId: auth.user.id,
          reviewedAt: new Date(),
          adminComment: review.comment ?? null,
        },
      });
      await auditTx(tx, {
        action: "demand.approve",
        actorUserId: auth.user.id,
        actorRole: auth.user.role,
        entityType: "teacherDemand",
        entityId: id,
        after: {
          teacherCode: demand.teacher.code,
          items: createdItems.map((ci) => ({ category: ci.category, severity: ci.severity, active: ci.active })),
          conflicts: conflicts.length,
          exceptionReason: review.exceptionReason ?? null,
          comment: review.comment ?? null,
        },
      });
      // Wave 3 (Phase H): notify the teacher inside the same transaction
      if (demand.teacher.userId) {
        await notifyUsers(tx, {
          userIds: [demand.teacher.userId],
          category: "DEMAND_REVIEWED",
          titleAr: "تمت مراجعة طلبك",
          titleEn: "Your demand has been reviewed",
          bodyAr: "تمت الموافقة على طلبك — راجع العناصر المعتمدة.",
          bodyEn: "Your demand was approved — see the approved items.",
          entityType: "demand",
          entityId: id,
          dedupKey: `demand-review:${id}`,
        });
      }
      return updated;
    })
    .catch((e: unknown) => (e as { response?: NextResponse }).response ?? null);

  if (result instanceof NextResponse || result === null) {
    return result ?? jsonError("INTERNAL", 500);
  }
  return NextResponse.json(result);
}

