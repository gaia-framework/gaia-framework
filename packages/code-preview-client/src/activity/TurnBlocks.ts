type TurnBlock = { kind: 'text'; text: string } | { kind: 'code'; text: string; language: string };

// Only complete, top-level fences are actionable. Keep the source verbatim,
// excluding the line separator that introduces the closing fence.
export function turnBlocks(source: string): TurnBlock[] {
  const blocks: TurnBlock[] = [];
  let start = 0;
  let opening: { marker: string; language: string; start: number; body: number } | undefined;

  // Match the line first so a long fence cannot backtrack into the info string.
  for (const match of source.matchAll(/^(?:\x60{3}|~{3})[^\r\n]*(?:\r?\n|$)/gm)) {
    const [line] = match;
    const marker = /^(?:\x60+|~+)/.exec(line)![0];
    const info = line.slice(marker.length);
    if (!opening) {
      if (marker.startsWith('\x60') && info.includes('\x60')) continue;
      const language = info.trim().split(/\s+/, 1)[0];
      opening = { marker, language, start: match.index, body: match.index + line.length };
      continue;
    }
    if (!marker.startsWith(opening.marker) || info.trim()) continue;

    const before = source.slice(start, opening.start).trimEnd();
    if (before) blocks.push({ kind: 'text', text: before });
    const text = source.slice(opening.body, match.index).replace(/\r?\n$/, '');
    blocks.push({ kind: 'code', text, language: opening.language });
    start = match.index + line.length;
    // Skip empty lines around the rendered block, without stripping indentation.
    while (start < source.length && (source[start] === '\r' || source[start] === '\n')) start++;
    opening = undefined;
  }

  if (start < source.length) blocks.push({ kind: 'text', text: source.slice(start) });
  return blocks;
}
