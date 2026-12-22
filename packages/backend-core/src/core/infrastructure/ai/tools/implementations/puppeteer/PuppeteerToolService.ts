import { inject, injectable, unmanaged } from 'inversify';
import type { Page } from 'puppeteer';
import type { ConfigService } from '@gaia-framework/config';
import type { ContentMediaService } from '../../../../../domain/ports/services/media/ContentMediaService.js';
import type { ToolExecutionContext } from '../../../../../domain/models/tools/ToolExecutionContext.js';
import type { LoggerService } from '../../../../../domain/ports/services/LoggerService.js';
import CoreTypes from '../../../../di/types.js';
import { BrowserSessions, type BrowserSession } from './BrowserSessions.js';
import { createBrowserAddressGuard } from './BrowserAddressGuard.js';
import { parseBrowserUrl } from './BrowserEgress.js';

const MAX_CRAWL_PAGES = 50;
const CONCURRENT_ROOTS = 4;

type StoredMedia<T> = { type: T; mediaId: string };

async function getPageData(page: Page, url: string) {
  return {
    url,
    headings: await page.$$eval('h1, h2, h3', els => els.map(el => el.textContent?.trim() || '')),
    paragraphs: await page.$$eval('p', els => els.map(el => el.textContent?.trim() || '')),
    links: await page.$$eval('a', anchors => anchors.map(a => a.href)),
    images: await page.$$eval('img', imgs => imgs.map(img => ({ src: img.src, alt: img.alt }))),
    metaTags: await page.$$eval('meta', metas => metas.map(meta => ({
      name: meta.getAttribute('name'),
      content: meta.getAttribute('content'),
    }))),
    fullBodyContent: await page.$eval('body', body => body.innerText.trim()),
  };
}

type PageData = Awaited<ReturnType<typeof getPageData>>;

async function findElement(page: Page, text: string) {
  for (const selector of ['a', 'button', 'span', 'div', 'li', 'input', 'label']) {
    for (const element of await page.$$(selector)) {
      if (await element.evaluate(el => 'innerText' in el ? String(el.innerText).trim() : '') === text) return element;
    }
  }
  throw new Error(`Element with text '${text}' not found.`);
}

