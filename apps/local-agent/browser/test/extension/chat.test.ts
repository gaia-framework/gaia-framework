import assert from 'node:assert/strict';
import { test } from 'node:test';
import { allowedTab, matches } from '../../extension/chat.ts';

const page = {
  status: 'complete',
  active: true,
  id: 17,
  url: 'https://www.youtube.com/watch',
  title: 'Lecture notes',
};

test('matches domain boundaries, specific titles and the active tab', () => {
  assert.ok(matches(page, { site: 'youtube.com' }));
  assert.ok(matches(page, { title: 'LECTURE' }));
  assert.ok(matches(page, { site: 'active' }));
  assert.ok(!matches(page, { site: 'tube.com' }));
  assert.ok(!matches({ ...page, url: 'https://youtube.com.example.org' }, { site: 'youtube.com' }));
  assert.ok(!matches({ ...page, active: false }, { site: 'active' }));
});

test('applies both desktop and server origin policy before opening a page', () => {
  assert.equal(allowedTab(page, {}), false);
  assert.equal(allowedTab(page, { origins: ['https://youtube.com'] }), false);
  assert.equal(allowedTab(page, { origins: ['https://www.youtube.com'] }), true);
  assert.equal(allowedTab(page, { allowSelectedHttps: true }), true);
  const local = { ...page, url: 'http://127.0.0.1:4100/trial' };
  assert.equal(allowedTab(local, { allowSelectedHttps: true }), false);
  assert.equal(allowedTab(local, { origins: ['http://127.0.0.1:4100'] }), true);
  assert.equal(allowedTab({ ...page, incognito: true }, { allowSelectedHttps: true }), false);
});

test('ignores incognito, protected, discarded and loading pages', () => {
  for (const override of [
    { incognito: true },
    { discarded: true },
    { status: 'loading' },
    { url: 'chrome://settings/' },
    { url: 'file:///etc/example' },
    { url: 'http://insecure.example' },
    { url: undefined },
  ]) {
    assert.equal(matches({ ...page, ...override }, { title: 'lecture' }), false);
  }
});
