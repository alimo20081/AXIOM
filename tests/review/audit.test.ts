// Phase B review — reproduces audit correction D3: critical events are
// fail-closed. The old audit() swallowed EVERY write failure, so a security
// event could vanish while the request succeeded.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { audit } from "@/lib/audit";

describe("audit critical events (D3)", () => {
  const originalError = console.error;

  beforeEach(() => {
    console.error = () => {}; // keep test output clean
  });
  afterEach(() => {
    console.error = originalError;
  });

  test("non-critical audit failures stay silent (fire-and-forget)", async () => {
    // null action forces a Prisma client validation error on write
    await expect(
      audit({ action: null as unknown as string }, { critical: false }),
    ).resolves.toBeUndefined();
  });

  test("CRITICAL audit failures THROW — auth events must fail closed", async () => {
    await expect(
      audit({ action: null as unknown as string }, { critical: true }),
    ).rejects.toThrow(/audit write failed/);
  });
});
