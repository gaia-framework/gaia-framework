import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkTimeoutMs, checkoutTransferMs, stagePatch } from './checkout.js';

test('configured checks retain checkout time and fit the device dispatch lease', () => {
  assert.equal(checkTimeoutMs('managed', 3600), 3_600_000);
  assert.equal(checkTimeoutMs('local', 120), 120_000);
  assert.ok(checkoutTransferMs + checkTimeoutMs('local', 180) < 420_000);
  assert.throws(() => checkTimeoutMs('local', 181));
  for (const invalid of [0, -1, 0.5, NaN, Infinity, 86401]) {
    assert.throws(() => checkTimeoutMs('managed', invalid));
  }
});

const header = 'diff --git a/doc b/doc\nindex 1111111..2222222 100644\n--- a/doc\n+++ b/doc\n';
const first = '@@ -1 +1 @@\n-old\n+new\n';
const last = '@@ -20 +20 @@\n-red\n+green\n\\ No newline at end of file\n';
const review = {
  base: 'before',
  revision: 'after',
  diff: header + first + last,
  truncated: false,
  files: [{ path: 'doc', status: 'M' }],
};
const selected = 'before:after:@@ -20 +20 @@';

test('only the reviewed hunk reaches the index, including a missing final newline', () => {
  assert.equal(stagePatch(review, 'doc', selected), header + last);
  assert.throws(() => stagePatch(review, 'doc', selected + '\n+other'));
  assert.throws(() => stagePatch({ ...review, base: 'old' }, 'doc', selected));
  assert.throws(() => stagePatch({ ...review, truncated: true }, 'doc', selected));
  assert.throws(() => stagePatch(review, 'other', selected));
});

test('Unicode line separators and carriage returns in file content are not Git boundaries', () => {
  for (const separator of ['\u2028', '\u2029', '\r']) {
    const content = first.replace('new', 'new' + separator + '@@ -20 +20 @@');
    const change = { ...review, diff: header + content + last };
    assert.equal(stagePatch(change, 'doc', selected), header + last);
    assert.equal(stagePatch(change, 'doc', 'before:after:@@ -1 +1 @@'), header + content);
  }
});
