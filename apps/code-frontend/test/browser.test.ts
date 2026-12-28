import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CodeClient, ShellOutput } from '@gaia-framework/code-preview-client';
import {
  BrowserSession,
  desktop,
  delta,
  fitViewport,
  idleHint,
  point,
  printable,
  renewalDelay,
  resizable,
  supportsInput,
  viewportOf,
  type BrowserView,
} from '../src/browser/session.ts';
import { chromeListing, forgetShare } from '../src/browser/shared/chrome.ts';
import { viewScope } from '../src/browser/shared/viewScope.ts';

test('a tab change preserves the viewer but invalidates page drafts and handoff consent', () => {
  const first = {
    id: 'share',
    kind: 'chrome' as const,
    controller: 'human' as const,
    version: 1,
    address: 'https://example.org',
    tabs: [
      { id: 'a', title: 'Calendar', active: true },
      { id: 'b', title: 'Calendar', active: false },
    ],
  };
  const switched = {
    ...first,
    version: 2,
    tabs: first.tabs.map((tab) => ({ ...tab, active: tab.id === 'b' })),
  };
  const before = viewScope(first);
  const after = viewScope(switched);
  assert.equal(before.viewer, after.viewer);
  assert.equal(after.activeTab, 'b');
  assert.notEqual(before.page, after.page);
  assert.notEqual(before.page, viewScope({ ...first, version: 2 }).page);
  assert.notEqual(before.page, viewScope({ ...switched, version: 1 }).page);
  assert.notEqual(before.page, viewScope({ ...first, controller: 'agent' }).page);
  assert.notEqual(before.viewer, viewScope({ ...first, id: 'next' }).viewer);
});

test('a background Chrome tab joining or leaving invalidates the current handoff', () => {
  const group = {
    id: 'share',
    kind: 'chrome' as const,
    controller: 'human' as const,
    version: 1,
    address: 'https://example.org',
    tabs: [
      { id: 'a', title: 'Week', active: true },
      { id: 'b', title: 'Month', active: false },
    ],
  };
  const { page, viewer } = viewScope(group);
  const single = viewScope({ ...group, tabs: group.tabs.slice(0, 1) });
  assert.equal(single.viewer, viewer);
  assert.notEqual(single.page, page);
  const replacement = [group.tabs[0], { ...group.tabs[1], id: 'c' }];
  assert.notEqual(viewScope({ ...group, tabs: replacement }).page, page);
  assert.equal(viewScope({ ...group, tabs: group.tabs.map((tab) => ({ ...tab })) }).page, page);
});

test('Chrome setup opens the official listing by default and supports a custom extension', () => {
  assert.equal(
    chromeListing(),
    'https://chromewebstore.google.com/detail/gdmfihlgaffpcdicfglppceflbikpmhg',
  );

  const id = 'abcdefghijklmnop'.repeat(2);
  assert.equal(chromeListing(id), 'https://chromewebstore.google.com/detail/' + id);
});

test('developer builds and malformed IDs show unpacked setup without a Store link', () => {
  const id = 'abcdefghijklmnop'.repeat(2);
  const malformed = ['', 'unpacked', id + 'a', id.toUpperCase(), id.slice(1), 'q'.repeat(32)];
  for (const invalid of [...malformed, id + '/x', id + '\n', 'https://example.test/' + id]) {
    assert.equal(chromeListing(invalid), undefined);
  }
});

test('closing one Chrome share removes only the consumed destination', () => {
  const project = { id: 'workspace', label: 'Preview', kind: 'workspace' } as const;
  const chrome = { id: 'paired', label: 'Desktop', kind: 'chrome' } as const;
  const other = { ...chrome, id: 'second' };
  const targets = [chrome, project, other];
  assert.deepEqual(forgetShare(targets, chrome.id), [project, other]);
  assert.equal(forgetShare(targets, project.id), targets);
  assert.equal(forgetShare(targets, 'unknown'), targets);
  assert.deepEqual(forgetShare([chrome], chrome.id), []);
  assert.equal(forgetShare(undefined, chrome.id), undefined);
});

type Request = Parameters<CodeClient['shell']>[1];

