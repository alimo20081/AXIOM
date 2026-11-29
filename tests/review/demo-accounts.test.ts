// Phase B review — reproduces demo-credential gating corrections (finding SEC1).
// Wave 3 update: credentials were ROTATED — the module now carries usernames
// and roles only; passwords are never shipped in source or to the client.
import { describe, expect, test } from "bun:test";
import {
  DEMO_ACCOUNTS,
  demoAccountsFor,
  shouldSeedDemoUsers,
  demoSeedPassword,
} from "@/lib/demo-accounts";

describe("login-screen demo accounts (SEC1)", () => {
  test("development: demo accounts are listed (4 accounts, incl. both teachers)", () => {
    const accounts = demoAccountsFor({ NODE_ENV: "development" });
    expect(accounts).toHaveLength(4);
    expect(accounts.map((a) => a.username)).toContain("sysadmin");
  });

  test("PRODUCTION: demo accounts are hidden — the old code showed them unconditionally", () => {
    expect(demoAccountsFor({ NODE_ENV: "production" })).toHaveLength(0);
  });

  test("production + AXIOM_DEMO_ACCOUNTS=1 (explicit staging override) shows them", () => {
    expect(demoAccountsFor({ NODE_ENV: "production", AXIOM_DEMO_ACCOUNTS: "1" })).toHaveLength(4);
  });

  test("development + AXIOM_DEMO_ACCOUNTS=0 hides them (opt-out for screenshots)", () => {
    expect(demoAccountsFor({ NODE_ENV: "development", AXIOM_DEMO_ACCOUNTS: "0" })).toHaveLength(0);
  });

  test("Wave 3 rotation: DEMO_ACCOUNTS carry NO password field at all", async () => {
    for (const a of DEMO_ACCOUNTS) {
      expect((a as Record<string, unknown>).password).toBeUndefined();
    }
    // no fixed password literal anywhere in this module's source
    const src = await Bun.file("src/lib/demo-accounts.ts").text();
    expect(src.includes("2026")).toBe(false);
  });

  test("demoSeedPassword: env-provided passwords (>=12 chars) pass through; short ones are rejected", () => {
    expect(
      demoSeedPassword("sysadmin", { AXIOM_SEED_PASSWORD_SYSADMIN: "AVeryLongRandomPass2026!" }),
    ).toBe("AVeryLongRandomPass2026!");
    expect(demoSeedPassword("sysadmin", {})).toBeNull();
    expect(
      demoSeedPassword("sysadmin", { AXIOM_SEED_PASSWORD_SYSADMIN: "short" }),
    ).toBeNull();
  });
});

describe("seed demo users (SEC1)", () => {
  test("development: seed may create demo users", () => {
    expect(shouldSeedDemoUsers({ NODE_ENV: "development" })).toBe(true);
  });

  test("PRODUCTION: seed refuses — fixed passwords can never become production defaults", () => {
    expect(shouldSeedDemoUsers({ NODE_ENV: "production" })).toBe(false);
  });

  test("production + AXIOM_DEMO_SEED=1 (explicit, auditable override) allows seeding", () => {
    expect(shouldSeedDemoUsers({ NODE_ENV: "production", AXIOM_DEMO_SEED: "1" })).toBe(true);
  });
});
