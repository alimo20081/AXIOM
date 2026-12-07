// AXIOM — solver service client (Phase E; ADR-003 realized).
//
// ONE contract, TWO transports behind one function:
//   1. HTTP  → the FastAPI service (AXIOM_SOLVER_URL) — the production
//      transport (python -m solver.service);
//   2. subprocess → `<project .venv>/bin/python -m solver.cli` (stdin/stdout JSON) —
//      the sandbox/test transport; no daemon process can persist here, and
//      spawning a separate Python process still respects the boundary that
//      the web app never embeds OR-Tools.
//
// Python discovery mirrors tests/review/cpsat-regression.test.ts:
// AXIOM_PYTHON → the project venv interpreter → python3 (probed for ortools).
// The transport actually used is reported back so SolverRun records reality.

import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { RegenScope, SolverDataset } from "@/lib/scheduling/dataset";

export type SolverOptions = {
  workers?: number;
  seed?: number;
  maxTimeSeconds?: number;
  hints?: Array<{
    assignmentId: string;
    dayIndex: number;
    periodIndex: number;
    length: number;
    roomId: string | null;
  }>;
};

export type SolverPlacement = {
  assignmentId: string;
  dayIndex: number;
  periodIndex: number;
  length: number;
  roomId: string | null;
};

export type SolverValidation = {
  passed: boolean;
  errors: Array<{ code: string; message: string; entityIds?: string[] }>;
  warnings: Array<{ code: string; message: string; entityIds?: string[] }>;
};

export type SolverExplanationElement = {
  id: string;
  type: string;
  kind?: string;
  messageEn: string;
  messageAr: string | null;
  entityIds: string[];
};

export type SolverExplanation = {
  kind: string;
  sufficientCore: string[];
  elements: SolverExplanationElement[];
  summaryEn: string;
  summaryAr: string | null;
  note?: string;
};

export type SolverObjective = {
  fairnessM: number | null;
  fairnessScale: number | null;
  totalPenalty: number | null;
  phaseStatuses: Record<string, string>;
  prefPenaltyByTeacher: Record<string, number> | null;
};

export type SolverResult = {
  status: "OPTIMAL" | "FEASIBLE" | "INFEASIBLE" | "UNKNOWN" | "ERROR";
  placements: SolverPlacement[];
  validation: SolverValidation;
  objective: SolverObjective | null;
  explanation: SolverExplanation | null;
  datasetWarnings: Array<{ code: string; message: string; entityIds?: string[] }>;
  meta: {
    ortoolsVersion: string | null;
    workers: number;
    seed: number;
    maxTimeSeconds: number;
    phaseLimits?: Record<string, number>;
    wallTimeMs: number;
    statusDetail: string;
    phaseStatuses?: Record<string, string>;
    hintsAdded?: number;
  };
};

export type SolveCall = {
  dataset: SolverDataset;
  options: SolverOptions;
};

export class SolverUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SolverUnavailableError";
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Solve time budget (2026-11-28 incident fix).
//
// The POST /api/solver/runs route is SYNCHRONOUS: the browser waits for the
// solve. Self-hosted deployments can afford long budgets (schema cap 600s).
// BUT when the app is served behind a reverse proxy with its own request
// timeout (the preview gateway cuts connections at ~60s), a budget ≥ that
// timeout returns 502 to the USER even though the solve completes and the
// draft is persisted server-side — the admin sees "حدث خطأ غير متوقع",
// retries, and accumulates confusing drafts.
//
// Deployment-aware cap: AXIOM_SOLVE_TIME_CAP (seconds, 5..600, default 600
// = unchanged self-hosted behavior). Behind a ~60s gateway, set it to ~45.
// The effective budget is clamped SERVER-SIDE and reported back in the
// response meta, so a budget the deployment cannot deliver is never
// silently accepted as if it were.
// ─────────────────────────────────────────────────────────────────────────────

export const DEFAULT_SOLVE_TIME_CAP_SECONDS = 600;

export function solveTimeCap(env: Record<string, string | undefined> = process.env): number {
  const v = Number(env.AXIOM_SOLVE_TIME_CAP);
  if (Number.isFinite(v) && v >= 5 && v <= DEFAULT_SOLVE_TIME_CAP_SECONDS) {
    return Math.floor(v);
  }
  return DEFAULT_SOLVE_TIME_CAP_SECONDS;
}

/** Clamp a requested budget to the deployment cap (default request budget:
 * 60s — the route's historical default). Always a whole second ≥ 1. */
export function effectiveSolveBudget(
  requested: number | undefined,
  env: Record<string, string | undefined> = process.env,
): number {
  const base = requested === undefined ? 60 : requested;
  return Math.min(Math.max(1, Math.floor(base)), solveTimeCap(env));
}

const ROOT = process.cwd();

