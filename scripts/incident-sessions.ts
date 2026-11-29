// AXIOM — incident verification sessions (2026-11-28).
// Creates DB sessions for the three demo roles WITHOUT touching any
// credential (the operator's privately delivered passwords stay untouched).
// Equivalent to a logged-in browser: cookie axiom_session carries this token.
// Verification-only; sessions are revoked by scripts/incident-cleanup.ts.
import { PrismaClient } from "@prisma/client";
import { createHash, randomBytes } from "crypto";
import { writeFileSync } from "fs";

const db = new PrismaClient();
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

const ROLES = ["sysadmin", "principal", "ahmed.t"] as const;

const out: string[] = [];
for (const username of ROLES) {
  const user = await db.user.findFirst({ where: { username } });
  if (!user) throw new Error(`user not found: ${username}`);
  const token = randomBytes(32).toString("base64url");
  await db.session.create({
    data: {
      tokenHash: sha256(token),
      userId: user.id,
      expiresAt: new Date(Date.now() + 2 * 60 * 60 * 1000), // 2h — verification only
      ip: "127.0.0.1",
      userAgent: "axiom-incident-verification/1.0",
    },
  });
  const key = username.replace(/\./g, "_").toUpperCase();
  out.push(`SESSION_${key}=${token}`);
  console.log(`session created: ${username} (${user.role})`);
}
writeFileSync("/tmp/axiom-test-sessions.env", out.join("\n") + "\n", { mode: 0o600 });
console.log("written /tmp/axiom-test-sessions.env");
await db.$disconnect();
