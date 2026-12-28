import assert from 'node:assert/strict';
import { ChatTabs, chromeSelector } from '../../../src/infrastructure/code/browser/ChatTabs.js';

describe('Paired chat requests for Chrome', () => {
  it('uses only a leading user invocation and requires an instruction for direct control', () => {
    assert.deepEqual(chromeSelector('@chrome youtube.com read the title'), { site: 'youtube.com' });
    assert.deepEqual(chromeSelector('@Chrome "Release notes" inspect'), { title: 'Release notes' });
    assert.deepEqual(chromeSelector('@chrome tabs'), { list: true });
    assert.equal(chromeSelector('Explain @chrome tabs'), undefined);
    assert.throws(() => chromeSelector('@chrome com open it'), { status: 422 });
    assert.deepEqual(chromeSelector('@chrome active check the title'), { site: 'active' });
    assert.equal(chromeSelector('@chromedriver test'), undefined);
    assert.throws(() => chromeSelector('@chrome site.test'), { status: 422 });
    assert.throws(() => chromeSelector('@chrome https://site.test/path do it'), { status: 422 });
    assert.throws(() => chromeSelector('@chrome "  " read'), { status: 422 });
  });

  it('keeps two desktops separate and expires the offer when the user cancels', async () => {
    const lifetime = new AbortController();
    const stop = new AbortController();
    const tabs = new ChatTabs(lifetime.signal);
    const pending = tabs.request('a', { site: 'example.org' }, stop.signal);
    assert.equal(tabs.check('b'), undefined);
    const offer = tabs.check('a')!;
    assert.equal(tabs.check('a'), undefined);
    assert.throws(() => tabs.accept('b', offer.id), { status: 409 });
    assert.throws(() => tabs.accept('a', 'other'), { status: 409 });
    await assert.rejects(tabs.request('a', { list: true }, stop.signal), { status: 409 });
    stop.abort();
    await assert.rejects(pending, { status: 410 });
    assert.throws(() => tabs.accept('a', offer.id), { status: 409 });
    lifetime.abort();
  });

  it('never lets a tab list alone attach a browser and rejects ambiguous choices', async () => {
    const lifetime = new AbortController();
    const tabs = new ChatTabs(lifetime.signal);
    let count = -1;
    const pending = tabs.request('a', { list: true }, lifetime.signal, (items) => {
      count = items.length;
    });
    const offer = tabs.check('a')!;
    assert.throws(() => tabs.accept('a', offer.id), { status: 409 });
    tabs.check('a', undefined, false, { id: offer.id, items: [] });
    assert.equal(await pending, offer.id);
    assert.equal(count, 0);
    const ambiguous = tabs.request('a', { title: 'notes' }, lifetime.signal);
    tabs.check('a', tabs.check('a')!.id, true);
    await assert.rejects(ambiguous, /Several tabs/);
    lifetime.abort();
  });
});
