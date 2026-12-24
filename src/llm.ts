// Minimal OpenAI-compatible chat client with JSON output, retries and a disk cache.
// Works with any OpenAI-compatible endpoint (Groq, Cerebras, OpenRouter, Ollama, vLLM).
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { extractJson } from "./json.ts";
export { extractJson };

export type { Message, LLM } from "./json.ts";
import type { Message, LLM } from "./json.ts";

export type LLMConfig = {
  baseUrl: string;   // e.g. https://api.groq.com/openai/v1 or http://localhost:11434/v1
  apiKey?: string;
  model: string;
  cacheDir?: string; // responses are cached by request hash so reruns cost nothing
  maxRetries?: number;
  minIntervalMs?: number; // spacing between requests, for free-tier rate limits
  jsonMode?: boolean;     // send response_format=json_object (some endpoints, e.g. Gemma on Gemini API, reject it)
  noSystem?: boolean;     // fold the system message into the first user message
  fallbackModel?: string; // used only after the main model keeps answering 503 (demo only; evaluations leave it unset)
};

export function configFromEnv(env = process.env): LLMConfig {
  // Default: Gemini Flash-Lite through Google AI Studio's free OpenAI-compatible endpoint (fast enough to run the
  // full evaluation on the free tier). For on-premises use, point it at an open-weight model with Ollama:
  // EV_BASE_URL=http://localhost:11434/v1 EV_MODEL=gemma4:26b (Gemma 4 is also on the free API, but slow there).
  const baseUrl = env.EV_BASE_URL || "https://generativelanguage.googleapis.com/v1beta/openai";
  const model = env.EV_MODEL || "gemini-3.5-flash-lite";
  const gemmaOnGoogle = model.startsWith("gemma") && baseUrl.includes("googleapis.com");
  return {
    baseUrl,
    apiKey: env.EV_API_KEY,
    model,
    cacheDir: env.EV_CACHE_DIR || "results/cache",
    maxRetries: Number(env.EV_MAX_RETRIES || 10),
    fallbackModel: env.EV_FALLBACK_MODEL || undefined,
    minIntervalMs: Number(env.EV_MIN_INTERVAL_MS || 2500),
    // Gemma on Google's API rejects response_format and system messages; send everything as user text instead.
    jsonMode: (env.EV_JSON_MODE || (gemmaOnGoogle ? "0" : "1")) !== "0",
    noSystem: (env.EV_NO_SYSTEM || (gemmaOnGoogle ? "1" : "0")) === "1",
  };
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
        let res: Response;
        try {
          res = await fetch(cfg.baseUrl.replace(/\/$/, "") + "/chat/completions", {
            signal: AbortSignal.timeout(Number(process.env.EV_TIMEOUT_MS || 180000)),
            method: "POST",
            headers: { "content-type": "application/json", ...(cfg.apiKey ? { authorization: `Bearer ${cfg.apiKey}` } : {}) },
            body: JSON.stringify(body),
          });
        } catch (e) {
          // Timeouts and dropped connections are retried like a 503.
          attempt++;
          if (process.env.EV_VERBOSE) console.error(`[llm] ${String(body.model)} ${(e as Error).name} after ${((Date.now() - t0) / 1000).toFixed(1)}s`);
          if (attempt > (cfg.maxRetries ?? 10)) throw e;
          await new Promise((r) => setTimeout(r, Math.min(2000 * 2 ** attempt, 90000)));
          continue;
        }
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
        const errText = res.status === 429 ? await res.clone().text() : "";
        if (res.status === 429 && /exceeded your current quota/i.test(errText) && /per ?day|PerDay/i.test(errText)) {
          throw new Error("Daily free-tier quota for " + String(body.model) + " is used up; it resets at midnight Pacific time.");
        }
        const retriable = res.status === 429 || res.status >= 500;
        if (res.status === 503 && cfg.fallbackModel && attempt >= 3 && body.model !== cfg.fallbackModel) {
          body.model = cfg.fallbackModel; // cache key stays that of the main model request
          continue;
        }
        if (!retriable || attempt > (cfg.maxRetries ?? 10)) {
          throw new Error(`LLM request failed: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
        }
        const retryAfter = Number(res.headers.get("retry-after"));
        const backoff = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 2000 * 2 ** attempt;
        await new Promise((r) => setTimeout(r, Math.min(backoff, 90000)));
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
