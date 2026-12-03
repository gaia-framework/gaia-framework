import { inject, injectable } from "inversify";
import { BaseTool } from "../../base/BaseTool.js";
import { ToolFunctionSpec } from "../../base/ToolSpec.js";
import { searchToolSchemas } from "./schemas.js";
import { BingSearchService } from "./BingSearchService.js";
import CoreTypes from "../../../../di/types.js";

@injectable()
export class NewsTool extends BaseTool {
  id: string = "news";
  description: string = "News tool";

  constructor(
    @inject(CoreTypes.BingSearchService) private readonly newsService: BingSearchService,
  ) {
    super();
  }

  getFunctions(): ToolFunctionSpec[] {
    return [
      {
        schema: searchToolSchemas.get_trending_headlines,
        handler: () => this.newsService.getTopHeadlines(),
      },
      {
        schema: searchToolSchemas.get_news_by_location,
        handler: (args: any) => this.newsService.getNewsByLocation(args),
      },
      {
        schema: searchToolSchemas.get_web_headlines,
        handler: (args: any) => this.newsService.getWebHeadlines(args),
      },
    ];
  }
}
