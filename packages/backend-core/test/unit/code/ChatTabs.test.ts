import assert from 'node:assert/strict';
import sinon from 'sinon';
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
    tabs.check('a', { result: { id: offer.id, items: [] } });
    assert.equal(await pending, offer.id);
    assert.equal(count, 0);
    const ambiguous = tabs.request('a', { title: 'notes' }, lifetime.signal);
    tabs.check('a', { failed: tabs.check('a')!.id, ambiguous: true });
    await assert.rejects(ambiguous, /Several tabs/);
    lifetime.abort();
  });
});

describe('Chrome approval deadlines', () => {
  let clock: sinon.SinonFakeTimers;
  let lifetime: AbortController;
  let tabs: ChatTabs;

  beforeEach(() => {
    clock = sinon.useFakeTimers({ now: Date.now(), toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    lifetime = new AbortController();
    tabs = new ChatTabs(lifetime.signal);
  });

  afterEach(() => {
    lifetime.abort();
    clock.restore();
  });

  it('times out after twelve seconds without a prompt response', async () => {
    const pending = tabs.request('work', { site: 'example.org' }, lifetime.signal);
    const offer = tabs.check('work')!;
    const result = assert.rejects(pending, /did not respond/);
    await clock.tickAsync(11_000);
    assert.equal(tabs.waiting('work', 'wrong', 'listener', 1), undefined);
    await clock.tickAsync(1000);
    await result;
    assert.equal(tabs.waiting('work', offer.id, 'listener', 2), undefined);
  });

  it('keeps a live approval open past the base timeout and closes it when approved', async () => {
    const pending = tabs.request('work', { site: 'example.org' }, lifetime.signal);
    const { id } = tabs.check('work')!;
    for (let sequence = 1; sequence <= 11; sequence++) {
      await clock.tickAsync(10_000);
      assert.equal(tabs.waiting('work', id, 'listener', sequence), id);
      assert.equal(tabs.online('work'), true);
    }
    tabs.accept('work', id);
    assert.equal(await pending, id);
    assert.equal(clock.countTimers(), 0);
  });

  it('expires a stale prompt even if another listener sends an old heartbeat', async () => {
    const pending = tabs.request('work', { site: 'example.org' }, lifetime.signal);
    const { id } = tabs.check('work')!;
    const result = assert.rejects(pending, /did not respond/);
    assert.equal(tabs.waiting('work', id, 'listener', 3), id);
    await clock.tickAsync(10_000);
    assert.equal(tabs.waiting('work', id, 'listener', 3), undefined);
    assert.equal(tabs.waiting('work', id, 'other', 4), undefined);
    await clock.tickAsync(2000);
    await result;
    assert.throws(() => tabs.accept('work', id), { status: 409 });
  });

  it('never extends the absolute two-minute deadline', async () => {
    const pending = tabs.request('work', { site: 'example.org' }, lifetime.signal);
    const { id } = tabs.check('work')!;
    const result = assert.rejects(pending, /approval timed out/);
    for (let sequence = 1; sequence <= 11; sequence++) {
      await clock.tickAsync(10_000);
      assert.equal(tabs.waiting('work', id, 'listener', sequence), id);
    }
    await clock.tickAsync(10_000);
    await result;
    assert.equal(tabs.waiting('work', id, 'listener', 12), undefined);
    assert.equal(clock.countTimers(), 0);
  });
});
