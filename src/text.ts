// Text helpers: locating verbatim quotes in a source text, span overlap.

export type Span = [number, number];

function normalise(s: string): { text: string; map: number[] } {
  // Lowercase, collapse whitespace, unify quotes/dashes; keep a map back to original offsets.
  const out: string[] = [];
  const map: number[] = [];
  let prevSpace = false;
  for (let i = 0; i < s.length; i++) {
    let c = s[i].toLowerCase();
    if (/[\u2018\u2019\u201B`´]/.test(c)) c = "'";
    if (/[\u201C\u201D\u201E]/.test(c)) c = '"';
    if (/[\u2010-\u2015]/.test(c)) c = "-";
    if (/\s/.test(c)) {
      if (prevSpace) continue;
      c = " ";
      prevSpace = true;
    } else {
      prevSpace = false;
    }
    out.push(c);
    map.push(i);
  }
  return { text: out.join(""), map };
}

/** Find a quote in the source. Exact first, then whitespace/case-insensitive, then longest matching prefix of words. */
export function locateQuote(source: string, quote: string): Span | null {
  const q = quote.trim().replace(/^["'“”]+|["'“”.]+$/g, "");
  if (q.length < 3) return null;
  const exact = source.indexOf(q);
  if (exact >= 0) return [exact, exact + q.length];
  const ns = normalise(source);
  const nq = normalise(q).text;
  const idx = ns.text.indexOf(nq);
  if (idx >= 0) return [ns.map[idx], ns.map[idx + nq.length - 1] + 1];
  // Fallback: longest prefix of at least 5 words that matches.
  const words = nq.split(" ");
  for (let n = words.length - 1; n >= 5; n--) {
    const part = words.slice(0, n).join(" ");
    const j = ns.text.indexOf(part);
    if (j >= 0) return [ns.map[j], ns.map[j + part.length - 1] + 1];
  }
  return null;
}

export function overlap(a: Span, b: Span): number {
  return Math.max(0, Math.min(a[1], b[1]) - Math.max(a[0], b[0]));
}

/** Split text into chunks of whole paragraphs (or sentences when a paragraph is too long), each at most maxChars. */
export function chunkText(text: string, maxChars = 1800): { text: string; offset: number }[] {
  const chunks: { text: string; offset: number }[] = [];
  const parts: { text: string; offset: number }[] = [];
  const re = /[^\n]+(\n+|$)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m[0].length === 0) { re.lastIndex++; continue; }
    if (m[0].length <= maxChars) { parts.push({ text: m[0], offset: m.index }); continue; }
    const sre = /[^.!?]+[.!?]*\s*/g;
    let s: RegExpExecArray | null;
    while ((s = sre.exec(m[0])) !== null) {
      if (s[0].length === 0) { sre.lastIndex++; continue; }
      parts.push({ text: s[0], offset: m.index + s.index });
    }
  }
  let cur: { text: string; offset: number } | null = null;
  for (const p of parts) {
    if (cur && cur.text.length + p.text.length > maxChars) { chunks.push(cur); cur = null; }
    if (!cur) cur = { text: p.text, offset: p.offset };
    else cur.text += p.text;
  }
  if (cur) chunks.push(cur);
  return chunks;
}
