/** Bound worker summaries at the source so every client can identify a partial preview. */
export function subagentPreview(text: string) {
  if (text.length <= 240) return text;

  const lastUnit = text.charCodeAt(236);
  const end = lastUnit >= 0xd800 && lastUnit <= 0xdbff ? 236 : 237;
  return text.slice(0, end) + '...';
}

/** Keep a short heading and its body distinct when a preview becomes one line. */
export function subagentSummary(text: string) {
  return subagentPreview(text.trim()
    .replace(/^([^\r\n]{1,70}[^\s.?!:;])\r?\n+/, '$1 · ')
    .replace(/\s+/g, ' '));
}
