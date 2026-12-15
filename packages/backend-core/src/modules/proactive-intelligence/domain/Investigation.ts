interface Excerpt {
  text: string;
  createdAt: Date;
  role: string;
}

const filler = new Set(
  'i me my we in of are can on to it from at today tomorrow will have need should want promised plan by before an the and for after with am going'.split(
    ' ',
  ),
);

function terms(text: string) {
  const tokens = text.toLowerCase().match(/[\p{L}\p{N}_-]+/gu) ?? [];
  return new Set(tokens.filter((t) => t.length >= 2 && !filler.has(t)));
}

export function investigationQuery(summary: string) {
  // Search for subject matter. "I will" and "tomorrow" occur in almost every commitment.
  return [...terms(summary.slice(0, 180))].join(' ');
}

export function bestExcerpt(messages: readonly Excerpt[], query: string, since: number, semantic: boolean) {
  const allowed = messages.filter((m) => m.role === 'user' && m.createdAt.getTime() >= since);
  const subject = terms(query);
  const ranked = allowed
    .map((message) => {
      const words = terms(message.text);
      const matches = [...subject].filter((t) => words.has(t));
      return { text: message.text, matches };
    })
    .sort((a, b) => b.matches.length - a.matches.length);
  const best = ranked[0];
  if (!best) return;
  // Semantic scores apply to a chunk. Do not guess which of several speakers'
  // turns explains a match, or attribute a pre-consent match to a newer message.
  if (!best.matches.length) {
    if (!semantic || allowed.length !== 1 || messages.some((m) => m.createdAt.getTime() < since)) return;
    return best.text.slice(0, 400);
  }
  const position = best.text.toLowerCase().indexOf(best.matches[0]);
  const start = Math.max(0, position - 100);
  return (start ? '…' : '') + best.text.slice(start, start + 400);
}
