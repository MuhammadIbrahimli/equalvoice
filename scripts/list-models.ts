// Prints the model ids the configured endpoint offers (to pick EV_MODEL).
import { configFromEnv } from "../src/llm.ts";
const cfg = configFromEnv();
const res = await fetch(cfg.baseUrl.replace(/\/$/, "") + "/models", { headers: cfg.apiKey ? { authorization: `Bearer ${cfg.apiKey}` } : {} });
const data = (await res.json()) as { data?: { id: string }[] };
for (const m of data.data ?? []) console.log(m.id);
if (!res.ok) { console.error("HTTP", res.status); process.exit(1); }
