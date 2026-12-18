import { BOT_EXTERNAL_IDENTITY_PROVIDERS } from '../../../../../shared/types/BotServiceAuthority.js';
import { AppError } from '../../../../../shared/types/errorTypes.js';
import { inject, injectable } from 'inversify';
import type { Knex } from 'knex';
import { ConversationDao } from '../ConversationDao.js';
import { Conversation, ConversationActivityType } from '../../../../domain/models/conversation/Conversation.js';
import { ConversationFilterParams } from '../../../../domain/params/conversations/ConversationFilterParams.js';
import { v4 as uuidv4 } from 'uuid';
import { LoggerService } from '../../../../domain/ports/services/LoggerService.js';
import CoreTypes from '../../../di/types.js';
import { readDatabaseTimestamp, type DatabaseTimestamp } from './DatabaseTimestamp.js';
import { decodeStoredToolReferences } from "./StoredToolReferences.js";
import type { ConversationRecallMutationRecorder } from '../../repositories/conversation-recall/KnexConversationRecallMutationRecorder.js';
import type {
  MediaReferenceOwnerType,
  MediaReferenceRecorder,
} from '../../repositories/media/KnexMediaReferenceRecorder.js';

/** SQLite returns JSON text; PostgreSQL returns decoded json/jsonb values. */
export function decodeConversationSettings(value: unknown): Conversation['settings'] | null {
  const decoded: unknown = typeof value === 'string' ? JSON.parse(value) : value;

  if (decoded == null) return decoded;

  if (typeof decoded !== 'object' || Array.isArray(decoded)) {
    throw new TypeError('Invalid stored conversation settings');
  }

  return decoded as Conversation['settings'];
}

@injectable()
export class KnexConversationDao implements ConversationDao {
  private readonly knexClient: Knex;

  constructor(
    @inject(CoreTypes.LoggerService) private readonly logger: LoggerService,
    @inject(CoreTypes.KnexClient) knexClient: Knex,
    @inject(CoreTypes.ConversationRecallMutationRecorder)
    private readonly recallMutationRecorder: ConversationRecallMutationRecorder,
    @inject(CoreTypes.MediaReferenceRecorder)
    private readonly mediaReferenceRecorder: MediaReferenceRecorder,
  ) {
    this.knexClient = knexClient;
  }

  async saveConversation(
    convo: Conversation,
    instructions?: string | null,
  ): Promise<Conversation> {
    const startedAt = Date.now();
    const id = convo.id || uuidv4();
    const normalizedInstructions = instructions?.trim() || null;
    const instructionsId = normalizedInstructions ? uuidv4() : null;
    const { instructions: _hydratedInstructions, ...conversationFields } = convo;
    const row = {
      ...conversationFields,
      ...(convo.tools != null ? { tools: JSON.stringify(decodeStoredToolReferences(convo.tools, "Conversation")) } : {}),
      delegation: convo.delegation ? JSON.stringify(convo.delegation) : null,
      id,
      instructionsId,
      sourceServiceBoundAt: convo.sourceServiceUserId ? new Date() : null,
    };

    const transactionStartedAt = Date.now();

    await this.knexClient.transaction(async (trx) => {
      const now = new Date();

      if (convo.projectId) {
        const project = await trx('projects')
          .where({ id: convo.projectId, userId: convo.userId })
          .forUpdate()
          .first();

        if (!project) throw new AppError(404, 'Project not found');
        if (convo.sourceServiceUserId
          || BOT_EXTERNAL_IDENTITY_PROVIDERS.some(source => source === convo.source)
          || (convo.purpose && convo.purpose !== 'chat')) {
          throw new AppError(409, 'Projects currently support private conversations only.');
        }
      }

      if (instructionsId && normalizedInstructions) {
        await trx('instructions').insert({
          id: instructionsId,
          userId: convo.userId,
          content: normalizedInstructions,
          createdAt: now,
          updatedAt: now,
        });
      }

      const fresh = convo.fresh ?? !!(await trx('memory_chat_defaults').where({ userId: convo.userId }).first())?.fresh;
      await trx('conversations').insert({ ...row, fresh });
      await trx('conversation_participants')
        .insert({
          conversationId: id,
          userId: convo.userId,
          participantType: 'user',
          role: 'owner',
          joinedAt: convo.createdAt || new Date(),
        })
        .onConflict(['conversationId', 'userId'])
        .ignore();
      await trx('conversation_participant_state')
        .insert({
          conversationId: id,
          userId: convo.userId,
          lastReadMessageSequence: null,
          lastReadAt: null,
        })
        .onConflict(['conversationId', 'userId'])
        .ignore();
    });

    const transactionDurationMs = Date.now() - transactionStartedAt;
    const reloadStartedAt = Date.now();

    this.logger.info(`Saved conversation ${id}`);
    const savedConversation = await this.getConversationById(id);

    this.logger.info('[KnexConversationDao] saveConversation timing', {
      conversationId: id,
      userId: convo.userId,
      transactionDurationMs,
      reloadDurationMs: Date.now() - reloadStartedAt,
      durationMs: Date.now() - startedAt,
    });

    return savedConversation;
  }

