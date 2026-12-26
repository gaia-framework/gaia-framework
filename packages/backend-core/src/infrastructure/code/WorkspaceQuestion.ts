// Suggested answers are optional. A malformed suggestion list must not
// interrupt the durable run or change which operation the tool performs.
function choices(raw: unknown) {
  let value = raw;
  if (typeof raw === 'string') {
    if (raw.length > 4000 || !raw.trim().startsWith('[')) return [];
    try {
      value = JSON.parse(raw);
    } catch {
      return [];
    }
  }

  if (!Array.isArray(value) || value.length > 5) return [];
  const options = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== 'string' || !entry.trim() || entry.length > 120) return [];
    options.add(entry.trim());
  }
  return [...options];
}

export function workspaceQuestion(content: unknown, path: unknown) {
  if (typeof content === 'string' && content.trim()) {
    if (content.length > 1000) return;
    return { text: content.trim(), options: choices(path) };
  }

  // Some models put the question in the first string field instead.
  // Accept only a complete, bounded question, never a file or JSON payload.
  if (typeof path !== 'string' || path.length > 1000) return;
  const text = path.trim();
  if (text.length < 2 || text.startsWith('[') || text.startsWith('{') || !/[?？]$/.test(text)) return;
  return { text, options: [] };
}
