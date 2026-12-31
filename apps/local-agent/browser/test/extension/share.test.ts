import assert from 'node:assert/strict';
import { setImmediate as settle } from 'node:timers/promises';
import { test } from 'node:test';

type EventListener = (...args: unknown[]) => unknown;
type Delay = { promise: Promise<void> };
interface Delays {
  options?: boolean;
  allowed?: boolean;
  failRead?: boolean;
  settings?: Delay;
  stream?: Delay;
  create?: Delay;
  frame?: Delay;
  paint?: Delay;
}
interface Packet {
  id?: string;
  frame?: { tabs: { id: string; active: boolean; title: string }[] };
  rejected?: boolean;
}
type Target = { tabId: number; documentIds?: string[]; frameIds?: number[] };
type Injection = { target: Target; args?: [{ op: string }, string]; func: { name: string } };

function event() {
  let listener: EventListener;
  return {
    addListener(callback: EventListener) {
      listener = callback;
    },
    fire(...args: unknown[]) {
      return listener(...args);
    },
  };
}

// Drive the actual extension service worker with single-tab Chrome events.
// No extension install, native host or personal browser data is involved.
async function worker(t: import('node:test').TestContext, delays: Delays = {}) {
  const tab = {
    incognito: false,
    id: 17,
    url: 'https://field-notes.invalid/tasks',
    active: true,
    status: 'complete',
  };
  const frame = { width: 810, height: 510, page: 'Field notes', elements: [] };
  const port = {
    messages: [] as Packet[],
    disconnects: 0,
    disconnect() {
      this.disconnects++;
    },
    onMessage: event(),
    onDisconnect: event(),
    postMessage(message: Packet) {
      this.messages.push(message);
    },
  };
  const log: string[] = [];
  const targets: Target[] = [];
  let offscreen = false;
  let creates = 0;
  const shareIds = new Set();
  const chrome = {
    action: {
      onClicked: event(),
      badge: '',
      badges: new Map<number, string>(),
      titles: new Map(),
      setBadgeText({ tabId, text }: { tabId: number; text: string }) {
        this.badge = text;
        this.badges.set(tabId, text);
      },
      setTitle({ tabId, title }: { tabId: number; title: string }) {
        this.titles.set(tabId, title);
      },
    },
    tabs: {
      get: async () => tab,
      onUpdated: event(),
      onRemoved: event(),
      onReplaced: event(),
    },
    scripting: {
      async executeScript({ target, args, func }: Injection) {
        if (!args) {
          assert.equal(func.name, 'waitForPaint');
          assert.deepEqual(target.documentIds, ['main-document']);
          await delays.paint?.promise;
          return [{ documentId: 'main-document' }];
        }
        const [input, origin] = args;
        assert.equal(origin, new URL(tab.url).origin);
        targets.push(target);
        return [{ documentId: 'main-document', result: input.op === 'key' ? { rejected: true } : frame }];
      },
    },
    offscreen: {
      async hasDocument() {
        return offscreen;
      },
      async closeDocument() {
        if (offscreen) log.push('close');
        offscreen = false;
      },
      async createDocument() {
        log.push('creating');
        if (++creates === 1) await delays.create?.promise;
        assert.equal(offscreen, false);
        offscreen = true;
        log.push('created');
      },
    },
    tabCapture: {
      async getMediaStreamId({ targetTabId }: { targetTabId: number }) {
        assert.ok([tab.id, 18].includes(targetTabId));
        log.push('stream');
        await delays.stream?.promise;
        return 'only-this-tab';
      },
    },
    runtime: {
      id: 'qa-local',
      getManifest: () => (delays.options ? { options_page: 'options.html' } : {}),
      onInstalled: event(),
      openOptionsPage() {
        log.push('options');
      },
      onMessage: event(),
      async sendMessage(message: { streamId?: string; id: string; width?: number }) {
        if (message.streamId) {
          assert.equal(message.streamId, 'only-this-tab');
          shareIds.add(message.id);
          log.push('start');
          return { ready: true };
        }
        assert.ok(shareIds.has(message.id));
        assert.equal(message.width, frame.width);
        log.push('capture');
        await delays.frame?.promise;
        return { jpeg: 'QA-image' };
      },
      connectNative() {
        log.push('connect');
        return port;
      },
    },
    storage: {
      local: {
        async get(key: string) {
          assert.equal(key, 'toolbarSharing');
          if (delays.failRead) throw new Error('No preferences');
          const result = { toolbarSharing: delays.allowed };
          await delays.settings?.promise;
          return result;
        },
      },
      onChanged: event(),
    },
  };

  const original = globalThis.chrome;
  Reflect.set(globalThis, 'chrome', chrome);
  t.after(async () => {
    chrome.tabs.onRemoved.fire(tab.id);
    await settle();
    if (original === undefined) Reflect.deleteProperty(globalThis, 'chrome');
    else globalThis.chrome = original;
  });

  await import('../../extension/share.ts?case=' + encodeURIComponent(t.name));
  const click = async () => {
    chrome.action.onClicked.fire(tab);
    await settle();
  };
  return { tab, chrome, port, targets, log, frame, click };
}

