// The fair comparison: one plain prompt to the same model, asking it to list what was lost.
import type { LLM } from "./json.ts";
import { locateQuote, type Span } from "./text.ts";

const SYSTEM = `Compare an original document with its simplified version.
List the information from the original that is missing, vaguer or changed in the simplified version.
For each item, copy the exact words from the original in "quote".
Return JSON: {"items":[{"quote":"...","what_is_lost":"..."}]}`;

export type BaselineItem = { quote: string; whatIsLost: string; span: Span | null };

export async function baseline(llm: LLM, original: string, simplified: string): Promise<BaselineItem[]> {
  const out = await llm.json<{ items?: { quote: string; what_is_lost: string }[] }>([
    { role: "system", content: SYSTEM },
    { role: "user", content: `Original:\n"""\n${original}\n"""\n\nSimplified:\n"""\n${simplified}\n"""` },
  ]);
  return (out.items ?? [])
    .filter((x) => x && typeof x.quote === "string")
    .map((x) => ({ quote: x.quote, whatIsLost: x.what_is_lost ?? "", span: locateQuote(original, x.quote) }));
}
