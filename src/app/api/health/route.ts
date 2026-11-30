// AXIOM — minimal unauthenticated liveness/readiness probe.
// Detailed database inventory is intentionally not exposed publicly.
import { NextResponse } from "next/server";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

// Wave 3: single source of truth for the version label (src/lib/version.ts)
import { APP_VERSION } from "@/lib/version";

export async function GET() {
  const started = Date.now();
  let database: "ok" | "error" = "ok";
  try {
    await db.$queryRaw`SELECT 1`;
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
      responseMs: Date.now() - started,
      time: new Date().toISOString(),
    },
    { status: healthy ? 200 : 503 },
  );
}
