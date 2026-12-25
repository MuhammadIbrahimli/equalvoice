// Evaluation on InfoLossQA (Trienes et al., ACL 2024; annotations CC BY 4.0).
// Gold: 1,000 human-annotated information-loss items, each with evidence spans in the original.
// Question: how many of them does each method point to in the original text?
//
// Usage: node eval/infolossqa.ts --split dev|test [--limit N] [--only system|baseline|human]
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { configFromEnv, openAICompatible } from "../src/llm.ts";
import { analyse, type Report } from "../src/pipeline.ts";
import { baseline, type BaselineItem } from "../src/baseline.ts";
import type { Span } from "../src/text.ts";
import { goldFound, matches, bootstrapRatio, bootstrapDiff } from "./metrics.ts";

type Doc = { PMCID: number; abstract: string; simplification: string };
type Q = { PMCID: number; category: "omission" | "concept"; question: string; input_idx: Span[]; annotator: string };

const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i].replace(/^--/, ""), process.argv[i + 1]);
const split = args.get("split") ?? "dev";
const limit = Number(args.get("limit") ?? 0);
const only = args.get("only");
const dataDir = process.env.EV_DATA ?? "data/InfoLossQA/data/infolossqa-v1.0";

const docs: Doc[] = JSON.parse(readFileSync(join(dataDir, "documents.json"), "utf8"));
const questions: Q[] = JSON.parse(readFileSync(join(dataDir, "questions.json"), "utf8"));

// Fixed split: documents sorted by PMCID, first 30 for development (prompt tuning), the other 74 for the reported test.
const ids = docs.map((d) => d.PMCID).sort((a, b) => a - b);
const devIds = new Set(ids.slice(0, 30));
let selected = docs.filter((d) => (split === "dev" ? devIds.has(d.PMCID) : !devIds.has(d.PMCID))).sort((a, b) => a.PMCID - b.PMCID);
if (limit) selected = selected.slice(0, limit);
const onlyPmcid = Number(args.get("pmcid") ?? 0);
if (onlyPmcid) selected = selected.filter((d) => d.PMCID === onlyPmcid);

const cfg = configFromEnv();
const llm = openAICompatible(cfg);
mkdirSync("results", { recursive: true });

type Row = { pmcid: number; gold: number; goldOmission: number; sysAll: number; sysShown: number; base: number; sysAllOm: number; baseOm: number;
  sysFlags: number; sysShownFlags: number; baseFlags: number; sysFlagsHit: number; sysShownFlagsHit: number; baseFlagsHit: number;
  sysUnlocated: number; baseUnlocated: number; humanFound: number; humanGold: number };

const rows: Row[] = [];
let errors = 0;
const outputs: { pmcid: number; report?: Report; baseline?: BaselineItem[] }[] = [];

