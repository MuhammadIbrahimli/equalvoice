// Stress test on real UK government documents and their official easy-read versions (OGL v3.0).
// For each pair, one critical sentence at a time is removed from the easy-read text. Ground truth is exact.
//
//   node eval/govuk.ts --freeze      choose the sentences (rules only, no model) and write eval/govuk/plants.json
//   node eval/govuk.ts               run EqualVoice and the plain-prompt baseline on clean and perturbed versions
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { configFromEnv, openAICompatible } from "../src/llm.ts";
import { analyse } from "../src/pipeline.ts";
import { baseline } from "../src/baseline.ts";
import { choosePlants, sentences, similarity, caught, type Plant, type Flag } from "./plant.ts";
import type { Report } from "../src/pipeline.ts";
import type { BaselineItem } from "../src/baseline.ts";

let errors = 0;
const emptyReport: Report = { facts: [], findings: [], shown: [], counts: { critical: 0, important: 0, acceptable: 0 } };
async function safe<T>(label: string, f: () => Promise<T>, fallback: T): Promise<T> {
  try { return await f(); } catch (e) { errors++; console.error(`${label} error: ${(e as Error).message.slice(0, 200)}`); return fallback; }
}

const dataDir = process.env.EV_GOVUK ?? "data/govuk";
const manifest = JSON.parse(readFileSync("eval/govuk/manifest.json", "utf8")) as { pairs: { id: string; title: string }[] };
const plantsFile = "eval/govuk/plants.json";
const MAX_PER_DOC = Number(process.env.EV_PLANTS_PER_DOC ?? 8);

type Frozen = { id: string; plants: { index: number; sentence: string; categories: string[] }[] };

function load(id: string) {
  return {
    original: readFileSync(join(dataDir, id, "original.txt"), "utf8"),
    easy: readFileSync(join(dataDir, id, "easy.txt"), "utf8"),
  };
}

if (process.argv.includes("--freeze")) {
  const out: Frozen[] = [];
  for (const p of manifest.pairs) {
    const { original, easy } = load(p.id);
    const origSentences = sentences(original).map((s) => s.text);
    // Keep only sentences whose content is in the original: a loss nobody could detect is not a fair case.
    const candidates = choosePlants(easy, 1000).filter((pl) => origSentences.some((o) => similarity(o, pl.sentence) >= 0.5));
    const step = Math.max(1, Math.floor(candidates.length / MAX_PER_DOC));
    const picked = candidates.filter((_, k) => k % step === 0).slice(0, MAX_PER_DOC);
    out.push({ id: p.id, plants: picked.map((x) => ({ index: x.index, sentence: x.sentence, categories: x.categories })) });
    console.log(p.id, `${picked.length} plants from ${candidates.length} candidates`);
  }
  writeFileSync(plantsFile, JSON.stringify(out, null, 2));
  process.exit(0);
}

if (!existsSync(plantsFile)) throw new Error("Run with --freeze first");
const frozen: Frozen[] = JSON.parse(readFileSync(plantsFile, "utf8"));
const llm = openAICompatible(configFromEnv());
mkdirSync("results", { recursive: true });

let total = 0, sysAny = 0, sysShown = 0, sysCritical = 0, base = 0;
const perDoc: unknown[] = [];
for (const f of frozen) {
  const { original, easy } = load(f.id);
  const cleanReport = await safe(`${f.id} clean system`, () => analyse(llm, original, easy), emptyReport);
  const cleanBase = await safe(`${f.id} clean baseline`, () => baseline(llm, original, easy), [] as BaselineItem[]);
  const toFlags = (r: typeof cleanReport, filter: (t: string) => boolean): Flag[] =>
    r.findings.filter((x) => filter(x.tier)).map((x) => ({ text: `${x.fact} ${x.sourceQuote}`, span: x.sourceSpan }));
  const baseFlags = (b: typeof cleanBase): Flag[] => b.map((x) => ({ text: `${x.quote} ${x.whatIsLost}`, span: x.span }));
  const cases = [];
  for (const pl of f.plants) {
    const s = sentences(easy).find((x) => x.text === pl.sentence);
    if (!s) throw new Error(`Frozen sentence not found in ${f.id}: ${pl.sentence}`);
    const perturbed = easy.slice(0, s.span[0]) + easy.slice(s.span[1]);
    const plant: Plant = { index: pl.index, sentence: pl.sentence, categories: pl.categories as Plant["categories"], perturbed };
    const r = await safe(`${f.id} plant system`, () => analyse(llm, original, perturbed), emptyReport);
    const b = await safe(`${f.id} plant baseline`, () => baseline(llm, original, perturbed), [] as BaselineItem[]);
    const res = {
      sentence: pl.sentence, categories: pl.categories,
      equalvoiceAny: caught(plant, toFlags(cleanReport, () => true), toFlags(r, () => true)),
      equalvoiceShown: caught(plant, toFlags(cleanReport, (t) => t !== "acceptable"), toFlags(r, (t) => t !== "acceptable")),
      equalvoiceCritical: caught(plant, toFlags(cleanReport, (t) => t === "critical"), toFlags(r, (t) => t === "critical")),
      plainPrompt: caught(plant, baseFlags(cleanBase), baseFlags(b)),
    };
    total++; sysAny += +res.equalvoiceAny; sysShown += +res.equalvoiceShown; sysCritical += +res.equalvoiceCritical; base += +res.plainPrompt;
    cases.push(res);
    console.error(`${f.id}: ${res.equalvoiceShown ? "caught" : "missed"} / baseline ${res.plainPrompt ? "caught" : "missed"}: ${pl.sentence.slice(0, 70)}`);
  }
  perDoc.push({ id: f.id, cleanCounts: cleanReport.counts, cleanShown: cleanReport.shown.length, cleanBaselineItems: cleanBase.length, cases });
}
const summary = {
  test: "Planted critical omissions in official UK easy-read documents (gov.uk, OGL v3.0)", model: llm.name, date: new Date().toISOString(),
  plants: total,
  errors,
  caught: { equalvoice_shown: sysShown, equalvoice_as_critical: sysCritical, equalvoice_any_tier: sysAny, plain_prompt: base },
  note: "A plant is caught if the loss appears after deletion and was not already reported on the unmodified easy-read version.",
};
writeFileSync(`results/govuk-${llm.name.replace(/[^\w.-]+/g, "_")}.json`, JSON.stringify({ summary, perDoc }, null, 2));
console.log(JSON.stringify(summary, null, 2));
