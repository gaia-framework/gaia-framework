import { test, expect } from 'vitest';
import { alignLines, parseDiff, changedWords } from '@gaia-framework/code-preview-client';

const data = {
  revision: '1',
  files: [
    { path: 'one', status: 'M' },
    { path: 'two', status: 'A' },
  ],
  checks: [],
  truncated: false,
  diff: 'diff --git a/one b/one\n--- a/one\n+++ b/one\n@@ -9,2 +9,3 @@\n context\n-before now\n+after now\n+new\n@@ -21 +22 @@\n xx\ndiff --git a/two b/two\n@@ -0,0 +1 @@\n+++text\n\\ No newline at end of file\n',
};
test('restarts both gutters for hunks, handles pluses within content and ignores metadata', () => {
  const [first, second] = parseDiff(data);
  expect([first.added, first.removed, second.added]).toEqual([2, 1, 1]);
  expect(first.lines[2]).toMatchObject({ old: 10, partner: 'after now' });
  expect(first.lines[3]).toMatchObject({ next: 10, partner: 'before now' });
  expect(first.lines.at(-1)).toMatchObject({ old: 21, next: 22 });
  expect(second.lines[1]).toMatchObject({ next: 1, text: '++text' });
  expect(second.lines[2].kind).toBe('note');
  expect(changedWords('after now', 'before now')).toEqual(['', 'after', ' now']);
});
test('marks missing previews and retains paths on a limited comparison', () => {
  const files = parseDiff({ ...data, truncated: true, diff: data.diff.split('diff --git a/two')[0] });
  expect(files[1]).toMatchObject({ path: 'two', lines: [] });
});
test('aligns split view replacements without carrying insertions over a hunk boundary', () => {
  const pairs = alignLines(parseDiff(data)[0].lines);
  expect(pairs[2]).toMatchObject({ before: { old: 10 }, after: { next: 10 } });
  expect(pairs[3].before).toBeUndefined();
  expect(pairs[3].after?.next).toBe(11);
  expect(pairs[4].header).toContain('@@');
});
