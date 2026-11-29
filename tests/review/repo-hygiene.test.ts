// Phase B review — repo hygiene checks for the corrected defects:
// removed scaffold route, removed unused auth/i18n deps, no update/delete
// paths on the audit log, review modules exist.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const SRC = join(import.meta.dir, "../../src");

function listFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) out.push(...listFiles(p));
    else if (/\.(ts|tsx)$/.test(entry)) out.push(p);
  }
  return out;
}

describe("repo hygiene (A4, F25, D3)", () => {
  test("leftover scaffold route /api/route.ts ('Hello, world!') is gone", () => {
    expect(existsSync(join(SRC, "app/api/route.ts"))).toBe(false);
  });

  test("no source file imports next-auth or next-intl (report claimed no NextAuth coupling)", () => {
    const offenders = listFiles(SRC).filter((f) => {
      const content = readFileSync(f, "utf8");
      return /from\s+["'](next-auth|next-intl)/.test(content);
    });
    expect(offenders).toEqual([]);
  });

  test("audit log has NO update/delete path in application code (append-only policy)", () => {
    const offenders = listFiles(SRC).filter((f) => {
      const content = readFileSync(f, "utf8");
      return /auditLog\.(update|delete|deleteMany|updateMany)/.test(content);
    });
    expect(offenders).toEqual([]);
  });

  test("Phase B review modules exist (validation, semantics, guards, demo gating, rate limit)", () => {
    expect(existsSync(join(SRC, "lib/validation.ts"))).toBe(true);
    expect(existsSync(join(SRC, "lib/scheduling/semantics.ts"))).toBe(true);
    expect(existsSync(join(SRC, "lib/route-guards.ts"))).toBe(true);
    expect(existsSync(join(SRC, "lib/demo-accounts.ts"))).toBe(true);
    expect(existsSync(join(SRC, "lib/rate-limit.ts"))).toBe(true);
  });
});
