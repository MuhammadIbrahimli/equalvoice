// EqualVoice core: original + simplified text -> findings ranked by harm to the reader.
import type { LLM } from "./json.ts";
import { chunkText, locateQuote, type Span } from "./text.ts";
import { harmTier, type Category, type Status, type Tier } from "./rules.ts";

export type Fact = { id: number; fact: string; quote: string; span: Span | null };

export type Finding = {
  factId: number;
  fact: string;
  sourceQuote: string;
  sourceSpan: Span | null;
  status: Exclude<Status, "kept">;
  category: Category;
  tier: Tier;
  simplifiedEvidence: string; // what the simplified text says instead ("" if nothing)
  readerQuestion: string;     // the question the reader can no longer answer
  why: string;
};

export type Report = {
  facts: Fact[];
  findings: Finding[];       // every non-kept fact, ranked
  shown: Finding[];          // what an editor sees: critical and important only
  counts: Record<Tier, number>;
};

const EXTRACT_SYSTEM = `You split a document into atomic facts for a meaning check.
An atomic fact is one claim a reader could act on or be asked about: one risk, one right, one date, one amount, one condition, one instruction, one finding.
Rules:
- Cover the whole passage. Do not skip negations, conditions, exceptions, numbers, dates, amounts, contacts.
- "quote" must be copied character for character from the passage: the shortest contiguous span that states the fact.
- "fact" restates it in plain words, keeping every number and condition.
Return JSON: {"facts":[{"fact":"...","quote":"..."}]}`;

const CHECK_SYSTEM = `You check whether a simplified version of a document still tells the reader each fact from the original.
For each fact decide "status":
- "kept": the simplified text states it (simpler words are fine).
- "blurred": it is there but vaguer, so the reader loses something specific (a number, a date, a condition, who, how much, how often).
- "lost": the simplified text does not say it at all.
- "changed": the simplified text says something different or contradicts it.
Also give "category", one of: risk, right, deadline, money, number, condition, obligation, contact, main_point, detail.
- right = a choice or entitlement of the reader (refuse, withdraw, appeal, complain, ask for help).
- main_point = the purpose or main message of the document. detail = background, examples, repetition.
For every fact that is not "kept", give:
- "evidence": the words in the simplified text that come closest ("" if none),
- "question": one short question in plain English that the reader of the simplified text can no longer answer correctly,
- "why": one short sentence.
Judge only against the simplified text given. Return JSON: {"results":[{"id":1,"status":"...","category":"...","evidence":"...","question":"...","why":"..."}]}`;

export async function extractFacts(llm: LLM, original: string): Promise<Fact[]> {
  const facts: Fact[] = [];
  for (const chunk of chunkText(original)) {
    const out = await llm.json<{ facts?: { fact: string; quote: string }[] }>([
      { role: "system", content: EXTRACT_SYSTEM },
      { role: "user", content: `Passage:\n"""\n${chunk.text}\n"""` },
    ]);
    for (const f of out.facts ?? []) {
      if (!f || typeof f.fact !== "string" || typeof f.quote !== "string") continue;
      const local = locateQuote(chunk.text, f.quote);
      const span: Span | null = local ? [local[0] + chunk.offset, local[1] + chunk.offset] : locateQuote(original, f.quote);
      facts.push({ id: facts.length + 1, fact: f.fact, quote: f.quote, span });
    }
  }
  return facts;
}

type CheckResult = { id: number; status: Status; category: Category; evidence?: string; question?: string; why?: string };

const STATUSES = new Set(["kept", "blurred", "lost", "changed"]);
const CATEGORIES = new Set(["risk", "right", "deadline", "money", "number", "condition", "obligation", "contact", "main_point", "detail"]);

export async function checkFacts(llm: LLM, facts: Fact[], simplified: string, batchSize = 40): Promise<Map<number, CheckResult>> {
  const results = new Map<number, CheckResult>();
  for (let i = 0; i < facts.length; i += batchSize) {
    const batch = facts.slice(i, i + batchSize);
    const list = batch.map((f) => `${f.id}. ${f.fact}`).join("\n");
    const out = await llm.json<{ results?: CheckResult[] }>([
      { role: "system", content: CHECK_SYSTEM },
      { role: "user", content: `Simplified text:\n"""\n${simplified}\n"""\n\nFacts from the original:\n${list}` },
    ]);
    for (const r of out.results ?? []) {
      if (!r || !batch.some((f) => f.id === r.id)) continue;
      results.set(r.id, {
        id: r.id,
        status: STATUSES.has(r.status) ? r.status : "kept",
        category: CATEGORIES.has(r.category) ? r.category : "detail",
        evidence: r.evidence ?? "",
        question: r.question ?? "",
        why: r.why ?? "",
      });
    }
  }
  return results;
}

const TIER_ORDER: Record<Tier, number> = { critical: 0, important: 1, acceptable: 2 };

export async function analyse(llm: LLM, original: string, simplified: string): Promise<Report> {
  const facts = await extractFacts(llm, original);
  const checks = await checkFacts(llm, facts, simplified);
  const findings: Finding[] = [];
  for (const f of facts) {
    const c = checks.get(f.id);
    if (!c || c.status === "kept") continue;
    const tier = harmTier(c.status, c.category, `${f.fact} ${f.quote}`);
    if (!tier) continue;
    findings.push({
      factId: f.id, fact: f.fact, sourceQuote: f.quote, sourceSpan: f.span,
      status: c.status, category: c.category, tier,
      simplifiedEvidence: c.evidence ?? "", readerQuestion: c.question ?? "", why: c.why ?? "",
    });
  }
  findings.sort((a, b) => TIER_ORDER[a.tier] - TIER_ORDER[b.tier] || (a.sourceSpan?.[0] ?? 1e9) - (b.sourceSpan?.[0] ?? 1e9));
  const counts: Record<Tier, number> = { critical: 0, important: 0, acceptable: 0 };
  for (const x of findings) counts[x.tier]++;
  return { facts, findings, shown: findings.filter((x) => x.tier !== "acceptable"), counts };
}
