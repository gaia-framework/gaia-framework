import { inject, injectable } from 'inversify';
import { BaseTool } from '../../base/BaseTool.js';
import { ToolFunctionSpec } from '../../base/ToolSpec.js';
import { puppeteerToolSchemas } from './schemas.js';
import CoreTypes from '../../../../di/types.js';
import { PuppeteerToolService } from './PuppeteerToolService.js';

@injectable()
export class PuppeteerTool extends BaseTool {
  id: string = "puppeteer";
  description: string = "Puppeteer tool";

  constructor(
    @inject(CoreTypes.PuppeteerToolService)
    private readonly puppeteerToolService: PuppeteerToolService,
  ) {
    super();
  }

  getFunctions(): ToolFunctionSpec[] {
    return [
      {
        schema: puppeteerToolSchemas.open_url,
        handler: (args, _userId, _conversationId, context) =>
          this.puppeteerToolService.openUrl(typeof args === 'string' ? args : args.url, context),
      },
      {
        schema: puppeteerToolSchemas.take_page_screenshot,
        handler: (args, userId, _conversationId, context) =>
          this.puppeteerToolService.screenshot(typeof args === 'string' ? args : args.url, userId, context),
      },
      {
        schema: puppeteerToolSchemas.close_browser,
        handler: () => this.puppeteerToolService.close(),
      },
      {
        schema: puppeteerToolSchemas.scrape_content,
        handler: (args, _userId, _conversationId, context) =>
          this.puppeteerToolService.scrapeContent(args, context),
      },
      {
        schema: puppeteerToolSchemas.click_navigable_element_by_text,
        handler: (args, userId, _conversationId, context) =>
          this.puppeteerToolService.clickNavigableElementWithNavigation(args, userId, context),
      },
      {
        schema: puppeteerToolSchemas.generate_pdf,
        handler: (args, userId, _conversationId, context) =>
          this.puppeteerToolService.generateAndUploadPdf(args, userId, context),
      },
      {
        schema: puppeteerToolSchemas.crawl_and_scrape_page,
        handler: (args, _userId, _conversationId, context) =>
          this.puppeteerToolService.crawlAndScrapePage(args, new Set(), context),
      },
      {
        schema: puppeteerToolSchemas.perform_google_search,
        handler: (args, _userId, _conversationId, context) =>
          this.puppeteerToolService.performGoogleSearch(typeof args === 'string' ? args : args.query, context),
      },
    ];
  }
}
