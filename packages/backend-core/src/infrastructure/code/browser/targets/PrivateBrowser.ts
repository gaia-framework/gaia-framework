import { randomUUID } from 'node:crypto';
import puppeteer, { type Browser, type Page, type BrowserContext, type KeyInput } from 'puppeteer';
import {
  BrowserEgress,
  connectResolved,
} from '../../../../core/infrastructure/ai/tools/implementations/puppeteer/BrowserEgress.js';
import { createBrowserAddressGuard } from '../../../../core/infrastructure/ai/tools/implementations/puppeteer/BrowserAddressGuard.js';
import { getActiveConfigService } from '../../../runtime/runtimeContext.js';
import { CodeError, requireCode } from '../../../../modules/code/domain/Session.js';
import {
  pageActions,
  tabActions,
  website,
  type BrowserDriver,
  type Command,
  type Frame,
  type Size,
} from '../Protocol.js';

// Read only rendered labels. Never use field values, cookies or storage as observations.
const describePage = `(() => {
  const elements = [];
  for (const item of document.querySelectorAll('a[href],button,input,textarea,select,[role=button],[role=link]')) {
    const r = item.getBoundingClientRect();
    const x = Math.floor(r.left + r.width / 2), y = Math.floor(r.top + r.height / 2);
    if (!r.width || !r.height || !item.contains(document.elementFromPoint(x, y))) continue;
    const name = item.getAttribute('aria-label') || item.labels?.[0]?.innerText || item.innerText || item.placeholder || '';
    elements.push({role:item.tagName.toLowerCase(), name:name.trim().slice(0,100), x, y});
    if (elements.length >= 60) break;
  }
  return {elements, page:document.body?.innerText.slice(0,4000) || ''};
})()`;

const environmentKeys = [
  'PATH',
  'HOME',
  'USER',
  'LANG',
  'TMP',
  'TEMP',
  'TMPDIR',
  'SystemRoot',
  'WINDIR',
  'LOCALAPPDATA',
  'USERPROFILE',
  'PROGRAMFILES',
  'CHROME_DEVEL_SANDBOX',
];

export class PrivateBrowser implements BrowserDriver {
  readonly actions = [...pageActions, ...tabActions];
  private browser?: Browser;
  private context?: BrowserContext;
  private proxy?: BrowserEgress;
  private readonly pages = new Map<string, Page>();
  private current = '';
  private stopped = false;

  constructor(
    private readonly origins: string[],
    private dimensions: Size,
  ) {}

  async open(address: string) {
    website(address, this.origins);
    const proxy = new BrowserEgress(
      createBrowserAddressGuard(getActiveConfigService()),
      undefined,
      (host, port, addresses) => {
        const url = new URL('https://' + host + ':' + port);
        requireCode(this.origins.includes(url.origin), 'This website is not approved.', 403);
        return connectResolved(host, port, addresses);
      },
      5 * 60_000,
    );
    this.proxy = proxy;
    const endpoint = await proxy.listen();
    proxy.signal.addEventListener('abort', () => void this.close(), { once: true });
    this.browser = await puppeteer.launch({
      headless: true,
      pipe: true,
      env: Object.fromEntries(
        environmentKeys.map((name) => [name, process.env[name]]).filter(([, value]) => value),
      ),
      args: [
        '--proxy-server=' + endpoint,
        '--proxy-bypass-list=<-loopback>',
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
        '--disable-quic',
        '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
      ],
    });
    this.browser.once('disconnected', () => proxy.close());
    this.context = await this.browser.createBrowserContext({ downloadBehavior: { policy: 'deny' } });
    await this.newPage(address);
  }

  private allowed(raw: string) {
    try {
      website(raw, this.origins);
      return true;
    } catch {
      return false;
    }
  }

