// Phase B review — reproduces validation.ts creation (finding F25c: the
// schema header promised a zod single-source-of-truth that did not exist).
import { describe, expect, test } from "bun:test";
import {
  RoleSchema,
  PeriodKindSchema,
  DemandItemSeveritySchema,
  assignmentBlockPolicyIssues,
  timetableScopeKey,
  MAX_BLOCK_LENGTH,
} from "@/lib/validation";

describe("enum schemas (the missing single source of truth)", () => {
  test("roles accept exactly the three legal values", () => {
    expect(RoleSchema.parse("SUPER_ADMIN")).toBe("SUPER_ADMIN");
    expect(RoleSchema.parse("ADMIN")).toBe("ADMIN");
    expect(RoleSchema.parse("TEACHER")).toBe("TEACHER");
    expect(() => RoleSchema.parse("PRINCIPAL")).toThrow();
  });

  test("period kinds and demand severities are validated", () => {
    expect(PeriodKindSchema.parse("BREAK")).toBe("BREAK");
    expect(() => PeriodKindSchema.parse("LUNCH")).toThrow();
    expect(DemandItemSeveritySchema.parse("MANDATORY")).toBe("MANDATORY");
    expect(() => DemandItemSeveritySchema.parse("REQUIRED")).toThrow();
  });
});

describe("assignment block policy (S4: maxBlockLength was unenforced)", () => {
  test("policy within 1..4 and ≤ subject cap is valid", () => {
    expect(assignmentBlockPolicyIssues(1, 1)).toEqual([]);
    expect(assignmentBlockPolicyIssues(2, 2)).toEqual([]);
    expect(assignmentBlockPolicyIssues(2, 4)).toEqual([]);
  });

  test("assignment cap above subject cap is rejected", () => {
    const issues = assignmentBlockPolicyIssues(3, 2);
    expect(issues.some((i) => i.includes("exceeds"))).toBe(true);
  });

  test("cap of 5 is rejected (hard ceiling is 4)", () => {
    expect(assignmentBlockPolicyIssues(5, 5).length).toBeGreaterThan(0);
    expect(MAX_BLOCK_LENGTH).toBe(4);
  });
});

describe("timetable scopeKey (D1: NULLs defeated the old unique constraint)", () => {
  test("canonical keys are non-null and stable", () => {
    expect(timetableScopeKey("SCHOOL", null, null)).toBe("SCHOOL");
    expect(timetableScopeKey("GRADE", "g1", null)).toBe("GRADE:g1");
    expect(timetableScopeKey("CLASS", null, "c1")).toBe("CLASS:c1");
  });

  test("scope/id mismatches throw instead of silently corrupting the key", () => {
    expect(() => timetableScopeKey("SCHOOL", "g1", null)).toThrow();
    expect(() => timetableScopeKey("GRADE", null, null)).toThrow();
    expect(() => timetableScopeKey("GRADE", "g1", "c1")).toThrow();
    expect(() => timetableScopeKey("CLASS", null, null)).toThrow();
    expect(() => timetableScopeKey("CLASS", "g1", "c1")).toThrow();
  });
});
