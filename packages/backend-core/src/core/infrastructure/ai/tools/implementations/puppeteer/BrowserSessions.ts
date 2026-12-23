import type { Browser, BrowserContext, LaunchOptions, Page, HTTPRequest } from 'puppeteer';
import puppeteerExtraModule from 'puppeteer-extra';
import StealthPlugin from 'puppeteer-extra-plugin-stealth';
import AdblockerModule from 'puppeteer-extra-plugin-adblocker';
import { waitForSharedPromise } from '../../../../../../shared/runtime/waitForSharedPromise.js';
import { BrowserEgress, parseBrowserUrl } from './BrowserEgress.js';

const Adblocker = AdblockerModule.default ?? AdblockerModule;
const puppeteerExtra = puppeteerExtraModule.default ?? puppeteerExtraModule;
puppeteerExtra.use(StealthPlugin());
puppeteerExtra.use(Adblocker({ blockTrackersAndAnnoyances: true, interceptResolutionPriority: 0 }));

function chromiumEnvironment(): NodeJS.ProcessEnv {
  const keys = [
    'PATH', 'HOME', 'USER', 'LANG', 'LC_ALL', 'TZ', 'TMPDIR', 'TEMP', 'TMP',
    'SystemRoot', 'WINDIR', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'PROGRAMFILES',
    'DISPLAY', 'XAUTHORITY', 'XDG_RUNTIME_DIR', 'WAYLAND_DISPLAY', 'CHROME_DEVEL_SANDBOX',
  ];
  return Object.fromEntries(keys.flatMap(key => process.env[key] ? [[key, process.env[key]]] : []));
}

function handleRequest(request: HTTPRequest): Promise<void> | undefined {
  if (request.isInterceptResolutionHandled()) return;
  const url = request.url();
  if (!request.isNavigationRequest() && (url.startsWith('data:') || url.startsWith('blob:'))) {
    return request.continue({}, 0);
  }
  try {
    parseBrowserUrl(url);
  } catch {
    return request.abort('blockedbyclient', 100);
  }
  return request.continue({}, 0);
}

export class BrowserSession {
  private requestsRemaining = 2000;

  constructor(
    private readonly context: BrowserContext,
    private readonly limit: AbortController,
  ) {}

  async visit<T>(url: URL, action: (page: Page) => Promise<T>): Promise<T> {
    const page = await this.context.newPage();
    try {
      page.on('request', request => {
        if (--this.requestsRemaining < 0) {
          this.limit.abort(new Error('Browser request limit reached'));
          return;
        }
        return handleRequest(request);
      });
      await page.setRequestInterception(true);
      await page.goto(url.href, { waitUntil: 'networkidle0' });
      parseBrowserUrl(page.url());
      return await action(page);
    } finally {
      if (!page.isClosed()) await page.close();
    }
  }
}

interface BrowserSettings {
  production: boolean;
  requireSandbox: boolean;
}

// Stock Linux deployments may restrict user namespaces. The self-hosted
// sandbox add-on requires them. Never retry a failed launch unsandboxed.
export function sandboxArgs(settings: BrowserSettings, platform: NodeJS.Platform): string[] {
  return platform === 'linux' && settings.production && !settings.requireSandbox
    ? ['--no-sandbox', '--disable-setuid-sandbox']
    : [];
}

type Launcher = (options: LaunchOptions) => Promise<Browser>;

// A caller can leave during startup. Release the resource even if it arrives
// later, without holding the cancelled call open or cancelling a shared launch.
async function releaseWhenReady(resource: Promise<unknown>, deadline: AbortSignal): Promise<void> {
  try {
    await waitForSharedPromise(resource, deadline);
  } catch (error) {
    if (!deadline.aborted) throw error;
  }
}

/** Only the browser process is shared. No invocation uses the default context. */
export class BrowserSessions {
  private current?: Promise<Browser>;
  private active = 0;

  constructor(
    private readonly settings: () => BrowserSettings,
    private readonly guard?: (address: string) => void,
    private readonly launch: Launcher = options => puppeteerExtra.launch(options),
    private readonly createProxy = () => new BrowserEgress(this.guard),
  ) {}

  async run<T>(
    action: (session: BrowserSession) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    signal?.throwIfAborted();
    const proxy = this.createProxy();
    const limit = new AbortController();
    const signals = [proxy.signal, limit.signal, AbortSignal.timeout(120_000)];
    if (signal) signals.push(signal);
    const deadline = AbortSignal.any(signals);
    this.active++;
    try {
      const browser = await waitForSharedPromise(this.current ??= this.start(), deadline);
      deadline.throwIfAborted();
      const proxyServer = await proxy.listen();
      deadline.throwIfAborted();
      const pending = browser.createBrowserContext({
        proxyServer,
        proxyBypassList: ['<-loopback>'],
        downloadBehavior: { policy: 'deny' },
      });
      try {
        const context = await waitForSharedPromise(pending, deadline);
        deadline.throwIfAborted();
        return await waitForSharedPromise(action(new BrowserSession(context, limit)), deadline);
      } finally {
        await releaseWhenReady(pending.then(context => {
          if (!context.closed) return context.close();
        }, () => undefined), deadline);
      }
    } finally {
      proxy.close();
      this.active--;
      await releaseWhenReady(this.closeIdle(), deadline);
    }
  }

  async closeIdle(): Promise<void> {
    if (this.active || !this.current) return;
    const pending = this.current;
    this.current = undefined;
    // Launch errors have already been propagated to the waiting operations.
    const browser = await pending.catch(() => undefined);
    if (browser?.connected) await browser.close();
  }

  private async start(): Promise<Browser> {
    // Chromium background traffic uses a separate policy proxy, never a
    // caller's per-context network budget or a direct connection.
    const proxy = this.createProxy();
    try {
      const endpoint = await proxy.listen();
      const settings = this.settings();
      const headless = settings.production;
      const browser = await this.launch({
        headless,
        slowMo: headless ? 0 : 100,
        pipe: true,
        env: chromiumEnvironment(),
        args: [
          `--proxy-server=${endpoint}`,
          '--proxy-bypass-list=<-loopback>',
          '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
          ...sandboxArgs(settings, process.platform),
          '--disable-quic',
          '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
        ],
      });
      browser.once('disconnected', () => proxy.close());
      return browser;
    } catch (error) {
      proxy.close();
      throw error;
    }
  }
}
