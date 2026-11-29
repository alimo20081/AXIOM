// AXIOM — ZAI LLM demand interpreter (Phase D).
// Provider-independent adapter implementation using z-ai-web-dev-sdk chat
// completions (BACKEND ONLY — never client code). A strict-JSON prompt
// extracts structured demand candidates with confidence indicators; the
// response is validated item-by-item by the adapter (invalid items are
// dropped, never guessed into place). This provider NEVER becomes an active
// scheduling rule by itself — admin approval is a separate, audited action.
import ZAI from "z-ai-web-dev-sdk";
import type {
  DemandInterpreter, DemandInterpretation, InterpretHints, InterpretedItem,
} from "@/lib/ai/adapter";

const SYSTEM_PROMPT = `You extract structured teacher scheduling demands from free text (Arabic or English).
Return ONLY a JSON object, no prose, in this exact shape:
{"confidence": <number 0..1>, "items": [{"category": "UNAVAILABILITY"|"DAY_PREFERENCE"|"PERIOD_PREFERENCE"|"BLOCK_PREFERENCE"|"LESSON_COUNT_REQUEST"|"NOTE", "severity": "MANDATORY"|"STRONG"|"FLEXIBLE"|"INFO", "confidence": <number 0..1>, "payload": {...}, "explanation": "<one short sentence in the input language>"}]}
Payload rules (exact):
- UNAVAILABILITY: {"days":[<0=Sunday..6=Saturday>]} for whole days, or {"day":<d>,"periods":[<1-based period numbers>]} for specific periods of one day.
- DAY_PREFERENCE: {"days":[...]}
- PERIOD_PREFERENCE: {"periods":[...]}
- BLOCK_PREFERENCE: {"maxBlock":<1..4>}
- LESSON_COUNT_REQUEST: {"subjectCode":"<subject code or null>","delta":<integer, may be negative>}
- NOTE: {"text":"<short note>"}
Rules: days reference the school week (0=Sunday). Periods are 1-based numbered school periods. A teacher who states inability ("cannot teach", "لا أستطيع") gets severity MANDATORY; preferences are FLEXIBLE or STRONG. Include every distinct request as its own item. If nothing extractable, return {"confidence":0.1,"items":[]}.`;

function extractJson(raw: string): unknown {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("no JSON object in model output");
  return JSON.parse(raw.slice(start, end + 1));
}

export const zaiInterpreter: DemandInterpreter = {
  name: "zai",
  model: "zai-chat",
  async interpret(text: string, _language: string, _hints: InterpretHints): Promise<DemandInterpretation> {
    const zai = await ZAI.create();
    const completion = await zai.chat.completions.create({
      messages: [
        { role: "assistant", content: SYSTEM_PROMPT },
        { role: "user", content: text.slice(0, 4000) },
      ],
      thinking: { type: "disabled" },
    });
    const raw = completion.choices[0]?.message?.content ?? "";
    const parsed = extractJson(raw) as {
      confidence?: unknown;
      items?: Array<Record<string, unknown>>;
    };
    const confidence =
      typeof parsed.confidence === "number" && parsed.confidence >= 0 && parsed.confidence <= 1
        ? parsed.confidence
        : 0.3;
    const items = Array.isArray(parsed.items) ? parsed.items : [];
    return {
      provider: "zai",
      model: "zai-chat",
      confidence,
      // loosely-typed here — the adapter re-validates every item against the
      // per-category payload schemas and drops invalid ones (never guesses)
      items: items.map((i) => ({
        category: String(i.category ?? ""),
        severity: String(i.severity ?? "FLEXIBLE"),
        confidence: typeof i.confidence === "number" ? i.confidence : 0.3,
        payload: i.payload ?? {},
        explanation: typeof i.explanation === "string" ? i.explanation : undefined,
      })) as InterpretedItem[],
    };
  },
};
