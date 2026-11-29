// AXIOM — AI interpretation adapter layer (Phase D, ADR-007 posture).
// AI interprets teacher demands into STRUCTURED CANDIDATES ONLY — it never
// writes timetables, never overrides constraints, and its output becomes an
// active scheduling rule ONLY after explicit administrative approval
// (rule 29). Provider-independent: the interface below is implemented by
//  - zai-provider.ts   (LLM chat completion, strict-JSON prompt)
//  - rules-provider.ts (deterministic AR/EN pattern extraction, offline)
// Selection: AXIOM_AI_PROVIDER env ("zai" default, "rules"), with automatic
// fallback to the rules provider if the LLM call fails — the demand is never
// blocked by an AI outage (aiStatus records what actually happened).
import {
  DemandItemPayloadSchemas, type DemandItemCategory, InterpretedItemSchema,
} from "@/lib/validation";
import type { z } from "zod";

export type InterpretedItem = z.infer<typeof InterpretedItemSchema> & {
  payload: unknown;
};

export type DemandInterpretation = {
  provider: "zai" | "rules";
  model: string;
  confidence: number; // 0..1 overall
  items: InterpretedItem[];
};

export type InterpretHints = {
  schoolDays: number[]; // dayIndex of configured school days
  teachingPeriods: number[]; // Period.orderIndex of teaching periods
};

export interface DemandInterpreter {
  readonly name: "zai" | "rules";
  readonly model: string;
  interpret(text: string, language: string, hints: InterpretHints): Promise<DemandInterpretation>;
}

/** Validate one interpreted item against its category payload schema. */
export function validateInterpretedItem(item: unknown): InterpretedItem | null {
  const parsed = InterpretedItemSchema.safeParse(item);
  if (!parsed.success) return null;
  const schema = DemandItemPayloadSchemas[parsed.data.category as DemandItemCategory];
  if (!schema.safeParse(parsed.data.payload).success) return null;
  return parsed.data as InterpretedItem;
}

let provider: DemandInterpreter | null = null;

export async function getDemandInterpreter(): Promise<DemandInterpreter> {
  if (provider) return provider;
  const selected = process.env.AXIOM_AI_PROVIDER ?? "zai";
  if (selected === "rules") {
    const mod = await import("@/lib/ai/rules-provider");
    provider = mod.rulesInterpreter;
    return provider;
  }
  const mod = await import("@/lib/ai/zai-provider");
  provider = mod.zaiInterpreter;
  return provider;
}

/** Interpret + validate + fallback. Invalid items are dropped (never guessed);
 *  a provider failure falls back to the rules provider (recorded in .provider). */
export async function interpretDemand(
  text: string,
  language: string,
  hints: InterpretHints,
): Promise<DemandInterpretation> {
  const primary = await getDemandInterpreter();
  let result: DemandInterpretation;
  try {
    result = await primary.interpret(text, language, hints);
  } catch (e) {
    console.error("[ai] primary provider failed, falling back to rules:", (e as Error).message);
    const mod = await import("@/lib/ai/rules-provider");
    result = await mod.rulesInterpreter.interpret(text, language, hints);
  }
  const valid = result.items
    .map(validateInterpretedItem)
    .filter((x): x is InterpretedItem => x !== null);
  return { ...result, items: valid };
}
