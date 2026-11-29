// AXIOM — PDF export transport (Wave 3, Phase I).
// Calls the Python export CLI (solver/export_pdf.py — reportlab + Arabic
// shaping + embedded Noto Naskh Arabic fonts) through the same subprocess
// pattern as the solver CLI. Binary PDF on stdout; structured JSON errors.
import { spawn, spawnSync } from "node:child_process";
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

let cachedPython: string | null | undefined;

function pythonCandidates(): string[] {
  const list: string[] = [];
  if (process.env.AXIOM_PYTHON) list.push(process.env.AXIOM_PYTHON);
  list.push(join(ROOT, ".venv", "bin", "python"));
  list.push("python3");
  return list;
}

function probePythonSync(): string | null {
  if (cachedPython !== undefined) return cachedPython;
  for (const candidate of pythonCandidates()) {
    if (candidate.includes("/") && !existsSync(candidate)) continue;
    try {
      const probe = spawnSync(candidate, ["-c", "import reportlab, arabic_reshaper"], { timeout: 15000 });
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

const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
const TIMEOUT_MS = 120_000;

/** Build a PDF from one or more grid payloads. Throws ExportUnavailableError
 *  when the export backend cannot run; returns the PDF bytes otherwise. */
export function exportPdfBytes(grids: ExportGrid[]): Buffer {
  const python = probePythonSync();
  if (!python) {
    throw new ExportUnavailableError(
      "PDF export backend unavailable: no Python interpreter with reportlab + arabic_reshaper " +
        "(AXIOM_PYTHON, .venv/bin/python, python3). Install with: uv pip install --python .venv/bin/python reportlab arabic-reshaper python-bidi",
    );
  }
  const child = spawnSync(
    python,
    ["-m", "solver.export_pdf"],
    {
      cwd: ROOT,
      input: JSON.stringify({ pages: grids.map(toPdfPage) }),
      timeout: TIMEOUT_MS,
      maxBuffer: MAX_OUTPUT_BYTES,
    },
  );
  if (child.error) {
    throw new ExportUnavailableError(`PDF export subprocess failed to start: ${child.error.message}`);
  }
  if (child.status === 0 && child.stdout && child.stdout.length > 0) {
    return child.stdout;
  }
  // structured error: the CLI prints JSON with ok:false on stdout
  const out = (child.stdout ?? Buffer.alloc(0)).toString("utf8").slice(0, 500);
  const err = (child.stderr ?? Buffer.alloc(0)).toString("utf8").slice(0, 500);
  let message = `PDF export failed (exit ${child.status})`;
  try {
    const parsed = JSON.parse(out) as { error?: string };
    if (parsed.error) message = `PDF export failed: ${parsed.error}`;
  } catch {
    if (err) message = `PDF export failed: ${err}`;
    else if (out) message = `PDF export failed: ${out}`;
  }
  throw new ExportUnavailableError(message);
}
