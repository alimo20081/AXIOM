// AXIOM — password hashing (scrypt via node:crypto, no external deps).
// Format: scrypt$N$r$p$saltHex$hashHex — parameters are stored alongside the
// hash so verification stays correct after future parameter upgrades (old
// hashes remain verifiable; rehash-on-login migrates them transparently).
//
// Phase B review corrections:
//  * N raised to 131072 (2^17) per the OWASP Password Storage Cheat Sheet
//    minimum for scrypt (r=8, p=1; Argon2id is OWASP's first choice but
//    requires a native dependency, which ADR-005 deliberately avoids).
//  * hashing/verification is now ASYNC so the event loop is never blocked
//    by a ~100ms KDF on the login request path.
//  * maxmem is derived from the hash's own parameters (Node's 32 MiB default
//    would reject 2^17 hashes).
import { randomBytes, scrypt, timingSafeEqual } from "crypto";

const N = 131072, r = 8, p = 1, KEYLEN = 64;

/** Memory allowed for one scrypt call: ≥ 128·N·r with headroom. */
function maxmemFor(n: number, rr: number): number {
  return Math.max(64 * 1024 * 1024, 2 * 128 * n * rr);
}

function scryptAsync(plain: string, salt: Buffer, keylen: number, n: number, rr: number, pp: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(plain, salt, keylen, { N: n, r: rr, p: pp, maxmem: maxmemFor(n, rr) }, (err, key) => {
      if (err) reject(err);
      else resolve(key);
    });
  });
}

export async function hashPassword(plain: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scryptAsync(plain, salt, KEYLEN, N, r, p);
  return `scrypt$${N}$${r}$${p}$${salt.toString("hex")}$${hash.toString("hex")}`;
}

export async function verifyPassword(plain: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [, n, rr, pp, saltHex, hashHex] = parts;
  try {
    const cost = Number(n);
    const blockSize = Number(rr);
    const parallelization = Number(pp);
    // Only accept parameters the application has intentionally issued.
    // Unbounded values in a corrupted hash must not trigger huge allocations.
    if (
      !Number.isSafeInteger(cost) || cost < 16_384 || cost > N ||
      (cost & (cost - 1)) !== 0 ||
      blockSize !== r || parallelization !== p
    ) return false;

    const salt = Buffer.from(saltHex, "hex");
    const expected = Buffer.from(hashHex, "hex");
    if (salt.length !== 16 || expected.length !== KEYLEN) return false;
    const actual = await scryptAsync(plain, salt, KEYLEN, cost, blockSize, parallelization);
    return timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

/** True after successful verification when the stored hash should be upgraded. */
export function passwordNeedsRehash(stored: string): boolean {
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return true;
  return Number(parts[1]) !== N || Number(parts[2]) !== r || Number(parts[3]) !== p;
}

/** Current parameters, exported for tests and future upgrade checks. */
export const SCRYPT_PARAMS = { N, r, p, KEYLEN } as const;
