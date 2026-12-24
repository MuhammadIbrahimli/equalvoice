// Dependency-free client for runtimes without node:fs (Cloudflare Workers, browsers behind a proxy).
import { extractJson, type LLM, type Message } from "./json.ts";

export function fetchLLM(opts: { baseUrl: string; apiKey?: string; model: string; jsonMode?: boolean; noSystem?: boolean; fallbackModel?: string }): LLM {
  return {
    name: opts.model,
    async json<T>(messages: Message[]): Promise<T> {
      let msgs = messages;
      if (opts.noSystem) {
        const sys = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
        const rest = messages.filter((m) => m.role !== "system");
        msgs = sys && rest.length ? [{ role: "user", content: sys + "\n\n" + rest[0].content }, ...rest.slice(1)] : rest;
      }
      const body: Record<string, unknown> = { model: opts.model, messages: msgs, temperature: 0 };
      if (opts.jsonMode !== false) body.response_format = { type: "json_object" };
      for (let attempt = 0; ; attempt++) {
        const res = await fetch(opts.baseUrl.replace(/\/$/, "") + "/chat/completions", {
          method: "POST",
          headers: { "content-type": "application/json", ...(opts.apiKey ? { authorization: `Bearer ${opts.apiKey}` } : {}) },
          body: JSON.stringify(body),
        });
        if (res.ok) {
          const data = (await res.json()) as { choices: { message: { content: string } }[] };
          return extractJson(data.choices[0].message.content) as T;
        }
        if (res.status === 503 && opts.fallbackModel && body.model !== opts.fallbackModel && attempt >= 1) { body.model = opts.fallbackModel; continue; }
        if ((res.status === 429 || res.status >= 500) && attempt < 4) { await new Promise((r) => setTimeout(r, 1500 * 2 ** attempt)); continue; }
        throw new Error(`Model request failed: HTTP ${res.status}`);
      }
    },
  };
}