function snapshot(): ShellOutput {
  return {
    id: 'lease',
    revision: 'saved',
    sequence: 1,
    output: '',
    dap: true,
    adapters: [
      {
        id: 'browser',
        label: 'Browser',
        features: ['browser', 'browserInput'],
        extensions: ['.html'],
        modes: ['run'],
      },
    ],
    debug: {
      path: 'index.html',
      runtime: 'browser',
      state: 'running',
      browserInput: true,
      breakpoints: [],
      frames: [],
      output: '',
      variables: [],
    },
  };
}

function fixture(open: ShellOutput, respond?: (request: Request) => Promise<void>) {
  const requests: Request[] = [];
  const views: BrowserView[] = [];
  let sequence = open.sequence;
  const lease = new BrowserSession(
    {
      shell: async (task, request) => {
        assert.equal(task, 'task');
        requests.push(request);
        if (request.op === 'debug') {
          assert.equal(request.sequence, sequence);
          sequence++;
        }
        await respond?.(request);
        return { ...open, sequence };
      },
    },
    'task',
    (view) => views.push(view),
  );
  return { lease, requests, views };
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

test('a host without a browser image does not suggest resuming a nonexistent snapshot', async () => {
  const { lease, requests, views } = fixture(snapshot(), async () => {
    throw Object.assign(new Error('Unavailable'), { status: 422 });
  });
  await lease.connect(1);
  assert.match(views.at(-1)?.error ?? '', /debugger images/);
  assert.equal(requests.length, 1);
  lease.dispose();
});

test('end preview closes idle browser-only sessions and preserves shared shells', async () => {
  for (const debugOnly of [true, false]) {
    const { lease, requests } = fixture({ ...snapshot(), debugOnly, debug: undefined });
    await lease.connect(1);
    await lease.endPreview();
    assert.deepEqual(
      requests.map((request) => request.op),
      debugOnly ? ['open', 'close'] : ['open'],
    );
  }
});

test('polls a starting app without switching back to the launcher or dropping a requested stop', async () => {
  const shell = snapshot();
  shell.debug!.state = 'starting';
  const { lease, requests, views } = fixture(shell);
  await lease.connect(1);
  const read = lease.connect(1, { lease: shell.id });
  assert.equal(views.at(-1)?.shell?.debug?.state, 'starting');
  lease.send({ action: 'stop' });
  await read;
  assert.deepEqual(
    requests.map((request) => request.action ?? request.op),
    ['open', 'read', 'stop'],
  );
});

test('page coordinates follow scaling, zoom and scroll offsets and reject edge clicks', () => {
  const rect = { width: 640, height: 360, left: -25, top: 110 };
  assert.deepEqual(point(rect, 55, 200), { x: 160, y: 180 });
  assert.deepEqual(point(rect, 614.9, 469.9), { x: 1279, y: 719 });
  assert.equal(point(rect, 615, 470), undefined);
  assert.equal(point(rect, -26, 111), undefined);
  assert.equal(point({ ...rect, width: 0 }, -25, 180), undefined);
  assert.equal(delta(5000), 1200);
  assert.equal(delta(-2000), -1200);
  assert.equal(printable('🧪 合格'), true);
  for (const bad of ['', '\n', '\uD800', 'x'.repeat(1025)]) assert.equal(printable(bad), false);
});

test('resume never starts another debugger, even when a different entry was requested', async () => {
  const shell = snapshot();
  shell.debug!.runtime = 'python';
  const { lease, requests } = fixture(shell);
  await lease.connect(1, { revision: 'saved', path: 'index.html' });
  assert.deepEqual(requests, [{ op: 'open', version: 1, debugOnly: true }]);
  assert.equal(lease.send({ action: 'stop' }), false);
});

test('an old snapshot or disconnected pane never starts scripts', async () => {
  for (const stale of [true, false]) {
    const { lease, requests } = fixture({ ...snapshot(), debug: undefined });
    const opening = lease.connect(2, { revision: stale ? 'new' : 'saved', path: 'index.html' });
    if (!stale) lease.dispose();
    await opening;
    assert.deepEqual(requests, [{ op: 'open', version: 2, debugOnly: true }]);
  }
});

test('new starts use the approved entry, snapshot sequence and run mode', async () => {
  const { lease, requests } = fixture({ ...snapshot(), debug: undefined });
  await lease.connect(2, { revision: 'saved', path: 'index.html', viewport: { width: 500, height: 600 } });
  assert.deepEqual(requests[1], {
    op: 'debug',
    id: 'lease',
    sequence: 1,
    action: 'start',
    runtime: 'browser',
    path: 'index.html',
    mode: 'run',
    lines: [],
  });
});

test('serializes captures with input, coalesces text and preserves click and key order', async () => {
  const { lease, requests } = fixture(snapshot());
  await lease.connect(2, { lease: 'lease' });
  for (const text of ['a', 'b']) lease.send({ action: 'browserInput', operation: 'text', text });
  lease.send({ action: 'click', x: 200, y: 120 });
  lease.send({ action: 'browserInput', operation: 'key', key: 'Enter' });
  await flush();
  assert.deepEqual(
    requests.map((r) => r.text ?? r.key ?? r.action ?? r.op),
    ['read', 'capture', 'ab', 'click', 'Enter'],
  );
  assert.deepEqual(
    requests.slice(1).map((r) => r.sequence),
    [1, 2, 3, 4],
  );
});

test('input errors drop queued actions and read fresh state without repeating a command', async () => {
  const { lease, requests, views } = fixture(snapshot(), async (request) => {
    if (request.action === 'click') throw new Error('response lost');
  });
  await lease.connect(1);
  lease.send({ action: 'click', x: 200, y: 120 });
  lease.send({ action: 'browserInput', operation: 'text', text: 'pending' });
  await flush();
  assert.deepEqual(
    requests.map((r) => r.action ?? r.op),
    ['open', 'capture', 'click', 'read'],
  );
  assert.ok(views.at(-1)?.error);
  assert.equal(lease.send({ action: 'click', x: 200, y: 120 }), false);
  assert.ok(lease.send({ action: 'capture' }));
  await flush();
  assert.equal(views.at(-1)?.error, undefined);
});

test('503 after a click hides the stale image and synchronizes the current sequence before capture', async () => {
  const shell = snapshot();
  shell.debug!.screenshot = 'old';
  shell.debug!.page = 'before';
  const { lease, requests, views } = fixture(shell, async (request) => {
    if (request.action === 'click') throw Object.assign(new Error('Unconfirmed'), { status: 503 });
  });
  await lease.connect(1);
  await flush();
  const click = { action: 'click', x: 150, y: 24 } as const;
  assert.ok(lease.send(click));
  assert.equal(lease.send(click), false);
  lease.send({ action: 'browserInput', operation: 'key', key: 'Enter' });
  await flush();
  assert.equal(views.at(-1)?.shell?.debug?.screenshot, undefined);
  assert.equal(views.at(-1)?.shell?.debug?.page, undefined);
  assert.equal(lease.send(click), false);
  assert.equal(lease.send({ action: 'continue' }), false);
  lease.resume();
  await flush();
  assert.ok(views.at(-1)?.error, 'regaining focus must not dismiss an unconfirmed click');
  shell.debug!.screenshot = 'new';
  await lease.refresh();
  await flush();
  assert.deepEqual(
    requests.map((r) => r.action ?? r.op),
    ['open', 'capture', 'click', 'read', 'read', 'capture'],
  );
  assert.equal(views.at(-1)?.shell?.debug?.screenshot, 'new');
  assert.equal(views.at(-1)?.error, undefined);
});

test('reopening the pane and returning to its tab never expose the last cached capture', async () => {
  const shell = snapshot();
  shell.debug!.screenshot = 'old';
  const { lease, requests, views } = fixture(shell, async (request) => {
    if (request.action === 'capture') shell.debug = { ...shell.debug!, screenshot: 'current' };
  });
  await lease.connect(1, { lease: shell.id });
  await flush();
  shell.debug = { ...shell.debug!, screenshot: 'old' };
  lease.resume();
  await flush();
  assert.deepEqual(
    requests.map((r) => r.action ?? r.op),
    ['read', 'capture', 'read', 'capture'],
  );
  assert.equal(
    views.some((view) => view.shell?.debug?.screenshot === 'old'),
    false,
  );
  assert.equal(views.at(-1)?.shell?.debug?.screenshot, 'current');
});

test('duplicate submits and navigation wait for acknowledgement while repeated letters survive', async () => {
  for (const operation of ['key', 'back', 'forward', 'reload'] as const) {
    const { lease, requests } = fixture(snapshot());
    await lease.connect(1);
    await flush();
    const command = { action: 'browserInput', operation, key: 'Enter' } as const;
    assert.ok(lease.send(command));
    assert.equal(lease.send(command), false);
    await flush();
    assert.ok(lease.send(command));
    for (const text of 'book') assert.ok(lease.send({ action: 'browserInput', operation: 'text', text }));
    await flush();
    assert.equal(requests.filter((r) => r.operation === operation).length, 2);
    assert.equal(requests.at(-1)?.text, 'book');
  }
});

test('interrupted recovery keeps the old lease and expiry clears it without opening another one', async () => {
  let status = 503;
  const { lease, requests, views } = fixture(snapshot(), async (request) => {
    if (request.action === 'click' || request.op === 'read') throw Object.assign(new Error(), { status });
  });
  await lease.connect(1);
  await flush();
  lease.send({ action: 'click', x: 1, y: 2 });
  await flush();
  assert.equal(views.at(-1)?.shell?.id, 'lease');
  status = 409;
  await lease.refresh();
  assert.equal(views.at(-1)?.shell, undefined);
  assert.match(views.at(-1)?.error ?? '', /snapshot ended/);
  assert.deepEqual(
    requests.map((r) => r.action ?? r.op),
    ['open', 'capture', 'click', 'read', 'read'],
  );
});

test('stopping after a failed refresh verifies the original app and never repeats input', async () => {
  for (const changed of ['same', 'app', 'snapshot', 'offline', 'ended']) {
    const shell = snapshot();
    let offline = false;
    const { lease, requests, views } = fixture(shell, async (request) => {
      if (request.action === 'capture' || (offline && request.op === 'read')) throw new Error('Unavailable');
    });
    await lease.connect(1);
    await flush();
    assert.ok(views.at(-1)?.error);
    if (changed === 'app') shell.debug = { ...shell.debug!, path: 'new.html' };
    if (changed === 'snapshot') shell.id = 'other';
    if (changed === 'offline') offline = true;
    if (changed === 'ended') shell.debug = undefined;
    assert.ok(lease.send({ action: 'stop' }));
    assert.equal(lease.send({ action: 'stop' }), false);
    await flush();
    const expected = ['open', 'capture', 'read', 'read'];
    if (changed === 'same') expected.push('stop');
    assert.deepEqual(
      requests.map((r) => r.action ?? r.op),
      expected,
    );
  }
});

test('an interrupted preview close can be explicitly retried only on the same idle preview lease', async () => {
  for (const changed of ['same', 'shell', 'app']) {
    const shell: ShellOutput = { ...snapshot(), debugOnly: true, debug: undefined };
    let closes = 0;
    const { lease, views } = fixture(shell, async (request) => {
      if (request.op === 'close' && ++closes === 1) throw new Error('Connection lost');
    });
    await lease.connect(1);
    await lease.endPreview();
    assert.ok(views.at(-1)?.error);
    if (changed === 'app') shell.debug = snapshot().debug;
    if (changed === 'shell') shell.debugOnly = false;
    await lease.endPreview();
    assert.equal(closes, changed === 'same' ? 2 : 1);
  }
});

test('uncertain startup never starts another guest and recovery does not guess a missing image', async () => {
  const state = snapshot();
  const shell: ShellOutput = { ...state, debug: undefined };
  const { lease, requests, views } = fixture(shell, async (request) => {
    if (request.action === 'start') {
      shell.debug = state.debug;
      throw Object.assign(new Error(), { status: 503 });
    }
  });
  await lease.connect(1, { revision: 'saved', path: 'index.html' });
  assert.match(views.at(-1)?.error ?? '', /Launch unconfirmed/);
  await lease.refresh();
  await flush();
  assert.deepEqual(
    requests.map((r) => r.action ?? r.op),
    ['open', 'start', 'read', 'read', 'capture'],
  );
});

test('stop discards queued input and leaves the terminal lease alone', async () => {
  const { lease, requests } = fixture(snapshot());
  await lease.connect(1);
  lease.send({ action: 'click', x: 1, y: 2 });
  lease.send({ action: 'stop' });
  await flush();
  assert.deepEqual(
    requests.map((r) => r.action ?? r.op),
    ['open', 'capture', 'stop'],
  );
});

test('older adapters and older Chromium images preserve capture and click support', async () => {
  for (const oldImage of [true, false]) {
    const shell = snapshot();
    if (oldImage) shell.debug!.browserInput = false;
    else shell.adapters![0].features = ['browser'];
    assert.equal(supportsInput(shell), false);
    const { lease, requests } = fixture(shell);
    await lease.connect(1);
    assert.equal(lease.send({ action: 'browserInput', operation: 'back' }), false);
    assert.equal(lease.send({ action: 'click', x: 1, y: 2 }), true);
    await flush();
    assert.deepEqual(
      requests.map((request) => request.action ?? request.op),
      ['open', 'capture', 'click'],
    );
  }
});

test('guest dimensions respect the rendered panel, pixel budget and actual returned bounds', () => {
  assert.deepEqual(fitViewport(372.9, 591.7), { width: 372, height: 591 });
  assert.deepEqual(fitViewport(45, 772), { width: 160, height: 772 });
  assert.deepEqual(fitViewport(8192, 1024), { width: 4096, height: 512 });
  const large = fitViewport(4000, 3000);
  assert.ok(large.width * large.height <= 8388608);
  assert.ok(Math.abs(large.width / large.height - 4 / 3) < 0.001);
  const shell = snapshot();
  assert.deepEqual(viewportOf(shell.debug), desktop);
  assert.equal(resizable(shell), false);
  const debug = { ...shell.debug!, viewportWidth: 396, viewportHeight: 620 };
  assert.deepEqual(point({ left: 12, top: 16, width: 198, height: 310 }, 111, 171, viewportOf(debug)), {
    x: 198,
    y: 310,
  });
});

test('only capable hosts receive the measured size on launch and resize requires a capable guest', async () => {
  const shell = snapshot();
  shell.adapters![0].features.push('browserViewport');
  const viewport = { width: 523, height: 715 };
  const starting = fixture({ ...shell, debug: undefined });
  await starting.lease.connect(2, { revision: 'saved', path: 'index.html', viewport });
  assert.equal(starting.requests[1].width, 523);
  assert.equal(starting.requests[1].height, 715);
  assert.equal(resizable(shell), false);
  const request = { action: 'browserInput', operation: 'resize', ...viewport } as const;
  const old = fixture(shell);
  await old.lease.connect(2);
  await flush();
  assert.equal(old.lease.send(request), false);
  shell.debug = { ...shell.debug!, viewportWidth: 1280, viewportHeight: 720 };
  const { lease, requests } = fixture(shell);
  await lease.connect(2);
  await flush();
  assert.equal(lease.send(request), true);
  assert.equal(lease.send({ action: 'click', x: 420, y: 37 }), false);
  assert.equal(lease.send({ action: 'browserInput', operation: 'text', text: 'hello' }), true);
  await flush();
  assert.deepEqual(
    requests.slice(-2).map((r) => r.operation),
    ['resize', 'text'],
  );
});

test('renewal follows host policy without turning a heartbeat into a capture or write', async () => {
  assert.equal(renewalDelay(1800), 60000);
  assert.equal(renewalDelay(30), 15000);
  assert.equal(renewalDelay(undefined), undefined);
  assert.match(idleHint(1800), /30 min/);
  const { lease, requests } = fixture(snapshot());
  await lease.connect(1);
  await flush();
  assert.ok(lease.send({ action: 'read' }));
  await flush();
  assert.deepEqual(requests.at(-1), { op: 'read', id: 'lease' });
});

test('disposing a pane cancels frame reads and stops queued gestures, never a dispatched write', async () => {
  for (const command of ['read', 'capture', 'click'] as const) {
    const requests: string[] = [];
    const signals: Array<AbortSignal | undefined> = [];
    let updates = 0;
    let waiting = false;
    let release = () => {};
    const lease = new BrowserSession(
      {
        shell: async (_task, request, signal) => {
          requests.push(request.action ?? request.op);
          signals.push(signal);
          if (waiting)
            await new Promise<void>((resolve) => {
              release = resolve;
            });
          return snapshot();
        },
      },
      'task',
      () => ++updates,
    );
    await lease.connect(1);
    await flush();
    waiting = true;
    assert.ok(lease.send({ action: command, x: 20, y: 21 }));
    lease.send({ action: 'click', x: 80, y: 81 });
    const before = updates;
    lease.dispose();
    assert.equal(signals.at(-1)?.aborted, command === 'click' ? undefined : true);
    release();
    await flush();
    assert.equal(updates, before);
    assert.deepEqual(requests, ['open', 'capture', command]);
  }
});