  private async newPage(address: string) {
    requireCode(this.pages.size < 8, 'Close an unused tab before opening another.', 429);
    const page = await this.context!.newPage();
    try {
      page.setDefaultNavigationTimeout(18000);
      await page.setViewport(this.dimensions);
      await page.setBypassServiceWorker(true);
      await page.setRequestInterception(true);
      page.on('request', (request) => {
        const permit =
          this.allowed(request.url()) ||
          (!request.isNavigationRequest() && /^(data|blob):/.test(request.url()));
        void (permit ? request.continue() : request.abort()).catch(() => {});
      });
      page.on('popup', (popup) => void popup?.close().catch(() => {}));
      page.on('dialog', (dialog) => void dialog.dismiss().catch(() => {}));
      await page.goto(website(address, this.origins), { waitUntil: 'domcontentloaded' });
      website(page.url(), this.origins);
      this.current = randomUUID();
      this.pages.set(this.current, page);
    } catch {
      await page.close().catch(() => {});
      throw new CodeError(502, 'The approved site could not load. Check the site and network policy.');
    }
  }

  private async operate(cmd: Command, page: Page) {
    const options = { waitUntil: 'domcontentloaded' as const };
    switch (cmd.op) {
      case 'read':
        return;
      case 'navigate':
        return page.goto(website(cmd.address, this.origins), options);
      case 'newTab':
        return this.newPage(cmd.address!);
      case 'selectTab':
      case 'closeTab': {
        const other = this.pages.get(cmd.tabId!);
        requireCode(other, 'This tab closed.', 409);
        if (cmd.op === 'closeTab') {
          requireCode(this.pages.size > 1, 'Stop the browser to close the last tab.', 409);
          this.pages.delete(cmd.tabId!);
          await other.close();
          if (cmd.tabId === this.current) this.current = this.pages.keys().next().value!;
        } else {
          this.current = cmd.tabId!;
        }
        return this.pages.get(this.current)!.bringToFront();
      }
      case 'click':
        return page.mouse.click(cmd.x!, cmd.y!);
      case 'scroll':
        await page.mouse.move(cmd.x!, cmd.y!);
        return page.mouse.wheel({ deltaX: cmd.deltaX, deltaY: cmd.deltaY });
      case 'text':
        return page.keyboard.sendCharacter(cmd.text!);
      case 'key':
        if (cmd.key !== 'Shift+Tab') return page.keyboard.press(cmd.key as KeyInput);
        await page.keyboard.down('Shift');
        try {
          await page.keyboard.press('Tab');
        } finally {
          await page.keyboard.up('Shift');
        }
        return;
      case 'resize':
        this.dimensions = { width: cmd.width!, height: cmd.height! };
        return Promise.all([...this.pages.values()].map((item) => item.setViewport(this.dimensions)));
      case 'back':
        return page.goBack(options);
      case 'forward':
        return page.goForward(options);
      case 'reload':
        return page.reload(options);
    }
  }

  async perform(cmd: Command): Promise<Frame> {
    requireCode(!this.stopped && this.browser?.connected, 'Browser ended. Open a fresh session.', 410);
    const current = this.pages.get(this.current)!;
    website(current.url(), this.origins);
    await this.operate(cmd, current);
    const page = this.pages.get(this.current)!;
    const url = new URL(website(page.url(), this.origins));
    // Pinned Puppeteer implements this on Frame but omits it from public typings.
    // Fail closed if that realm disappears on upgrade.
    const frame = page.mainFrame() as unknown as {
      isolatedRealm(): { evaluate(expression: string): Promise<unknown> };
    };
    const details = (await frame.isolatedRealm().evaluate(describePage)) as Pick<Frame, 'elements' | 'page'>;
    const jpeg = await page.screenshot({ type: 'jpeg', quality: 72, encoding: 'base64' });
    requireCode(page.url() === url.href, 'Page changed. Refresh to see the result.', 409);
    const tabs = await Promise.all(
      [...this.pages].map(async ([id, item]) => ({
        id,
        title: (await item.title()).slice(0, 100) || 'Tab',
        active: id === this.current,
      })),
    );
    return {
      ...this.dimensions,
      ...details,
      tabs,
      jpeg,
      address: url.origin + url.pathname,
    };
  }

  async close() {
    this.stopped = true;
    this.pages.clear();
    this.proxy?.close();
    await this.browser?.close().catch(() => {});
  }
}
