// AXIOM — revoke the incident-verification sessions (2026-11-28).
// Companion to scripts/incident-sessions.ts: those sessions were minted
// directly in the DB (credentials untouched) for live preview verification;
// this re- every one of them so no verification session outlives the work.
import { PrismaClient } from "@prisma/client";
const db = new PrismaClient();
const revoked = await db.session.updateMany({
  where: { userAgent: "axiom-incident-verification/1.0", revokedAt: null },
  data: { revokedAt: new Date() },
});
console.log("incident verification sessions revoked:", revoked.count);
await db.$disconnect();
