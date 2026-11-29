// Development helper: generate one draft (small budget) — mirrors the API route.
import { buildSolverDataset } from "../../src/lib/scheduling/dataset";
import { solveTimetable } from "../../src/lib/scheduling/solver-client";
import { placementsToLessons, createDraftTimetable } from "../../src/lib/scheduling/versioning";
import { db } from "../../src/lib/db";
async function main() {
  const year = await db.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
  const { dataset, errors } = await buildSolverDataset({ academicYearId: year.id });
  if (errors.length) { console.error("dataset errors", errors); process.exit(1); }
  const { result } = await solveTimetable(dataset, { maxTimeSeconds: 20 });
  console.log("status:", result.status, "validated:", result.validation.passed);
  if (result.status !== "OPTIMAL" && result.status !== "FEASIBLE") process.exit(1);
  const assignments = await db.assignment.findMany({ where: { academicYearId: year.id, status: "ACTIVE" } });
  const lessons = placementsToLessons(result.placements, new Map(assignments.map((a) => [a.id, a])), dataset.locks, "SOLVER");
  const tt = await createDraftTimetable(db as never, { academicYearId: year.id, lessons, generatedBy: "SOLVER" });
  console.log("draft created:", tt.id, tt.versionLabel, "lessons:", tt.lessons.length);
}
main().finally(() => db.$disconnect());
