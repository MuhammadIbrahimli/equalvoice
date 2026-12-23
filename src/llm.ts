// Minimal OpenAI-compatible chat client with JSON output, retries and a disk cache.
// Works with any OpenAI-compatible endpoint (Groq, Cerebras, OpenRouter, Ollama, vLLM).
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";

export type Message = { role: "system" | "user" | "assistant"; content: string };

export interface LLM {
  name: string;
  json<T = unknown>(messages: Message[]): Promise<T>;
}

export type LLMConfig = {
  baseUrl: string;   // e.g. https://api.groq.com/openai/v1 or http://localhost:11434/v1
  apiKey?: string;
  model: string;
  cacheDir?: string; // responses are cached by request hash so reruns cost nothing
  maxRetries?: number;
  minIntervalMs?: number; // spacing between requests, for free-tier rate limits
  jsonMode?: boolean;     // send response_format=json_object (some endpoints, e.g. Gemma on Gemini API, reject it)
  noSystem?: boolean;     // fold the system message into the first user message
};

export function configFromEnv(env = process.env): LLMConfig {
  // Default: Gemini Flash-Lite through Google AI Studio's free OpenAI-compatible endpoint (fast enough to run the
  // full evaluation on the free tier). For on-premises use, point it at an open-weight model with Ollama:
  // EV_BASE_URL=http://localhost:11434/v1 EV_MODEL=gemma4:26b (Gemma 4 is also on the free API, but slow there).
  const baseUrl = env.EV_BASE_URL || "https://generativelanguage.googleapis.com/v1beta/openai";
  const model = env.EV_MODEL || "gemini-2.5-flash-lite";
  const gemmaOnGoogle = model.startsWith("gemma") && baseUrl.includes("googleapis.com");
  return {
    baseUrl,
    apiKey: env.EV_API_KEY,
    model,
    cacheDir: env.EV_CACHE_DIR || "results/cache",
    maxRetries: Number(env.EV_MAX_RETRIES || 6),
    minIntervalMs: Number(env.EV_MIN_INTERVAL_MS || 2500),
    // Gemma on Google's API rejects response_format and system messages; send everything as user text instead.
    jsonMode: (env.EV_JSON_MODE || (gemmaOnGoogle ? "0" : "1")) !== "0",
    noSystem: (env.EV_NO_SYSTEM || (gemmaOnGoogle ? "1" : "0")) === "1",
  };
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

let lastCall = 0;

export function openAICompatible(cfg: LLMConfig): LLM {
  const cacheDir = cfg.cacheDir;
  if (cacheDir) mkdirSync(cacheDir, { recursive: true });
  return {
    name: cfg.model,
    async json<T>(messages: Message[]): Promise<T> {
      let msgs = messages;
      if (cfg.noSystem) {
        const sys = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
        const rest = messages.filter((m) => m.role !== "system");
        msgs = sys && rest.length ? [{ role: "user", content: sys + "\n\n" + rest[0].content }, ...rest.slice(1)] : rest;
      }
      const body: Record<string, unknown> = { model: cfg.model, messages: msgs, temperature: 0 };
      if (cfg.jsonMode !== false) body.response_format = { type: "json_object" };
      const key = createHash("sha256").update(JSON.stringify(body)).digest("hex");
      const file = cacheDir ? join(cacheDir, key + ".json") : "";
      if (file && existsSync(file)) return JSON.parse(readFileSync(file, "utf8")) as T;
      let attempt = 0;
      for (;;) {
        const wait = (cfg.minIntervalMs ?? 0) - (Date.now() - lastCall);
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
        lastCall = Date.now();
        const t0 = Date.now();
        const res = await fetch(cfg.baseUrl.replace(/\/$/, "") + "/chat/completions", {
          signal: AbortSignal.timeout(Number(process.env.EV_TIMEOUT_MS || 180000)),
          method: "POST",
          headers: { "content-type": "application/json", ...(cfg.apiKey ? { authorization: `Bearer ${cfg.apiKey}` } : {}) },
          body: JSON.stringify(body),
        });
        if (process.env.EV_VERBOSE) console.error(`[llm] ${cfg.model} HTTP ${res.status} in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
        if (res.ok) {
          const data = (await res.json()) as { choices: { message: { content: string } }[] };
          let parsed: T;
          try {
            parsed = extractJson(data.choices[0].message.content) as T;
          } catch (e) {
            // One retry with an explicit reminder; the reminder changes the request, so it is cached separately.
            if (messages.at(-1)?.content.startsWith("Return only the JSON")) throw e;
            return this.json<T>([...messages, { role: "user", content: "Return only the JSON object, nothing else." }]);
          }
          if (file) writeFileSync(file, JSON.stringify(parsed));
          return parsed;
        }
        attempt++;
        const retriable = res.status === 429 || res.status >= 500;
        if (!retriable || attempt > (cfg.maxRetries ?? 6)) {
          throw new Error(`LLM request failed: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
        }
        const retryAfter = Number(res.headers.get("retry-after"));
        const backoff = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 2000 * 2 ** attempt;
        await new Promise((r) => setTimeout(r, Math.min(backoff, 60000)));
      }
    },
  };
}

/** A scripted model for tests: returns the next canned response for each call. */
export function scripted(responses: unknown[]): LLM & { calls: Message[][] } {
  const calls: Message[][] = [];
  return {
    name: "scripted",
    calls,
    async json<T>(messages: Message[]): Promise<T> {
      calls.push(messages);
      if (responses.length === 0) throw new Error("scripted model ran out of responses");
      return responses.shift() as T;
    },
  };
}
