import { inject, injectable } from "inversify";
import type { Knex } from "knex";
import { ConversationParticipantState } from "../../../../domain/models/conversation/ConversationParticipantState.js";
import { MarkConversationReadResult } from "../../../../domain/ports/repositories/conversations/ConversationParticipantStateRepository.js";
import { LoggerService } from "../../../../domain/ports/services/LoggerService.js";
import CoreTypes from "../../../di/types.js";
import { ConversationParticipantStateDao } from "../ConversationParticipantStateDao.js";

@injectable()
export class KnexConversationParticipantStateDao implements ConversationParticipantStateDao {
  private readonly knexClient: Knex;

  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.KnexClient) knexClient: Knex,
  ) {
    this.knexClient = knexClient;
  }

  async getState(conversationId: string, userId: string): Promise<ConversationParticipantState | null> {
    const row = await this.knexClient('conversation_participant_state')
      .where({ conversationId, userId })
      .first();

    return row ?? null;
  }

  async getStates(conversationIds: string[], userId: string): Promise<Map<string, ConversationParticipantState>> {
    if (conversationIds.length === 0) {
      return new Map();
    }

    const rows = await this.knexClient('conversation_participant_state')
      .where({ userId })
      .whereIn('conversationId', conversationIds);

    return new Map(rows.map((row) => [row.conversationId, row]));
  }

  async bumpSummaryVersion(conversationId: string, userId: string): Promise<number> {
    const now = new Date();

    const updatedRows = await this.knexClient('conversation_participant_state')
      .insert({
        conversationId,
        userId,
        summaryVersion: 1,
        lastReadMessageSequence: null,
        lastReadAt: null,
        createdAt: now,
        updatedAt: now,
      })
      .onConflict(['conversationId', 'userId'])
      .merge({
        summaryVersion: this.knexClient.raw('COALESCE("conversation_participant_state"."summaryVersion", 0) + 1'),
        updatedAt: now,
      })
      .returning('summaryVersion');

    return Number(updatedRows[0].summaryVersion ?? 1);
  }

  async markConversationRead(
    conversationId: string,
    userId: string,
    readThroughSequence: number | null | undefined,
    lastReadAt: Date,
  ): Promise<MarkConversationReadResult> {
    const now = new Date();

    return await this.knexClient.transaction(async (trx) => {
      const latestMessageRow = await trx('messages')
        .where({ conversationId })
        .max<{ latestSequence: string | number | null }>({ latestSequence: 'sequence' })
        .first();

      const latestPersistedSequence = latestMessageRow?.latestSequence === null || latestMessageRow?.latestSequence === undefined
        ? null
        : Number(latestMessageRow.latestSequence);

      if (latestPersistedSequence === null) {
        const existing = await trx('conversation_participant_state')
          .where({ conversationId, userId })
          .first();
        return {
          latestPersistedSequence: null,
          state: existing ?? null,
          didAdvance: false,
        };
      }

      const resolvedSequence = readThroughSequence === null || readThroughSequence === undefined
        ? latestPersistedSequence
        : Math.min(readThroughSequence, latestPersistedSequence);

      const updatedRows = await trx('conversation_participant_state')
        .where({ conversationId, userId })
        .andWhere(builder => builder
          .whereNull('lastReadMessageSequence')
          .orWhere('lastReadMessageSequence', '<', resolvedSequence))
        .update({
          summaryVersion: trx.raw('COALESCE("summaryVersion", 0) + 1'),
          lastReadMessageSequence: resolvedSequence,
          lastReadAt: trx.raw('CASE WHEN "lastReadAt" IS NULL OR "lastReadAt" < ? THEN ? ELSE "lastReadAt" END', [lastReadAt, lastReadAt]),
          updatedAt: now,
        })
        .returning('*');

      let state = updatedRows[0];
      let didAdvance = Boolean(state);
      if (!state) {
        const insertedRows = await trx('conversation_participant_state')
          .insert({
            conversationId,
            userId,
            summaryVersion: 1,
            lastReadMessageSequence: resolvedSequence,
            lastReadAt,
            createdAt: now,
            updatedAt: now,
          })
          .onConflict(['conversationId', 'userId'])
          .ignore()
          .returning('*');
        state = insertedRows[0];
        didAdvance = Boolean(state);
      }
      if (!state) {
        await trx('conversation_participant_state')
          .where({ conversationId, userId })
          .andWhere(builder => builder.whereNull('lastReadAt').orWhere('lastReadAt', '<', lastReadAt))
          .update({ lastReadAt, updatedAt: now });
        state = await trx('conversation_participant_state')
          .where({ conversationId, userId })
          .first();
      }

      return {
        latestPersistedSequence,
        state,
        didAdvance,
      };
    });
  }

  async advanceReadCursor(
    conversationId: string,
    userId: string,
    lastReadMessageSequence: number,
    lastReadAt: Date,
  ): Promise<ConversationParticipantState> {
    const now = new Date();

    return await this.knexClient.transaction(async (trx) => {
      const updatedRows = await trx('conversation_participant_state')
        .where({ conversationId, userId })
        .andWhere(builder => builder
          .whereNull('lastReadMessageSequence')
          .orWhere('lastReadMessageSequence', '<', lastReadMessageSequence)
          .orWhereNull('lastReadAt')
          .orWhere('lastReadAt', '<', lastReadAt))
        .update({
          lastReadMessageSequence: trx.raw(
            'CASE WHEN "lastReadMessageSequence" IS NULL OR "lastReadMessageSequence" < ? THEN ? ELSE "lastReadMessageSequence" END',
            [lastReadMessageSequence, lastReadMessageSequence],
          ),
          lastReadAt: trx.raw('CASE WHEN "lastReadAt" IS NULL OR "lastReadAt" < ? THEN ? ELSE "lastReadAt" END', [lastReadAt, lastReadAt]),
          updatedAt: now,
        })
        .returning('*');
      if (updatedRows[0]) return updatedRows[0];

      const insertedRows = await trx('conversation_participant_state')
          .insert({
            conversationId,
            userId,
            summaryVersion: 0,
            lastReadMessageSequence,
            lastReadAt,
            createdAt: now,
            updatedAt: now,
          })
          .onConflict(['conversationId', 'userId'])
          .ignore()
          .returning('*');
      return insertedRows[0] ?? await trx('conversation_participant_state')
        .where({ conversationId, userId })
        .first();
    });
  }
}
