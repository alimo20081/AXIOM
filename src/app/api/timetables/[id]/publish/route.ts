// AXIOM — POST /api/timetables/[id]/publish (Phase G; ADR-022).
//
// Publishing granularity: SCHOOL (one row) / GRADES (one row per selected
// grade) / CLASSES (one row per selected class), each carrying exactly its
// scope's lessons copied from the VALIDATED school draft.
//
// Gates (all server-side, all audited):
//   * only a VALIDATED school-scope version can be published (DRAFT must be
//     validated first; PUBLISHED/ARCHIVED history is protected — 409);
//   * cross-version physical integrity: the union of the OTHER classes'
//     effective published lessons and the newly published lessons must be
//     teacher- and room-collision-free (rule 28 — no exception bypasses
//     physical collisions; conflicts refuse the publish with details);
//   * superseded PUBLISHED rows (fully covered by the new scope) are
//     ARCHIVED — never deleted — inside the same audited transaction.
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { authorizeRequest, assertSameOrigin } from "@/lib/route-guards";
import { jsonError, parseJsonBody, auditTx } from "@/lib/api-helpers";
import { z } from "zod";
import {
  crossVersionConflicts,
  effectivePublishedLessons,
  publishScopeClasses,
  supersededRows,
} from "@/lib/scheduling/publishing";
import { timetableChecksum } from "@/lib/scheduling/dataset";
import { nextVersionLabel } from "@/lib/scheduling/versioning";
import { notifyUsers, dispatchOutboxInBackground } from "@/lib/notifications/service";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const PublishSchema = z.object({
  mode: z.enum(["SCHOOL", "GRADES", "CLASSES"]).default("SCHOOL"),
  ids: z.array(z.string().min(1)).max(60).optional(), // grades or classes per mode
});

type Ctx = { params: Promise<{ id: string }> };

