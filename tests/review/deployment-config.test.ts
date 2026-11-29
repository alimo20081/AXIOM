// 2026-11-28 incident — deployment configuration regression suite.
//
// The release-blocking incident was NOT a code defect: every browser
// mutation returned 403 CSRF_ORIGIN_MISMATCH because the sandbox platform
// rewrites .env on every boot (verified: /start.sh line "echo
// DATABASE_URL=... > .env"), which silently dropped the deployment's
// AXIOM_TRUSTED_ORIGINS. The Python solver/PDF runtime (.venv) is likewise
// excluded from the project archive and vanished with the first recycle.
//
// The fix moved deployment configuration to durable artifacts:
//   * .env.local — restored with the project archive, never overwritten by
//     the platform, git-ignored;
//   * scripts/ensure-python-runtime.sh — idempotent .venv self-heal, hooked
//     into the platform's boot via the package.json `dev` script.
//
// This suite locks those artifacts in place so the incident class cannot
// silently regress on the next recycle.
import { describe, expect, test } from "bun:test";
import { existsSync, statSync, readFileSync } from "node:fs";

const PREVIEW_ORIGIN = "https://preview-chat-bfc30c49-bfa9-4ce7-9696-ff99fbca2d4f.space-z.ai";

function envLocal(): Record<string, string> {
  const map: Record<string, string> = {};
  if (!existsSync(".env.local")) return map;
  for (const line of readFileSync(".env.local", "utf8").split("\n")) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m && !line.trim().startsWith("#")) map[m[1]] = m[2].trim();
  }
  return map;
}

describe("incident 2026-11-28 — durable deployment configuration", () => {
  test(".env.local exists with the CSRF origin allowlist (the all-mutations-403 fix)", () => {
    const env = envLocal();
    expect(existsSync(".env.local")).toBe(true);
    const origins = env.AXIOM_TRUSTED_ORIGINS ?? "";
    expect(origins.length).toBeGreaterThan(0);
    // every entry must be an absolute origin
    for (const entry of origins.split(",").map((s) => s.trim()).filter(Boolean)) {
      expect(() => new URL(entry)).not.toThrow();
      expect(entry).toMatch(/^https?:\/\//);
    }
    // the deployment's actual public origin must be allow-listed
    expect(origins).toContain(PREVIEW_ORIGIN);
  });

  test(".env.local sets the public base URL used by QR/public links", () => {
    const env = envLocal();
    expect(env.AXIOM_PUBLIC_BASE_URL).toBe(PREVIEW_ORIGIN);
  });

  test(".env.local clamps synchronous solves under the ~30s gateway cutoff", () => {
    const cap = Number(envLocal().AXIOM_SOLVE_TIME_CAP);
    expect(Number.isFinite(cap)).toBe(true);
    expect(cap).toBeGreaterThanOrEqual(5);
    expect(cap).toBeLessThanOrEqual(25); // measured: 25.6s total → delivered; 30.7s+ → 502
  });

  test(".env.local is git-ignored (never committed)", () => {
    const gi = readFileSync(".gitignore", "utf8");
    expect(gi).toMatch(/^\.env\*$/m);
  });

  test("the dev script self-heals the Python solver/PDF runtime at every boot", () => {
    const pkg = JSON.parse(readFileSync("package.json", "utf8"));
    const dev = pkg.scripts.dev ?? "";
    expect(dev).toContain("scripts/ensure-python-runtime.sh");
    expect(dev).toContain("next dev -p 3000"); // platform contract unchanged
  });

  test("ensure-python-runtime.sh exists, is executable, probes before installing, and retries", () => {
    const path = "scripts/ensure-python-runtime.sh";
    expect(existsSync(path)).toBe(true);
    expect(statSync(path).mode & 0o111).toBe(0o111); // executable bit
    const sh = readFileSync(path, "utf8");
    expect(sh).toContain("import ortools, reportlab, arabic_reshaper, bidi"); // probe both service boundaries
    expect(sh).toMatch(/for i in .*seq/); // retry loop (boot-time network can be cold)
    expect(sh).toContain("exit 0"); // fast path when the runtime is already healthy
  });
});
