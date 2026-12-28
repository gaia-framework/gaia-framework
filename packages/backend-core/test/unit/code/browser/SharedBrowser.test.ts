import assert from 'node:assert/strict';
import { DebugError } from '@gaia-framework/action-executor-core/debug';
import { visualToolResult } from '../../../../src/infrastructure/code/browser/Tool.js';
import { BrowserSession } from '../../../../src/infrastructure/code/browser/Session.js';
import { BrowserHub } from '../../../../src/infrastructure/code/browser/BrowserHub.js';
import {
  command,
  size,
  website,
  type Command,
  type Frame,
} from '../../../../src/infrastructure/code/browser/Protocol.js';
import type { Access, Destination } from '../../../../src/infrastructure/code/browser/targets/Targets.js';

const target = { id: 'workspace', label: 'Project', kind: 'workspace' as const };
const frame: Frame = { width: 640, height: 480, jpeg: '/9j/abc', address: 'index.html' };
const press = { op: 'click', x: 12, y: 28 };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function fixture() {
  const lifetime = new AbortController();
  const calls: Command[][] = [];
  const closed: number[] = [];
  const destination: Destination = {
    target,
    agent: true,
    async open() {
      const index = calls.push([]) - 1;
      return {
        actions: ['click', 'text'],
        async perform(cmd) {
          calls[index].push(cmd);
          return frame;
        },
        async close() {
          closed.push(index);
        },
      };
    },
  };
  const access = {
    key: 'device',
    task: { id: 'a' },
    grant: { browser: { workers: true } },
    async verify() {},
  } as unknown as Access;
  const hub = new BrowserHub(lifetime.signal, async () => [destination]);
  const open = async () => {
    await hub.request(access, { op: 'open', targetId: 'workspace' });
    return hub.active('a', 'device')!;
  };
  return { lifetime, calls, closed, access, hub, open, destination };
}