function pythonCandidates(): string[] {
  const out: string[] = [];
  if (process.env.AXIOM_PYTHON) out.push(process.env.AXIOM_PYTHON);
  // NOTE(Turbopack): the venv interpreter path is base64-decoded at runtime
  // on purpose. A plain ".venv/bin/python" literal — even behind an env-var
  // fallback — is constant-folded by Turbopack's build-time evaluator into
  // a project directory asset, and `next build` then panics with "Symlink
  // .venv/bin/python is invalid, it points out of the filesystem root"
  // because a standard venv always symlinks the interpreter outside the
  // project (CI hostedtoolcache, uv-managed pythons). The atob argument
  // decodes to exactly ".venv/bin/python".
  const venvRel =
    process.env.AXIOM_VENV_PYTHON_REL ?? atob("LnZlbnYvYmluL3B5dGhvbg==");
  out.push(join(ROOT, venvRel));
  out.push("python3");
  return out;
}

let cachedPython: string | null | undefined;

function probePythonSync(): string | null {
  if (cachedPython !== undefined) return cachedPython;
  for (const candidate of pythonCandidates()) {
    if (candidate.includes("/") && !existsSync(candidate)) continue;
    try {
      const probe = spawnSync(candidate, ["-c", "import ortools"], { timeout: 15000 });
      if (probe.status === 0) {
        cachedPython = candidate;
        return candidate;
      }
    } catch {
      // keep probing
    }
  }
  cachedPython = null;
  return null;
}

async function solveViaHttp(url: string, payload: unknown, timeoutMs: number): Promise<SolverResult> {
  const controller = new AbortController();
  // audit D20: the AbortController was created but NEVER aborted — a stalled
  // service hung the request forever. Wire the timeout and clear it.
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
  } catch (e) {
    clearTimeout(timer);
    throw new SolverUnavailableError(
      `solver service unreachable: ${e instanceof Error ? e.message : String(e)} (timeout ${timeoutMs} ms)`,
    );
  }
  if (!res.ok && res.status !== 422 && res.status !== 500) {
    clearTimeout(timer);
    throw new SolverUnavailableError(`solver service HTTP ${res.status}`);
  }
  // audit D23: a 500 (or 422) that does not parse as our contract (e.g. a
  // proxy error page) must surface as TRANSPORT failure — never crash, and
  // never silently misinterpret. The subprocess transport re-runs the solve
  // honestly; if the failure is genuine it reproduces there with a
  // structured ERROR result.
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    clearTimeout(timer);
    throw new SolverUnavailableError(
      `solver service HTTP ${res.status} returned an unparseable body (not JSON)`,
    );
  }
  clearTimeout(timer);
  const result = body as SolverResult;
  if (
    typeof result !== "object" || result === null ||
    !["OPTIMAL", "FEASIBLE", "INFEASIBLE", "UNKNOWN", "ERROR"].includes(result.status) ||
    typeof result.validation?.passed !== "boolean" ||
    !Array.isArray(result.placements)
  ) {
    throw new SolverUnavailableError(
      `solver service HTTP ${res.status} returned a body that does not match the solver contract`,
    );
  }
  return result;
}

/** POST a validation request and parse the validation-specific response.
 * The /validate endpoint intentionally returns {passed, errors, warnings},
 * not the solve-result envelope used by /solve. */
async function validateViaHttp(url: string, payload: unknown, timeoutMs: number): Promise<ValidateReport> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
  } catch (e) {
    clearTimeout(timer);
    throw new SolverUnavailableError(
      `solver validation service unreachable: ${e instanceof Error ? e.message : String(e)} (timeout ${timeoutMs} ms)`,
    );
  }
  if (!res.ok && res.status !== 422 && res.status !== 500) {
    clearTimeout(timer);
    throw new SolverUnavailableError(`solver validation service HTTP ${res.status}`);
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    clearTimeout(timer);
    throw new SolverUnavailableError(
      `solver validation service HTTP ${res.status} returned an unparseable body (not JSON)`,
    );
  }
  clearTimeout(timer);
  if (
    typeof body === "object" && body !== null &&
    typeof (body as ValidateReport).passed === "boolean" &&
    Array.isArray((body as ValidateReport).errors) &&
    Array.isArray((body as ValidateReport).warnings)
  ) {
    return body as ValidateReport;
  }
  // Compatibility with older service builds that wrap validation errors in
  // the general solve-result envelope.
  const result = body as { status?: string; validation?: ValidateReport };
  if (
    result.status === "ERROR" && result.validation &&
    typeof result.validation.passed === "boolean" &&
    Array.isArray(result.validation.errors) &&
    Array.isArray(result.validation.warnings)
  ) {
    return result.validation;
  }
  throw new SolverUnavailableError(
    `solver validation service HTTP ${res.status} returned a body that does not match the validation contract`,
  );
}

/** Hard cap on subprocess output accumulation (audit D22): a misbehaving
 *  child must never OOM the web process. 32 MB is orders of magnitude above
 *  any legitimate timetable result. */
const MAX_SUBPROCESS_OUTPUT_BYTES = 32 * 1024 * 1024;

