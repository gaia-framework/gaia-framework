import type { ConversationPinChange, PinOutcome } from '../../../../domain/services/conversations/ConversationPins.js';
import { inject, injectable } from "inversify";
import type { Knex } from "knex";
import { ConversationParticipantState } from "../../../../domain/models/conversation/ConversationParticipantState.js";
import { MarkConversationReadResult } from "../../../../domain/ports/repositories/conversations/ConversationParticipantStateRepository.js";
import { LoggerService } from "../../../../domain/ports/services/LoggerService.js";
import CoreTypes from "../../../di/types.js";
import { ConversationParticipantStateDao } from "../ConversationParticipantStateDao.js";

// PostgreSQL returns bigint columns as strings. Keep reads, pin changes and
// realtime projections on the same numeric contract as SQLite.
function participantState(row: ConversationParticipantState): ConversationParticipantState {
  return {
    ...row,
    summaryVersion: Number(row.summaryVersion ?? 0),
    lastReadMessageSequence: row.lastReadMessageSequence == null ? null : Number(row.lastReadMessageSequence),
    ...(row.pinRevision != null && { pinRevision: Number(row.pinRevision) }),
  };
}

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

    return row ? participantState(row) : null;
  }

  async getStates(conversationIds: string[], userId: string): Promise<Map<string, ConversationParticipantState>> {
    if (conversationIds.length === 0) {
      return new Map();
    }

    const rows = await this.knexClient('conversation_participant_state')
      .where({ userId })
      .whereIn('conversationId', conversationIds);

    return new Map(rows.map((row) => [row.conversationId, participantState(row)]));
  }

  setConversationPin(change: ConversationPinChange): Promise<PinOutcome> {
    const { userId, conversationId, pinned, pinRevision } = change;
    const key = { conversationId, userId };
    return this.knexClient.transaction(async trx => {
      // Serialize changes without overwriting a concurrent read cursor.
      const owner = await trx('conversations as c')
        .join('conversation_participants as p', 'p.conversationId', 'c.id')
        .where({ 'c.id': conversationId, 'c.userId': userId, 'p.userId': userId, 'p.participantType': 'user', 'c.purpose': 'chat' })
        .forUpdate().first('c.id');
      if (!owner) return 'missing';

      const table = 'conversation_participant_state';
      await trx(table).insert(key).onConflict(['conversationId', 'userId']).ignore();
      const now = new Date();
      const update = trx(table).where({ ...key, pinRevision });
      if (pinned) update.whereNull('pinnedAt');
      else update.whereNotNull('pinnedAt');
      const changed = await update.update({
        pinnedAt: pinned ? now : null,
        updatedAt: now,
        pinRevision: trx.raw('?? + 1', ['pinRevision']),
        summaryVersion: trx.raw('?? + 1', ['summaryVersion']),
      });
      if (changed) return 'changed';

      const state = await trx(table).where(key).first('pinnedAt');
      return (state.pinnedAt != null) === pinned ? 'unchanged' : 'conflict';
    });
  }

  async bumpSummaryVersion(conversationId: string, userId: string): Promise<number> {
    return Number((await this.bumpSummaryState(conversationId, userId)).summaryVersion ?? 1);
  }

  async bumpSummaryState(conversationId: string, userId: string): Promise<ConversationParticipantState> {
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
      .returning('*');

    return participantState(updatedRows[0]);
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
          state: existing ? participantState(existing) : null,
          didAdvance: false,
        };
      }

      const resolvedSequence = readThroughSequence === null || readThroughSequence === undefined
        ? latestPersistedSequence
        : Math.min(readThroughSequence, latestPersistedSequence);

      const [inserted] = await trx('conversation_participant_state')
        .insert({
          conversationId, userId, summaryVersion: 1,
          lastReadMessageSequence: resolvedSequence, lastReadAt, createdAt: now, updatedAt: now,
        })
        .onConflict(['conversationId', 'userId'])
        .ignore()
        .returning('*');

      if (inserted) {
        return { latestPersistedSequence, state: participantState(inserted), didAdvance: true };
      }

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
      const didAdvance = Boolean(state);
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
        state: state ? participantState(state) : null,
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
      const [inserted] = await trx('conversation_participant_state')
        .insert({
          conversationId, userId, summaryVersion: 0,
          lastReadMessageSequence, lastReadAt, createdAt: now, updatedAt: now,
        })
        .onConflict(['conversationId', 'userId'])
        .ignore()
        .returning('*');

      if (inserted) return participantState(inserted);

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
      if (updatedRows[0]) return participantState(updatedRows[0]);

      const current = await trx('conversation_participant_state')
        .where({ conversationId, userId })
        .first();
      return participantState(current);
    });
  }
}
