import { compile } from '../../native/compile.ts';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { interact, type Input } from '../../extension/page.ts';

// Use the backend's browser dependency, including its provisioned Chrome for Testing.
// Every intercepted navigation stays in a fresh context and uses only inline HTML.
interface CaptureRequest {
  id?: string;
  streamId?: string;
  width?: number;
  height?: number;
}
type CaptureResponse = { jpeg?: string; failed?: boolean; ready?: boolean };
type Receiver = (
  request: CaptureRequest & { to: string },
  sender: { id: string },
  sendResponse: (response: CaptureResponse) => void,
) => void;

declare global {
  interface Window {
    actions: string[];
    receive: Receiver;
    notifications: { ended: string }[];
    send: (request: CaptureRequest) => Promise<CaptureResponse>;
    options: MediaStreamConstraints;
    track: MediaStreamTrack;
  }
}

const backend = createRequire(new URL('../../../../../packages/backend-core/package.json', import.meta.url));
const { default: puppeteer }: typeof import('puppeteer') = await import(
  pathToFileURL(backend.resolve('puppeteer')).href
);
const origin = 'https://field-notes.invalid';
let browser: import('puppeteer').Browser;

before(async () => {
  browser = await puppeteer.launch({ headless: true });
});

after(async () => {
  await browser?.close();
});

