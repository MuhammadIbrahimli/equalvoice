import { overlap, type Span } from "../src/text.ts";

/** A gold span counts as found when a predicted span covers 30% of it, or a gold span covers half of the prediction. */
export function matches(gold: Span, pred: Span): boolean {
  const o = overlap(gold, pred);
  if (o === 0) return false;
  return o >= 0.3 * (gold[1] - gold[0]) || o >= 0.5 * (pred[1] - pred[0]);
}

export function goldFound(goldSpans: Span[], preds: Span[]): boolean {
  return goldSpans.some((g) => preds.some((p) => matches(g, p)));
}

/** Deterministic resampling so confidence intervals are reproducible. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
}

/** Percentile bootstrap over documents for a ratio sum(num)/sum(den). */
export function bootstrapRatio(num: number[], den: number[], iters = 2000, seed = 7): [number, number] {
  const r = rng(seed);
  const vals: number[] = [];
  for (let i = 0; i < iters; i++) {
    let n = 0, d = 0;
    for (let j = 0; j < num.length; j++) { const k = Math.floor(r() * num.length); n += num[k]; d += den[k]; }
    vals.push(d ? n / d : 0);
  }
  vals.sort((a, b) => a - b);
  return [vals[Math.floor(0.025 * iters)], vals[Math.floor(0.975 * iters)]];
}

/** Bootstrap CI of the difference between two ratios measured on the same documents. */
export function bootstrapDiff(numA: number[], numB: number[], den: number[], iters = 2000, seed = 11): [number, number] {
  const r = rng(seed);
  const vals: number[] = [];
  for (let i = 0; i < iters; i++) {
    let a = 0, b = 0, d = 0;
    for (let j = 0; j < den.length; j++) { const k = Math.floor(r() * den.length); a += numA[k]; b += numB[k]; d += den[k]; }
    vals.push(d ? (a - b) / d : 0);
  }
  vals.sort((x, y) => x - y);
  return [vals[Math.floor(0.025 * iters)], vals[Math.floor(0.975 * iters)]];
}