@injectable()
export class PuppeteerToolService {
  constructor(
    @inject(CoreTypes.ContentMediaService) private readonly contentMediaService: ContentMediaService,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.ConfigService) protected configService: ConfigService,
    @unmanaged() private readonly sessions = new BrowserSessions(
      () => ({
        production: configService.getString('nodeEnv') === 'production',
        requireSandbox: configService.getOptionalBoolean('tools.puppeteer.requireSandbox') === true,
      }),
      createBrowserAddressGuard(configService),
    ),
  ) {}

  private async withPage<T>(
    operation: string,
    url: string,
    action: (page: Page) => Promise<T>,
    context?: ToolExecutionContext,
  ): Promise<T> {
    const destination = parseBrowserUrl(url);
    try {
      return await this.sessions.run(browser => browser.visit(destination, action), context?.abortSignal);
    } catch (error) {
      this.logFailure(operation, destination, error);
      throw error;
    }
  }

  async openUrl(url: string, context?: ToolExecutionContext): Promise<string> {
    return this.withPage('open_url', url, page => page.title(), context);
  }

  async screenshot(url: string, userId: string, context?: ToolExecutionContext): Promise<StoredMedia<'image'>> {
    const screenshot = await this.withPage('take_page_screenshot', url, page =>
      page.screenshot({ encoding: 'base64', fullPage: true }), context);
    return this.storeRequiredMedia('image', `data:image/png;base64,${screenshot}`, userId, context, 'puppeteer-screenshot');
  }

  async close(): Promise<void> {
    await this.sessions.closeIdle();
  }

  async scrapeContent(params: { url: string }, context?: ToolExecutionContext): Promise<string> {
    return this.withPage('scrape_content', params.url, page =>
      page.$eval('body', el => el.innerText.trim()), context);
  }

  async clickButtonBySelector(params: { url: string; selector: string }): Promise<void> {
    await this.withPage('click_button_by_selector', params.url, page => page.click(params.selector));
    this.logSuccess('click_button_by_selector', params.url);
  }

  async clickButton(url: string, options: { text?: string; selector?: string }): Promise<void> {
    return this.withPage('click_button', url, async page => {
      if (options.text) {
        for (const button of await page.$$('button')) {
          const matches = await button.evaluate((el, text) => el.innerText.includes(text), options.text);
          if (matches) {
            await button.click();
            this.logSuccess('click_button_by_text', url);
            return;
          }
        }
        this.loggerService.info('Puppeteer button text target was not found');
      }
      if (options.selector) {
        await page.click(options.selector);
        this.logSuccess('click_button_by_selector', url);
        return;
      }
      throw new Error('No button found with the provided options.');
    });
  }

  async clickNavigableElementByText(params: { url: string; text: string }): Promise<string> {
    return this.withPage('click_navigable_element', params.url, async page => {
      const element = await findElement(page, params.text);
      await element.click();
      this.logSuccess('click_navigable_element', params.url);
      return 'Navigable element clicked.';
    });
  }

  async clickNavigableElementWithNavigation(
    params: { url: string; text: string },
    userId: string,
    context?: ToolExecutionContext,
  ): Promise<StoredMedia<'image'>> {
    const screenshot = await this.withPage('click_navigable_element_with_navigation', params.url, async page => {
      const element = await findElement(page, params.text);
      await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle0' }), element.click()]);
      parseBrowserUrl(page.url());
      this.logSuccess('click_navigable_element_with_navigation', params.url);
      return page.screenshot({ encoding: 'base64', fullPage: true });
    }, context);
    return this.storeRequiredMedia(
      'image', `data:image/png;base64,${screenshot}`, userId, context, 'puppeteer-navigation-screenshot',
    );
  }

  async generateAndUploadPdf(
    params: { url: string },
    userId: string,
    context?: ToolExecutionContext,
  ): Promise<StoredMedia<'document'>> {
    const pdf = await this.generatePDFBuffer(params, context);
    return this.storeRequiredMedia(
      'document', `data:application/pdf;base64,${pdf.toString('base64')}`, userId, context, 'puppeteer-pdf',
    );
  }

  async generatePDFBuffer(params: { url: string }, context?: ToolExecutionContext): Promise<Buffer> {
    return this.withPage('generate_pdf', params.url, async page => Buffer.from(await page.pdf({
      format: 'A4',
      printBackground: true,
      margin: { top: '1cm', right: '1cm', bottom: '1cm', left: '1cm' },
    })), context);
  }

  private async storeRequiredMedia<T extends 'image' | 'document'>(
    type: T,
    url: string,
    userId: string,
    context: ToolExecutionContext | undefined,
    scope: string,
  ): Promise<StoredMedia<T>> {
    context?.abortSignal?.throwIfAborted();
    const input = type === 'image'
      ? { type: 'image' as const, url }
      : { type: 'document' as const, url };
    const [stored] = await this.contentMediaService.storeContentMedia(
      [input],
      {
        userId,
        conversationId: context?.conversation?.id,
        runId: context?.runId,
        scope,
        origin: 'tool_output',
        listed: true,
        required: true,
        abortSignal: context?.abortSignal,
      },
    );
    if (!stored || stored.type !== type) {
      throw new Error('Tool media was not registered');
    }
    return { type, mediaId: stored.mediaId };
  }

  async crawlAndScrapePage(
    params: { url: string; depth?: number },
    visited: Set<string>,
    context?: ToolExecutionContext,
  ): Promise<PageData[]> {
    const { url, depth = 3 } = params;
    if (!Number.isSafeInteger(depth) || depth <= 0 || visited.has(url)) return [];
    const destination = parseBrowserUrl(url);
    return this.sessions.run(browser =>
      this.crawl(browser, destination, depth, visited, context?.abortSignal, url), context?.abortSignal);
  }

  private async crawl(
    browser: BrowserSession,
    destination: URL,
    depth: number,
    visited: Set<string>,
    signal?: AbortSignal,
    originalUrl = destination.href,
  ): Promise<PageData[]> {
    signal?.throwIfAborted();
    if (visited.size >= MAX_CRAWL_PAGES || visited.has(originalUrl)) return [];
    visited.add(originalUrl);
    try {
      const data = await browser.visit(destination, page => getPageData(page, originalUrl));
      this.logSuccess('crawl_and_scrape', originalUrl);
      const results = [data];
      if (depth > 1) {
        for (const link of data.links) {
          if (visited.size >= MAX_CRAWL_PAGES) break;
          let target: URL;
          try {
            target = parseBrowserUrl(link);
          } catch {
            continue;
          }
          results.push(...await this.crawl(browser, target, depth - 1, visited, signal));
        }
      }
      return results;
    } catch (error) {
      signal?.throwIfAborted();
      this.logFailure('crawl_and_scrape', destination, error);
      return [];
    }
  }

  async crawlWithConcurrency(params: { urls: string[]; depth: number }, visited: Set<string>): Promise<PageData[][]> {
    const results: PageData[][] = [];
    const roots = params.urls.slice(0, MAX_CRAWL_PAGES);
    for (let start = 0; start < roots.length; start += CONCURRENT_ROOTS) {
      const tasks = roots.slice(start, start + CONCURRENT_ROOTS)
        .map(url => this.crawlAndScrapePage({ url, depth: params.depth }, visited));
      for (const result of await Promise.allSettled(tasks)) {
        if (result.status === 'fulfilled') results.push(result.value);
      }
    }
    return results;
  }

  private logSuccess(operation: string, url: string): void {
    this.loggerService.info(`Puppeteer ${operation} completed`, { target: new URL(url).origin });
  }

  private logFailure(operation: string, destination: URL, error: unknown): void {
    this.loggerService.error(`Puppeteer ${operation} failed`, {
      target: destination.origin,
      errorCategory: error instanceof Error ? error.name : 'unknown',
    });
  }

  async performGoogleSearch(query: string, context?: ToolExecutionContext): Promise<string | []> {
    try {
      return await this.withPage('perform_google_search', 'https://www.google.com', async page => {
        const searchInput = await page.$('textarea.gLFyf[name="q"]');
        if (!searchInput) throw new Error('Search input field not found.');
        await searchInput.type(query);
        await page.keyboard.press('Enter');
        await page.waitForSelector('#search');
        parseBrowserUrl(page.url());
        const searchResults = await page.$$eval('h3', elements => elements.map(el => ({
          headline: el.textContent || 'No headline',
          url: el.closest('a')?.href ?? 'No URL',
        })));
        return JSON.stringify(searchResults, null, 2);
      }, context);
    } catch {
      context?.abortSignal?.throwIfAborted();
      return [];
    }
  }
}
