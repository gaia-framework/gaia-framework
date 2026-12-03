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
        handler: (args: any) => this.puppeteerToolService.openUrl(args),
      },
      {
        schema: puppeteerToolSchemas.take_page_screenshot,
        handler: (args: any, userId: string, _conversationId, context) =>
          this.puppeteerToolService.screenshot(args, userId, context),
      },
      {
        schema: puppeteerToolSchemas.close_browser,
        handler: () => this.puppeteerToolService.close(),
      },
      {
        schema: puppeteerToolSchemas.scrape_content,
        handler: (args: any) => this.puppeteerToolService.scrapeContent(args),
      },
      {
        schema: puppeteerToolSchemas.click_navigable_element_by_text,
        handler: (args: any, userId: string, _conversationId, context) =>
          this.puppeteerToolService.clickNavigableElementWithNavigation(args, userId, context),
      },
      {
        schema: puppeteerToolSchemas.generate_pdf,
        handler: (args: any, userId: string, _conversationId, context) =>
          this.puppeteerToolService.generateAndUploadPdf(args, userId, context),
      },
      {
        schema: puppeteerToolSchemas.crawl_and_scrape_page,
        handler: (args: any) => this.puppeteerToolService.crawlAndScrapePage(args, new Set()),
      },
      {
        schema: puppeteerToolSchemas.perform_google_search,
        handler: (args: any) => this.puppeteerToolService.performGoogleSearch(args),
      },
    ];
  }
}
