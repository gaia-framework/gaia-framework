import { inject, injectable } from "inversify";
import { ConfigService } from "@gaia-framework/config";
import { z } from "zod";
import { BaseTool } from "../../base/BaseTool.js";
import type { ToolFunctionSpec } from "../../base/ToolSpec.js";
import type { ToolExecutionContext } from "../../../../../domain/models/tools/ToolExecutionContext.js";
import { WebRetrievalService } from "../../../../../application/services/web/WebRetrievalService.js";
import CoreTypes from "../../../../di/types.js";
import { webToolSchemas } from "./webToolSchemas.js";
import { projectWebResultDisplay } from "./WebResultDisplay.js";
import { WebRetrievalError } from "../../../../../domain/errors/WebRetrievalError.js";
import { parseWebSearchInput } from "../../../../../domain/services/web/retrieval/WebSearchRequestPolicy.js";
import { projectWebModelResult } from './WebModelResult.js';

const reference = z.uuid();
const openArguments = z.object({
  url: z.string().trim().min(1).max(2048).optional(),
  sourceRef: reference.optional(),
  startLine: z.number().int().min(1).max(100000).optional(),
  lineCount: z.number().int().min(1).max(120).optional(),
  refresh: z.boolean().optional(),
}).strict().refine(value => Boolean(value.url) !== Boolean(value.sourceRef), "Supply one URL or source reference");
const findArguments = z.object({ sourceRef: reference, text: z.string().trim().min(1).max(200) }).strict();
const followArguments = z.object({ sourceRef: reference, linkId: z.string().regex(/^link_[1-9]\d{0,2}$/) }).strict();

@injectable()
export class WebTool extends BaseTool {
  id = "web";
  description = "Search and read public web evidence within this Run";
  requiresDurableRun = true;

  constructor(
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.WebRetrievalService) private readonly service: WebRetrievalService,
  ) {
    super();
  }

  getEnabledOverride(): boolean {
    return this.config.getOptionalBoolean("tools.capabilities.web.enabled") === true
      && Boolean(this.config.getOptionalString("integrations.tavily.apiKey")?.trim());
  }

  async handle(functionName: string, args: unknown, userId: string, conversationId?: string,
    context?: ToolExecutionContext): Promise<unknown> {
    const result = await super.handle(functionName, args, userId, conversationId, context);

    return projectWebModelResult(result);
  }

  getFunctions(): ToolFunctionSpec<unknown, unknown>[] {
    return [
      {
        schema: webToolSchemas.web_search,
        resultDisplay: projectWebResultDisplay,
        handler: (args, userId, conversationId, context) => this.service.search(parseWebSearchInput(args), requireContext(userId, conversationId, context)),
      },
      {
        schema: webToolSchemas.web_open,
        resultDisplay: projectWebResultDisplay,
        handler: (args, userId, conversationId, context) => this.service.open(openArguments.parse(args), requireContext(userId, conversationId, context)),
      },
      {
        schema: webToolSchemas.web_find,
        resultDisplay: projectWebResultDisplay,
        handler: (args, userId, conversationId, context) => {
          const input = findArguments.parse(args);

          return this.service.find(input.sourceRef, input.text, requireContext(userId, conversationId, context));
        },
      },
      {
        schema: webToolSchemas.web_follow_link,
        resultDisplay: projectWebResultDisplay,
        handler: (args, userId, conversationId, context) => {
          const input = followArguments.parse(args);

          return this.service.followLink(input.sourceRef, input.linkId, requireContext(userId, conversationId, context));
        },
      },
    ];
  }
}

function requireContext(userId: string, conversationId: string | undefined, context: ToolExecutionContext | undefined): ToolExecutionContext {
  if (!context?.runId || !context.invocation?.toolInvocationId || context.userId !== userId || context.conversation?.id !== conversationId) {
    throw new WebRetrievalError("web_requires_durable_run");
  }

  return context;
}