describe('Shared Code browser', () => {
  it('does not offer a screenshot to a text-only result adapter', () => {
    for (const provider of ['openai', 'azure', 'google', 'vertex', 'anthropic']) {
      assert.equal(visualToolResult(provider + '/vision', true), true);
      assert.equal(visualToolResult(provider + '/text', false), false);
    }
    assert.equal(visualToolResult('lmstudio/image-model', true), false);
    assert.equal(visualToolResult('unregistered/image-model', true), false);
  });

  it('scopes discovery to the paired device and requires a fresh version for input', async () => {
    const { lifetime, access, hub, open, calls } = fixture();
    try {
      const session = await open();
      const other = { ...access, key: 'other' };
      const listing = await hub.request(other, { op: 'list' });
      assert.ok('targets' in listing && !listing.session);
      await assert.rejects(hub.request(other, { op: 'close', id: session.id }), { status: 410 });
      await assert.rejects(session.agent(press), { status: 409 });
      const view = await session.human({ op: 'release' }, 1);
      await assert.rejects(session.human(press, view.version), { status: 409 });
      const observation = await session.agent(press);
      assert.ok(!('jpeg' in observation));
      assert.ok(!observation.available.includes('screenshot'));
      assert.ok((await session.agent({ op: 'read' }, true)).available.includes('screenshot'));
      const capture = await session.screenshot();
      assert.equal(capture.images[0].type, 'input_image');
      assert.equal(capture.evidence, undefined);
      const manual = await session.human({ op: 'takeover' }, view.version);
      await assert.rejects(session.human(press, view.version), { status: 409 });
      await assert.rejects(session.agent(press), { status: 409 });
      await session.human(press, manual.version);
      assert.deepEqual(
        calls[0].filter((c) => c.op === 'click'),
        [press, press],
      );
    } finally {
      lifetime.abort();
    }
  });

  it('keeps evidence only for explicit, bounded screenshots of versioned workspace previews', async () => {
    for (const [kind, jpeg] of [
      ['workspace', frame.jpeg!],
      ['workspace', '/9j/' + 'a'.repeat(499_996)],
      ['chrome', frame.jpeg!],
      ['private', frame.jpeg!],
    ] as const) {
      const session = new BrowserSession(
        'key',
        { ...target, kind },
        {
          actions: [],
          workspaceRevision: 'original-tree',
          async perform() {
            return { ...frame, jpeg };
          },
          async close() {},
        },
        true,
        async () => {},
        () => {},
      );
      try {
        const view = await session.human({ op: 'read' }, 0);
        await session.human({ op: 'release' }, view.version);
        const observation = await session.agent({ op: 'read' }, true);
        assert.ok(!('evidence' in observation));
        const capture = await session.screenshot();
        assert.deepEqual(
          capture.evidence,
          kind === 'workspace' && jpeg === frame.jpeg
            ? { label: 'Workspace preview', jpeg, revision: 'original-tree' }
            : undefined,
        );
        assert.equal(capture.images[0].image_url, 'data:image/jpeg;base64,' + jpeg);
        session.reclaim();
        await assert.rejects(session.screenshot(), { status: 409 });
      } finally {
        await session.close();
      }
    }
  });

  it('invalidates queued input and consent on tab switches, even at identical URLs', async () => {
    const applied: string[] = [];
    let id = 'one';
    const driver = {
      actions: ['selectTab', 'text'],
      async perform(input: Command) {
        applied.push(input.op);
        if (input.op === 'selectTab') id = input.tabId!;
        return { ...frame, tabs: [{ id, title: 'Home', active: true }] };
      },
      async close() {},
    };
    const session = new BrowserSession(
      'key',
      { ...target, kind: 'private' },
      driver,
      true,
      async () => {},
      () => {},
    );
    try {
      const first = await session.human({ op: 'read' }, 0);
      const changing = session.human({ op: 'selectTab', tabId: 'two' }, first.version);
      await assert.rejects(session.human({ op: 'text', text: 'old' }, first.version), { status: 409 });
      const next = await changing;
      assert.equal(next.version, first.version + 1);
      await assert.rejects(session.human({ op: 'release' }, first.version), { status: 409 });
      id = 'three';
      await assert.rejects(session.human({ op: 'release' }, next.version), { status: 409 });
      assert.equal(session.delegated, false);
      const updated = await session.human({ op: 'read' }, 0);
      await session.human({ op: 'release' }, updated.version);
      await assert.rejects(session.human({ op: 'release' }, updated.version), { status: 409 });
      assert.equal(session.delegated, true);
      assert.ok(!applied.includes('text'));
    } finally {
      await session.close();
    }
  });

  it('isolates siblings and ends worker access on takeover and revocation', async () => {
    const { lifetime, hub, open, access, calls, closed } = fixture();
    try {
      const session = await open();
      const { version } = await session.human({ op: 'release' }, 1);
      const worker = (id: string) => hub.worker(session, id, press, lifetime.signal);
      await Promise.all([worker('one'), worker('two')]);
      assert.deepEqual(
        calls.map((list) => list.filter((c) => c.op === 'click').length),
        [0, 1, 1],
      );
      await hub.request(access, { id: session.id, op: 'takeover', version });
      assert.deepEqual(closed.sort(), [1, 2]);
      await assert.rejects(worker('one'), { status: 403 });
      await hub.disconnect(access.key);
      assert.equal(hub.active('a', access.key), undefined);
      assert.equal(closed.length, 3);
    } finally {
      lifetime.abort();
    }
  });

  it('reports a refused workspace launch without replaying input when a slot becomes available', async () => {
    const { lifetime, hub, open, destination, calls } = fixture();
    try {
      const parent = await open();
      await parent.human({ op: 'release' }, 1);
      const launch = destination.open;
      let attempts = 0;
      destination.open = async (input) => {
        if (++attempts === 1) throw new DebugError(429, 'Internal capacity detail');
        return launch(input);
      };
      const worker = (input: Command) => hub.worker(parent, 'one', input, lifetime.signal);
      const blocked = await worker(press);
      assert.ok('error' in blocked && /No action ran/.test(blocked.error));
      assert.doesNotMatch(blocked.error, /Internal capacity detail/);
      assert.equal(attempts, 1);
      assert.equal(calls.length, 1);
      const read = await worker({ op: 'read' });
      assert.ok('address' in read && read.address === frame.address);
      assert.equal(attempts, 2);
      assert.equal(calls.flat().some((cmd) => cmd.op === 'click'), false);
      await worker(press);
      assert.deepEqual(calls.map((list) => list.filter((cmd) => cmd.op === 'click').length), [0, 1]);
    } finally {
      lifetime.abort();
    }
  });

  it('returns a capacity result at the hub limit and allows a fresh read when a sibling closes', async () => {
    const { lifetime, hub, open, calls } = fixture();
    try {
      const parent = await open();
      await parent.human({ op: 'release' }, 1);
      const children = Array.from({ length: 11 }, () => new AbortController());
      for (const [index, child] of children.entries()) {
        await hub.worker(parent, String(index), { op: 'read' }, child.signal);
      }
      const blocked = await hub.worker(parent, 'next', press, lifetime.signal);
      assert.ok('error' in blocked && /No action ran/.test(blocked.error));
      assert.equal(calls.length, 12);
      children[0].abort();
      const read = await hub.worker(parent, 'next', { op: 'read' }, lifetime.signal);
      assert.ok('address' in read);
      assert.equal(calls.length, 13);
      assert.equal(calls.flat().some((cmd) => cmd.op === 'click'), false);
    } finally {
      lifetime.abort();
    }
  });

  it('keeps unknown startup failures and failures after dispatch out of the capacity response', async () => {
    const { lifetime, hub, open, destination, calls } = fixture();
    try {
      const parent = await open();
      await parent.human({ op: 'release' }, 1);
      const worker = () => hub.worker(parent, 'one', press, lifetime.signal);
      const launch = destination.open;
      destination.open = async () => {
        throw new DebugError(503, 'Launch failed');
      };
      await assert.rejects(worker(), { status: 503 });
      destination.open = async (input) => {
        const driver = await launch(input);
        const perform = driver.perform;
        driver.perform = async (cmd) => {
          const result = await perform(cmd);
          if (cmd.op === 'click') throw new DebugError(429, 'Unconfirmed input');
          return result;
        };
        return driver;
      };
      await assert.rejects(worker(), { status: 410 });
      assert.deepEqual(calls.map((list) => list.filter((cmd) => cmd.op === 'click').length), [0, 1]);
    } finally {
      lifetime.abort();
    }
  });

  it('does not queue a second physical action after losing control', async () => {
    const started = deferred<void>();
    const result = deferred<Frame>();
    let count = 0;
    const driver = {
      actions: ['click'],
      async perform(cmd: Command) {
        if (cmd.op === 'read') return frame;
        count++;
        started.resolve();
        return result.promise;
      },
      async close() {},
    };
    const session = new BrowserSession(
      'device',
      target,
      driver,
      true,
      async () => {},
      () => {},
    );
    try {
      await session.human({ op: 'release' }, 1);
      const first = session.agent(press);
      await started.promise;
      const next = session.agent(press);
      session.reclaim();
      result.resolve(frame);
      await assert.rejects(first, { status: 409 });
      await assert.rejects(next, { status: 409 });
      assert.equal(count, 1);
    } finally {
      await session.close();
    }
  });

  it('closes on authority loss, even after a successful capture', async () => {
    let checks = 0;
    let ended = 0;
    const verify = async () => {
      if (++checks === 2) throw new Error('Revoked');
    };
    const session = new BrowserSession(
      'device',
      target,
      {
        actions: [],
        perform: async () => frame,
        close: async () => {
          ended++;
        },
      },
      false,
      verify,
      () => {},
    );
    await assert.rejects(session.human({ op: 'read' }, 0), { status: 410 });
    assert.equal(ended, 1);
    await assert.rejects(session.human({ op: 'read' }, 0), { status: 410 });
    assert.equal(ended, 1);
  });

  it('keeps only bounded action labels and never records typed data or frames in activity', async () => {
    const { lifetime, open } = fixture();
    try {
      const session = await open();
      for (let i = 0; i < 1000; i++) await session.human({ op: 'text', text: 'private value' }, 1);
      const view = await session.human({ op: 'read' }, 1);
      assert.equal(view.events.length, 40);
      assert.equal(session.summary.count, 1001);
      assert.doesNotMatch(JSON.stringify(view.events), /private value|jpeg/);
    } finally {
      lifetime.abort();
    }
  });

  it('validates origin, bounds and printable input before dispatch', () => {
    const allowed = ['https://example.com'];
    assert.equal(website('https://example.com/path', allowed), 'https://example.com/path');
    for (const address of [
      'http://example.com',
      'https://example.com.example.org',
      'https://user@example.com',
      'file:///index.html',
    ]) {
      assert.throws(() => website(address, allowed));
    }
    assert.throws(() => command({ ...press, x: 640 }, frame, target));
    assert.throws(() => command({ op: 'text', text: 'line\n' }, frame, target));
    assert.throws(() => command({ op: 'script' }, frame, target));
    assert.deepEqual(command({ ...press, text: 'ignored' }, frame, target), press);
    const { width, height } = size({ width: 4096, height: 4096 });
    assert.ok(width * height <= 8388608);
  });
});
