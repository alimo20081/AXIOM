// AXIOM — liveness/readiness probe. Unauthenticated by design so that
// monitoring (and the sandbox verification) can check the service.
import { NextResponse } from "next/server";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

// Wave 3: single source of truth for the version label (src/lib/version.ts)
import { APP_VERSION } from "@/lib/version";

export async function GET() {
  const started = Date.now();
  let database: "ok" | "error" = "ok";
  let counts: Record<string, number> | null = null;
  try {
    await db.$queryRaw`SELECT 1`;
    const [teachers, subjects, grades, classes, rooms, assignments, users, auditLogs] =
      await Promise.all([
        db.teacher.count(),
        db.subject.count(),
        db.grade.count(),
        db.classGroup.count(),
        db.room.count(),
        db.assignment.count(),
        db.user.count(),
        db.auditLog.count(),
      ]);
    counts = { teachers, subjects, grades, classes, rooms, assignments, users, auditLogs };
  } catch {
    database = "error";
  }
  const healthy = database === "ok";
  return NextResponse.json(
    {
      status: healthy ? "ok" : "degraded",
      service: "axiom",
      version: APP_VERSION,
      checks: { app: "ok", database },
      counts,
      responseMs: Date.now() - started,
      time: new Date().toISOString(),
    },
    { status: healthy ? 200 : 503 },
  );
}