export async function POST(req: NextRequest, ctx: Ctx) {
  const origin = assertSameOrigin(req);
  if (origin) return origin;
  const auth = await authorizeRequest(req, "timetable.publish");
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(req, PublishSchema);
  if (!body.ok) return body.response;
  const { mode, ids = [] } = body.data;

  const { id } = await ctx.params;
  const tt = await db.timetable.findUnique({
    where: { id },
    include: { lessons: { include: { assignment: { select: { classGroupId: true } } } } },
  });
  if (!tt) return jsonError("NOT_FOUND", 404);
  if (tt.status === "PUBLISHED" || tt.status === "ARCHIVED") {
    return jsonError("PROTECTED_VERSION", 409, {
      message: `This version is ${tt.status} — publish a fresh validated draft instead.`,
    });
  }
  if (tt.status !== "VALIDATED") {
    return jsonError("NOT_VALIDATED", 409, {
      message: "Only an independently VALIDATED version can be published — run validation first.",
    });
  }
  if (tt.scope !== "SCHOOL") {
    return jsonError("NOT_EDITABLE_SCOPE", 409, {
      message: "Publishing works from the SCHOOL-scope working version.",
    });
  }

  // resolve the scope's classes
  const allClasses = await db.classGroup.findMany({
    where: { academicYearId: tt.academicYearId, archived: false },
    select: { id: true, gradeId: true },
  });
  const scopeClassIds = publishScopeClasses(mode, ids, allClasses);
  if (mode !== "SCHOOL" && scopeClassIds.length === 0) {
    return jsonError("EMPTY_SCOPE", 400, { message: "The publish scope selects no classes." });
  }
  const scopeSet = new Set(scopeClassIds);

  // cross-version physical integrity is re-checked INSIDE the transaction
  // (audit D26): the pre-transaction check below is a fast-fail for UX, the
  // authoritative one runs after the transaction takes the SQLite write
  // lock (the archive update), so two concurrent publishes are serialized
  // and each sees the other's committed published rows.
  const toItem = (l: {
    teacherId: string | null; roomId: string | null; dayIndex: number;
    periodIndex: number; length: number; assignment: { classGroupId: string };
  }) => ({
    teacherId: l.teacherId, roomId: l.roomId, dayIndex: l.dayIndex,
    periodIndex: l.periodIndex, length: l.length, classId: l.assignment.classGroupId,
  });
  const toLessonLike = (l: (typeof tt.lessons)[number]) => ({
    assignmentId: l.assignmentId, dayIndex: l.dayIndex, periodIndex: l.periodIndex,
    length: l.length, roomId: l.roomId, teacherId: l.teacherId,
  });

  class PublishConflict extends Error {
    constructor(public payload: Record<string, unknown>, public status: number) {
      super("PublishConflict");
    }
  }

  let result: { publishedIds: string[]; superseded: string[] };
  try {
    result = await db.$transaction(async (tx) => {
      // 1) superseded rows are computed and ARCHIVED first — this write
      //    acquires the database write lock, serializing concurrent
      //    publishes before any state reads below.
      const superseded = await supersededRows(tx, tt.academicYearId, scopeClassIds);
      for (const row of superseded) {
        await tx.timetable.update({
          where: { id: row.id },
          data: { status: "ARCHIVED" },
        });
      }

      // 2) re-verify the draft inside the transaction (audit D26): a
      //    concurrent publish of the SAME draft must not slip through the
      //    outer pre-checks (TOCTOU).
      const fresh = await tx.timetable.findUnique({ where: { id: tt.id } });
      if (!fresh || fresh.status === "PUBLISHED" || fresh.status === "ARCHIVED") {
        throw new PublishConflict(
          {
            code: "PROTECTED_VERSION",
            message: `This version is ${fresh?.status ?? "missing"} — publish a fresh validated draft instead.`,
          },
          409,
        );
      }
      if (fresh.status !== "VALIDATED") {
        throw new PublishConflict(
          {
            code: "NOT_VALIDATED",
            message: "Only an independently VALIDATED version can be published — run validation first.",
          },
          409,
        );
      }

      // 3) idempotency guard (audit D26): publishing the SAME validated
      //    content again in the same scope is a duplicate — refuse (the
      //    transaction rolls the supersede above back). The comparison uses
      //    the SAME scope-subset checksum this publish would create
      //    (published rows carry the subset checksum, not the full-draft
      //    checksum); rows published from THIS draft earlier in this same
      //    transaction were archived in step 1 but are still visible to this
      //    scan — a rollback restores them. A draft that was edited +
      //    re-validated gets new content and republishes normally.
      if (mode !== "SCHOOL") {
        const publishedFromDraft = await tx.timetable.findMany({
          where: {
            academicYearId: tt.academicYearId,
            status: { in: ["PUBLISHED", "ARCHIVED"] },
            parentTimetableId: tt.id,
          },
          select: { id: true, scope: true, gradeId: true, classGroupId: true, checksum: true },
        });
        const dupeIds: string[] = [];
        if (mode === "GRADES") {
          const gradeIds = [
            ...new Set(allClasses.filter((c) => scopeSet.has(c.id)).map((c) => c.gradeId)),
          ];
          for (const gradeId of gradeIds) {
            const gradeLessons = tt.lessons.filter((l) => {
              const cls = allClasses.find((c) => c.id === l.assignment.classGroupId);
              return cls?.gradeId === gradeId;
            });
            const subset = timetableChecksum(gradeLessons.map(toLessonLike));
            for (const row of publishedFromDraft) {
              if (row.scope === "GRADE" && row.gradeId === gradeId && row.checksum === subset) {
                dupeIds.push(row.id);
              }
            }
          }
        } else {
          for (const classId of scopeClassIds) {
            const classLessons = tt.lessons.filter((l) => l.assignment.classGroupId === classId);
            const subset = timetableChecksum(classLessons.map(toLessonLike));
            for (const row of publishedFromDraft) {
              if (row.scope === "CLASS" && row.classGroupId === classId && row.checksum === subset) {
                dupeIds.push(row.id);
              }
            }
          }
        }
        if (dupeIds.length > 0) {
          throw new PublishConflict(
            {
              code: "ALREADY_PUBLISHED",
              message:
                "This exact validated content was already published in this scope — edit and re-validate the draft (or restore) before publishing again.",
              publishedIds: dupeIds,
            },
            409,
          );
        }
      }

      // 4) authoritative cross-version physical integrity check, AFTER the
      //    write lock: reads see every concurrent publish committed so far.
      const effective = await effectivePublishedLessons(tx, tt.academicYearId);
      const otherEffective = new Map(
        [...effective.entries()].filter(([cid]) => !scopeSet.has(cid)),
      );
      const newByClass = new Map<string, typeof tt.lessons>();
      for (const l of tt.lessons) {
        const cid = l.assignment.classGroupId;
        if (!scopeSet.has(cid)) continue;
        const arr = newByClass.get(cid) ?? [];
        arr.push(l);
        newByClass.set(cid, arr);
      }
      const conflicts = crossVersionConflicts(
        new Map([...newByClass.entries()].map(([k, v]) => [k, v.map(toItem)])),
        new Map([...otherEffective.entries()].map(([k, v]) => [k, v.map(toItem)])),
      );
      if (conflicts.length > 0) {
        throw new PublishConflict(
          {
            code: "PUBLISH_CONFLICT",
            message: "Publishing would create physical collisions with other published classes.",
            conflicts,
          },
          409,
        );
      }

      // 5) create the published rows (supersede already applied above)
      const now = new Date();
      let publishedIds: string[] = [];

      if (mode === "SCHOOL") {
        const row = await tx.timetable.update({
          where: { id: tt.id },
          data: {
            status: "PUBLISHED",
            publishedAt: now,
            publishedById: auth.user.id,
          },
        });
        publishedIds = [row.id];
      } else {
        // one PUBLISHED row per selected class/grade, scoped lessons copied
        const grades = mode === "GRADES"
          ? [...new Set(allClasses.filter((c) => scopeSet.has(c.id)).map((c) => c.gradeId))]
          : [];
        if (mode === "GRADES") {
          for (const gradeId of grades) {
            const existing = await tx.timetable.findMany({
              where: { academicYearId: tt.academicYearId, scope: "GRADE", gradeId },
              select: { versionLabel: true },
            });
            const versionLabel = nextVersionLabel(existing);
            const lessons = tt.lessons.filter((l) => {
              const cls = allClasses.find((c) => c.id === l.assignment.classGroupId);
              return cls?.gradeId === gradeId;
            });
            const row = await tx.timetable.create({
              data: {
                academicYearId: tt.academicYearId,
                scope: "GRADE",
                gradeId,
                scopeKey: `GRADE:${gradeId}`,
                versionLabel,
                status: "PUBLISHED",
                generatedBy: tt.generatedBy,
                parentTimetableId: tt.id,
                checksum: timetableChecksum(lessons.map(toLessonLike)),
                publishedAt: now,
                publishedById: auth.user.id,
              },
            });
            await copyLessons(tx, row.id, tt.academicYearId, lessons);
            publishedIds.push(row.id);
          }
        } else {
          for (const classId of scopeClassIds) {
            const existing = await tx.timetable.findMany({
              where: { academicYearId: tt.academicYearId, scope: "CLASS", classGroupId: classId },
              select: { versionLabel: true },
            });
            const versionLabel = nextVersionLabel(existing);
            const lessons = tt.lessons.filter((l) => l.assignment.classGroupId === classId);
            const row = await tx.timetable.create({
              data: {
                academicYearId: tt.academicYearId,
                scope: "CLASS",
                classGroupId: classId,
                scopeKey: `CLASS:${classId}`,
                versionLabel,
                status: "PUBLISHED",
                generatedBy: tt.generatedBy,
                parentTimetableId: tt.id,
                checksum: timetableChecksum(lessons.map(toLessonLike)),
                publishedAt: now,
                publishedById: auth.user.id,
              },
            });
            await copyLessons(tx, row.id, tt.academicYearId, lessons);
            publishedIds.push(row.id);
          }
        }
        // the source draft stays a VALIDATED draft (it can be re-published)
      }

      // 6) notifications (Wave 3, Phase H; ADR-024): every ACTIVE teacher of a
      //    published class gets a persistent in-app notification + outbox row
      //    INSIDE this transaction — the publish and its notification can
      //    never become inconsistent. dedupKey = event id (publish + version).
      const publishedTeacherIds = [
        ...new Set(
          [...newByClass.values()]
            .flat()
            .map((l) => l.teacherId)
            .filter((tid): tid is string => tid !== null),
        ),
      ];
      const teacherUsers = await tx.teacher.findMany({
        where: { id: { in: publishedTeacherIds }, status: "ACTIVE" },
        select: { userId: true },
      });
      const teacherUserIds = (
        await tx.user.findMany({
          where: {
            id: { in: teacherUsers.map((t) => t.userId).filter((v): v is string => v !== null) },
            status: "ACTIVE",
          },
          select: { id: true },
        })
      ).map((u) => u.id);
      if (teacherUserIds.length > 0) {
        await notifyUsers(tx, {
          userIds: teacherUserIds,
          category: "TIMETABLE_PUBLISHED",
          titleAr: "تم نشر الجدول الدراسي",
          titleEn: "Timetable published",
          bodyAr: `تم نشر جدولك المحدث (نقاط النشر: ${publishedIds.length}).`,
          bodyEn: `Your updated timetable has been published (published versions: ${publishedIds.length}).`,
          entityType: "timetable",
          entityId: tt.academicYearId,
          dedupKey: `publish:${tt.id}:${now.getTime()}`,
        });
      }

      await auditTx(tx, {
        action: "timetable.publish",
        actorUserId: auth.user.id,
        actorRole: auth.user.role,
        entityType: "timetable",
        entityId: tt.id,
        before: { status: tt.status, versionLabel: tt.versionLabel },
        after: {
          mode,
          publishedIds,
          supersededIds: superseded.map((s) => s.id),
          classes: scopeClassIds.length,
          lessons: mode === "SCHOOL" ? tt.lessons.length : [...newByClass.values()].flat().length,
        },
      });
      return { publishedIds, superseded: superseded.map((s) => s.id) };
    });
  } catch (e) {
    if (e instanceof PublishConflict) {
      return NextResponse.json({ error: e.payload }, { status: e.status });
    }
    throw e;
  }

  // fire-and-forget push dispatch AFTER commit; outbox rows persist on failure
  dispatchOutboxInBackground();

  return NextResponse.json({
    mode,
    publishedIds: result.publishedIds,
    supersededIds: result.superseded,
    classesPublished: scopeClassIds.length,
  });
}

async function copyLessons(
  tx: Parameters<Parameters<typeof db.$transaction>[0]>[0],
  targetTimetableId: string,
  academicYearId: string,
  lessons: Array<{
    assignmentId: string; dayIndex: number; periodIndex: number; length: number;
    roomId: string | null; teacherId: string | null; isLocked: boolean;
  }>,
): Promise<void> {
  const seqByAssignment = new Map<string, number>();
  for (const l of lessons) {
    const seq = seqByAssignment.get(l.assignmentId) ?? 0;
    seqByAssignment.set(l.assignmentId, seq + 1);
    await tx.timetableLesson.create({
      data: {
        timetableId: targetTimetableId,
        assignmentId: l.assignmentId,
        academicYearId,
        dayIndex: l.dayIndex,
        periodIndex: l.periodIndex,
        length: l.length,
        roomId: l.roomId,
        teacherId: l.teacherId,
        isLocked: l.isLocked,
        source: "GENERATED",
        seq,
      },
    });
  }
}
