/** Preserve the excerpt format: each complete <...> span becomes one space. */
export function replaceMarkupWithSpaces(text: string): string {
  const parts: string[] = [];
  let offset = 0;
  let open = text.indexOf('<');
  while (open !== -1) {
    const close = text.indexOf('>', open + 1);
    if (close === -1) break;
    parts.push(text.slice(offset, open), ' ');
    offset = close + 1;
    open = text.indexOf('<', offset);
  }
  return parts.length ? parts.join('') + text.slice(offset) : text;
}
