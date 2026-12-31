import assert from 'node:assert/strict';
import { setImmediate as flush } from 'node:timers/promises';
import { test } from 'node:test';
import { ApprovalPrompt, approve, permitted, policy } from '../../extension/access.ts';

type Receiver = (
  message: { type: string; id: string; decision: string },
  sender: { id: string; url: string },
  respond: (result: { ok: boolean }) => void,
) => void;

function fixture(t: import('node:test').TestContext) {
  const previous = globalThis.chrome;
  t.after(() => {
    globalThis.chrome = previous;
  });
  const settings = { connectFromChat: true, accessMode: 'ask', allowedOrigins: [] as string[] };
  const source = { id: 15, url: 'https://work.test/review', title: 'Report', status: 'complete' };
  const selected = { ...source };
  const messages: unknown[] = [];
  const port = { postMessage: (message: unknown) => messages.push(message) };
  let popup: { url: string };
  let receive: Receiver;
  let removed!: (id: number) => void;
  const runtime = {
    id: 'qa',
    getURL: (path: string) => 'chrome-extension://qa/' + path,
    onMessage: {
      addListener(callback: Receiver) {
        receive = callback;
      },
    },
  };
  Reflect.set(globalThis, 'chrome', {
    runtime,
    windows: {
      onRemoved: {
        addListener(callback: (id: number) => void) {
          removed = callback;
        },
      },
      create: async (params: { url: string }) => {
        popup = params;
        return { id: 3 };
      },
      remove: async (id: number) => removed(id),
    },
    tabs: { get: async () => selected },
    storage: {
      local: {
        get: async () => structuredClone(settings),
        set: async (changes: Partial<typeof settings>) => Object.assign(settings, changes),
      },
    },
  });
  const prompt = new ApprovalPrompt();
  t.after(() => prompt.cancel());
  const request = (tab: typeof source | null = source) =>
    approve(prompt, { id: 'task' }, tab ?? undefined, port);
  function send(decision: string, id = 'task', url = popup.url) {
    let response;
    receive({ type: 'chromeApprovalDecision', id, decision }, { id: 'qa', url }, (r) => {
      response = r;
    });
    return response;
  }
  return { prompt, request, send, settings, selected, messages, removed };
}

test('a one-time approval requires the exact popup, a live acknowledgement and another decision next turn', async (t) => {
  const { prompt, request, send, messages, settings } = fixture(t);
  const first = request();
  await flush();
  assert.deepEqual(messages, [{ id: 'task', pending: true }]);
  assert.equal(send('all', 'task', 'chrome-extension://qa/options.html'), undefined);
  assert.equal(send('all', 'other'), undefined);
  assert.deepEqual(send('once'), { ok: true });
  prompt.waiting('other');
  assert.ok(prompt.pending);
  prompt.waiting('task');
  assert.deepEqual(await first, { origin: 'https://work.test', decision: 'once' });
  assert.equal(settings.accessMode, 'ask');
  assert.deepEqual(settings.allowedOrigins, []);
  const next = request();
  await flush();
  assert.equal(messages.length, 2);
  prompt.cancel();
  assert.equal(await next, undefined);
});

test('a site grant is scoped to the origin and can be revoked', async (t) => {
  const { prompt, request, send, settings, messages } = fixture(t);
  const first = request();
  await flush();
  send('site');
  prompt.waiting('task');
  const grant = await first;
  assert.ok(grant);
  assert.equal(permitted(grant, await policy()), true);
  assert.equal(permitted({ origin: 'https://work.test:8443' }, await policy()), false);
  assert.equal(permitted({ origin: 'https://app.work.test' }, await policy()), false);
  assert.equal((await request())?.origin, 'https://work.test');
  assert.equal(messages.length, 1);
  settings.allowedOrigins = [];
  assert.equal(permitted(grant, await policy()), false);
});

test('a cancelled or navigated request cannot persist an all-sites grant', async (t) => {
  const { prompt, request, send, settings, selected } = fixture(t);
  const cancelled = request();
  await flush();
  send('all');
  prompt.cancel();
  prompt.waiting('task');
  assert.equal(await cancelled, undefined);
  const moved = request();
  await flush();
  send('all');
  selected.url = 'https://work.test/account';
  prompt.waiting('task');
  assert.equal(await moved, undefined);
  assert.equal(settings.accessMode, 'ask');
});

test('a list prompt only authorizes metadata, and dismissal declines', async (t) => {
  const { request, send, removed } = fixture(t);
  const pending = request(null);
  await flush();
  assert.deepEqual(send('all'), { ok: false });
  assert.deepEqual(send('site'), { ok: false });
  removed(3);
  assert.equal(await pending, undefined);
});

test('all-sites consent covers lists, but disabling the bridge ends even a one-time grant', async (t) => {
  const { prompt, request, send, settings, messages } = fixture(t);
  const current = request();
  await flush();
  send('all');
  prompt.waiting('task');
  await current;
  assert.equal(settings.accessMode, 'all');
  assert.ok(await request(null));
  assert.equal(messages.length, 1);
  settings.connectFromChat = false;
  assert.equal(permitted({ decision: 'once' }, await policy()), false);
  assert.equal(await request(), undefined);
});