  async deleteConversation(id: string): Promise<void> {
    const deleted = await this.knexClient.transaction(async (transaction) => {
      const conversation = await transaction<Conversation>('conversations').where({ id }).forUpdate().first();

      if (!conversation)
        return 0;

      await this.deleteDependentMediaReferences(transaction, id);

      // Run ownership is logical rather than a Conversation foreign key. Delete
      // canonical Runs explicitly so their snapshots/events cannot outlive the tree.
      await transaction('runs').where({ conversationId: id }).del();

      const count = await transaction('conversations').where({ id }).del();

      if (conversation.instructionsId) {
        await transaction('instructions')
          .where({ id: conversation.instructionsId, userId: conversation.userId })
          .del();
      }

      return count;
    });

    if (!deleted) {
      throw new Error(`Conversation with ID ${id} not found`);
    }

    this.logger.info(`Deleted conversation ${id}`);
  }

  async getConversation(filters: ConversationFilterParams): Promise<Conversation | null> {
    const qualifiedFilters = Object.fromEntries(
      Object.entries(filters).map(([key, value]) => [`conversations.${key}`, value]),
    );
    const row = await this.buildConversationQuery().where(qualifiedFilters).first();

    return row ? this.mapRowToConversation(row) : null;
  }

  async getConversationById(id: string): Promise<Conversation> {
    const row = await this.buildConversationQuery().where('conversations.id', id).first();

    if (!row) {
      throw new Error(`Conversation with ID ${id} not found`);
    }

    return this.mapRowToConversation(row);
  }

  async bindSourceServiceIfUnbound(id: string, serviceUserId: string): Promise<boolean> {
    return await this.knexClient('conversations')
      .where({ id })
      .where('purpose', 'chat')
      .whereNull('sourceServiceUserId')
      .whereNull('sourceServiceBoundAt')
      .update({ sourceServiceUserId: serviceUserId, sourceServiceBoundAt: new Date() }) === 1;
  }

  async getConversationsByUserId(userId: string): Promise<Conversation[]> {
    const rows = await this.buildConversationQuery()
      .join('conversation_participants', 'conversation_participants.conversationId', 'conversations.id')
      .where('conversation_participants.userId', userId)
      .where('conversations.purpose', 'chat')
      .where('conversation_participants.participantType', 'user')
      .orderBy('conversations.lastActivityAt', 'desc')
      .orderBy('conversations.createdAt', 'desc');

    return rows.map(row => this.mapRowToConversation(row));
  }

  async updateConversationActivity(
    id: string,
    lastActivityAt: Date,
    lastActivityType?: ConversationActivityType,
  ): Promise<void> {
    await this.knexClient('conversations')
      .where({ id })
      .where('purpose', 'chat')
      .where((builder) => builder.whereNull('lastActivityAt').orWhere('lastActivityAt', '<=', lastActivityAt))
      .update({
        lastActivityAt,
        lastActivityType: lastActivityType ?? null,
      });
  }

  async updateConversation(
    id: string,
    title?: string,
    model?: string,
    instructions?: string | null,
    ownerUserId?: string,
    delegation?: Conversation['delegation'] | null,
    fresh?: boolean,
    workUpdates?: 'inherit' | 'on_request',
  ): Promise<Conversation> {
    const update: Partial<Pick<Conversation, 'title' | 'model' | 'fresh' | 'workUpdates'>> = {};

    if (workUpdates !== undefined) update.workUpdates = workUpdates;
    if (fresh !== undefined) update.fresh = fresh;

    if (title !== undefined)
      update.title = title;

    if (model !== undefined)
      update.model = model;

    if (!Object.keys(update).length && instructions === undefined && delegation === undefined) {
      throw new Error('No fields provided for update');
    }

    const updated = await this.knexClient.transaction(async transaction => {
      const query = transaction<Conversation>('conversations').where({ id });

      if (ownerUserId)
        query.andWhere({ userId: ownerUserId });

      const current = await query.forUpdate().first();

      if (!current)
        return 0;

      if (fresh === true && !current.fresh) {
        await transaction('memory_sources').where({ conversationId: id }).delete();
        await transaction('conversation_recall_index_state').where({ conversationId: id }).delete();
        await transaction('conversation_recall_chunks').where({ conversationId: id }).delete();
      }
      const parentUpdate = this.parentConversationUpdate(update, delegation);
      let instructionToDelete: string | null = null;

      if (instructions !== undefined) {
        const normalized = instructions?.trim() || null;

        if (!normalized) {
          instructionToDelete = current.instructionsId ?? null;
          parentUpdate.instructionsId = null;
        } else if (current.instructionsId) {
          const changed = await transaction('instructions')
            .where({ id: current.instructionsId, userId: current.userId })
            .update({ content: normalized, updatedAt: new Date() });

          if (!changed)
            throw new Error('Conversation instruction ownership is invalid');
        } else {
          const instructionId = uuidv4();
          const now = new Date();

          await transaction('instructions').insert({
            id: instructionId,
            userId: current.userId,
            content: normalized,
            createdAt: now,
            updatedAt: now,
          });

          parentUpdate.instructionsId = instructionId;
        }
      }

      const count = Object.keys(parentUpdate).length > 0
        ? await transaction('conversations').where({ id }).update(parentUpdate)
        : 1;

      if (instructionToDelete) {
        await transaction('instructions').where({ id: instructionToDelete, userId: current.userId }).del();
      }

      if (count > 0 && (title !== undefined || (fresh === false && current.fresh))) {
        await this.recallMutationRecorder.markDirty(transaction, {
          conversationId: id,
          dirtyFromSequence: 1,
          fullRebuildRequired: true,
        });
      }

      return count;
    });

    if (!updated) {
      throw new Error(`Conversation with ID ${id} not found`);
    }

    return await this.getConversationById(id);
  }

