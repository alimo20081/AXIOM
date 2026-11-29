// One-off: remove leftover Phase E test artifacts from failed test runs
// (draft timetables + their lessons + solver runs + test users/audit rows).
import { db } from "../../src/lib/db";
async function main() {
  const year = await db.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
  const tts = await db.timetable.findMany({
    where: { academicYearId: year.id, status: "DRAFT", scope: "SCHOOL" },
    orderBy: { createdAt: "desc" },
  });
  console.log(`leftover drafts: ${tts.length}`);
  for (const tt of tts) {
    await db.timetableLesson.deleteMany({ where: { timetableId: tt.id } });
    await db.solverRun.updateMany({ where: { timetableId: tt.id }, data: { timetableId: null } });
    await db.timetable.updateMany({ where: { parentTimetableId: tt.id }, data: { parentTimetableId: null } });
    await db.timetable.delete({ where: { id: tt.id } });
  }
  const orphans = await db.solverRun.deleteMany({ where: { academicYearId: year.id } });
  const users = await db.user.deleteMany({ where: { username: { startsWith: "w2e_" } } });
  const audits = await db.auditLog.deleteMany({ where: { action: "solver.run" } });
  const sessions = await db.session.deleteMany({ where: { user: { username: { startsWith: "w2e_" } } } });
  console.log({ orphans, users, audits, sessions });
}
main().finally(() => db.$disconnect());
