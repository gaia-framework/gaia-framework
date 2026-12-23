import type { ContextScope } from '../../../domain/models/projects/ContextScope.js';
import { inject, injectable } from "inversify";
import type { ConfigService } from "@gaia-framework/config";
import { ConversationRecallValidationError } from "../../../domain/models/conversation-recall/ConversationRecall.js";
import { normalizeConversationRecallDateRange } from "../../../domain/services/conversation-recall/ConversationRecallPolicy.js";
import type { ConversationRecallCanonicalRepository } from "../../../domain/ports/repositories/conversations/ConversationRecallCanonicalRepository.js";
import CoreTypes from "../../../infrastructure/di/types.js";
import type { ConversationHistoryQueryAppService } from "./ConversationHistoryQueryAppService.js";
import type { ConversationRecallPreferenceAppService } from "./ConversationRecallPreferenceAppService.js";

@injectable()
export class ConversationHistoryQueryAppServiceImpl implements ConversationHistoryQueryAppService {
  constructor(
    @inject(CoreTypes.ConversationRecallCanonicalRepository) private readonly repository: ConversationRecallCanonicalRepository,
    @inject(CoreTypes.ConversationRecallPreferenceAppService) private readonly preferences: ConversationRecallPreferenceAppService,
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
  ) {}

  async getRecent(input: { continuationFrom?: string; continuationRun?: string; contextScope?: ContextScope; userId: string; limit?: number; cursor?: string; dateFrom?: Date; dateTo?: Date }) {
    if (!(await this.preferences.isEnabled(input.userId))) {
      return { conversations: [], ...(input.continuationFrom && { recallDisabled: true }) };
    }
    const dateRange = normalizeConversationRecallDateRange(input);
    return this.repository.getRecentConversations({
      ...(input.continuationFrom && { continuationFrom: input.continuationFrom, continuationRun: input.continuationRun }),
      contextScope: input.contextScope,
      userId: input.userId,
      defaultEnabled: this.defaultEnabled(),
      limit: Math.min(input.continuationFrom ? 3 : 20, Math.max(1, Math.floor(input.limit ?? 5))),
      cursor: input.cursor,
      ...(dateRange ?? {}),
    });
  }

  async getHistory(input: { contextScope?: ContextScope; userId: string; conversationId: string; beforeSequence?: number; cursor?: string; maxMessages?: number }) {
    if (!(await this.preferences.isEnabled(input.userId))) return null;
    if (input.cursor && input.beforeSequence !== undefined) {
      throw new ConversationRecallValidationError("cursor and beforeSequence cannot be used together");
    }
    return this.repository.getConversationHistory({
      contextScope: input.contextScope,
      userId: input.userId,
      defaultEnabled: this.defaultEnabled(),
      conversationId: input.conversationId,
      beforeSequence: input.beforeSequence,
      cursor: input.cursor,
      maxMessages: Math.min(100, Math.max(1, Math.floor(input.maxMessages ?? 20))),
      maximumTokens: 4_000,
    });
  }

  private defaultEnabled(): boolean { return this.config.getOptionalBoolean("conversationRecall.userDefaultEnabled") ?? true; }
}
