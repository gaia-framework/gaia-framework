import type { CodeEvidence } from '../CodeClient';

export type DiffLine = {
  kind: 'context' | 'add' | 'del' | 'note' | 'hunk';
  text: string;
  old?: number;
  next?: number;
  partner?: string;
};

export type Patch = {
  path: string;
  previous?: string;
  status: string;
  lines: DiffLine[];
  added: number;
  removed: number;
  raw: string;
};

function parseLines(raw: string) {
  const lines: DiffLine[] = [];
  let old = 0,
    next = 0,
    inHunk = false,
    removed = 0,
    added = 0,
    deleted: DiffLine[] = [],
    paired = 0;
  function appendDeletion(text: string) {
    if (paired) resetPairs();
    const line: DiffLine = { kind: 'del', text, old: old++ };
    lines.push(line);
    deleted.push(line);
    removed++;
  }

  function resetPairs() {
    deleted = [];
    paired = 0;
  }

  for (const line of raw.split('\n')) {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)/.exec(line);
    if (header) {
      old = Number(header[1]);
      next = Number(header[2]);
      inHunk = true;
      lines.push({ kind: 'hunk', text: line });
    } else if (inHunk && line.startsWith('-')) {
      appendDeletion(line.slice(1));
      continue;
    } else if (inHunk && line.startsWith('+')) {
      const d = deleted[paired++];
      if (d) d.partner = line.slice(1);
      lines.push({ kind: 'add', text: line.slice(1), next: next++, partner: d?.text });
      added++;
      continue;
    } else if (inHunk && line.startsWith(' ')) {
      lines.push({ kind: 'context', text: line.slice(1), old: old++, next: next++ });
    } else if (line.startsWith('\\')) {
      lines.push({ kind: 'note', text: line });
      continue;
    } else if (/^(Binary files|old mode |new mode |similarity index )/.test(line))
      lines.push({ kind: 'note', text: line });
    resetPairs();
  }
  return { added, removed, lines };
}

export function parseDiff(evidence?: CodeEvidence): Patch[] {
  if (!evidence) return [];
  const chunks = evidence.diff.split(/^(?=diff --git )/m);
  const files = evidence.files?.length
    ? evidence.files
    : chunks
        .filter(Boolean)
        .map((raw) => ({ path: raw.split('\n')[0].split(' b/').pop() || 'Changes', status: 'M' }));
  return files.map((file, i) => {
    const raw = chunks[i] ?? '';
    return { ...file, raw, ...parseLines(raw) };
  });
}

export function changedWords(text: string, other: string) {
  const a = text.match(/\s+|\w+|[^\s\w]+/gu) ?? [],
    b = other.match(/\s+|\w+|[^\s\w]+/gu) ?? [];
  let left = 0,
    right = 0;
  while (left < a.length && a[left] === b[left]) left++;
  while (right < Math.min(a.length, b.length) - left && a[a.length - 1 - right] === b[b.length - 1 - right])
    right++;
  return [
    a.slice(0, left).join(''),
    a.slice(left, a.length - right).join(''),
    a.slice(a.length - right).join(''),
  ];
}

export type LinePair = { before?: DiffLine; after?: DiffLine; header?: string };

// Group neighboring removals and insertions. Never pair across unchanged lines or hunk boundaries.
export function alignLines(lines: DiffLine[]) {
  const result: LinePair[] = [];
  let left: DiffLine[] = [],
    right: DiffLine[] = [];
  function flush() {
    for (let i = 0; i < Math.max(left.length, right.length); i++)
      result.push({ before: left[i], after: right[i] });
    left = [];
    right = [];
  }
  for (const line of lines) {
    if (line.kind === 'del') {
      if (right.length) flush();
      left.push(line);
    } else if (line.kind === 'add') right.push(line);
    else {
      flush();
      result.push(line.kind === 'context' ? { before: line, after: line } : { header: line.text });
    }
  }
  flush();
  return result;
}

/** Export only complete patch bytes. View filters, whitespace and line wrapping never affect Git. */
export function patchDownload(data: CodeEvidence | null | undefined, scope: string) {
  if (
    !data?.diff ||
    data.truncated ||
    !data.diff.startsWith('diff --git ') ||
    data.diff.includes('\uFFFD') ||
    data.diff.includes('\0')
  )
    return;
  const count = data.diff.match(/^diff --git /gm)?.length;
  if (count !== data.files?.length) return;
  return {
    href: 'data:text/x-diff;charset=utf-8,' + encodeURIComponent(data.diff),
    download: 'gaia-' + scope + '-' + data.revision.slice(0, 10) + '.patch',
  };
}