async function fixture(t: import('node:test').TestContext, html: string) {
  const context = await browser.createBrowserContext();
  t.after(() => context.close());
  const page = await context.newPage();
  await page.setViewport({ width: 640, height: 460 });
  await page.setRequestInterception(true);
  page.on('request', (request) => {
    if (request.url() === origin + '/') {
      void request.respond({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><body>' + html });
    } else {
      void request.abort();
    }
  });
  await page.goto(origin);
  // Puppeteer serializes the function, just like scripting.executeScript.
  const run = (input: Input) => page.evaluate(interact, input, origin);
  const key = (key: string) => run({ op: 'key', key });
  const text = (text: string) => run({ op: 'text', text });
  const click = async (selector: string) => {
    const { x, y } = await page.$eval(selector, (element) => {
      const box = element.getBoundingClientRect();
      return { x: Math.floor(box.left + box.width / 2), y: Math.floor(box.top + box.height / 2) };
    });
    return run({ op: 'click', x, y });
  };
  return { page, run, key, text, click };
}

test('read and click only expose visible enabled controls on the shared page', async (t) => {
  const { page, run, click } = await fixture(
    t,
    [
      '<button onclick="this.textContent = \'Done\'"><span>Complete</span></button>',
      '<button id="disabled" disabled>Unavailable</button>',
      '<button id="busy" aria-disabled="true">Saving</button>',
      '<input type="hidden" value="internal">',
      '<input type="file" style="display:none">',
    ].join(''),
  );
  const read = await run({ op: 'read' });
  assert.deepEqual(
    read?.elements?.map((item) => item.name),
    ['Complete'],
  );
  assert.equal(await page.evaluate(interact, { op: 'read' } as const, 'https://other.invalid'), undefined);
  assert.deepEqual(await click('#disabled'), { rejected: true });
  assert.deepEqual(await click('#busy'), { rejected: true });
  assert.deepEqual(await click('body'), { rejected: true });
  assert.deepEqual(await click('span').then((view) => view?.elements?.map((item) => item.name)), ['Done']);
});

test('leaves explicit transfers, purchases and account changes for direct action in Chrome', async (t) => {
  const { page, click, key, run } = await fixture(
    t,
    [
      '<a href="#save" download>Save copy</a>',
      '<form><input id="note"><button id="order"><span>Place my order</span></button></form>',
      '<form><input type="file" hidden><button id="upload">Continue</button></form>',
      '<button id="account" aria-label="Delete account">Confirm</button>',
      '<input id="payment" type="submit" value="Pay $10">',
      '<button id="change" onfocus="this.textContent=\'Buy now\'">Continue</button>',
      '<script>window.actions = []; for (const name of ["click", "submit"]) {',
      'document.addEventListener(name, e => { e.preventDefault(); actions.push(e.type) }) }</script>',
    ].join(''),
  );
  for (const selector of ['a', '#order span', '#account', '#upload', '#payment', '#change']) {
    assert.deepEqual(await click(selector), { rejected: true }, selector);
  }
  for (const selector of ['#order', '#note', '#account']) {
    await page.focus(selector);
    assert.deepEqual(await key('Enter'), { rejected: true }, selector);
  }
  assert.deepEqual(await page.evaluate(() => window.actions), []);
  assert.ok((await run({ op: 'read' }))?.elements?.length);
});

test('sensitive controls withhold the frame, including newly displayed fields', async (t) => {
  const { page, run, click } = await fixture(
    t,
    '<button onclick="document.querySelector(\'input\').hidden = false">Continue</button><input hidden type="password">',
  );
  assert.equal(await click('button'), undefined);
  for (const attributes of [
    'type="file"',
    'type="password"',
    'autocomplete="current-password"',
    'autocomplete="section-invoice billing cc-number"',
    'autocomplete="one-time-code"',
  ]) {
    await page.evaluate((attributes) => {
      document.body.innerHTML = '<input ' + attributes + '>';
    }, attributes);
    assert.equal(await run({ op: 'read' }), undefined, attributes);
  }
});

test('editing follows the selection and removes whole characters on either side', async (t) => {
  const { page, key, text, click } = await fixture(t, '<input value="abcde">');
  const value = () => page.$eval('input', (input) => input.value);
  assert.deepEqual(await text('x'), { rejected: true });
  await click('input');
  await page.$eval('input', (input) => input.setSelectionRange(1, 4));
  await text('🌍');
  assert.equal(await value(), 'a🌍e');
  await key('Backspace');
  assert.equal(await value(), 'ae');
  await key('Space');
  assert.equal(await value(), 'a e');
  await key('Home');
  assert.deepEqual(await key('Backspace'), { rejected: true });
  await key('ArrowRight');
  await key('Delete');
  assert.equal(await value(), 'ae');
  await key('End');
  assert.deepEqual(await key('Delete'), { rejected: true });
  await key('ArrowLeft');
  await text('e\u0301');
  await key('Backspace');
  assert.equal(await value(), 'ae');
});

test('length limits, readonly and cancelled edits do not claim success or write partial text', async (t) => {
  const { page, text, click } = await fixture(
    t,
    '<input maxlength="3" value="ok"><input id="fixed" readonly><input id="cancel" onbeforeinput="return false">',
  );
  await click('input');
  await page.$eval('input', (node) => node.setSelectionRange(2, 2));
  assert.deepEqual(await text('123'), { rejected: true });
  await click('#fixed');
  assert.deepEqual(await text('no'), { rejected: true });
  await click('#cancel');
  assert.deepEqual(await text('no'), { rejected: true });
  assert.deepEqual(await page.$$eval('input', (nodes) => nodes.map((node) => node.value)), ['ok', '', '']);
});

test('Tab and Shift+Tab wrap and respect the focus order, textarea Enter inserts a newline', async (t) => {
  const { page, key, text } = await fixture(
    t,
    '<input id="skipped" tabindex="-1"><textarea id="notes"></textarea>' +
      '<input disabled><button tabindex="1" id="first">Next</button>',
  );
  const focus = () => page.evaluate(() => document.activeElement?.id);
  await key('Tab');
  assert.equal(await focus(), 'first');
  await key('Shift+Tab');
  assert.equal(await focus(), 'notes');
  await text('one');
  await key('Enter');
  await text('two');
  assert.equal(await page.$eval('textarea', (node) => node.value), 'one\ntwo');
  await key('Tab');
  assert.equal(await focus(), 'first');
  await key('Escape');
  await key('Shift+Tab');
  assert.equal(await focus(), 'notes');
});

test('select navigation skips disabled options and reports changes to the page', async (t) => {
  const { page, click, key } = await fixture(
    t,
    [
      '<select onchange="document.querySelector(\'output\').textContent = this.value">',
      '<option>Open</option><option disabled>Unavailable</option><option>Done</option>',
      '</select><output></output>',
    ].join(''),
  );
  await click('select');
  await key('ArrowDown');
  assert.equal(await page.$eval('output', (node) => node.textContent), 'Done');
  assert.deepEqual(await key('ArrowDown'), { rejected: true });
  await key('ArrowUp');
  assert.equal(await page.$eval('output', (node) => node.textContent), 'Open');
});

test('scroll chooses the right axis and document, and reports a blocked scroll', async (t) => {
  const { page, run, key } = await fixture(
    t,
    '<div style="width:210px;height:60px;overflow:auto" id="strip">' +
      '<div style="width:800px;height:30px">Horizontal</div></div><main style="height:1200px">Vertical</main>',
  );
  const scroll = (deltaX: number, deltaY: number) => run({ op: 'scroll', x: 20, y: 12, deltaX, deltaY });
  assert.deepEqual(await scroll(0, -40), { rejected: true });
  await scroll(50, 0);
  assert.equal(await page.$eval('#strip', (node) => node.scrollLeft), 50);
  await scroll(0, 70);
  assert.equal(await page.evaluate(() => window.scrollY), 70);
  await key('PageDown');
  assert.ok(await page.evaluate(() => window.scrollY > 70));
  await key('Home');
  assert.equal(await page.evaluate(() => window.scrollY), 0);
});

async function capturePage(t: import('node:test').TestContext) {
  const { page } = await fixture(t, '<canvas width="240" height="120"></canvas>');
  await page.evaluate(() => {
    const runtime = {
      id: 'offscreen-qa',
      onMessage: {
        addListener(listener: Receiver) {
          window.receive = listener;
        },
      },
      sendMessage(message: { ended: string }) {
        window.notifications.push(message);
      },
    };
    Object.defineProperty(window.chrome, 'runtime', { value: runtime });
    window.notifications = [];
    window.send = (request) =>
      new Promise((resolve) => {
        window.receive({ to: 'capture', id: 'task-1', ...request }, { id: runtime.id }, resolve);
      });

    // A synthetic canvas provides real MediaStream, video and JPEG encoding
    // without requesting a physical microphone, camera or screen.
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      value: async (options: MediaStreamConstraints) => {
        window.options = options;
        const canvas = document.querySelector('canvas');
        if (!canvas) throw new Error('Canvas missing');
        const stream = canvas.captureStream(15);
        window.track = stream.getVideoTracks()[0];
        const context = canvas.getContext('2d');
        if (!context) throw new Error('Canvas unavailable');
        requestAnimationFrame(() => {
          context.fillStyle = '#3570cb';
          context.fillRect(0, 0, canvas.width, canvas.height);
        });
        return stream;
      },
    });
  });
  await page.addScriptTag({
    content: (await compile(new URL('../../extension/capture.ts', import.meta.url))).toString('utf8'),
  });
  const start = await page.evaluate(() => window.send({ streamId: 'selected-tab' }));
  assert.deepEqual(start, { ready: true });
  return page;
}

