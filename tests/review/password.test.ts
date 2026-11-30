// Phase B review — reproduces password.ts corrections (finding SEC3).
import { describe, expect, test } from "bun:test";
import { scryptSync } from "crypto";
import { hashPassword, passwordNeedsRehash, verifyPassword, SCRYPT_PARAMS } from "@/lib/auth/password";

describe("scrypt password hashing (review correction SEC3)", () => {
  test("async hash/verify roundtrip", async () => {
    const h = await hashPassword("Test-Vector-Passphrase-2026");
    expect(h.startsWith("scrypt$")).toBe(true);
    await expect(verifyPassword("Test-Vector-Passphrase-2026", h)).resolves.toBe(true);
    await expect(verifyPassword("wrong", h)).resolves.toBe(false);
  });

  test("uses OWASP-recommended parameters (N=2^17, r=8, p=1)", () => {
    expect(SCRYPT_PARAMS.N).toBe(131072);
    expect(SCRYPT_PARAMS.r).toBe(8);
    expect(SCRYPT_PARAMS.p).toBe(1);
  });

  test("LEGACY hashes (N=16384, pre-review parameters) still verify — parameters travel with the stored hash", async () => {
    // reproduce the exact old hashPassword() output format
    const salt = Buffer.from("aabbccddeeff00112233445566778899", "hex");
    const oldHash = scryptSync("Legacy-Vector-Passphrase-2026", salt, 64, { N: 16384, r: 8, p: 1 });
    const legacy = `scrypt$16384$8$1$${salt.toString("hex")}$${oldHash.toString("hex")}`;
    await expect(verifyPassword("Legacy-Vector-Passphrase-2026", legacy)).resolves.toBe(true);
    await expect(verifyPassword("nope", legacy)).resolves.toBe(false);
    expect(passwordNeedsRehash(legacy)).toBe(true);
  });

  test("malformed stored hash is rejected, never throws", async () => {
    await expect(verifyPassword("x", "not-a-hash")).resolves.toBe(false);
    await expect(verifyPassword("x", "scrypt$1$2$3$zz$zz")).resolves.toBe(false);
  });

  test("extreme stored work factors are rejected before expensive allocation", async () => {
    const salt = "aabbccddeeff00112233445566778899";
    const hash = "00".repeat(64);
    await expect(verifyPassword("x", `scrypt$1073741824$8$1${salt}${hash}`)).resolves.toBe(false);
  });

  test("new hashes embed the raised parameters", async () => {
    const h = await hashPassword("x");
    const parts = h.split("$");
    expect(Number(parts[1])).toBe(131072);
    expect(passwordNeedsRehash(h)).toBe(false);
  });
});