test('the combined build needs a toolbar opt-in before reading or capturing a page', async (t) => {
  const settings: Delays = { options: true };
  const { click, chrome, log, targets, port } = await worker(t, settings);
  chrome.runtime.onInstalled.fire({ reason: 'install' });
  chrome.runtime.onInstalled.fire({ reason: 'update' });
  await click();
  settings.failRead = true;
  await click();
  assert.deepEqual(log, ['options', 'options', 'options']);
  assert.deepEqual(targets, []);
  settings.failRead = false;
  settings.allowed = true;
  await click();
  assert.equal(log.at(-1), 'connect');
  chrome.storage.onChanged.fire({ connectFromChat: { newValue: false } }, 'local');
  assert.equal(port.disconnects, 0);
  chrome.storage.onChanged.fire({ toolbarSharing: { newValue: false } }, 'local');
  await settle();
  assert.equal(port.disconnects, 1);
  assert.equal(log.at(-1), 'close');
});

test('a revoked toolbar preference invalidates an in-flight click', async (t) => {
  const settings = Promise.withResolvers<void>();
  const { click, chrome, log, targets } = await worker(t, { options: true, allowed: true, settings });
  await click();
  chrome.storage.onChanged.fire({ toolbarSharing: {} }, 'local');
  settings.resolve();
  await settle();
  assert.deepEqual(log, []);
  assert.deepEqual(targets, []);
});

test('stop during offscreen creation cleans up before a new share starts', async (t) => {
  const create = Promise.withResolvers<void>();
  const { click, log, port, chrome } = await worker(t, { create });
  await click();
  assert.deepEqual(log, ['creating']);
  await click();
  await click();
  create.resolve();
  await settle();
  assert.deepEqual(log, [
    'creating',
    'created',
    'close',
    'creating',
    'created',
    'stream',
    'start',
    'connect',
  ]);
  assert.deepEqual(port.messages, [{ origin: 'https://field-notes.invalid' }]);
  port.onMessage.fire({ connected: true });
  assert.equal(chrome.action.badge, 'ON');
  await click();
  assert.equal(port.disconnects, 1);
  assert.equal(log.at(-1), 'close');
});

test('stop while waiting for the selected tab to paint prevents stream acquisition', async (t) => {
  const paint = Promise.withResolvers<void>();
  const { click, log, port } = await worker(t, { paint });
  await click();
  assert.deepEqual(log, ['creating', 'created']);
  await click();
  paint.resolve();
  await settle();
  assert.deepEqual(log, ['creating', 'created', 'close']);
  assert.deepEqual(port.messages, []);
});

test('stop while acquiring the stream cannot activate capture or the host', async (t) => {
  const stream = Promise.withResolvers<void>();
  const { click, log, port } = await worker(t, { stream });
  await click();
  assert.equal(log.at(-1), 'stream');
  await click();
  stream.resolve();
  await settle();
  assert.deepEqual(log, ['creating', 'created', 'stream', 'close']);
  assert.equal(port.messages.length, 0);
});

