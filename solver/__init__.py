"""AXIOM — CP-SAT solver package (Phase E, Wave 2).

Service boundary contract (ADR-003 + ADR-020): the Next.js application builds
a scheduling DATASET (src/lib/scheduling/dataset.ts is the normative builder)
and exchanges JSON with this package over a process boundary — either HTTP
(solver/service.py, FastAPI) or stdin/stdout (solver/cli.py). The web app
never embeds OR-Tools.

Module map:
  contract     — JSON contract types + strict parsing (mirror of dataset.ts)
  diagnostics  — pre-solve dataset diagnostics (defense in depth: the TS
                 builder runs the same checks first)
  validator    — INDEPENDENT post-solve validator (imports NO ortools,
                 receives ONLY dataset + placements — never the model)
  model        — CP-SAT model construction (hard constraints as model
                 constraints, soft constraints as integer penalties)
  explain      — infeasibility explanation via sufficient assumption cores
  solve        — lexicographic orchestration (L0 feasibility → L1 fairness
                 → L2 total penalty) + independent validation gate
  cli          — stdin/stdout JSON transport
  service      — FastAPI HTTP transport (production)
"""
