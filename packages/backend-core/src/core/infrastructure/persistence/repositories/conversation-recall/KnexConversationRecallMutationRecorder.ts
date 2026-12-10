import { injectable } from "inversify";
import type { Knex } from "knex";
import {
  CONVERSATION_RECALL_CHUNKER_VERSION,
  CONVERSATION_RECALL_EXTRACTION_POLICY_VERSION,
  CONVERSATION_RECALL_PROJECTION_SCHEMA_VERSION,
} from "../../../../domain/services/conversation-recall/ConversationRecallPolicy.js";

export interface ConversationRecallMutationRecorder {
  markDirty(
    transaction: Knex.Transaction,
    input: { conversationId: string; dirtyFromSequence?: number; fullRebuildRequired?: boolean },
  ): Promise<void>;
}

@injectable()
export class KnexConversationRecallMutationRecorder implements ConversationRecallMutationRecorder {
  async markDirty(
    transaction: Knex.Transaction,
    input: { conversationId: string; dirtyFromSequence?: number; fullRebuildRequired?: boolean },
  ): Promise<void> {
    const conversation = await transaction('conversations').where({ id: input.conversationId }).forShare().first();
    if (conversation?.fresh || conversation?.purpose === 'subagent') return;
    const now = new Date();
    const dirtyFromSequence = input.dirtyFromSequence === undefined
      ? null
      : Math.max(1, Math.floor(input.dirtyFromSequence));
    const desiredRevisionColumn = this.targetColumn(transaction, "desiredRevision");
    const dirtyFromSequenceColumn = this.targetColumn(transaction, "dirtyFromSequence");
    const fullRebuildRequiredColumn = this.targetColumn(transaction, "fullRebuildRequired");
    await transaction("conversation_recall_index_state")
      .insert({
        conversationId: input.conversationId,
        desiredRevision: 1,
        dirtyFromSequence,
        fullRebuildRequired: input.fullRebuildRequired ?? false,
        chunkerVersion: CONVERSATION_RECALL_CHUNKER_VERSION,
        projectionSchemaVersion: CONVERSATION_RECALL_PROJECTION_SCHEMA_VERSION,
        extractionPolicyVersion: CONVERSATION_RECALL_EXTRACTION_POLICY_VERSION,
        attemptCount: 0,
        nextAttemptAt: now,
        createdAt: now,
        updatedAt: now,
      })
      .onConflict("conversationId")
      .merge({
        desiredRevision: transaction.raw(`${desiredRevisionColumn} + 1`),
        dirtyFromSequence: dirtyFromSequence === null
          ? transaction.raw(dirtyFromSequenceColumn)
          : transaction.raw(
            `CASE WHEN ${dirtyFromSequenceColumn} IS NULL OR ${dirtyFromSequenceColumn} > ? THEN ? ELSE ${dirtyFromSequenceColumn} END`,
            [dirtyFromSequence, dirtyFromSequence],
          ),
        fullRebuildRequired: input.fullRebuildRequired === true
          ? true
          : transaction.raw(fullRebuildRequiredColumn),
        nextAttemptAt: now,
        lastErrorCode: null,
        updatedAt: now,
      });
  }

  private targetColumn(transaction: Knex.Transaction, column: string): string {
    const table = transaction.client.config.client === "pg" ? '"conversation_recall_index_state".' : "";
    return `${table}"${column}"`;
  }
}
