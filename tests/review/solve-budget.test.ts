// 2026-11-28 incident — solve time budget regression suite.
//
// Reproduces the class: POST /api/solver/runs behind the preview gateway
// (~60s proxy request timeout) accepted budgets the gateway could not
// deliver (60/120s in the UI selector). The solve completed server-side and
// persisted a draft, but the browser received the gateway's 502 →
// "حدث خطأ غير متوقع" → the admin retried and accumulated confusing drafts.
//
// The fix: deployment-aware clamping BEFORE solving (effectiveSolveBudget,
// AXIOM_SOLVE_TIME_CAP; default 600s keeps self-hosted semantics) plus a UI
// selector that only offers deliverable budgets (15/30/45).
import { describe, expect, test } from "bun:test";
import {
  DEFAULT_SOLVE_TIME_CAP_SECONDS,
  effectiveSolveBudget,
  solveTimeCap,
} from "@/lib/scheduling/solver-client";
import { readFileSync } from "node:fs";

describe("solve time budget — deployment-aware cap", () => {
  test("unset/invalid cap falls back to the self-hosted default (600s, unchanged semantics)", () => {
    expect(solveTimeCap({})).toBe(DEFAULT_SOLVE_TIME_CAP_SECONDS);
    expect(solveTimeCap({ AXIOM_SOLVE_TIME_CAP: "not-a-number" })).toBe(600);
    expect(solveTimeCap({ AXIOM_SOLVE_TIME_CAP: "4" })).toBe(600); // below minimum 5
    expect(solveTimeCap({ AXIOM_SOLVE_TIME_CAP: "100000" })).toBe(600); // above schema max
    expect(solveTimeCap({ AXIOM_SOLVE_TIME_CAP: "0" })).toBe(600);
    expect(solveTimeCap({ AXIOM_SOLVE_TIME_CAP: "" })).toBe(600);
  });

  test("configured cap is honored and floored to whole seconds", () => {
    expect(solveTimeCap({ AXIOM_SOLVE_TIME_CAP: "45" })).toBe(45);
    expect(solveTimeCap({ AXIOM_SOLVE_TIME_CAP: "45.9" })).toBe(45);
    expect(solveTimeCap({ AXIOM_SOLVE_TIME_CAP: "5" })).toBe(5);
    expect(solveTimeCap({ AXIOM_SOLVE_TIME_CAP: "600" })).toBe(600);
  });

  test("requested budgets are clamped to the deployment cap (the incident)", () => {
    // gateway-fronted deployment with a 45s cap:
    expect(effectiveSolveBudget(120, { AXIOM_SOLVE_TIME_CAP: "45" })).toBe(45);
    expect(effectiveSolveBudget(60, { AXIOM_SOLVE_TIME_CAP: "45" })).toBe(45);
    // deliverable budgets pass through untouched:
    expect(effectiveSolveBudget(15, { AXIOM_SOLVE_TIME_CAP: "45" })).toBe(15);
    expect(effectiveSolveBudget(30, { AXIOM_SOLVE_TIME_CAP: "45" })).toBe(30);
  });

  test("undefined request keeps the route's historical 60s default, still capped", () => {
    expect(effectiveSolveBudget(undefined, {})).toBe(60); // self-hosted, no cap configured
    expect(effectiveSolveBudget(undefined, { AXIOM_SOLVE_TIME_CAP: "45" })).toBe(45);
  });

  test("fractional/zero/negative requests normalize to a whole second ≥ 1", () => {
    expect(effectiveSolveBudget(29.9, {})).toBe(29);
    expect(effectiveSolveBudget(0, {})).toBe(1);
    expect(effectiveSolveBudget(-5, {})).toBe(1);
  });

  test("the UI selector only offers budgets deliverable through the gateway", () => {
    // Measured 2026-11-28 through the preview gateway: total request 25.6s
    // delivered; 30.7s+ returned 502 to the browser. The solve budget must
    // keep the TOTAL request (solve + dataset build + transport) below that
    // line, so every offered budget is ≤ 20s.
    const solverSection = readFileSync("src/components/axiom/sections/solver.tsx", "utf8");
    const m = solverSection.match(/\{\[(["'\d,\s]+)\]\.map/);
    expect(m).not.toBeNull();
    const options = (m![1].match(/\d+/g) ?? []).map(Number);
    expect(options.length).toBeGreaterThan(0);
    for (const budget of options) {
      expect(budget).toBeLessThanOrEqual(20); // fits under the ~30s gateway cutoff
    }
    expect(options).toContain(15); // the default budget
    // the UI's fallback default and initial state match the selector's values
    expect(solverSection).toMatch(/parseInt\(timeBudget, 10\) \|\| 15/);
    expect(solverSection).toMatch(/useState\("15"\)/);
  });
});
