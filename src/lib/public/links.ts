// AXIOM — public class timetable links (Wave 3, Phase I; ADR-026).
//
// SECURITY MODEL
//  * one link per class; the token is 32 bytes of CSPRNG entropy in
//    base64url (43 chars) — NOT a database id, NOT guessable, NOT sequential;
//  * revocation flips enabled=false (previously issued QR codes stop
//    resolving immediately; the timetable itself is untouched);
//  * regeneration mints a NEW token (old QR codes keep resolving to a clear
//    "no longer available" state, never to another class);
//  * the PUBLIC payload is built by an EXPLICIT WHITELIST serializer
//    (publicTimetablePayload) — never a serialized model with fields removed;
//  * access is rate-limited by IP (shared limiter, in-memory).

import { randomBytes } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { weekdayIndices } from "@/lib/weekdays";

export const PUBLIC_LINK_TOKEN_BYTES = 32;

export function newPublicLinkToken(): string {
  return randomBytes(PUBLIC_LINK_TOKEN_BYTES).toString("base64url");
}

export type PublicLinkView = {
  id: string;
  classGroupId: string;
  classCode: string;
  classNameAr: string;
  classNameEn: string;
  gradeNameAr: string;
  gradeNameEn: string;
  token: string;
  url: string;
  enabled: boolean;
  revokedAt: Date | null;
  expiresAt: Date | null;
  lastRegeneratedAt: Date;
  createdAt: Date;
};

export function publicLinkView(
  link: { id: string; token: string; enabled: boolean; revokedAt: Date | null; expiresAt: Date | null; lastRegeneratedAt: Date; createdAt: Date },
  cls: { id: string; code: string; nameAr: string; nameEn: string },
  grade: { nameAr: string; nameEn: string },
  publicBase: string,
): PublicLinkView {
  return {
    id: link.id,
    classGroupId: cls.id,
    classCode: cls.code,
    classNameAr: cls.nameAr,
    classNameEn: cls.nameEn,
    gradeNameAr: grade.nameAr,
    gradeNameEn: grade.nameEn,
    token: link.token,
    url: `${publicBase}/public/t/${link.token}`,
    enabled: link.enabled,
    revokedAt: link.revokedAt,
    expiresAt: link.expiresAt,
    lastRegeneratedAt: link.lastRegeneratedAt,
    createdAt: link.createdAt,
  };
}

/** Effective link state: usable only when enabled, not revoked, unexpired. */
export function linkIsActive(
  link: { enabled: boolean; revokedAt: Date | null; expiresAt: Date | null },
  now = new Date(),
): boolean {
  if (!link.enabled || link.revokedAt !== null) return false;
  if (link.expiresAt !== null && link.expiresAt.getTime() <= now.getTime()) return false;
  return true;
}

// ─────────────────────────────────────────────────────────────────────────────
// PUBLIC DATA WHITELIST — the ONLY fields a public visitor may ever see.
// Built deliberately field by field; adding a field here is a security
// review decision, never an accident of model serialization.
// ─────────────────────────────────────────────────────────────────────────────

export type PublicPeriod = {
  orderIndex: number;
  nameAr: string;
  nameEn: string;
  startTime: string;
  endTime: string;
  isBreak: boolean;
};

export type PublicLesson = {
  dayIndex: number;
  periodIndex: number;
  length: number;
  subjectNameAr: string;
  subjectNameEn: string;
  subjectColor: string;
  roomCode: string | null;
};

export type PublicTimetablePayload = {
  school: { nameAr: string; nameEn: string };
  academicYear: { name: string };
  grade: { nameAr: string; nameEn: string };
  class: { code: string; nameAr: string; nameEn: string };
  /** school week as day-of-week indices (0=Sunday..6=Saturday) — the page
   *  localizes the display names per its locale */
  weekdayIndices: number[];
  periods: PublicPeriod[];
  lessons: PublicLesson[];
  publishedAt: string | null;
};

export type PublicTimetable = {
  payload: PublicTimetablePayload | null;
  state: "AVAILABLE" | "NO_LINK" | "REVOKED" | "EXPIRED" | "UNPUBLISHED";
};

