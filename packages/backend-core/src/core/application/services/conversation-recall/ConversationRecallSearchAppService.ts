import type { ConversationRecallSearchInput, ConversationRecallSearchOutput } from "../../../domain/models/conversation-recall/ConversationRecall.js";

export interface ConversationRecallSearchAppService {
  search(input: ConversationRecallSearchInput): Promise<ConversationRecallSearchOutput>;
  validateSemanticConfiguration(): Promise<boolean>;
}

