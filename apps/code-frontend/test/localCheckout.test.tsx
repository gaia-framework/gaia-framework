import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LocalStatus, type useInspection } from '../src/components/repository/LocalCheckout.tsx';

const clean = { base: '0123456789'.repeat(4), changed: 0, paths: [], check: true };

function render(status: Partial<ReturnType<typeof useInspection>>, showDetails = false) {
  const props = {
    data: undefined, failed: undefined, moved: undefined, slow: undefined,
    refresh() {}, recheck() {}, ...status,
  };
  return renderToStaticMarkup(createElement(LocalStatus, { status: props, showDetails }));
}

test('a clean checkout only needs space in workspace settings', () => {
  assert.equal(render({ data: clean }), '');
  const panel = render({ data: clean }, true);
  assert.match(panel, /01234567</);
  assert.match(panel, /Working tree clean/);
  assert.match(panel, /Refresh checkout status/);
});

test('the composer flags local changes and missing checks without showing routine details', () => {
  const warning = render({ data: { ...clean, changed: 2, paths: ['notes.md'] } });
  assert.match(warning, /2 local changes stay in the original folder/);
  assert.match(warning, /notes\.md/);
  assert.match(warning, /Some paths omitted/);
  assert.doesNotMatch(warning, /New worktree|Refresh checkout/);
  assert.match(render({ data: { ...clean, check: false } }), /No automated checks/);
});

test('fast inspections stay quiet while slow, offline and changed checkouts explain the delay', () => {
  assert.equal(render({}), '');
  assert.match(render({}, true), /disabled/);
  assert.match(render({ slow: true }), /Checking local repository/);
  for (const status of [{ failed: true }, { moved: true }]) {
    assert.match(render(status), /Refresh checkout status/);
    assert.doesNotMatch(render(status), /Working tree clean/);
  }
});
