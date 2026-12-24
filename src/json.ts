// Shared types and JSON parsing, free of Node-only imports so they also run in Workers.

export type Message = { role: "system" | "user" | "assistant"; content: string };

export interface LLM {
  name: string;
  json<T = unknown>(messages: Message[]): Promise<T>;
}

/** All top-level balanced {...} or [...] substrings, respecting strings. */
function jsonCandidates(t: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < t.length; i++) {
    if (t[i] !== "{" && t[i] !== "[") continue;
    let depth = 0, inStr = false, esc = false;
    for (let j = i; j < t.length; j++) {
      const c = t[j];
      if (inStr) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') inStr = false; continue; }
      if (c === '"') inStr = true;
      else if (c === "{" || c === "[") depth++;
      else if (c === "}" || c === "]") { depth--; if (depth === 0) { out.push(t.slice(i, j + 1)); i = j; break; } }
    }
  }
  return out;
}

/** Parse model output as JSON. Models sometimes wrap it in prose, code fences or echo the schema first:
 *  take the largest candidate that parses. */
export function extractJson(text: string): unknown {
  const t = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  try { return JSON.parse(t); } catch { /* fall through */ }
  const parsed = jsonCandidates(t).map((c) => { try { return { c, v: JSON.parse(c) }; } catch { return null; } })
    .filter((x): x is { c: string; v: unknown } => x !== null);
  if (!parsed.length) throw new Error("Model did not return JSON: " + t.slice(0, 300));
  parsed.sort((a, b) => b.c.length - a.c.length);
  return parsed[0].v;
}

