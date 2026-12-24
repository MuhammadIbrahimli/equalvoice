// Builds app/public/examples.json: real gov.uk originals (OGL v3.0), the official easy-read version and an
// AI-made easy-read version, each with a pre-computed EqualVoice report so the demo answers in one click.
// Run after scripts/fetch-govuk.py. Prints the JSON too.
import { readFileSync, writeFileSync } from "node:fs";
import { configFromEnv, openAICompatible } from "../src/llm.ts";
import { analyse } from "../src/pipeline.ts";

const llm = openAICompatible(configFromEnv());
const SIMPLIFY = `Rewrite this document as an Easy Read version for adults with a learning disability: short sentences, everyday words, one idea per line, about half the length of the original.
Return JSON: {"easy_read":"..."}`;

const sources = [
  { id: "covid-consent-adults", title: "COVID-19 vaccine consent form" },
  { id: "pip-how-to-claim", title: "How to claim PIP (disability benefit)" },
];
const examples = [];
for (const s of sources) {
  const original = readFileSync(`data/govuk/${s.id}/original.txt`, "utf8").trim();
  const official = readFileSync(`data/govuk/${s.id}/easy.txt`, "utf8").trim();
  const ai = (await llm.json<{ easy_read: string }>([{ role: "system", content: SIMPLIFY }, { role: "user", content: original }])).easy_read.trim();
  for (const [kind, simplified] of [["AI-made easy read", ai], ["official easy read", official]] as const) {
    const report = await analyse(llm, original, simplified);
    examples.push({ title: `${s.title} (${kind})`, original, simplified, report, model: llm.name,
      note: kind === "AI-made easy read" ? `Original: gov.uk (Open Government Licence). The easy-read version was written by ${llm.name}.` : "Both texts: gov.uk (Open Government Licence)." });
  }
}
const tested = readFileSync("app/tested.html", "utf8");
const out = { examples, tested };
writeFileSync("app/public/examples.json", JSON.stringify(out));
console.log("=====EXAMPLES_JSON_START");
console.log(JSON.stringify(out));
console.log("=====EXAMPLES_JSON_END");