for (const [n, doc] of selected.entries()) {
  const gold = questions.filter((q) => q.PMCID === doc.PMCID);
  const goldSpans = gold.map((q) => q.input_idx);
  let report: Report | undefined;
  let base: BaselineItem[] | undefined;
  try {
    if (only !== "baseline" && only !== "human") report = await analyse(llm, doc.abstract, doc.simplification);
  } catch (e) { errors++; console.error(`PMCID ${doc.PMCID} system error: ${(e as Error).message.slice(0, 200)}`); report = { facts: [], findings: [], shown: [], counts: { critical: 0, important: 0, acceptable: 0 } }; }
  try {
    if (only !== "system" && only !== "human") base = await baseline(llm, doc.abstract, doc.simplification);
  } catch (e) { errors++; console.error(`PMCID ${doc.PMCID} baseline error: ${(e as Error).message.slice(0, 200)}`); base = []; }

  const allSpans = (report?.findings ?? []).map((f) => f.sourceSpan).filter((s): s is Span => !!s);
  const shownSpans = (report?.shown ?? []).map((f) => f.sourceSpan).filter((s): s is Span => !!s);
  const baseSpans = (base ?? []).map((b) => b.span).filter((s): s is Span => !!s);
  const allGold = goldSpans.flat();
  const hit = (spans: Span[]) => spans.filter((p) => allGold.some((g) => matches(g, p))).length;

  // Human ceiling: does the other annotator's set of items point to the same place?
  const annotators = [...new Set(gold.map((q) => q.annotator))];
  let humanFound = 0, humanGold = 0;
  if (annotators.length === 2) {
    for (const [a, b] of [[0, 1], [1, 0]]) {
      const ga = gold.filter((q) => q.annotator === annotators[a]);
      const pb = gold.filter((q) => q.annotator === annotators[b]).flatMap((q) => q.input_idx);
      humanGold += ga.length;
      humanFound += ga.filter((q) => goldFound(q.input_idx, pb)).length;
    }
  }

  const om = gold.filter((q) => q.category === "omission");
  rows.push({
    pmcid: doc.PMCID, gold: gold.length, goldOmission: om.length,
    sysAll: gold.filter((q) => goldFound(q.input_idx, allSpans)).length,
    sysShown: gold.filter((q) => goldFound(q.input_idx, shownSpans)).length,
    base: gold.filter((q) => goldFound(q.input_idx, baseSpans)).length,
    sysAllOm: om.filter((q) => goldFound(q.input_idx, allSpans)).length,
    baseOm: om.filter((q) => goldFound(q.input_idx, baseSpans)).length,
    sysFlags: allSpans.length, sysShownFlags: shownSpans.length, baseFlags: baseSpans.length,
    sysFlagsHit: hit(allSpans), sysShownFlagsHit: hit(shownSpans), baseFlagsHit: hit(baseSpans),
    sysUnlocated: (report?.findings ?? []).length - allSpans.length,
    baseUnlocated: (base ?? []).length - baseSpans.length,
    humanFound, humanGold,
  });
  outputs.push({ pmcid: doc.PMCID, report, baseline: base });
  console.error(`[${n + 1}/${selected.length}] PMCID ${doc.PMCID}: gold ${gold.length}, system ${rows.at(-1)!.sysAll}, baseline ${rows.at(-1)!.base}`);
}

const sum = (k: keyof Row) => rows.reduce((a, r) => a + (r[k] as number), 0);
const col = (k: keyof Row) => rows.map((r) => r[k] as number);
const pct = (a: number, b: number) => (b ? Math.round((1000 * a) / b) / 10 : 0);
const ci = (num: keyof Row, den: keyof Row) => bootstrapRatio(col(num), col(den)).map((x) => Math.round(1000 * x) / 10);

const summary = {
  dataset: "InfoLossQA v1.0 (CC BY 4.0)", split, documents: rows.length, model: llm.name, date: new Date().toISOString(),
  goldItems: sum("gold"),
  errors,
  recall: {
    equalvoice_all: { pct: pct(sum("sysAll"), sum("gold")), ci95: ci("sysAll", "gold") },
    equalvoice_shown: { pct: pct(sum("sysShown"), sum("gold")), ci95: ci("sysShown", "gold") },
    plain_prompt: { pct: pct(sum("base"), sum("gold")), ci95: ci("base", "gold") },
    difference_all_minus_plain_ci95: bootstrapDiff(col("sysAll"), col("base"), col("gold")).map((x) => Math.round(1000 * x) / 10),
    human_other_annotator: { pct: pct(sum("humanFound"), sum("humanGold")) },
  },
  recallDeletionsOnly: { equalvoice_all: pct(sum("sysAllOm"), sum("goldOmission")), plain_prompt: pct(sum("baseOm"), sum("goldOmission")) },
  flagsPerDoc: { equalvoice_all: sum("sysFlags") / rows.length, equalvoice_shown: sum("sysShownFlags") / rows.length, plain_prompt: sum("baseFlags") / rows.length },
  flagsOnGold: { equalvoice_all: pct(sum("sysFlagsHit"), sum("sysFlags")), equalvoice_shown: pct(sum("sysShownFlagsHit"), sum("sysShownFlags")), plain_prompt: pct(sum("baseFlagsHit"), sum("baseFlags")) },
  unlocatedQuotes: { equalvoice: sum("sysUnlocated"), plain_prompt: sum("baseUnlocated") },
  note: "Recall = share of human-annotated loss items whose evidence span in the original is pointed to. flagsOnGold is a lower bound on precision: annotators did not mark every loss.",
};
const tag = `${split}-${cfg.model.replace(/[^\w.-]+/g, "_")}`;
writeFileSync(`results/infolossqa-${tag}.json`, JSON.stringify({ summary, rows, outputs }, null, 2));
console.log(JSON.stringify(summary, null, 2));
