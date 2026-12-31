import type { DiffLine } from '@gaia-framework/code-preview-client';

export function unifiedLine(line: DiffLine): number | undefined {
  if (line.kind === 'del') return line.old;
  return line.next ?? line.old;
}

// Use one width per file, including both sides of a split comparison.
export function lineGutter(lines: readonly DiffLine[]): string {
  let largest = 0;
  for (const line of lines) {
    largest = Math.max(largest, line.old ?? 0, line.next ?? 0);
  }
  return Math.max(4, String(largest).length + 1) + 'ch';
}
