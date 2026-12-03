import { inject, injectable } from "inversify";
import CoreTypes from "../../../../di/types.js";
import { BaseTool } from "../../base/BaseTool.js";
import type { ToolFunctionSpec } from "../../base/ToolSpec.js";
import { ConversationRecallToolService } from "./ConversationRecallToolService.js";
import { conversationRecallToolSchemas } from "./schemas.js";
import type { ConfigService } from "@gaia-framework/config";

@injectable()
export class ConversationRecallTool extends BaseTool {
  id = "conversationRecall";
  description = "Source-grounded recall of authorized past conversations";

  constructor(
    @inject(CoreTypes.ConversationRecallToolService) private readonly service: ConversationRecallToolService,
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
  ) { super(); }

  getFunctions(): ToolFunctionSpec[] {
    return [
      { schema: conversationRecallToolSchemas.search_conversations, handler: (args, userId, conversationId, context) => this.service.search(args, userId, conversationId, context) },
      { schema: conversationRecallToolSchemas.get_recent_conversations, handler: (args, userId, conversationId, context) => this.service.getRecent(args, userId, conversationId, context) },
      { schema: conversationRecallToolSchemas.get_conversation_history, handler: (args, userId, conversationId, context) => this.service.getHistory(args, userId, conversationId, context) },
      {
        schema: conversationRecallToolSchemas.summarize_conversations,
        handler: (args, userId, conversationId, context) => this.service.summarize(args, userId, conversationId, context),
        isEnabled: () => this.config.getOptionalBoolean("conversationRecall.recap.enabled") ?? false,
      },
    ];
  }
}
