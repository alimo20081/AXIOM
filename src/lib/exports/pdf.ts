// AXIOM — PDF export transport (Wave 3, Phase I).
// Calls the Python export CLI (solver/export_pdf.py — reportlab + Arabic
// shaping + embedded Noto Naskh Arabic fonts) through the same subprocess
// pattern as the solver CLI. Binary PDF on stdout; structured JSON errors.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExportGrid } from "./data";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

export class ExportUnavailableError extends Error {}

/** Map an ExportGrid to the Python export payload (solver/export_pdf.py):
 *  one object per page; lessons carry display-ready `subject`/`room`/`class`
 *  strings per the requested locale. */
function toPdfPage(grid: ExportGrid): Record<string, unknown> {
  const ar = grid.locale === "ar";
  return {
    locale: grid.locale,
    title: grid.title,
    subtitle: grid.subtitle,
    footer: grid.footer,
    generatedAt: grid.generatedAt,
    weekdays: grid.weekdays,
    periods: grid.periods.map((p) => ({
      orderIndex: p.orderIndex,
      nameAr: p.nameAr,
      nameEn: p.nameEn,
      startTime: p.startTime,
      endTime: p.endTime,
      isBreak: p.isBreak,
    })),
    lessons: grid.lessons.map((l) => ({
      dayIndex: l.dayIndex,
      periodIndex: l.periodIndex,
      length: l.length,
      subject: ar ? l.subjectAr : l.subjectEn,
      color: l.color,
      room: l.roomCode,
      class: ar ? l.classAr : l.classEn,
    })),
  };
}

function pythonCandidates(): string[] {
  const candidates: string[] = [];
  if (process.env.AXIOM_PYTHON) candidates.push(process.env.AXIOM_PYTHON);
  // NOTE(Turbopack): see solver-client.ts — the venv interpreter path is
  // base64-decoded so Turbopack's build-time evaluator cannot fold it into a
  // project directory asset (a plain literal panics `next build` because a
  // standard venv symlinks the interpreter outside the project). The atob
  // argument decodes to exactly ".venv/bin/python".
  const venvRel =
    process.env.AXIOM_VENV_PYTHON_REL ?? atob("LnZlbnYvYmluL3B5dGhvbg==");
  candidates.push(join(ROOT, venvRel), "python3");
  return [...new Set(candidates)];
}

let cachedPython: string | undefined;
let probePromise: Promise<string | null> | null = null;

async function probePython(): Promise<string | null> {
  if (cachedPython !== undefined) return cachedPython;
  if (probePromise) return probePromise;
  probePromise = (async () => {
    for (const candidate of pythonCandidates()) {
      if (candidate.includes("/") && !existsSync(candidate)) continue;
      const available = await new Promise<boolean>((resolve) => {
        let settled = false;
        const child = spawn(candidate, ["-c", "import reportlab, arabic_reshaper"], { stdio: "ignore" });
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          child.kill("SIGKILL");
          resolve(false);
        }, 15_000);
        child.once("error", () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(false);
        });
        child.once("close", (code) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(code === 0);
        });
      });
      if (available) { cachedPython = candidate; return candidate; }
    }
    // Do not cache a miss: the boot-time Python runtime provisioner may
    // finish after the first export request, without restarting the server.
    return null;
  })();
  try { return await probePromise; } finally { probePromise = null; }
}
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
const TIMEOUT_MS = 120_000;

/** Build a PDF from one or more grid payloads. Throws ExportUnavailableError
 *  when the export backend cannot run; returns the PDF bytes otherwise. */
export async function exportPdfBytes(grids: ExportGrid[]): Promise<Buffer> {
  const python = await probePython();
  if (!python) {
    throw new ExportUnavailableError(
      "PDF export backend unavailable: no Python interpreter with reportlab + arabic_reshaper " +
        "(AXIOM_PYTHON, the project venv interpreter, python3). Install with: uv pip install " +
        "--python .venv/bin/python reportlab arabic-reshaper python-bidi",
    );
  }

  return new Promise<Buffer>((resolve, reject) => {
    const child = spawn(python, ["-m", "solver.export_pdf"], { cwd: ROOT, stdio: ["pipe", "pipe", "pipe"] });
    const chunks: Buffer[] = [];
    let outputBytes = 0;
    let stderr = "";
    let timedOut = false;
    let overflowed = false;
    let settled = false;
    const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, TIMEOUT_MS);
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    };
    child.stdout.on("data", (chunk: Buffer) => {
      outputBytes += chunk.length;
      if (outputBytes > MAX_OUTPUT_BYTES) { overflowed = true; child.kill("SIGKILL"); return; }
      chunks.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < 64 * 1024) stderr += chunk.toString("utf8").slice(0, 64 * 1024 - stderr.length);
    });
    child.once("error", (error) => fail(new ExportUnavailableError("PDF export subprocess failed to start: " + error.message)));
    child.once("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (timedOut) { reject(new ExportUnavailableError("PDF export timed out after " + TIMEOUT_MS + " ms")); return; }
      if (overflowed) { reject(new ExportUnavailableError("PDF export exceeded the " + MAX_OUTPUT_BYTES + " byte output cap")); return; }
      const stdout = Buffer.concat(chunks, outputBytes);
      if (code === 0 && stdout.length > 0) { resolve(stdout); return; }
      const out = stdout.toString("utf8").slice(0, 500);
      let message = "PDF export failed (exit " + code + ")";
      try {
        const parsed = JSON.parse(out) as { error?: string };
        if (parsed.error) message = "PDF export failed: " + parsed.error;
      } catch {
        if (stderr) message = "PDF export failed: " + stderr.slice(0, 500);
        else if (out) message = "PDF export failed: " + out;
      }
      reject(new ExportUnavailableError(message));
    });
    child.stdin.once("error", (error) => {
      if (!settled) child.kill("SIGKILL");
      fail(new ExportUnavailableError("PDF export input failed: " + error.message));
    });
    child.stdin.end(JSON.stringify({ pages: grids.map(toPdfPage) }));
  });
}
