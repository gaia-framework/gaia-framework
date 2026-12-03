import type { ToolExecutionContext } from '../../../../../domain/models/tools/ToolExecutionContext.js';
import { inject, injectable } from "inversify";
import { BaseTool } from "../../base/BaseTool.js";
import { ToolFunctionSpec } from "../../base/ToolSpec.js";
import { KnowledgeBaseToolService } from "./KnowledgeBaseToolService.js";
import { knowledgeBaseToolSchemas } from "./schemas.js";
import CoreTypes from "../../../../di/types.js";

@injectable()
export class KnowledgeBaseTool extends BaseTool {
  id: string = "knowledgeBase";
  description: string = "Knowledge Base tool";

  constructor(
    @inject(CoreTypes.KnowledgeBaseToolService) private readonly knowledgeBaseToolService: KnowledgeBaseToolService,
  ) {
    super();
  }

  getFunctions(): ToolFunctionSpec[] {
    return [
      {
        schema: knowledgeBaseToolSchemas.search_kb,
        handler: (args: any, userId: string, conversationId?: string, context?: ToolExecutionContext) => this.knowledgeBaseToolService.queryKnowledgeBase(args, userId, conversationId, context),
      },
    ];
  }
}