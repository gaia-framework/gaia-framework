// Run from packages/backend-core with node --import tsx test/acceptance/puppeteer/PuppeteerTool.acceptance.ts.
// Set PUPPETEER_EXECUTABLE_PATH to a local Chrome binary if Puppeteer has no downloaded browser.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createConnection } from 'node:net';
import type { ConfigService } from '@gaia-framework/config';
import type { LoggerService } from '../../../src/core/domain/ports/services/LoggerService.js';
import type { ContentMediaService } from '../../../src/core/domain/ports/services/media/ContentMediaService.js';
import { BrowserEgress } from '../../../src/core/infrastructure/ai/tools/implementations/puppeteer/BrowserEgress.js';
import { BrowserSessions } from '../../../src/core/infrastructure/ai/tools/implementations/puppeteer/BrowserSessions.js';
import { PuppeteerTool } from '../../../src/core/infrastructure/ai/tools/implementations/puppeteer/PuppeteerTool.js';
import { PuppeteerToolService } from '../../../src/core/infrastructure/ai/tools/implementations/puppeteer/PuppeteerToolService.js';

const origin = 'http://fixture.example';
const attempts = new Set<string>();
let resolveWaiting!: () => void;
const waiting = new Promise<void>(resolve => { resolveWaiting = resolve; });
const fixture = createServer((req, res) => {
  res.setHeader('Content-Type', 'text/html');
  switch (req.url) {
    case '/state':
      res.end(`<body>${req.headers.cookie ?? 'empty'}<script>
        if (localStorage.getItem('test')) document.body.append('stored');
      </script></body>`);
      break;
    case '/buttons':
      res.end('<button id="test">Submit</button>');
      break;
    case '/slow':
      resolveWaiting();
      break;
    case '/redirect':
      res.writeHead(302, { location: 'http://denied.example/next' }).end();
      break;
    case '/next':
      res.end('<title>Second</title><h1>Next</h1>');
      break;
    default:
      res.setHeader('Set-Cookie', 'fixture=first');
      res.end('<title>GAIA</title><h1>Heading</h1><p>First</p><a href="/next">Next</a>' +
        '<img src="http://image.example/item"><iframe src="http://frame.example/"></iframe>' +
        '<script>fetch("http://fetch.example/").catch(() => {});new WebSocket("ws://socket.example/")</script>');
  }
});

async function run(): Promise<void> {
  fixture.listen(0, '127.0.0.1');
  await once(fixture, 'listening');
  const endpoint = fixture.address();
  assert(endpoint && typeof endpoint !== 'string');
  // Production policy and proxy stay active. Only the test dialer maps the
  // validated synthetic address to this in-process server. No external dial.
  const requireSandbox = process.env.GAIA_CONFIG_tools_puppeteer_requireSandbox === 'true';
  const pool = new BrowserSessions(() => ({ production: true, requireSandbox }), undefined, undefined, () => new BrowserEgress(undefined, async host => {
    attempts.add(host);
    if (host === 'fixture.example') return [{ address: '8.8.8.8', family: 4 }];
    return [{ address: '10.0.0.1', family: 4 }];
  }, (host, port, addresses) => {
    assert.equal(host, 'fixture.example');
    assert.deepEqual(addresses, [{ address: '8.8.8.8', family: 4 }]);
    assert.equal(port, 80);
    return createConnection(endpoint.port, '127.0.0.1');
  }));
  const media = {
    async storeContentMedia([{ type, url }]: { type: string; url: string }[], owner: { userId: string; runId: string }) {
      assert.equal(owner.userId, 'alice');
      assert.equal(owner.runId, 'alice-run');
      const prefix = type === 'image' ? 'data:image/png;base64,iVBOR' : 'data:application/pdf;base64,JVBER';
      assert(url.startsWith(prefix));
      return [{ type, mediaId: type + '-id' }];
    },
  } as unknown as ContentMediaService;
  const logger: LoggerService = { info() {}, error() {}, warn() {}, debug() {} };
  const service = new PuppeteerToolService(media, logger, {} as ConfigService, pool);
  const tools = new PuppeteerTool(service).getFunctionMappings();
  const alice = { userId: 'alice', runId: 'alice-run' };
  const call = (name: string, args: object) => tools[name]!(args, 'alice', undefined, alice);

  // Keep a third context open to prove that the same Chromium process is used
  // for all sequential and concurrent operations until the final cleanup.
  await pool.run(async session => {
    await session.visit(new URL(origin), async page => {
      assert.equal(await page.evaluate('document.cookie'), 'fixture=first');
      await page.evaluate('localStorage.setItem("test", "first")');
      // The synthetic resolver rejects the search origin. Its error path must
      // leave the other caller's active page and storage intact.
      assert.deepEqual(await call('perform_google_search', { query: 'fixture' }), []);
      assert.equal(await page.evaluate('localStorage.getItem("test")'), 'first');
      await call('close_browser', {});
      assert.equal(await page.title(), 'GAIA');
      const content = await tools.scrape_content!({ url: origin + '/state' }, 'bob', undefined, { userId: 'bob' });
      assert.equal(content, 'empty');
    });
    assert.equal(await call('open_url', { url: origin }), 'GAIA');
    assert.equal(await call('scrape_content', { url: origin + '/state' }), 'empty');
    assert.deepEqual(await call('take_page_screenshot', { url: origin }), { type: 'image', mediaId: 'image-id' });
    assert.deepEqual(await call('generate_pdf', { url: origin }), { type: 'document', mediaId: 'document-id' });
    assert.deepEqual(await call('click_navigable_element_by_text', { url: origin, text: 'Next' }),
      { type: 'image', mediaId: 'image-id' });
    const buttons = origin + '/buttons';
    await service.clickButtonBySelector({ url: buttons, selector: '#test' });
    await service.clickButton(buttons, { text: 'Submit' });
    assert.equal(await service.clickNavigableElementByText({ url: buttons, text: 'Submit' }), 'Navigable element clicked.');
    const crawl = await call('crawl_and_scrape_page', { url: origin, depth: 2 });
    assert.deepEqual(crawl.map((data: { headings: string[] }) => data.headings), [['Heading'], ['Next']]);
    const groups = await service.crawlWithConcurrency({ urls: [origin, origin + '/next'], depth: 1 }, new Set());
    assert.deepEqual(groups.map(group => group.map(data => data.url)), [[origin], [origin + '/next']]);
    await assert.rejects(call('open_url', { url: origin + '/redirect' }));
    for (const name of ['denied', 'image', 'frame', 'fetch', 'socket']) {
      assert(attempts.has(name + '.example'), 'No policy check for ' + name);
    }
    const controller = new AbortController();
    const pending = service.openUrl(origin + '/slow', { ...alice, abortSignal: controller.signal });
    await waiting;
    controller.abort(new Error('Run cancelled'));
    await assert.rejects(pending, /Run cancelled/);
    assert.equal(await call('open_url', { url: origin + '/next' }), 'Second');
  });
  console.log('Puppeteer acceptance passed: isolation, media, click, crawl, outbound policy, cancellation and reuse.');
}

try {
  await run();
} finally {
  fixture.close();
  fixture.closeAllConnections();
}
