import type { CallLine } from '@gaia-framework/code-preview-client';

export const updatePrefix = 'Code · ';

export function isTaskStatus(line: CallLine) {
  return (
    line.speaker === 'assistant' &&
    (line.kind === 'status' || (!line.kind && line.text.startsWith(updatePrefix)))
  );
}

export function transcriptText(line: CallLine) {
  return isTaskStatus(line) && line.text.startsWith(updatePrefix)
    ? line.text.slice(updatePrefix.length)
    : line.text;
}

function callGroups(lines: CallLine[]) {
  const groups = new Map<string | undefined, CallLine[]>();
  for (const line of lines) {
    const group = groups.get(line.callId);
    if (group) group.push(line);
    else groups.set(line.callId, [line]);
  }
  // A Live provider can finish transcribing the caller after the reply.
  // The server supplies normalized ISO timestamps. Preserve ties and old archives.
  for (const [callId, group] of groups) {
    if (!callId) continue;
    group.sort((a, b) => {
      if (a.at < b.at) return -1;
      if (a.at > b.at) return 1;
      return 0;
    });
  }
  return Array.from(groups.values());
}

function attachClip(line: CallLine, key: string, receipts: Map<string, number>, rows: CallLine[]) {
  // Some providers quote the complete status when reading it back.
  // Prefer an exact match and preserve any quotes within the message.
  const quoted =
    (key.startsWith('"') && key.endsWith('"')) || (key.startsWith('“') && key.endsWith('”'));
  const match = quoted && !receipts.has(key) ? key.slice(1, -1).trim() : key;
  const index = receipts.get(match);
  if (index === undefined) return false;
  const original = rows[index];
  const delay = Date.parse(line.at) - Date.parse(original.at);
  if (!Number.isFinite(delay) || delay < 0 || delay > 60000) return false;
  rows[index] = { ...original, id: line.id, clip: true };
  receipts.delete(match);
  return true;
}

// Keep server receipts visible immediately, then attach the original audio
// when the voice model says the same thing. Never combine decisions by time alone.
export function transcriptGroups(saved: CallLine[], incoming: CallLine[]) {
  const seen = new Set<string>();
  const unique = [];
  for (const line of [...saved, ...incoming]) {
    if (seen.has(line.id)) continue;
    seen.add(line.id);
    unique.push(line);
  }

  // A delayed caller caption can divide two previously adjacent messages.
  // Establish speech order before looking up matching receipts in each turn.
  return callGroups(unique).map((group) => {
    const rows: CallLine[] = [];
    const receipts = new Map<string, number>();
    for (const line of group) {
      const key = transcriptText(line).trim().replace(/\s+/gu, ' ');
      if (line.speaker === 'user') {
        receipts.clear();
      } else if (!line.clip && isTaskStatus(line)) {
        receipts.set(key, rows.length);
      } else if (line.clip && attachClip(line, key, receipts, rows)) {
        continue;
      } else {
        receipts.clear();
      }
      rows.push(line);
    }
    return rows;
  });
}
