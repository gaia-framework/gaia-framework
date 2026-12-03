import type { ContextScope } from '../../../domain/models/projects/ContextScope.js';
import type { ConversationRecapResult } from "../../../domain/models/conversation-recall/ConversationRecap.js";

export interface ConversationRecapAppService {
  summarize(input: {
    readonly contextScope?: ContextScope;
    readonly userId: string;
    readonly conversationIds?: readonly string[];
    readonly recentCount?: number;
    readonly focus?: string;
    readonly dateFrom?: Date;
    readonly dateTo?: Date;
  }): Promise<ConversationRecapResult>;
}
