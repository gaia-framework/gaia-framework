import assert from 'node:assert/strict';
import test from 'node:test';
import { request } from 'node:http';
import { runInNewContext } from 'node:vm';
import { BrowserStartupPage } from './BrowserStartupPage.js';
import {
  BROWSER_STARTUP_ACKNOWLEDGEMENT_BYTES, parseBrowserStartupAcknowledgement,
  renderBrowserStartupDocument
} from './requests/BrowserStartupAcknowledgement.js';
import { createBrowserStartupHttpDocument } from './BrowserStartupPage.openapi.js';

const packet = BROWSER_STARTUP_ACKNOWLEDGEMENT_BYTES;
const post = (url: string, body = packet, headers = { 'Content-Type': 'application/json' }) => fetch(url, { method: 'POST', body, headers });

test('startup page serves only its fixed document and matching POST acknowledgement, then removes its listener', async () => {
  const page = new BrowserStartupPage();
  const url = await page.start();
  try {
    assert.equal(new URL(url).hostname, '127.0.0.1');
    const document = await fetch(url);
    const body = await document.text();
    assert.equal(document.status, 200);
    assert.match(body, /GAIA Workspace/);
    assert.match(document.headers.get('content-security-policy')!, /default-src 'none'/);
    assert.equal((await fetch(new URL('/etc/passwd', url))).status, 404);
    const ready = url.replace('/session/', '/ready/');
    assert.equal((await fetch(ready)).status, 404);
    assert.equal((await fetch(ready + '?unexpected=true', { method: 'POST' })).status, 404);
    assert.equal(page.ready, false);
    assert.equal((await post(ready)).status, 409);
    page.armAcknowledgement();
    assert.equal((await post(ready)).status, 200);
    assert.equal(page.ready, true);
    assert.equal((await post(ready)).status, 409);
    await assert.rejects(page.start(), /not startable/);
  } finally { await page.stop(); }
  await page.stop();
  await assert.rejects(fetch(url));
});

test('stop during loopback setup cannot publish readiness or leave a late listener', async () => {
  const page = new BrowserStartupPage();
  const opening = page.start();
  const stopped = page.stop();
  await assert.rejects(opening, /stopped during preparation/);
  await stopped;
  assert.equal(page.ready, false);
  await assert.rejects(page.start(), /not startable/);
});

