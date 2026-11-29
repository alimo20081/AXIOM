// Export the solver dataset for the current academic year to JSON
// (development/benchmark tool; the production flow builds the dataset
// in-process inside the API route).
import { writeFileSync } from "node:fs";
import { db } from "../../src/lib/db";
import { buildSolverDataset } from "../../src/lib/scheduling/dataset";
async function main() {
  const year = await db.academicYear.findFirstOrThrow({ where: { isCurrent: true } });
  const { dataset, errors, warnings } = await buildSolverDataset({ academicYearId: year.id });
  if (errors.length > 0) { console.error("DATASET ERRORS:", JSON.stringify(errors, null, 2)); process.exit(1); }
  const out = process.argv[2] ?? "/tmp/axiom-dataset.json";
  writeFileSync(out, JSON.stringify({ dataset, options: { workers: 8, seed: 1, maxTimeSeconds: 60 } }));
  console.log(`dataset written to ${out} (${dataset.assignments.length} assignments)`);
  if (warnings.length) console.log("warnings:", JSON.stringify(warnings));
}
main().finally(() => db.$disconnect());
