import { inject, injectable } from 'inversify';
import { Browser, Page } from 'puppeteer';
import puppeteerExtraModule from 'puppeteer-extra';
import StealthPlugin from 'puppeteer-extra-plugin-stealth';
import AdblockerModule from 'puppeteer-extra-plugin-adblocker';
import { ConfigService } from '@gaia-framework/config';
import type { ContentMediaService } from '../../../../../domain/ports/services/media/ContentMediaService.js';
import type { ToolExecutionContext } from '../../../../../domain/models/tools/ToolExecutionContext.js';
import { LoggerService } from '../../../../../../index.js';
import CoreTypes from '../../../../di/types.js';

const puppeteerExtra = puppeteerExtraModule.default ?? puppeteerExtraModule;
const Adblocker = AdblockerModule.default ?? AdblockerModule;

@injectable()
export class PuppeteerToolService {
  private browser!: Browser;

  constructor(
    @inject(CoreTypes.ContentMediaService) private readonly contentMediaService: ContentMediaService,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.ConfigService) protected configService: ConfigService
  ) {
    puppeteerExtra.use(StealthPlugin());
    puppeteerExtra.use(Adblocker({ blockTrackersAndAnnoyances: true }));
  }

  private async ensureInitialized() {
    if (!this.browser || !this.browser.connected) {
      const isCloudEnvironemnt = this.configService.getString('nodeEnv') === "production";
      this.browser = await puppeteerExtra.launch({
        headless: isCloudEnvironemnt,
        slowMo: isCloudEnvironemnt ? 0 : 100,
        args: isCloudEnvironemnt ? ['--no-sandbox', '--disable-setuid-sandbox'] : []
      });
    }
  }

  async openUrl(url: string): Promise<string> {
    await this.ensureInitialized();
    const page: Page = await this.browser.newPage();
    await page.goto(url, { waitUntil: 'networkidle0' });
    const title = await page.title();
    await page.close();
    return title;
  }

  async screenshot(url: string, userId: string, context?: ToolExecutionContext): Promise<{ type: 'image'; mediaId: string }> {
    await this.ensureInitialized();
    const page: Page = await this.browser.newPage();
    await page.goto(url, { waitUntil: 'networkidle0' });
    const screenshot = await page.screenshot({
      encoding: 'base64',
      fullPage: true
    });
    await page.close();

    return this.storeRequiredMedia('image', `data:image/png;base64,${screenshot}`, userId, context, 'puppeteer-screenshot');
  }

  async close() {
    if (this.browser && this.browser.connected) {
      await this.browser.close();
    }
  }

  async scrapeContent(params: { url: string }): Promise<string> {
    await this.ensureInitialized();
    const page = await this.browser.newPage();

    try {
      await page.goto(params.url, { waitUntil: 'networkidle0' });
      const content = await page.$eval('body', (el: any) => el.innerText.trim());

      return content;
    } catch (error) {
      this.logFailure('scrape_content', params.url, error);
      throw error;
    } finally {
      await page.close();
    }
  }

  async clickButtonBySelector(params: { url: string, selector: string }): Promise<void> {
    await this.ensureInitialized();
    const page = await this.browser.newPage();

    try {
      await page.goto(params.url, { waitUntil: 'networkidle0' });
      await page.click(params.selector);
      this.logSuccess('click_button_by_selector', params.url);
    } catch (error) {
      this.logFailure('click_button_by_selector', params.url, error);
      throw error;
    } finally {
      await page.close();
    }
  }

  async clickButton(url: string, options: { text?: string; selector?: string }): Promise<void> {
    await this.ensureInitialized();
    const page = await this.browser.newPage();

    try {
      await page.goto(url, { waitUntil: 'networkidle0' });

      if (options.text) {
        const button = await page.$(`button:contains(${options.text})`);
        if (button) {
          await button.click();
          this.logSuccess('click_button_by_text', url);
          return;
        }
        this.loggerService.info('Puppeteer button text target was not found');
      }

      if (options.selector) {
        await page.click(options.selector);
        this.logSuccess('click_button_by_selector', url);
      } else {
        throw new Error('No button found with the provided options.');
      }
    } catch (error) {
      this.logFailure('click_button', url, error);
      throw error;
    } finally {
      await page.close();
    }
  }

  async clickNavigableElementByText(params: { url: string, text: string }): Promise<string> {
    await this.ensureInitialized();
    const page = await this.browser.newPage();

    try {
      await page.goto(params.url, { waitUntil: 'networkidle0' });
      const selectors = ['a', 'button', 'span', 'div', 'li', 'input', 'label'];

      for (const selector of selectors) {
        const elements = await page.$$(selector);

        for (const element of elements) {
          const elementText = await page.evaluate((el: any) => el.innerText.trim(), element);

          if (elementText === params.text) {
            await element.click();
            this.logSuccess('click_navigable_element', params.url);
            return "Navigable element clicked.";
          }
        }
      }

      throw new Error(`Element with text '${params.text}' not found.`);
    } catch (error) {
      this.logFailure('click_navigable_element', params.url, error);
      throw error;
    } finally {
      await page.close();
    }
  }

  async clickNavigableElementWithNavigation(
    params: { url: string, text: string },
    userId: string,
    context?: ToolExecutionContext,
  ): Promise<string | { type: 'image'; mediaId: string }> {
    await this.ensureInitialized();
    const page = await this.browser.newPage();

    try {
      await page.goto(params.url, { waitUntil: 'networkidle0' });
      const selectors = ['a', 'button', 'span', 'div', 'li', 'input', 'label'];

      for (const selector of selectors) {
        const elements = await page.$$(selector);

        for (const element of elements) {
          const elementText = await page.evaluate((el: any) => el.innerText.trim(), element);

          if (elementText === params.text) {
            await Promise.all([
              element.click(),
              page.waitForNavigation({ waitUntil: 'networkidle0' }),
            ]);

            this.logSuccess('click_navigable_element_with_navigation', params.url);

            const screenshot = await page.screenshot({
              encoding: 'base64',
              fullPage: true
            });

            return this.storeRequiredMedia(
              'image',
              `data:image/png;base64,${screenshot}`,
              userId,
              context,
              'puppeteer-navigation-screenshot',
            );
          }
        }
      }

      throw new Error(`Element with text '${params.text}' not found.`);
    } catch (error) {
      this.logFailure('click_navigable_element_with_navigation', params.url, error);
      throw error;
    } finally {
      await page.close();
    }
  }

  async generateAndUploadPdf(
    params: { url: string },
    userId: string,
    context?: ToolExecutionContext,
  ): Promise<{ type: 'document'; mediaId: string }> {
    await this.ensureInitialized();
    const page = await this.browser.newPage();

    try {
      await page.goto(params.url, { waitUntil: 'networkidle0' });
      const pdfUint8Array = await page.pdf({
        format: 'A4',
        printBackground: true,
        margin: {
          top: '1cm',
          right: '1cm',
          bottom: '1cm',
          left: '1cm'
        }
      });

      return this.storeRequiredMedia(
        'document',
        `data:application/pdf;base64,${Buffer.from(pdfUint8Array).toString('base64')}`,
        userId,
        context,
        'puppeteer-pdf',
      );
    } catch (error) {
      this.logFailure('generate_and_store_pdf', params.url, error);
      throw error;
    } finally {
      await page.close();
    }
  }

  async generatePDFBuffer(params: { url: string }): Promise<Buffer> {
    await this.ensureInitialized();
    const page = await this.browser.newPage();

    try {
      await page.goto(params.url, { waitUntil: 'networkidle0' });
      const pdfUint8Array = await page.pdf({
        format: 'A4',
        printBackground: true,
        margin: {
          top: '1cm',
          right: '1cm',
          bottom: '1cm',
          left: '1cm'
        }
      });

      return Buffer.from(pdfUint8Array);
    } catch (error) {
      this.logFailure('generate_pdf', params.url, error);
      throw error;
    } finally {
      await page.close();
    }
  }

  private async storeRequiredMedia<T extends 'image' | 'document'>(
    type: T,
    url: string,
    userId: string,
    context: ToolExecutionContext | undefined,
    scope: string,
  ): Promise<{ type: T; mediaId: string }> {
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
      },
    );
    if (!stored || stored.type !== type) {
      throw new Error('Tool media was not registered');
    }
    return { type, mediaId: stored.mediaId };
  }

  async crawlAndScrapePage(
    params: {
      url: string;
      depth?: number;
    },
    visited: Set<string>,
  ): Promise<any[]> {
    const { url, depth = 3 } = params;

    if (depth === 0 || visited.has(url)) return [];
    visited.add(url);

    await this.ensureInitialized();
    const page = await this.browser.newPage();

    try {
      await page.goto(url, { waitUntil: 'networkidle0' });

      const pageData = {
        url,
        headings: await page.$$eval('h1, h2, h3', els => els.map(el => el.textContent?.trim() || '')),
        paragraphs: await page.$$eval('p', els => els.map(el => el.textContent?.trim() || '')),
        links: await page.$$eval('a', anchors => anchors.map(a => a.href)),
        images: await page.$$eval('img', imgs => imgs.map(img => ({ src: img.src, alt: img.alt }))),
        metaTags: await page.$$eval('meta', metas => metas.map(meta => ({
          name: meta.getAttribute('name'),
          content: meta.getAttribute('content')
        }))),
        fullBodyContent: await page.$eval('body', (body: any) => body.innerText.trim()),
      };

      this.logSuccess('crawl_and_scrape', url);

      const links = pageData.links.filter(link => link.startsWith('http') && !visited.has(link));
      const scrapedData = [pageData];

      for (const link of links) {
        const data = await this.crawlAndScrapePage.call(this, { ...params, url: link, depth: depth - 1 }, visited);
        scrapedData.push(...data);
      }

      return scrapedData;
    } catch (error) {
      this.logFailure('crawl_and_scrape', url, error);
      return [];
    } finally {
      await page.close();
    }
  }

  async crawlWithConcurrency(params: { urls: string[], depth: number }, visited: Set<string>,): Promise<any[]> {
    const results: any[] = [];
    const tasks = params.urls.map(url => this.crawlAndScrapePage.call(this, { url, depth: params.depth }, visited));
    const concurrentResults = await Promise.allSettled(tasks);

    for (const result of concurrentResults) {
      if (result.status === 'fulfilled') {
        results.push(result.value);
      }
    }

    return results;
  }

  private logSuccess(operation: string, targetUrl: string): void {
    this.loggerService.info(`Puppeteer ${operation} completed`, {
      target: this.getSafeTarget(targetUrl),
    });
  }

  private logFailure(operation: string, targetUrl: string, error: unknown): void {
    this.loggerService.error(`Puppeteer ${operation} failed`, {
      target: this.getSafeTarget(targetUrl),
      errorCategory: error instanceof Error ? error.name : 'unknown',
    });
  }

  private getSafeTarget(value: string): string {
    try {
      return new URL(value).origin;
    } catch {
      return 'invalid-url';
    }
  }

  async performGoogleSearch(query: string): Promise<any> {
    await this.ensureInitialized();
    const page = await this.browser.newPage();

    try {
      await page.goto('https://www.google.com', { waitUntil: 'networkidle0' });
      const searchInput = await page.$('textarea.gLFyf[name="q"]');
      if (searchInput) {
        await searchInput.type(query);
        await page.keyboard.press('Enter');
      } else {
        throw new Error('Search input field not found.');
      }

      await page.waitForSelector('#search');

      const searchResults = await page.$$eval('h3', elements =>
        elements.map(el => {
          const headline = el.textContent || 'No headline';
          const urlElement = el.closest('a');
          const url = urlElement ? urlElement.href : 'No URL';
          return { headline, url };
        })
      );

      return JSON.stringify(searchResults, null, 2);
    } catch (error) {
      this.loggerService.error('Error performing Google search:', error);
      return [];
    } finally {
      await page.close();
      await this.browser.close();
    }
  }
}
