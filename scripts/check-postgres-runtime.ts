import { PrismaClient } from "@prisma/client";

const db = new PrismaClient();

async function main() {
  await db.$queryRaw`SELECT 1`;

  const [schools, teachers, subjects, classes, assignments] = await Promise.all([
    db.school.count(),
    db.teacher.count(),
    db.subject.count(),
    db.classGroup.count(),
    db.assignment.count(),
  ]);

  if (schools !== 1 || teachers !== 18 || subjects !== 10 || classes !== 6 || assignments !== 60) {
    throw new Error(
      `Unexpected PostgreSQL demo seed counts: schools=${schools}, teachers=${teachers}, subjects=${subjects}, classes=${classes}, assignments=${assignments}`,
    );
  }

  const loads = await db.assignment.groupBy({
    by: ["classGroupId"],
    _sum: { weeklyLessonsApproved: true },
  });
  if (loads.length !== 6 || loads.some((row) => row._sum.weeklyLessonsApproved !== 40)) {
    throw new Error(`Every demo class must have exactly 40 weekly periods: ${JSON.stringify(loads)}`);
  }

  const multiSubjectQualifications = await db.teacherQualification.findMany({
    where: { teacher: { code: "T09" } },
    include: { subject: true },
  });
  if (new Set(multiSubjectQualifications.map((row) => row.subject.code)).size < 2) {
    throw new Error("T09 should retain verified qualifications in multiple subjects");
  }

  console.log("PostgreSQL runtime smoke test passed", {
    schools, teachers, subjects, classes, assignments,
    weeklyPeriodsPerClass: loads.map((row) => row._sum.weeklyLessonsApproved),
    t09QualifiedSubjects: multiSubjectQualifications.map((row) => row.subject.code),
  });
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await db.$disconnect();
  });
