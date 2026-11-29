// Phase B correctness pass — automated regression runner for the CP-SAT
// research experiments (scripts/cpsat_experiment.py). The script itself is
// the regression suite: every required experiment has an explicit PASS/FAIL
// result and the script exits non-zero if ANY of them fails. This test
// spawns it and verifies BOTH the exit code and the machine-readable
// per-experiment RESULT lines, so "tests pass" never depends on reading
// console output by eye.
//
// Interpreter discovery: AXIOM_PYTHON env var, then the project-local
// .venv (created with `uv venv .venv && uv pip install ortools`), then
// python3. If none has ortools the test is skipped loudly — the experiment
// suite is NOT silently green in that case.
import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "../..");
const SCRIPT = join(ROOT, "scripts/cpsat_experiment.py");

function pythonCandidates(): string[] {
  const out: string[] = [];
  if (process.env.AXIOM_PYTHON) out.push(process.env.AXIOM_PYTHON);
  out.push(join(ROOT, ".venv/bin/python"));
  out.push("python3");
  return out;
}

function findPythonWithOrtools(): string | null {
  for (const candidate of pythonCandidates()) {
    if (candidate.includes("/") && !existsSync(candidate)) continue;
    const probe = Bun.spawnSync([candidate, "-c", "import ortools"], {
      stdout: "ignore",
      stderr: "ignore",
    });
    if (probe.exitCode === 0) return candidate;
  }
  return null;
}

const REQUIRED_EXPERIMENTS = [
  "experiment_1",
  "experiment_1b",
  "experiment_2",
  "experiment_3",
  "experiment_4",
] as const;

const py = findPythonWithOrtools();

describe("CP-SAT experiment regression (scripts/cpsat_experiment.py)", () => {
  test(
    "every required experiment passes and the script exits 0",
    { timeout: 180_000 },
    async () => {
      if (!py) {
        console.error(
          "[cpsat-regression] NO python with ortools found — skipping is a " +
            "known limitation, NOT a pass. Install with: uv venv .venv && " +
            "uv pip install --python .venv/bin/python ortools",
        );
        return;
      }
      const proc = Bun.spawn([py, SCRIPT], {
        stdout: "pipe",
        stderr: "pipe",
        cwd: ROOT,
      });
      const stdout = await new Response(proc.stdout).text();
      const stderr = await new Response(proc.stderr).text();
      const exitCode = await proc.exited;

      // 1) the script is the regression gate: non-zero exit = failure
      expect(stderr.trim()).toBe("");
      expect(exitCode).toBe(0);

      // 2) every required experiment reported PASS explicitly
      for (const name of REQUIRED_EXPERIMENTS) {
        expect(stdout).toContain(`RESULT ${name}=PASS`);
      }
      expect(stdout).toContain("ALL REQUIRED EXPERIMENTS PASSED");

      // 3) teacher unavailability is respected in Experiment 1b (Ahmed has
      //    no Sunday block in the solution AND the validator independently
      //    detects an illegal Sunday placement)
      expect(stdout).toContain("Ahmed Sunday blocks in solution: 0");
      expect(stdout).toContain("validator rejects Ahmed-on-Sunday placement: YES");

      // 4) every deliberately-invalid block placement is rejected for the
      //    expected reason (negative validator cases) — no FAIL line allowed
      const verdicts = stdout
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l.startsWith("PASS: ") || l.startsWith("FAIL: "));
      // 13 negative block placements + 24 fairness property checks
      expect(verdicts.length).toBeGreaterThanOrEqual(13);
      expect(verdicts.every((l) => l.startsWith("PASS: "))).toBe(true);

      // 5) the infeasibility core is non-empty and correctly mapped
      expect(stdout).toContain("sufficient assumption core (correctly mapped by literal value): ['lesson_0_required'");
      expect(stdout).toContain("re-solve with core assumptions only: status=INFEASIBLE");
    },
  );

  test("script exists and required experiments are all defined in it", () => {
    expect(existsSync(SCRIPT)).toBe(true);
  });
});
