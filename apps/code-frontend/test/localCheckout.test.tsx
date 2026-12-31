import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LocalStatus } from '../src/components/repository/LocalCheckout.tsx';

const clean = { base: '0123456789'.repeat(4), changed: 0, paths: [], check: true };

function render(status: Partial<ComponentProps<typeof LocalStatus>['status']>, showDetails = false) {
  const props = {
    data: undefined, failed: undefined, unavailable: undefined, moved: undefined, slow: undefined,
    refresh() {}, ...status,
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

test('refresh becomes available when an inspection stalls', () => {
  assert.equal(render({}), '');
  const pending = render({}, true);
  assert.match(pending, /Refresh checkout status/);
  assert.match(pending, /<button[^>]*disabled/);
  for (const showDetails of [false, true]) {
    const stalled = render({ slow: true }, showDetails);
    assert.match(stalled, /Checking local repository/);
    assert.match(stalled, /Refresh checkout status/);
    assert.doesNotMatch(stalled, /disabled/);
  }
});

test('an unavailable starting branch calls for branch selection instead of reconnecting the agent', () => {
  const panel = render({ failed: true, unavailable: true }, true);
  assert.match(panel, /Starting branch unavailable/);
  assert.doesNotMatch(panel, /Reconnect the Local Agent|Working tree clean/);
});

test('offline and moved checkouts keep an actionable warning in the composer', () => {
  for (const status of [{ failed: true }, { moved: true }]) {
    assert.match(render(status), /Refresh checkout status/);
    assert.doesNotMatch(render(status), /Working tree clean/);
  }
});