  private parentConversationUpdate(update: Partial<Pick<Conversation, 'title' | 'model' | 'fresh' | 'workUpdates'>>,
    delegation: Conversation['delegation'] | null): Record<string, unknown> {
    const values: Record<string, unknown> = { ...update };

    if (delegation !== undefined)
      values.delegation = delegation === null ? null : JSON.stringify(delegation);

    return values;
  }

  private async deleteDependentMediaReferences(
    transaction: Knex.Transaction,
    conversationId: string,
  ): Promise<void> {
    if (await transaction.schema.hasTable('voice_sessions')) {
      const sessions = await transaction('voice_sessions').where({ conversationId }).select('sessionId');
      const sessionIds = sessions.map(row => String(row.sessionId));

      if (sessionIds.length) {
        const recordings = await transaction('voice_recording_segments').whereIn('sessionId', sessionIds).select('id');
        const clips = await transaction('voice_message_clips').whereIn('sessionId', sessionIds).select('id');

        await this.deleteMediaReferences(transaction, 'voice_recording', clips.map(row => String(row.id)));
        await this.deleteMediaReferences(transaction, 'voice_recording', recordings.map(row => String(row.id)));
        await transaction('realtime_sessions').whereIn('id', sessionIds).del();
      }
    }

    const messageRows = await transaction('messages').where({ conversationId }).select('id');
    const runRows = await transaction('runs').where({ conversationId }).select('id');
    const runIds = runRows.map(row => String(row.id));
    const [eventRows, approvalRequestRows, approvalCheckpointRows, toolInvocationRows] = runIds.length > 0
      ? await Promise.all([
        transaction('run_events').whereIn('runId', runIds).select('id'),
        transaction('run_approval_requests').whereIn('runId', runIds).select('id'),
        transaction('run_approval_checkpoints').whereIn('runId', runIds).select('id'),
        transaction('tool_invocations').whereIn('runId', runIds).select('id'),
      ])
      : [[], [], [], []];

    await this.deleteMediaReferences(transaction, 'message', messageRows.map(row => String(row.id)));
    await this.deleteMediaReferences(transaction, 'run_snapshot', runIds);
    await this.deleteMediaReferences(transaction, 'run_continuation', runIds);
    await this.deleteMediaReferences(transaction, 'run_event', eventRows.map(row => String(row.id)));
    await this.deleteMediaReferences(transaction, 'run_approval', [
      ...approvalRequestRows.map(row => String(row.id)),
      ...approvalCheckpointRows.map(row => String(row.id)),
    ]);
    await this.deleteMediaReferences(
      transaction,
      'tool_invocation',
      toolInvocationRows.map(row => String(row.id)),
    );
  }

  private async deleteMediaReferences(
    transaction: Knex.Transaction,
    ownerType: MediaReferenceOwnerType,
    ownerIds: string[],
  ): Promise<void> {
    if (ownerIds.length === 0)
      return;

    await this.mediaReferenceRecorder.deleteReferencesForOwners(
      transaction,
      ownerType,
      ownerIds,
    );
  }

  private mapRowToConversation(row: Record<string, unknown>): Conversation {
    return {
      ...row,
      fresh: !!row.fresh,
      workUpdates: row.workUpdates === 'on_request' ? 'on_request' : 'inherit',
      delegation: typeof row.delegation === 'string' ? JSON.parse(row.delegation) : row.delegation ?? undefined,
      settings: decodeConversationSettings(row.settings),
      tools: decodeStoredToolReferences(row.tools, "Conversation"),
      createdAt: row.createdAt == null ? row.createdAt : readDatabaseTimestamp(row.createdAt as DatabaseTimestamp),
      lastActivityAt: row.lastActivityAt == null ? row.lastActivityAt : readDatabaseTimestamp(row.lastActivityAt as DatabaseTimestamp),
    } as Conversation;
  }

  private buildConversationQuery() {
    return this.knexClient('conversations')
      .leftJoin('instructions as instruction_records', 'conversations.instructionsId', 'instruction_records.id')
      .select('conversations.*', 'instruction_records.content as instructions');
  }
}
