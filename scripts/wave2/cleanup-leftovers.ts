// One-off: remove leftover W2 fixture rows from earlier failed test runs
// (children first). Identifies rows by the W2 code/name patterns.
import { db } from "../../src/lib/db";
async function main() {
  const subjects = await db.subject.findMany({ where: { code: { startsWith: "W2S-" } } });
  const teachers = await db.teacher.findMany({ where: { OR: [{ code: { startsWith: "W2T-" } }, { code: { startsWith: "W2U-" } }] } });
  const classes = await db.classGroup.findMany({ where: { OR: [{ code: { startsWith: "W2A-" } }, { code: { startsWith: "W2B-" } }] } });
  const tIds = teachers.map(t => t.id); const sIds = subjects.map(s => s.id); const cIds = classes.map(c => c.id);
  console.log(`leftovers: ${tIds.length} teachers, ${sIds.length} subjects, ${cIds.length} classes`);
  if (tIds.length === 0 && sIds.length === 0 && cIds.length === 0) return;
  const lessons = await db.timetableLesson.deleteMany({ where: { assignment: { teacherId: { in: tIds } } } });
  const tts = await db.timetable.deleteMany({ where: { OR: [{ classGroupId: { in: cIds } }, { versionLabel: { startsWith: "w2-" } }] } });
  const items = await db.demandItem.deleteMany({ where: { demand: { teacherId: { in: tIds } } } });
  const demands = await db.teacherDemand.deleteMany({ where: { teacherId: { in: tIds } } });
  const asg = await db.assignment.deleteMany({ where: { teacherId: { in: tIds } } });
  const quals = await db.teacherQualification.deleteMany({ where: { teacherId: { in: tIds } } });
  const excs = await db.constraintException.deleteMany({ where: { constraint: { nameEn: { in: ["W2 weekly cap", "W2 mandatory room"] } } } });
  const cons = await db.adminConstraint.deleteMany({ where: { OR: [{ nameEn: "W2 weekly cap" }, { nameEn: "W2 mandatory room" }] } });
  const tch = await db.teacher.deleteMany({ where: { id: { in: tIds } } });
  const usr = await db.user.deleteMany({ where: { username: { startsWith: "w2_user_" } } });
  const cls = await db.classGroup.deleteMany({ where: { id: { in: cIds } } });
  const sub = await db.subject.deleteMany({ where: { id: { in: sIds } } });
  console.log({ lessons, tts, items, demands, asg, quals, cons, tch, usr, cls, sub });
}
main().finally(() => db.$disconnect());
