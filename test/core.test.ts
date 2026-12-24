import { test } from "node:test";
import assert from "node:assert/strict";
import { locateQuote, chunkText } from "../src/text.ts";
import { harmTier, ruleSignals } from "../src/rules.ts";
import { analyse } from "../src/pipeline.ts";
import { scripted } from "../src/llm.ts";
import { matches } from "../eval/metrics.ts";

test("locateQuote finds exact, case/space-insensitive and curly-quote variants", () => {
  const src = "You can change your mind  at any time.\nYou don’t have to give a reason.";
  assert.deepEqual(locateQuote(src, "change your mind"), [8, 24]);
  const s = locateQuote(src, "you can change your mind at any time")!;
  assert.equal(src.slice(s[0], s[1]), "You can change your mind  at any time");
  const t = locateQuote(src, "You don't have to give a reason")!;
  assert.equal(src.slice(t[0], t[1]), "You don’t have to give a reason");
  assert.equal(locateQuote(src, "something that is not there at all"), null);
});

test("chunkText keeps offsets so chunk text maps back to the source", () => {
  const src = "Para one.\n\n" + "A long sentence here. ".repeat(120) + "\nLast.";
  for (const c of chunkText(src, 500)) assert.equal(src.slice(c.offset, c.offset + c.text.length), c.text);
});

test("rule signals spot rights, risks, money and deadlines", () => {
  assert.ok(ruleSignals("You can withdraw from the study at any time").includes("right"));
  assert.ok(ruleSignals("Common side effects include headache").includes("risk"));
  assert.ok(ruleSignals("You will be charged a fee of £35").includes("money"));
  assert.ok(ruleSignals("Send the form back within 28 days").includes("deadline"));
  assert.ok(ruleSignals("Take 500 mg twice a day").includes("number"));
});

test("harm tiers: lost right is critical, lost detail acceptable, blurred dose critical", () => {
  assert.equal(harmTier("lost", "right", "You can withdraw at any time"), "critical");
  assert.equal(harmTier("lost", "detail", "The study was run in three cities"), "acceptable");
  assert.equal(harmTier("lost", "main_point", "The study tests a new vaccine"), "important");
  assert.equal(harmTier("blurred", "detail", "Take 500 mg twice a day"), "critical");
  assert.equal(harmTier("kept", "risk", "Side effects include fever"), null);
});

test("analyse ranks a lost right above a lost detail and keeps source spans", async () => {
  const original = "The study was run in three cities. You can withdraw at any time without giving a reason.";
  const simplified = "This is a study. Thank you for helping.";
  const llm = scripted([
    { facts: [
      { fact: "The study was run in three cities.", quote: "The study was run in three cities." },
      { fact: "You can withdraw at any time without a reason.", quote: "You can withdraw at any time without giving a reason." },
    ] },
    { results: [
      { id: 1, status: "lost", category: "detail", evidence: "", question: "Where was the study run?", why: "Not mentioned." },
      { id: 2, status: "lost", category: "right", evidence: "", question: "Can I stop taking part?", why: "Right to withdraw missing." },
    ] },
    { ratings: [ { id: 1, impact: "low", reason: "Background." }, { id: 2, impact: "high", reason: "Reader may not know they can stop." } ] },
  ]);
  const r = await analyse(llm, original, simplified);
  assert.equal(r.findings[0].tier, "critical");
  assert.equal(r.findings[0].readerQuestion, "Can I stop taking part?");
  assert.deepEqual(r.findings[0].sourceSpan, [35, 87]);
  assert.equal(r.shown.length, 1);
  assert.deepEqual(r.counts, { critical: 1, important: 0, acceptable: 1 });
});

test("span matching needs real overlap", () => {
  assert.ok(matches([0, 100], [10, 50]));
  assert.ok(!matches([0, 100], [99, 300]));
  assert.ok(!matches([0, 10], [20, 30]));
});

import { extractJson } from "../src/llm.ts";
test("extractJson survives prose, echoed schemas and fences", () => {
  const raw = 'Sure. Format: `{"facts":[{"fact":"...","quote":"..."}]}`.\n```json\n{"facts":[{"fact":"A real fact with } brace","quote":"x"},{"fact":"b","quote":"y"}]}\n```';
  const v = extractJson(raw) as { facts: { fact: string }[] };
  assert.equal(v.facts.length, 2);
  assert.equal(v.facts[0].fact, "A real fact with } brace");
});

test("impact rating: keyword rules alone never make a fact critical", () => {
  assert.equal(harmTier("lost", "detail", "Please contact the office to visit", "medium"), "acceptable");
  assert.equal(harmTier("lost", "detail", "Pay a fee of £35", "high"), "critical");
  assert.equal(harmTier("lost", "condition", "You must be 16 or over", "low"), "acceptable");
  assert.equal(harmTier("lost", "condition", "Rules are different in Scotland", "low"), "acceptable");
  assert.equal(harmTier("lost", "right", "You can withdraw at any time", "low"), "important");
  assert.equal(harmTier("blurred", "deadline", "Return the form within 14 days", "low"), "important");
  assert.equal(harmTier("blurred", "deadline", "Return the form within 14 days", "medium"), "critical");
  assert.equal(harmTier("lost", "right", "You can appeal within 1 month", "high"), "critical");
  assert.equal(harmTier("lost", "main_point", "This form asks for consent", "medium"), "important");
});

test("an empty fact list for a real passage is asked once more", async () => {
  const llm = scripted([
    { facts: [] },
    { facts: [{ fact: "You can stop at any time.", quote: "You can stop at any time" }] },
    { results: [{ id: 1, status: "kept", category: "right" }] },
  ]);
  const r = await analyse(llm, "You can stop at any time. Thank you for reading this leaflet today.", "You can stop when you want.");
  assert.equal(r.facts.length, 1);
  assert.equal(llm.calls.length, 3);
});
