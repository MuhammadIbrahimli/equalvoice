// Deterministic harm signals. They do not depend on a model, so part of every harm decision
// can be checked without trusting an LLM.

export type Category =
  | "risk"          // risks, side effects, dangers, warnings
  | "right"         // rights and choices: refuse, withdraw, appeal, complain, ask for help
  | "deadline"      // dates, time limits, when something must happen
  | "money"         // costs, fees, fines, payments, benefits amounts
  | "number"        // doses, quantities, frequencies, percentages
  | "condition"     // conditions, exceptions, negations: only if, unless, not, except
  | "obligation"    // what the reader must do
  | "contact"       // who to contact, how
  | "main_point"    // the purpose or main message of the document
  | "detail";       // background, examples, repetition

export const CRITICAL: ReadonlySet<Category> = new Set<Category>([
  "risk", "right", "deadline", "money", "number", "condition", "obligation", "contact",
]);

const PATTERNS: { cat: Category; re: RegExp }[] = [
  { cat: "risk", re: /\b(risks?|side[- ]effects?|adverse|harm(ful)?|danger(ous)?|warning|allerg(y|ic|ies)|complications?|death|die|fatal|injur(y|ies)|bleeding|infection|pregnan(t|cy))\b/i },
  { cat: "right", re: /\b(right to|you (can|may) (refuse|withdraw|decline|stop|say no|change your mind|appeal|complain|ask)|withdraw(al)?|refuse|decline|appeal|complain(t)?|voluntary|free to|without (giving )?(a )?reason|consent)\b/i },
  { cat: "deadline", re: /\b(by|before|until|within|no later than|deadline|expires?)\b[^.]{0,40}\b(\d{1,2}(st|nd|rd|th)?|days?|weeks?|months?|years?|january|february|march|april|may|june|july|august|september|october|november|december|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i },
  { cat: "money", re: /([£$€₹]\s?\d|\b\d[\d,.]*\s?(pounds|dollars|euros|rupees)\b|\b(fees?|fines?|charged?|charges|costs?|free of charge|pay (less|more|for|back)|penalt(y|ies)|refunds?|overpaid|overpayment|debt)\b)/i },
  { cat: "number", re: /\b\d+([.,]\d+)?\s?(mg|ml|g|kg|mcg|µg|%|percent|times|tablets?|doses?|hours?|units?)\b|\b(once|twice|three times) (a|per|every)\b/i },
  { cat: "condition", re: /\b(only if|unless|except|if you (are|have|do not|don't)|provided that|as long as|not|never|no longer|cannot|can't|must not|mustn't|do not|don't)\b/i },
  { cat: "obligation", re: /\b(you must|you need to|you have to|you should|required|is necessary)\b/i },
  { cat: "contact", re: /\b(call|phone|telephone|email|contact|helpline|ring|visit|write to)\b[^.]{0,60}(\d{3,}|@|www\.|\.uk|\.org|\.gov|doctor|gp|nurse|pharmacist|office)/i },
];

/** Categories whose patterns fire on the text. Order follows CRITICAL priority. */
export function ruleSignals(text: string): Category[] {
  const out: Category[] = [];
  for (const p of PATTERNS) if (p.re.test(text)) out.push(p.cat);
  return out;
}

export type Status = "kept" | "blurred" | "lost" | "changed";
export type Tier = "critical" | "important" | "acceptable";

/**
 * Harm tier for a finding. A fact counts as critical when the model or the rules put it in a
 * critical category and it was lost or changed. A blurred fact is critical only if it carries a
 * number, a deadline, money or a condition (blurring those changes what the reader can act on).
 */
export type Impact = "high" | "medium" | "low";

export function harmTier(status: Status, modelCategory: Category, factText: string, impact?: Impact): Tier | null {
  if (status === "kept") return null;
  if (impact) {
    const rules = ruleSignals(factText);
    // When the model's category and an independent rule agree (a right named as a right, a deadline with a date, an
    // amount of money...), the deterministic tier stands; the impact rating can only lower it by one level.
    const agree = rules.some((c) => c === "money" || c === "number" || c === "deadline") ||
      (modelCategory !== "condition" && CRITICAL.has(modelCategory) && rules.includes(modelCategory));
    if (agree) {
      const base = harmTier(status, modelCategory, factText);
      if (impact !== "low" || !base) return base;
      return base === "critical" ? "important" : "acceptable";
    }
    // Otherwise two signals must agree for "critical": the reader-impact rating and the kind of fact.
    // Keyword rules alone never make a fact critical.
    const kind = CRITICAL.has(modelCategory) || rules.some((c) => c === "money" || c === "number" || c === "deadline");
    if (impact === "low") return "acceptable";
    if (impact === "high") return kind ? "critical" : "important";
    return kind || modelCategory === "main_point" ? "important" : "acceptable";
  }
  const rules = ruleSignals(factText);
  const critical = CRITICAL.has(modelCategory) || rules.some((c) => CRITICAL.has(c) && c !== "condition") ||
    // A bare negation word is common; count it only when the model also saw a condition.
    (rules.includes("condition") && modelCategory === "condition");
  if (status === "lost" || status === "changed") {
    if (critical) return "critical";
    return modelCategory === "main_point" ? "important" : "acceptable";
  }
  // blurred
  const precise: Category[] = ["number", "deadline", "money", "condition"];
  if (precise.includes(modelCategory) || rules.some((c) => precise.includes(c) && c !== "condition")) return "critical";
  if (critical || modelCategory === "main_point") return "important";
  return "acceptable";
}
