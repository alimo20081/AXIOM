// Phase B review — reproduces rate-limit corrections (finding SEC4):
// rightmost XFF entry as bucket key + bounded failure map.
import { describe, expect, test } from "bun:test";
import {
  clientIpFromXff,
  consumeRateLimit,
  isRateLimited,
  recordRateFailure,
  sweepRateMap,
  type RateWindow,
} from "@/lib/rate-limit";

const OPTS = { windowMs: 5 * 60 * 1000, max: 10 };

describe("client IP extraction (SEC4)", () => {
  test("no header → single 'local' bucket", () => {
    expect(clientIpFromXff(null)).toBe("local");
    expect(clientIpFromXff(undefined)).toBe("local");
    expect(clientIpFromXff("")).toBe("local");
    expect(clientIpFromXff("   ")).toBe("local");
  });

  test("single entry is used as-is", () => {
    expect(clientIpFromXff("203.0.113.7")).toBe("203.0.113.7");
  });

  test("RIGHTMOST entry wins — the address appended by the trusted proxy, not the client-controlled leftmost ones", () => {
    // old behaviour keyed on the whole header / leftmost → attacker rotates
    // the leftmost entries to bypass the limit and to collide other clients
    expect(clientIpFromXff("1.1.1.1, 2.2.2.2, 203.0.113.7")).toBe("203.0.113.7");
    expect(clientIpFromXff("9.9.9.9,203.0.113.7")).toBe("203.0.113.7");
  });

  test("whitespace-only entries are ignored", () => {
    expect(clientIpFromXff(" , , 203.0.113.7")).toBe("203.0.113.7");
  });
});

describe("failure window limiter (SEC4)", () => {
  test("consumes allowed public requests and blocks the next one", () => {
    const windows = new Map<string, RateWindow>();
    const opts = { windowMs: 60_000, max: 30 };
    const now = Date.now();
    for (let i = 0; i < 30; i++) {
      expect(consumeRateLimit(windows, "visitor", opts, now)).toBe(true);
    }
    expect(consumeRateLimit(windows, "visitor", opts, now)).toBe(false);
    expect(consumeRateLimit(windows, "visitor", opts, now + 60_001)).toBe(true);
  });

  test("blocks only after max failures within the window", () => {
    const m = new Map<string, RateWindow>();
    const key = "203.0.113.7";
    expect(isRateLimited(m, key, OPTS)).toBe(false);
    for (let i = 0; i < 10; i++) recordRateFailure(m, key, OPTS);
    expect(isRateLimited(m, key, OPTS)).toBe(true);
  });

  test("different spoofed keys are DIFFERENT buckets (documented limitation) but the map stays bounded", () => {
    const m = new Map<string, RateWindow>();
    for (let i = 0; i < 5000; i++) {
      recordRateFailure(m, `fake-${i}`, OPTS); // attack: unique spoofed keys
    }
    const size = sweepRateMap(m, OPTS, 1000);
    expect(size).toBeLessThanOrEqual(1000); // no unbounded memory growth
  });

  test("expired windows neither block nor count", () => {
    const m = new Map<string, RateWindow>();
    const now = Date.now();
    for (let i = 0; i < 10; i++) recordRateFailure(m, "k", OPTS, now - 10 * 60 * 1000);
    expect(isRateLimited(m, "k", OPTS, now)).toBe(false); // window expired
    recordRateFailure(m, "k", OPTS, now); // fresh window restarts at 1
    expect(isRateLimited(m, "k", OPTS, now)).toBe(false);
  });
});
