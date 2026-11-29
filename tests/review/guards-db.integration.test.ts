// Phase B review — reproduces route-guard + DB-integrity corrections
// (findings SEC2, D1, D2) against the real sandbox database.
// Rollback-safe: mutations run inside $transactions that always throw,
// or are cleaned up in finally blocks.
import { afterAll, describe, expect, test } from "bun:test";
import { db } from "@/lib/db";
import { authenticateRequest, authorizeUser } from "@/lib/route-guards";
import { createSession, revokeSession, SESSION_COOKIE } from "@/lib/auth/session";
import { timetableScopeKey } from "@/lib/validation";

type CookieReq = { cookies: { get(name: string): { value: string } | undefined } };

function reqWithCookie(token?: string) {
  const jar: Record<string, string> = {};
  if (token) jar[SESSION_COOKIE] = token;
  return {
    cookies: { get: (name: string) => (jar[name] ? { value: jar[name] } : undefined) },
  } as unknown as CookieReq as never; // duck-typed NextRequest
}

// created users for guard testing (deleted in afterAll; sessions cascade)
const createdUserIds: string[] = [];

async function makeUser(role: "TEACHER" | "ADMIN" | "SUPER_ADMIN") {
  const suffix = Math.random().toString(36).slice(2, 10);
  const u = await db.user.create({
    data: {
      username: `rvw_${role.toLowerCase()}_${suffix}`,
      role,
      status: "ACTIVE",
      locale: "ar",
      passwordHash: "scrypt$16384$8$1$00$00", // placeholder, never verified here
    },
  });
  createdUserIds.push(u.id);
  return u;
}

afterAll(async () => {
  for (const id of createdUserIds) {
    await db.user.delete({ where: { id } }).catch(() => {});
  }
  await db.$disconnect();
});

describe("route guards apply the RBAC matrix (SEC2: rbac.requirePermission was dead code)", () => {
  test("no cookie → 401 UNAUTHENTICATED", async () => {
    const res = await authenticateRequest(reqWithCookie() as never);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.response.status).toBe(401);
  });

  test("invalid cookie value → 401 (hashed-token lookup fails)", async () => {
    const res = await authenticateRequest(reqWithCookie("totally-invalid-token") as never);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.response.status).toBe(401);
  });

  test("TEACHER session: demands.read.own allowed, academic.read FORBIDDEN (403)", async () => {
    const u = await makeUser("TEACHER");
    const token = await createSession(u.id, "test-ip", "bun-test");
    try {
      const res = await authenticateRequest(reqWithCookie(token) as never);
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.user.role).toBe("TEACHER");
        expect(authorizeUser(res.user, "demands.read.own")).toBeNull();
        const denied = authorizeUser(res.user, "academic.read");
        expect(denied).not.toBeNull();
        expect(denied!.status).toBe(403);
      }
    } finally {
      await revokeSession(token);
    }
  });

  test("SUPER_ADMIN session: academic.read allowed; overview permission wiring", async () => {
    const u = await makeUser("SUPER_ADMIN");
    const token = await createSession(u.id, "test-ip", "bun-test");
    try {
      const res = await authenticateRequest(reqWithCookie(token) as never);
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(authorizeUser(res.user, "academic.read")).toBeNull();
        expect(authorizeUser(res.user, "users.manage")).toBeNull();
      }
    } finally {
      await revokeSession(token);
    }
  });

  test("ADMIN lacks users.manage (matrix holds: 403)", async () => {
    const u = await makeUser("ADMIN");
    const token = await createSession(u.id, "test-ip", "bun-test");
    try {
      const res = await authenticateRequest(reqWithCookie(token) as never);
      expect(res.ok).toBe(true);
      if (res.ok) {
        const denied = authorizeUser(res.user, "users.manage");
        expect(denied).not.toBeNull();
        expect(denied!.status).toBe(403);
      }
    } finally {
      await revokeSession(token);
    }
  });
});

describe("timetable scope uniqueness (D1: NULLs made the old unique constraint dead)", () => {
  test("duplicate CLASS-scope version is REJECTED via scopeKey (old schema accepted it)", async () => {
    let rejected = false;
    await db
      .$transaction(async (tx) => {
        const school = await tx.school.create({
          data: { nameAr: "t", nameEn: "t", code: `rvw-${Date.now()}` },
        });
        const ay = await tx.academicYear.create({
          data: {
            schoolId: school.id, name: "T",
            // distinct dates — the AcademicYear endDate > startDate CHECK
            // (migration 1_integrity) must not mask the assertion under test
            startDate: new Date("2026-09-01"), endDate: new Date("2027-06-01"),
          },
        });
        const grade = await tx.grade.create({
          data: { academicYearId: ay.id, level: 1, nameAr: "g", nameEn: "g", orderIndex: 1 },
        });
        const cls = await tx.classGroup.create({
          data: {
            gradeId: grade.id, code: "1/1", nameAr: "c", nameEn: "c",
            // ADR-014: denormalized year required by the composite FK
            academicYearId: ay.id,
          },
        });
        await tx.timetable.create({
          data: {
            academicYearId: ay.id, scope: "CLASS", classGroupId: cls.id,
            scopeKey: timetableScopeKey("CLASS", null, cls.id), versionLabel: "1.0",
          },
        });
        try {
          // second insert with same scope + label: under the old 5-column
          // unique this SUCCEEDED (gradeId NULL ⇒ rows distinct) — the bug.
          await tx.timetable.create({
            data: {
              academicYearId: ay.id, scope: "CLASS", classGroupId: cls.id,
              scopeKey: timetableScopeKey("CLASS", null, cls.id), versionLabel: "1.0",
            },
          });
        } catch (e) {
          rejected = (e as { code?: string }).code === "P2002";
        }
        throw new Error("rollback"); // always roll the fixture back
      })
      .catch(() => {});
    expect(rejected).toBe(true);
  });
});

describe("referential integrity to School (D2: schoolId had no FK)", () => {
  test("AcademicYear with bogus schoolId is rejected (P2003)", async () => {
    let fkError = false;
    await db
      .$transaction(async (tx) => {
        try {
          await tx.academicYear.create({
            data: {
              schoolId: "nonexistent-school",
              name: "X",
              // distinct dates so ONLY the FK violation is under test
              startDate: new Date("2026-09-01"), endDate: new Date("2027-06-01"),
            },
          });
        } catch (e) {
          fkError = (e as { code?: string }).code === "P2003";
        }
        throw new Error("rollback");
      })
      .catch(() => {});
    expect(fkError).toBe(true);
  });

  test("Room with bogus schoolId is rejected (P2003)", async () => {
    let fkError = false;
    await db
      .$transaction(async (tx) => {
        try {
          await tx.room.create({
            data: { schoolId: "nonexistent-school", code: "RX", nameAr: "r", nameEn: "r" },
          });
        } catch (e) {
          fkError = (e as { code?: string }).code === "P2003";
        }
        throw new Error("rollback");
      })
      .catch(() => {});
    expect(fkError).toBe(true);
  });
});
