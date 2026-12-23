// Planted-omission stress test. Ground truth is exact: we delete one sentence that states a
// critical fact from a real easy-read text and check whether the method reports the loss.
// Sentence selection is deterministic (rule signals only), fixed before any model run.
import { ruleSignals, CRITICAL, type Category } from "../src/rules.ts";
import { locateQuote, overlap, type Span } from "../src/text.ts";

export type Plant = { index: number; sentence: string; categories: Category[]; perturbed: string };

/** Sentences of an easy-read text (easy-read puts one idea per line, so split on lines and full stops). */
export function sentences(text: string): { text: string; span: Span }[] {
  const out: { text: string; span: Span }[] = [];
  // A sentence ends at . ! ? followed by whitespace, or at a line break (so "www.gov.uk" stays whole).
  const re = /(?:[^\n.!?]|[.!?](?=\S))+(?:[.!?](?=\s|$))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const raw = m[0];
    const lead = raw.length - raw.trimStart().length;
    const t = raw.trim();
    const words = t.split(/\s+/).length;
    if (words >= 4 && words <= 40) out.push({ text: t, span: [m.index + lead, m.index + lead + t.length] });
  }
  return out;
}

/** Up to maxPerDoc sentences with a critical rule signal, spread across the document. */
export function choosePlants(easy: string, maxPerDoc = 8): Plant[] {
  const all = sentences(easy).map((s, i) => ({ ...s, i, cats: ruleSignals(s.text).filter((c) => CRITICAL.has(c) && c !== "condition") }))
    .filter((s) => s.cats.length > 0);
  const step = Math.max(1, Math.floor(all.length / maxPerDoc));
  const picked = all.filter((_, k) => k % step === 0).slice(0, maxPerDoc);
  return picked.map((s) => ({
    index: s.i, sentence: s.text, categories: s.cats,
    perturbed: easy.slice(0, s.span[0]) + easy.slice(s.span[1]),
  }));
}

/**
 * Differential scoring: a plant counts as caught if the perturbed run reports a loss whose
 * source quote (in the original) is semantically tied to the deleted sentence, judged by
 * shared content words, and the clean run did not already report that same loss.
 */
export function contentWords(s: string): Set<string> {
  const stop = new Set("the a an and or of to in on for with is are be you your we our will can this that it at by from as if not do".split(" "));
  return new Set(s.toLowerCase().replace(/[^a-z0-9£$€% ]/g, " ").split(/\s+/).filter((w) => w.length > 2 && !stop.has(w)));
}

export function similarity(a: string, b: string): number {
  const A = contentWords(a), B = contentWords(b);
  if (!A.size || !B.size) return 0;
  let n = 0;
  for (const w of A) if (B.has(w)) n++;
  return n / Math.min(A.size, B.size);
}

export type Flag = { text: string; span: Span | null };

export function caught(plant: Plant, clean: Flag[], perturbed: Flag[], threshold = 0.5): boolean {
  const related = (f: Flag) => similarity(f.text, plant.sentence) >= threshold;
  const before = clean.filter(related);
  const after = perturbed.filter(related);
  const sameAsBefore = (f: Flag) => before.some((b) => b.span && f.span && overlap(b.span, f.span) > 0);
  return after.some((f) => !sameAsBefore(f));
}

export { locateQuote };
