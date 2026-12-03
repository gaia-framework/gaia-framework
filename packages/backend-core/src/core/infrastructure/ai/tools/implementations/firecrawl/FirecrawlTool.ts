import { inject, injectable } from "inversify";
import { BaseTool } from "../../base/BaseTool.js";
import type { ToolFunctionSpec } from "../../base/ToolSpec.js";
import { FirecrawlService } from "./FirecrawlService.js";
import { firecrawlCrawlArguments, firecrawlScrapeArguments, firecrawlToolSchemas } from "./schemas.js";
import CoreTypes from "../../../../di/types.js";

@injectable()
export class FirecrawlTool extends BaseTool {
  id: string = "firecrawl";
  description: string = "Firecrawl tool";

  constructor(
    @inject(CoreTypes.FirecrawlService) private readonly firecrawlService: FirecrawlService
  ) {
    super();
  }

  getFunctions(): ToolFunctionSpec<unknown, string>[] {
    return [
      {
        schema: firecrawlToolSchemas.scrape_url,
        handler: (args, _userId, _conversationId, context) => this.firecrawlService.scrapeUrl({
          ...firecrawlScrapeArguments.parse(args), abortSignal: context?.abortSignal,
        }),
      },
      {
        schema: firecrawlToolSchemas.crawl_url,
        handler: (args, _userId, _conversationId, context) => this.firecrawlService.crawlUrl({
          ...firecrawlCrawlArguments.parse(args), abortSignal: context?.abortSignal,
        }),
      },
    ];
  }
}