test('actual HTTP ACK enforces document, media, canonical bytes, nonce and empty no-store responses', async () => {
  const page = new BrowserStartupPage(), url = await page.start(), ready = url.replace('/session/', '/ready/');
  try {
    page.armAcknowledgement();
    assert.equal((await post(ready)).status, 409);
    await (await fetch(url)).text();
    for (const body of ['', '{}', packet + ' ', packet.replace('true', 'false'), packet.replace('"version":1', '"version":1,"version":1'),
      packet.replace('"version":1', '"extra":1,"version":1'), '\ufeff' + packet]) {
      const response = await post(ready, body);
      assert.equal(response.status, 400);
      assert.equal(await response.text(), '');
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.equal(response.headers.get('content-type'), null);
    }
    assert.equal((await post(ready, 'x'.repeat(513))).status, 413);
    assert.equal((await post(ready, packet, { 'Content-Type': 'text/plain' })).status, 415);
    assert.equal((await fetch(ready, { method: 'POST', body: packet, headers: { 'Content-Type': 'application/json; charset=iso-8859-1' } })).status, 415);
    assert.equal((await fetch(ready, { method: 'POST', body: packet, headers: { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' } })).status, 415);
    assert.equal((await post(ready.replace(/.$/, 'z'))).status, 404);
    const accepted = await post(ready);
    assert.equal(accepted.status, 200);
    assert.equal(await accepted.text(), '');
    assert.equal(accepted.headers.get('content-type'), null);
    assert.equal(accepted.headers.get('cache-control'), 'no-store');
  } finally { await page.stop(); }
});

test('request entered before arm cannot upgrade while its original body is held', async () => {
  const page = new BrowserStartupPage(), url = await page.start();
  await (await fetch(url)).text();
  const ready = url.replace('/session/', '/ready/');
  const original = request(ready, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(packet) } });
  const refused = new Promise<number | undefined>((resolve, reject) => {
    original.once('error', reject);
    original.once('response', response => {
      response.resume();
      response.once('end', () => resolve(response.statusCode));
    });
  });
  original.flushHeaders();
  try {
    assert.equal(await refused, 409);
    page.armAcknowledgement();
    original.end(packet);
    assert.equal(page.ready, false);
    assert.equal((await post(ready)).status, 200);
  } finally {
    if (!original.writableEnded) original.end();
    await page.stop();
  }
});

test('codec and offline examples share exact canonical packet and rendered synthetic page', () => {
  assert.equal(parseBrowserStartupAcknowledgement(Buffer.from(packet)).phase, 'usable-input');
  assert.throws(() => parseBrowserStartupAcknowledgement(Buffer.from([0xff])));
  const document = createBrowserStartupHttpDocument();
  assert.equal(document.paths['/session/{nonce}'].get.responses['200'].content['text/html'].example,
    renderBrowserStartupDocument('1'.repeat(36)));
  assert.deepEqual(document.paths['/ready/{nonce}'].post.security, []);
});

test('served script requires actual paint then visible focused marker; load and frames alone do not acknowledge', async () => {
  let callback: ((list: { getEntries(): Array<{ entryType: string; name: string }> }) => void) | undefined;
  let frame: (() => void) | undefined, posts = 0, focuses = 0, disconnected = false;
  let visible = true, focused = true, allowMarkerFocus = true;
  interface Marker { focus(options: unknown): void; getBoundingClientRect(): { top: number; left: number; right: number; bottom: number; width: number; height: number } }
  const marker: Marker = {
    focus: (options: unknown) => {
      assert.deepEqual(JSON.stringify(options), '{"preventScroll":true}');
      focuses++;
      if (allowMarkerFocus) document.activeElement = marker;
    },
    getBoundingClientRect: () => ({ top: 0, left: 0, right: 100, bottom: 20, width: 100, height: 20 })
  };
  const document: { getElementById(): Marker; readonly visibilityState: string; hasFocus(): boolean; activeElement: unknown } = {
    getElementById: () => marker, get visibilityState() { return visible ? 'visible' : 'hidden'; }, hasFocus: () => focused,
    activeElement: undefined
  };
  const events = new Map<string, () => void>();
  const html = renderBrowserStartupDocument('1'.repeat(36));
  const script = html.slice(html.indexOf('>\n(() =>') + 2, html.lastIndexOf('</script>'));
  runInNewContext(script, {
    document, innerWidth: 1280, innerHeight: 800,
    PerformanceObserver: class { constructor(use: typeof callback) { callback = use; } observe(value: unknown) { assert.equal(JSON.stringify(value), '{"type":"paint","buffered":true}'); } disconnect() { disconnected = true; } },
    requestAnimationFrame: (use: () => void) => {
      frame = use;
      return 1;
    }, cancelAnimationFrame: () => { frame = undefined; },
    addEventListener: (name: string, use: () => void) => events.set(name, use),
    fetch: async (_url: string, options: { body: string }) => {
      posts++;
      assert.equal(options.body, packet);
      return { ok: true };
    },
  });
  const step = () => {
    const use = frame;
    frame = undefined;
    assert(use);
    use();
  };
  step();
  step();
  assert.equal(posts, 0);
  assert.equal(focuses, 0);
  callback!({ getEntries: () => [{ entryType: 'paint', name: 'first-paint' }] });
  step();
  assert.equal(posts, 0);
  callback!({ getEntries: () => [{ entryType: 'paint', name: 'first-contentful-paint' }] });
  visible = false;
  step();
  assert.equal(posts, 0);
  assert.equal(focuses, 0);
  visible = true;
  focused = false;
  allowMarkerFocus = false;
  step();
  assert.equal(posts, 0);
  assert.equal(focuses, 1);
  focused = true;
  allowMarkerFocus = false;
  step();
  assert.equal(posts, 0);
  allowMarkerFocus = true;
  step();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(posts, 1);
  assert.equal(focuses, 3);
  assert.equal(disconnected, true);
  events.get('pagehide')!();
  assert.equal(frame, undefined);
});

test('stop after eligible request entry revokes held body before settlement and joins original listener close', async () => {
  const page = new BrowserStartupPage(), url = await page.start();
  await (await fetch(url)).text();
  page.armAcknowledgement();
  const original = request(url.replace('/session/', '/ready/'), {
    method: 'POST', headers: {
      'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(packet), Expect: '100-continue',
    }
  });
  const entered = new Promise<void>((resolve, reject) => {
    original.once('continue', resolve);
    original.once('error', reject);
  });
  const result = new Promise<number | undefined>((resolve, reject) => {
    original.once('error', reject);
    original.once('response', response => {
      response.resume();
      response.once('end', () => resolve(response.statusCode));
    });
  });
  original.flushHeaders();
  try {
    await entered;
    const closing = page.stop();
    assert.equal(page.ready, false);
    original.end(packet);
    assert.equal(await result, 409);
    await closing;
    assert.equal(page.ready, false);
    await assert.rejects(fetch(url));
  } finally {
    if (!original.writableEnded) original.end();
    await page.stop();
  }
});

test('unsupported paint observation never becomes load/RAF readiness', () => {
  const html = renderBrowserStartupDocument('1'.repeat(36));
  const script = html.slice(html.indexOf('>\n(() =>') + 2, html.lastIndexOf('</script>'));
  let frames = 0, posts = 0;
  for (const PerformanceObserver of [undefined, class { observe() { throw new Error('unsupported paint'); } disconnect() { } }]) {
    runInNewContext(script, {
      PerformanceObserver,
      document: { getElementById: () => ({}) }, addEventListener: () => { },
      requestAnimationFrame: () => {
        frames++;
        return 1;
      }, cancelAnimationFrame: () => { },
      fetch: () => { posts++; },
    });
  }
  assert.equal(frames, 0);
  assert.equal(posts, 0);
});


test('served script attempts post-paint marker focus from an unfocused document and requires actual focus success', async () => {
  let frame: (() => void) | undefined, documentFocused = false, allowFocus = false, posts = 0, focuses = 0;
  const paint: { deliver?: () => void } = {};
  interface Marker { focus(options: unknown): void; getBoundingClientRect(): { top: number; left: number; right: number; bottom: number; width: number; height: number } }
  const marker: Marker = {
    focus(options) {
      assert.equal(JSON.stringify(options), '{"preventScroll":true}');
      focuses++;
      if (allowFocus) {
        documentFocused = true;
        document.activeElement = marker;
      }
    }, getBoundingClientRect: () => ({ top: 0, left: 0, right: 100, bottom: 20, width: 100, height: 20 })
  };
  const document: { getElementById(): Marker; visibilityState: string; hasFocus(): boolean; activeElement: unknown } = {
    getElementById: () => marker, visibilityState: 'visible', hasFocus: () => documentFocused, activeElement: undefined,
  };
  const html = renderBrowserStartupDocument('1'.repeat(36));
  const script = html.slice(html.indexOf('>\n(() =>') + 2, html.lastIndexOf('</script>'));
  runInNewContext(script, {
    document, innerWidth: 1280, innerHeight: 800,
    PerformanceObserver: class {
      constructor(callback: (list: { getEntries(): Array<{ entryType: string; name: string }> }) => void) {
        paint.deliver = () => callback({ getEntries: () => [{ entryType: 'paint', name: 'first-contentful-paint' }] });
      }

      observe() { } disconnect() { }
    },
    requestAnimationFrame: (callback: () => void) => {
      frame = callback;
      return 1;
    }, cancelAnimationFrame: () => { frame = undefined; },
    addEventListener: () => { }, fetch: async (_path: string, options: { body: string }) => {
      posts++;
      assert.equal(options.body, packet);
      return { ok: true };
    },
  });
  const step = () => {
    const callback = frame;
    frame = undefined;
    assert(callback);
    callback();
  };
  step();
  assert.equal(focuses, 0);
  assert.equal(posts, 0);
  assert(paint.deliver);
  paint.deliver();
  step();
  assert.equal(focuses, 1);
  assert.equal(document.hasFocus(), false);
  assert.equal(posts, 0);
  allowFocus = true;
  step();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(focuses, 2);
  assert.equal(document.hasFocus(), true);
  assert.equal(document.activeElement, marker);
  assert.equal(posts, 1);
});
