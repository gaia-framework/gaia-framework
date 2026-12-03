export interface ConversationRecallBackfillResult {
  readonly marked: number;
  readonly batches: number;
}

export interface ConversationRecallBackfillService {
  run(): Promise<ConversationRecallBackfillResult>;
}
