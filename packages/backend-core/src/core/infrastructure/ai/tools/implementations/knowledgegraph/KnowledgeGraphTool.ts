import type { ToolExecutionContext } from '../../../../../domain/models/tools/ToolExecutionContext.js';
import { inject, injectable } from "inversify";
import { BaseTool } from "../../base/BaseTool.js";
import { ToolFunctionSpec } from "../../base/ToolSpec.js";
import CoreTypes from "../../../../di/types.js";
import { KnowledgeGraphToolService } from "./KnowledgeGraphToolService.js";
import { knowledgeGraphToolSchemas } from "./schemas.js";
import type { ConfigService } from "@gaia-framework/config";

@injectable()
export class KnowledgeGraphTool extends BaseTool {
  id: string = "knowledgeGraph";
  description: string = "Knowledge Graph tool";

  constructor(
    @inject(CoreTypes.KnowledgeGraphToolService) private readonly knowledgeGraphToolService: KnowledgeGraphToolService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
  ) {
    super();
  }

  getFunctions(): ToolFunctionSpec[] {
    const isEnabled = () => this.configService.getOptionalBoolean("knowledgeGraph.enabled") ?? false;

    return [
      {
        schema: knowledgeGraphToolSchemas.store_user_fact,
        handler: async (args: any, userId: string, conversationId?: string, context?: ToolExecutionContext) =>
          this.knowledgeGraphToolService.storeUserFact(userId, args, conversationId, context),
        isEnabled,
      },
      {
        schema: knowledgeGraphToolSchemas.get_user_facts,
        handler: async (_args: any, userId: string, conversationId?: string, context?: ToolExecutionContext) =>
          this.knowledgeGraphToolService.getUserFacts(userId, conversationId, context),
        isEnabled,
      },
    ];
  }
}