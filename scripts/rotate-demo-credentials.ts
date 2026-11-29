// AXIOM — Wave 3 demo-credential rotation (one-off, NOT committed with secrets).
// Reads new passwords from /tmp/axiom_rotated.env (created by the operator),
// updates the four demo users, verifies each new password verifies, and
// revokes ALL existing sessions so the exposed-cookie window closes.
import { PrismaClient } from "@prisma/client";
import { hashPassword, verifyPassword } from "../src/lib/auth/password";

const db = new PrismaClient();

const envText = await Bun.file("/tmp/axiom_rotated.env").text();
const env: Record<string, string> = {};
for (const line of envText.split("\n")) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m) env[m[1]] = m[2];
}

const users = [
  { username: "sysadmin", key: "SYSADMIN" },
  { username: "principal", key: "PRINCIPAL" },
  { username: "ahmed.t", key: "AHMED_T" },
  { username: "sara.t", key: "SARA_T" },
];

async function main() {
  for (const u of users) {
    const pass = env[`AXIOM_DEMO_PASSWORD_${u.key}`];
    if (!pass || pass.length < 12) throw new Error(`missing/short password for ${u.username}`);
    const user = await db.user.findFirst({ where: { username: u.username } });
    if (!user) throw new Error(`user not found: ${u.username}`);
    if (!(await verifyPassword(pass, user.passwordHash))) {
      await db.user.update({
        where: { id: user.id },
        data: { passwordHash: await hashPassword(pass) },
      });
      console.log(`rotated: ${u.username}`);
    } else {
      console.log(`already current: ${u.username}`);
    }
    const check = await db.user.findFirst({ where: { username: u.username } });
    if (!(await verifyPassword(pass, check!.passwordHash))) throw new Error(`verification failed for ${u.username}`);
  }
  // invalidate every existing session (old cookies die with the old secret)
  const revoked = await db.session.updateMany({
    where: { revokedAt: null },
    data: { revokedAt: new Date() },
  });
  console.log("sessions revoked:", revoked.count);
}

main()
  .catch((e) => { console.error(e); process.exit(1); })
  .finally(() => db.$disconnect());
