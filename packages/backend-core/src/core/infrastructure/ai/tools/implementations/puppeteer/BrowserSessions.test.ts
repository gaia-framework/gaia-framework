import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import type { Browser, LaunchOptions } from 'puppeteer';
import { BrowserSessions, sandboxArgs } from './BrowserSessions.js';

const sandboxed = () => ({ production: true, requireSandbox: true });

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function fakeBrowser() {
  const events = new EventEmitter();
  const closed: number[] = [];
  let created = 0;
  let shutdowns = 0;
  const browser = Object.assign(events, {
    get connected() { return !shutdowns; },
    async createBrowserContext() {
      const id = ++created;
      return { close: async () => { closed.push(id); } };
    },
    async close() {
      shutdowns++;
      events.emit('disconnected');
    },
  }) as unknown as Browser;
  return { browser, closed, shutdowns: () => shutdowns };
}

describe('Puppeteer invocation isolation', () => {
  it('uses separate contexts and only closes the browser when all callers have finished', async () => {
    const fake = fakeBrowser();
    let launch: LaunchOptions | undefined;
    const sessions = new BrowserSessions(sandboxed, undefined, async options => {
      launch = options;
      return fake.browser;
    });
    await sessions.run(async () => {
      await sessions.run(async () => {
        await sessions.closeIdle();
        assert.equal(fake.shutdowns(), 0);
      });
      assert.deepEqual(fake.closed, [2]);
      assert.equal(fake.shutdowns(), 0);
    });
    assert.deepEqual(fake.closed, [2, 1]);
    assert.equal(fake.shutdowns(), 1);
    assert.equal(launch?.pipe, true);
    assert(!launch?.args?.includes('--no-sandbox'));
    assert(!launch?.args?.includes('--disable-setuid-sandbox'));
    assert(launch?.args?.includes('--proxy-bypass-list=<-loopback>'));
    assert(launch?.args?.some(arg => arg.startsWith('--proxy-server=socks5://127.0.0.1:')));
    assert(!Object.hasOwn(launch?.env ?? {}, 'OPENAI_API_KEY'));
  });

  it('allows the stock Linux launch only when sandboxing is not required', () => {
    const stock = { production: true, requireSandbox: false };
    assert.deepEqual(sandboxArgs(stock, 'linux'), ['--no-sandbox', '--disable-setuid-sandbox']);
    assert.deepEqual(sandboxArgs(sandboxed(), 'linux'), []);
    assert.deepEqual(sandboxArgs(stock, 'win32'), []);
    assert.deepEqual(sandboxArgs({ ...stock, production: false }, 'linux'), []);
  });

  it('cleans up on failure and cancellation without cancelling another call', async () => {
    const fake = fakeBrowser();
    const sessions = new BrowserSessions(sandboxed, undefined, async () => fake.browser);
    await sessions.run(async () => {
      await assert.rejects(sessions.run(async () => { throw new Error('Navigation failed'); }), /Navigation failed/);
      const controller = new AbortController();
      await assert.rejects(sessions.run(async () => {
        controller.abort(new Error('Cancelled'));
        return new Promise<void>(() => {});
      }, controller.signal), /Cancelled/);
      await assert.rejects(sessions.run(async () => {}, controller.signal), /Cancelled/);
      assert.deepEqual(fake.closed, [2, 3]);
      assert.equal(fake.shutdowns(), 0);
    });
    assert.deepEqual(fake.closed, [2, 3, 1]);
    assert.equal(fake.shutdowns(), 1);
  });

  it('releases a late browser without blocking a cancelled caller on launch', async () => {
    const fake = fakeBrowser();
    const launch = deferred<Browser>();
    const started = deferred<void>();
    const sessions = new BrowserSessions(sandboxed, undefined, () => {
      started.resolve();
      return launch.promise;
    });
    const controller = new AbortController();
    const cancelled = sessions.run(async () => assert.fail('unexpected action'), controller.signal);
    await started.promise;
    controller.abort(new Error('Cancelled'));
    await assert.rejects(cancelled, /Cancelled/);
    const disconnected = once(fake.browser as unknown as EventEmitter, 'disconnected');
    launch.resolve(fake.browser);
    await disconnected;
    assert.equal(fake.shutdowns(), 1);
    assert.deepEqual(fake.closed, []);
  });

  it('keeps a pending launch for another caller when the first cancels', async () => {
    const fake = fakeBrowser();
    const launch = deferred<Browser>();
    const sessions = new BrowserSessions(sandboxed, undefined, () => launch.promise);
    const controller = new AbortController();
    const cancelled = sessions.run(async () => assert.fail('unexpected action'), controller.signal);
    const other = sessions.run(async () => 'ok');
    controller.abort(new Error('Cancelled'));
    await assert.rejects(cancelled, /Cancelled/);
    launch.resolve(fake.browser);
    assert.equal(await other, 'ok');
    assert.deepEqual(fake.closed, [1]);
    assert.equal(fake.shutdowns(), 1);
  });

  it('closes a late context without interrupting a concurrent session', async () => {
    const fake = fakeBrowser();
    const sessions = new BrowserSessions(sandboxed, undefined, async () => fake.browser);
    await sessions.run(async () => {
      const started = deferred<void>();
      const resume = deferred<void>();
      const create = fake.browser.createBrowserContext.bind(fake.browser);
      fake.browser.createBrowserContext = async () => {
        started.resolve();
        await resume.promise;
        return create();
      };
      const controller = new AbortController();
      const cancelled = sessions.run(async () => assert.fail('unexpected action'), controller.signal);
      await started.promise;
      controller.abort(new Error('Cancelled'));
      await assert.rejects(cancelled, /Cancelled/);
      resume.resolve();
      await new Promise<void>(resolve => setImmediate(resolve));
      assert.deepEqual(fake.closed, [2]);
      assert.equal(fake.shutdowns(), 0);
    });
    assert.deepEqual(fake.closed, [2, 1]);
    assert.equal(fake.shutdowns(), 1);
  });

  it('recovers after a failed launch', async () => {
    const fake = fakeBrowser();
    let launches = 0;
    const sessions = new BrowserSessions(sandboxed, undefined, async () => {
      if (!launches++) throw new Error('Launch failed');
      return fake.browser;
    });
    await assert.rejects(sessions.run(async () => {}), /Launch failed/);
    await sessions.run(async () => {});
    assert.equal(launches, 2);
    assert.equal(fake.shutdowns(), 1);
  });
});