test('an unsupported action returns a rejection and the same document can still be read', async (t) => {
  const { click, chrome, tab, port, frame, log, targets } = await worker(t);
  await click();
  port.onMessage.fire({ id: 'first', input: { op: 'key', key: 'Backspace' } });
  await settle();
  assert.deepEqual(port.messages.at(-1), { id: 'first', rejected: true });
  assert.equal(log.includes('capture'), false);

  port.onMessage.fire({ id: 'second', input: { op: 'read' } });
  await settle();
  assert.deepEqual(port.messages.at(-1), { id: 'second', frame: { ...frame, jpeg: 'QA-image' } });
  assert.deepEqual(targets[0], { tabId: tab.id, frameIds: [0] });
  assert.deepEqual(targets[2], { tabId: tab.id, documentIds: ['main-document'] });
  chrome.tabs.onUpdated.fire(tab.id, { status: 'loading' });
  await settle();
  assert.equal(port.disconnects, 1);
  assert.equal(log.at(-1), 'close');
});

test('a frame received after the tab closed is never posted', async (t) => {
  const frame = Promise.withResolvers<void>();
  const { click, port, tab, log, chrome } = await worker(t, { frame });
  await click();
  port.onMessage.fire({ id: 'late', input: { op: 'read' } });
  await settle();
  assert.equal(log.at(-1), 'capture');
  chrome.tabs.onRemoved.fire(tab.id);
  frame.resolve();
  await settle();
  assert.equal(port.messages.length, 1);
  assert.equal(port.disconnects, 1);
  assert.equal(log.at(-1), 'close');
});

test('shares only the chosen tabs, locks membership on bind and switches without focus', async (t) => {
  const { click, tab, chrome, port, targets } = await worker(t);
  await click();
  const add = async (overrides: Partial<chrome.tabs.Tab>) => {
    chrome.action.onClicked.fire({ ...tab, id: 18, ...overrides });
    await settle();
  };
  await add({ url: 'https://elsewhere.invalid/tasks' });
  await add({ windowId: 999 });
  await add({ title: 'Second tab' });
  assert.equal(targets.length, 2);
  port.onMessage.fire({ controller: 'human' });
  await add({ id: 19 });
  assert.equal(targets.length, 2);
  port.onMessage.fire({ id: 'read', input: { op: 'read' } });
  await settle();
  const entries = port.messages.at(-1)!.frame!.tabs;
  assert.equal(entries.length, 2);
  assert.equal(entries[0].active, true);
  port.onMessage.fire({ controller: 'agent' });
  port.onMessage.fire({ id: 'select', input: { op: 'selectTab', tabId: entries[1].id } });
  await settle();
  assert.equal(port.messages.at(-1)!.frame!.tabs[1].active, true);
  assert.equal(targets.at(-1)?.tabId, 18);
  assert.equal(chrome.action.badge, '↖');
  port.onMessage.fire({ id: 'no', input: { op: 'selectTab', tabId: '19' } });
  await settle();
  assert.equal(port.messages.at(-1)?.rejected, true);
  chrome.tabs.onRemoved.fire(19);
  assert.equal(port.disconnects, 0);
  chrome.tabs.onRemoved.fire(17);
  await settle();
  assert.equal(port.disconnects, 1);
});

test('stopping clears warnings on rejected tabs without ever sharing them', async (t) => {
  const { click, tab, chrome, targets } = await worker(t, { options: true, allowed: true });
  await click();
  const blocked = { ...tab, id: 19, url: 'https://other.invalid/' };
  await chrome.action.onClicked.fire(blocked);
  assert.equal(chrome.action.badges.get(blocked.id), '!');
  assert.match(chrome.action.titles.get(blocked.id), /Stop the current share/);
  assert.deepEqual(targets, [{ tabId: tab.id, frameIds: [0] }]);
  await click();
  assert.equal(chrome.action.badges.get(blocked.id), '');
  assert.equal(chrome.action.titles.get(blocked.id), 'Share this tab with GAIA Code');
});

test('incognito or incomplete tabs never start a capture', async (t) => {
  const { click, tab, log } = await worker(t);
  tab.incognito = true;
  await click();
  tab.incognito = false;
  tab.status = 'loading';
  await click();
  assert.deepEqual(log, []);
});
