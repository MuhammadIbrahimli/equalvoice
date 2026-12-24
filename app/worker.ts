// Cloudflare Worker: serves the demo page (static assets) and the /api/check endpoint.
import { analyse } from "../src/pipeline.ts";
import { fetchLLM } from "../src/llm-fetch.ts";

type Env = { EV_API_KEY: string; EV_BASE_URL?: string; EV_MODEL?: string; ASSETS: { fetch(req: Request): Promise<Response> } };

const MAX_CHARS = 15000;

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === "/api/check" && req.method === "POST") {
      let body: { original?: string; simplified?: string };
      try { body = await req.json(); } catch { return json({ error: "Send JSON with original and simplified." }, 400); }
      const original = (body.original ?? "").trim();
      const simplified = (body.simplified ?? "").trim();
      if (!original || !simplified) return json({ error: "Both texts are needed." }, 400);
      if (original.length > MAX_CHARS || simplified.length > MAX_CHARS) return json({ error: `Each text can be up to ${MAX_CHARS} characters in the demo.` }, 413);
      // The live demo uses a different model from the evaluations so public traffic cannot use up their free quota.
      const model = env.EV_MODEL || "gemini-3.1-flash-lite";
      const baseUrl = env.EV_BASE_URL || "https://generativelanguage.googleapis.com/v1beta/openai";
      const gemma = model.startsWith("gemma");
      try {
        const report = await analyse(fetchLLM({ baseUrl, apiKey: env.EV_API_KEY, model, jsonMode: !gemma, noSystem: gemma, fallbackModel: "gemini-flash-lite-latest" }), original, simplified);
        return json({ model, report });
      } catch (e) {
        return json({ error: "The model did not answer in time. Please try again." }, 502);
      }
    }
    return env.ASSETS.fetch(req);
  },
};

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
}
