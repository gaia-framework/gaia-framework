import assert from 'node:assert/strict';
import sinon from 'sinon';
import { ChatTabs, chromeSelector } from '../../../../src/infrastructure/code/browser/chat/ChatTabs.js';
import { isChromeRequest } from '../../../../src/infrastructure/code/browser/chat/ChromeRequest.js';

describe('Paired chat requests for Chrome', () => {
  it('matches direct requests locally without asking for the whole directory', () => {
    const cases = [
      ['Use my open YouTube tab and summarize it', { site: 'youtube.com' }],
      ['Please check my active Chrome tab.', { site: 'active' }],
      ['Could you please inspect the current tab in Chrome?', { site: 'active' }],
      ['Can you see what’s on my Google AI Studio tab?', { site: 'aistudio.google.com' }],
      ['Use my "Field notes" tab to check the heading.', { title: 'Field notes' }],
      ['Open my “Project • α” Chrome tab.', { title: 'Project • α' }],
      ['Read the demo.example.org tab in Chrome.', { site: 'demo.example.org' }],
      ['Can you access my currently opened YouTube tab?', { site: 'youtube.com' }],
    ] as const;
    for (const [text, selector] of cases) {
      assert.deepEqual(chromeSelector(text), selector, text);
      assert.equal(isChromeRequest(text), true, text);
    }
  });

  it('separates directory access from selection', () => {
    for (const text of [
      'List my open Chrome tabs.',
      'What tabs do I have open in Chrome?',
      'Show me all my Chrome tabs and do not select any.',
      'List all the tabs I have open in Chrome.',
      'Search my open Chrome tabs for the supplies page.',
    ]) {
      assert.deepEqual(chromeSelector(text), { list: true, directoryOnly: true });
      assert.equal(isChromeRequest(text), true);
    }
    assert.deepEqual(chromeSelector('Search my open Chrome tabs for the supplies page and select it.'), {
      list: true,
      directoryOnly: false,
    });
    assert.deepEqual(chromeSelector('List my Chrome tabs and inspect the calendar.'), {
      list: true,
      directoryOnly: false,
    });
    assert.equal(isChromeRequest('@chrome'), true);
  });

  it('ignores incidental, ambiguous and quoted mentions of browsers or app tabs', () => {
    for (const text of [
      'How do I list my open Chrome tabs?',
      'Do not open my YouTube tab.',
      'Add a button labeled "List my open Chrome tabs".',
      'Read my current tab',
      'Check the active Chrome tab handler for bugs',
      'Use my open project tab',
      'Use my "  " tab',
      'List my open Chrome tabs component props',
      '"Check my active Chrome tab"',
      'Check my example.com/path tab.',
      'Use my "one\ntwo" tab',
      'Code example\nList my open Chrome tabs.',
    ]) {
      assert.equal(chromeSelector(text), undefined, text);
      assert.equal(isChromeRequest(text), false, text);
    }
  });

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
