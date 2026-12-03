import type { ConversationRecallWorkerCycleResult } from "../../../domain/models/conversation-recall/ConversationRecall.js";

export interface ConversationRecallIndexingWorker {
  runCycle(now?: Date, abortSignal?: AbortSignal): Promise<ConversationRecallWorkerCycleResult>;
}

