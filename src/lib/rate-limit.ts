// AXIOM — login rate limiting helpers + client-IP extraction.
// Phase B review corrections:
//  * the limiter is extracted from the login route so it is unit-testable
//    and reusable by future auth-sensitive endpoints;
//  * the raw x-forwarded-for header is no longer used verbatim as the
//    bucket key: we take the RIGHTMOST entry, which is the address appended
//    by the trusted reverse proxy in front of the app (Caddyfile). The
//    leftmost entries are client-controlled and were trivially spoofable.
//    Deployment assumption (ADR-005): exactly one trusted proxy appends the
//    real client IP; without such a proxy the header must not be trusted at
//    all and every caller collapses to one bucket.
//  * the failure map is swept so a burst of spoofed distinct keys cannot
//    grow it unbounded (memory-exhaustion DoS).
export type RateWindow = { count: number; windowStart: number };

export type RateOptions = { windowMs: number; max: number };

/** Rightmost x-forwarded-for entry (address appended by the trusted proxy),
 * or "local" when no header is present. */
export function clientIpFromXff(xff: string | null | undefined): string {
  if (!xff) return "local";
  const entries = xff.split(",").map((s) => s.trim()).filter(Boolean);
  if (entries.length === 0) return "local";
  return entries[entries.length - 1];
}

/** Pure check — does NOT mutate the map. */
export function isRateLimited(
  failures: Map<string, RateWindow>,
  key: string,
  opts: RateOptions,
  now: number = Date.now(),
): boolean {
  const rec = failures.get(key);
  if (!rec) return false;
  if (now - rec.windowStart > opts.windowMs) return false;
  return rec.count >= opts.max;
}

/** Consume one allowed request. Returns false once the bucket is full. */
export function consumeRateLimit(
  windows: Map<string, RateWindow>,
  key: string,
  opts: RateOptions,
  now: number = Date.now(),
  maxEntries = 5000,
): boolean {
  if (isRateLimited(windows, key, opts, now)) return false;
  recordRateFailure(windows, key, opts, now);
  sweepRateMap(windows, opts, maxEntries, now);
  return true;
}

/** Record one failure; starts a new window when the old one expired. */
export function recordRateFailure(
  failures: Map<string, RateWindow>,
  key: string,
  opts: RateOptions,
  now: number = Date.now(),
): void {
  const rec = failures.get(key);
  if (!rec || now - rec.windowStart > opts.windowMs) {
    failures.set(key, { count: 1, windowStart: now });
    return;
  }
  rec.count += 1;
}

/** Drop expired windows; if the map is still larger than maxEntries, evict
 * the oldest windows. Returns the number of remaining entries. */
export function sweepRateMap(
  failures: Map<string, RateWindow>,
  opts: RateOptions,
  maxEntries = 5000,
  now: number = Date.now(),
): number {
  for (const [k, v] of failures) {
    if (now - v.windowStart > opts.windowMs) failures.delete(k);
  }
  if (failures.size > maxEntries) {
    const sorted = [...failures.entries()].sort((a, b) => a[1].windowStart - b[1].windowStart);
    const excess = failures.size - maxEntries;
    for (let i = 0; i < excess; i++) failures.delete(sorted[i][0]);
  }
  return failures.size;
}
