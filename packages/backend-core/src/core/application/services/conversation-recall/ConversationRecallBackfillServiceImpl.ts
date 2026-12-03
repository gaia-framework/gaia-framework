import { inject, injectable } from "inversify";
import type { ConfigService } from "@gaia-framework/config";
import type { ConversationRecallIndexRepository } from "../../../domain/ports/repositories/conversations/ConversationRecallIndexRepository.js";
import CoreTypes from "../../../infrastructure/di/types.js";
import type { ConversationRecallBackfillResult, ConversationRecallBackfillService } from "./ConversationRecallBackfillService.js";

@injectable()
export class ConversationRecallBackfillServiceImpl implements ConversationRecallBackfillService {
  constructor(
    @inject(CoreTypes.ConversationRecallIndexRepository) private readonly repository: ConversationRecallIndexRepository,
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
  ) {}

  async run(): Promise<ConversationRecallBackfillResult> {
    if (!(this.config.getOptionalBoolean("conversationRecall.enabled") ?? false)) return { marked: 0, batches: 0 };
    const configured = this.config.getOptionalNumber("conversationRecall.indexing.backfillBatchSize");
    const batchSize = configured !== undefined && Number.isFinite(configured) && configured > 0 ? Math.min(1_000, Math.floor(configured)) : 250;
    const defaultEnabled = this.config.getOptionalBoolean("conversationRecall.userDefaultEnabled") ?? true;
    let marked = 0;
    let batches = 0;
    let afterConversationId: string | undefined;
    while (true) {
      const page = await this.repository.markBackfillBatch({ defaultEnabled, afterConversationId, limit: batchSize });
      marked += page.marked;
      if (page.marked > 0) batches += 1;
      if (page.marked < batchSize || !page.lastConversationId) break;
      afterConversationId = page.lastConversationId;
    }
    return { marked, batches };
  }
}
