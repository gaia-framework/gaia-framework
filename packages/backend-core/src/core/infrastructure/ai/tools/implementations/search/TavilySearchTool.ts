import { inject, injectable } from "inversify";
import { z } from "zod";
import { BaseTool } from "../../base/BaseTool.js";
import type { ToolFunctionSpec } from "../../base/ToolSpec.js";
import CoreTypes from "../../../../di/types.js";
import { TavilySearchService } from "./TavilySearchService.js";
import { tavilyToolSchemas } from "./tavilySchemas.js";

const TavilySearchArgumentsSchema = z.object({
  query: z.string().trim().min(1).max(400),
  search_depth: z.enum(["basic", "advanced"]).default("basic"),
}).strict();

@injectable()
export class TavilySearchTool extends BaseTool {
  id = "tavily";
  description = "Search the web with Tavily";

  constructor(
    @inject(CoreTypes.TavilySearchService) private readonly tavilySearchService: TavilySearchService,
  ) {
    super();
  }

  getEnabledOverride(): boolean | undefined {
    return this.tavilySearchService.hasCredentials() ? undefined : false;
  }

  getFunctions(): ToolFunctionSpec[] {
    return [{
      schema: tavilyToolSchemas.tavily_search,
      handler: async (args, _userId, _conversationId, context) => {
        const input = TavilySearchArgumentsSchema.parse(args);
        return await this.tavilySearchService.search({
          query: input.query,
          searchDepth: input.search_depth,
          abortSignal: context?.abortSignal,
        });
      },
    }];
  }
}