function solveViaSubprocess(
  payload: unknown,
  hardTimeoutMs: number,
  args: string[] = [],
): Promise<SolverResult> {
  return new Promise<SolverResult>((resolve, reject) => {
    const python = probePythonSync();
    if (!python) {
      reject(
        new SolverUnavailableError(
          "No Python interpreter with OR-Tools found (AXIOM_PYTHON, the project " +
            "venv interpreter, python3). Install with: uv venv .venv && " +
            "uv pip install --python .venv/bin/python ortools",
        ),
      );
      return;
    }
    const child = spawn(python, ["-m", "solver.cli", ...args], {
      cwd: ROOT,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    let overflowed = false;
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new SolverUnavailableError(`solver subprocess timed out after ${hardTimeoutMs} ms`));
    }, hardTimeoutMs);
    child.stdout.on("data", (d) => {
      if (out.length + d.length > MAX_SUBPROCESS_OUTPUT_BYTES) {
        overflowed = true;
        child.kill("SIGKILL");
        return;
      }
      out += d.toString();
    });
    child.stderr.on("data", (d) => {
      if (err.length < 64 * 1024) err += d.toString().slice(0, 64 * 1024 - err.length);
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(new SolverUnavailableError(`solver subprocess failed to start: ${e.message}`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (overflowed) {
        reject(new SolverUnavailableError(
          `solver subprocess exceeded the ${MAX_SUBPROCESS_OUTPUT_BYTES} byte output cap (killed)`,
        ));
        return;
      }
      if (!out.trim()) {
        reject(new SolverUnavailableError(`solver subprocess produced no output (exit ${code}); stderr: ${err.slice(0, 4000)}`));
        return;
      }
      try {
        resolve(JSON.parse(out) as SolverResult);
      } catch {
        reject(new SolverUnavailableError(`solver subprocess returned invalid JSON; stderr: ${err.slice(0, 4000)}`));
      }
    });
    child.stdin.write(JSON.stringify(payload));
    child.stdin.end();
  });
}

/** Normalize AXIOM_SOLVER_URL to the service BASE url: accept either the
 *  base (http://host:8001) or the full solve endpoint (.../solve) and
 *  derive both endpoints from it (audit D21 — the old code posted solve to
 *  the raw URL but appended /validate to it, so one of the two always 404’d
 *  into the subprocess fallback). */
function solverBaseUrls(): { solve: string; validate: string } | null {
  const raw = process.env.AXIOM_SOLVER_URL;
  if (!raw) return null;
  const base = raw.replace(/\/+$/, "").replace(/\/solve$/, "");
  return { solve: `${base}/solve`, validate: `${base}/validate` };
}

/** Solve through the service boundary. HTTP first (AXIOM_SOLVER_URL), then
 *  subprocess. Records which transport ran in the result meta for audits. */
export async function solveTimetable(
  dataset: SolverDataset,
  options: SolverOptions,
): Promise<{ result: SolverResult; transport: "http" | "subprocess" }> {
  const payload = {
    dataset,
    options: {
      workers: options.workers ?? 8,
      seed: options.seed ?? 1,
      maxTimeSeconds: options.maxTimeSeconds ?? 60,
      ...(options.hints ? { hints: options.hints } : {}),
    },
  };
  const urls = solverBaseUrls();
  if (urls) {
    const httpTimeoutMs = (options.maxTimeSeconds ?? 60) * 1000 + 60_000;
    try {
      const result = await solveViaHttp(urls.solve, payload, httpTimeoutMs);
      return { result, transport: "http" };
    } catch (e) {
      if (!(e instanceof SolverUnavailableError)) throw e;
      // fall through to the subprocess transport
    }
  }
  const hardTimeoutMs = (options.maxTimeSeconds ?? 60) * 1000 + 60_000;
  const result = await solveViaSubprocess(payload, hardTimeoutMs, []);
  return { result, transport: "subprocess" };
}

export type ValidateReport = {
  passed: boolean;
  errors: Array<{ code: string; message: string; entityIds?: string[] }>;
  warnings: Array<{ code: string; message: string; entityIds?: string[] }>;
};

/** Validate a GIVEN placement set through the service boundary (no solve, no
 *  model — the editor's preview/save gate; E3 independence preserved). */
export async function solveTransportValidate(
  dataset: SolverDataset,
  placements: Array<{
    assignmentId: string;
    dayIndex: number;
    periodIndex: number;
    length: number;
    roomId?: string | null;
  }>,
): Promise<ValidateReport | null> {
  const payload = { dataset, placements };
  const urls = solverBaseUrls();
  if (urls) {
    try {
      return await validateViaHttp(urls.validate, payload, 120_000);
    } catch {
      // fall through to the subprocess transport
    }
  }
  try {
    const out = await solveViaSubprocess(payload, 120_000, ["validate"]);
    return out as unknown as ValidateReport;
  } catch {
    // transport unavailable: report as an error, never as silently passed
    return {
      passed: false,
      errors: [
        {
          code: "VALIDATOR_UNAVAILABLE",
          message: "The independent validator service is unreachable — validation could not run.",
        },
      ],
      warnings: [],
    };
  }
}

/** Re-exported for the API routes' scope parsing. */
export type { RegenScope };