test(
  'offscreen capture uses only tab video and returns a scaled, bounded JPEG',
  { timeout: 12000 },
  async (t) => {
    const page = await capturePage(t);
    const result = await page.evaluate(async () => {
      const size = { width: 3000, height: 1500 };
      const wrongShare = await window.send({ ...size, id: 'other' });
      const { jpeg } = await window.send(size);
      if (!jpeg) throw new Error('No capture');
      const image = new Image();
      image.src = 'data:image/jpeg;base64,' + jpeg;
      await image.decode();
      dispatchEvent(new Event('pagehide'));
      const closed = await window.send(size);
      return {
        options: window.options,
        wrongShare,
        closed,
        length: jpeg.length,
        width: image.width,
        height: image.height,
        track: window.track.readyState,
      };
    });
    assert.deepEqual(result.options, {
      audio: false,
      video: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: 'selected-tab' } },
    });
    assert.equal(result.width, 1664);
    assert.equal(result.height, 832);
    assert.ok(result.length > 0 && result.length < 430000);
    assert.deepEqual(result.wrongShare, { failed: true });
    assert.equal(result.track, 'ended');
    assert.deepEqual(result.closed, { failed: true });
  },
);

test(
  'capture trims padding on either axis when the shared viewport changes',
  { timeout: 12000 },
  async (t) => {
    const page = await capturePage(t);
    const crops = await page.evaluate(async () => {
      const samples: number[][] = [];
      const draw = CanvasRenderingContext2D.prototype.drawImage;
      CanvasRenderingContext2D.prototype.drawImage = function (source: CanvasImageSource, ...args: number[]) {
        samples.push(args);
        return Reflect.apply(draw, this, [source, ...args]);
      };
      try {
        await window.send({ width: 120, height: 120 });
        await window.send({ width: 240, height: 60 });
        await window.send({ width: 240, height: 120 });
      } finally {
        CanvasRenderingContext2D.prototype.drawImage = draw;
      }
      return samples;
    });
    assert.deepEqual(crops, [
      [60, 0, 120, 120, 0, 0, 120, 120],
      [0, 30, 240, 60, 0, 0, 240, 60],
      [0, 0, 240, 120, 0, 0, 240, 120],
    ]);
  },
);

test('ending a video track notifies only the current share, once', { timeout: 12000 }, async (t) => {
  const page = await capturePage(t);
  const result = await page.evaluate(() => {
    window.track.dispatchEvent(new Event('ended'));
    window.track.dispatchEvent(new Event('ended'));
    return { notifications: window.notifications, state: window.track.readyState };
  });
  assert.equal(result.state, 'ended');
  assert.deepEqual(result.notifications, [{ ended: 'task-1' }]);
});