/** Effective published lessons of ONE class (newest covering PUBLISHED row). */
async function effectiveClassLessons(
  tx: Prisma.TransactionClient,
  classGroupId: string,
): Promise<{ lessons: PublicLesson[]; publishedAt: Date | null }> {
  const cls = await tx.classGroup.findUnique({
    where: { id: classGroupId },
    select: { id: true, gradeId: true, academicYearId: true, archived: true },
  });
  if (!cls || cls.archived) return { lessons: [], publishedAt: null };
  const classes = await tx.classGroup.findMany({
    where: { academicYearId: cls.academicYearId, archived: false },
    select: { id: true, gradeId: true },
  });
  const published = await tx.timetable.findMany({
    where: { academicYearId: cls.academicYearId, status: "PUBLISHED" },
    orderBy: [
      { publishedAt: "desc" },
      { createdAt: "desc" },
      { id: "desc" },
    ],
    include: {
      lessons: {
        // NOTE: TimetableLesson has NO classGroupId — class identity is
        // derived through the assignment (checked in JS below).
        include: { assignment: { select: { subjectId: true, classGroupId: true } } },
      },
    },
  });
  const lessons: PublicLesson[] = [];
  let publishedAt: Date | null = null;
  for (const tt of published) {
    // coverage of this class (SCHOOL / GRADE / CLASS scope) — newest first
    const covered =
      tt.scope === "SCHOOL" ||
      (tt.scope === "GRADE" && tt.gradeId === cls.gradeId) ||
      (tt.scope === "CLASS" && tt.classGroupId === cls.id);
    if (!covered) continue;
    publishedAt = tt.publishedAt;
    const classLessons = tt.lessons.filter((l) => l.assignment.classGroupId === cls.id);
    const subjectIds = [...new Set(classLessons.map((l) => l.assignment.subjectId))];
    const rooms = await tx.room.findMany({ select: { id: true, code: true } });
    const roomCode = new Map(rooms.map((r) => [r.id, r.code]));
    const subjects = await tx.subject.findMany({
      where: { id: { in: subjectIds } },
      select: { id: true, nameAr: true, nameEn: true, color: true },
    });
    const subj = new Map(subjects.map((s) => [s.id, s]));
    for (const l of classLessons) {
      const s = subj.get(l.assignment.subjectId);
      lessons.push({
        dayIndex: l.dayIndex,
        periodIndex: l.periodIndex,
        length: l.length,
        subjectNameAr: s?.nameAr ?? "",
        subjectNameEn: s?.nameEn ?? "",
        subjectColor: s?.color ?? "#64748b",
        roomCode: l.roomId ? roomCode.get(l.roomId) ?? null : null,
      });
    }
    break; // newest covering row wins
  }
  return { lessons, publishedAt };
}

/** Resolve a public token into the whitelisted payload (or an honest state). */
export async function resolvePublicTimetable(
  tx: Prisma.TransactionClient,
  token: string,
): Promise<PublicTimetable> {
  const link = await tx.publicLink.findUnique({
    where: { token },
    include: { classGroup: { include: { grade: true } } },
  });
  if (!link) return { payload: null, state: "NO_LINK" };
  if (!linkIsActive(link)) {
    if (link.revokedAt !== null || !link.enabled) return { payload: null, state: "REVOKED" };
    return { payload: null, state: "EXPIRED" };
  }
  const cls = link.classGroup;
  if (cls.archived) return { payload: null, state: "REVOKED" };

  const { lessons, publishedAt } = await effectiveClassLessons(tx, cls.id);
  if (publishedAt === null) return { payload: null, state: "UNPUBLISHED" };

  const school = await tx.school.findFirst();
  const year = await tx.academicYear.findUnique({ where: { id: cls.academicYearId } });
  const periods = await tx.period.findMany({
    where: { academicYearId: cls.academicYearId },
    orderBy: { orderIndex: "asc" },
  });

  const weekdays = weekdayIndices(school?.weekdaysJson);

  return {
    payload: {
      school: { nameAr: school?.nameAr ?? "", nameEn: school?.nameEn ?? "" },
      academicYear: { name: year?.name ?? "" },
      grade: { nameAr: cls.grade.nameAr, nameEn: cls.grade.nameEn },
      class: { code: cls.code, nameAr: cls.nameAr, nameEn: cls.nameEn },
      weekdayIndices: weekdays,
      periods: periods.map((p) => ({
        orderIndex: p.orderIndex,
        nameAr: p.nameAr,
        nameEn: p.nameEn,
        startTime: p.startTime,
        endTime: p.endTime,
        isBreak: p.kind === "BREAK",
      })),
      lessons,
      publishedAt: publishedAt.toISOString(),
    },
    state: "AVAILABLE",
  };
}
