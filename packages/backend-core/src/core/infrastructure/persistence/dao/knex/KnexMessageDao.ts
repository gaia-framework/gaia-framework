import { readMessageWindow } from './MessageWindow.js';
import type { MessagePage, PageQuery } from '../../../../domain/models/messages/MessagePage.js';
import { mayCaptureIdentity } from '../../repositories/identity/IdentityCapturePolicy.js';
import { announceMemoryWork } from '../../repositories/memory/MemoryWorkNotification.js';
import { recordAuthorizedMemoryTurn } from '../../repositories/memory/MemorySourceAdmission.js';
import { AppError } from '../../../../../shared/types/errorTypes.js';
import type { Run } from '../../../../domain/models/runs/Run.js';
import { assertRunProjectAssignment } from './RunProjectAssignment.js';
import type { ConfigService } from '@gaia-framework/config';
import { injectable, inject, optional } from 'inversify';
import type { Knex } from 'knex';
import { Message } from '../../../../domain/models/messages/Message.js';
import { MessageDao } from '../MessageDao.js';
import { LoggerService } from '../../../../domain/ports/services/LoggerService.js';
import CoreTypes from '../../../di/types.js';
import { readDatabaseTimestamp } from './DatabaseTimestamp.js';
import { messageHistoryExceptionV1 } from '../../db/knex/PlainTextHistory.js';
import type { ConversationRecallMutationRecorder } from '../../repositories/conversation-recall/KnexConversationRecallMutationRecorder.js';
import { assertNoResolvedMediaForPersistence } from '../../../../domain/services/media/DurableMediaGuard.js';
import type { MediaReferenceRecorder } from '../../repositories/media/KnexMediaReferenceRecorder.js';
import { KnexWebCaptureReferenceRecorder } from '../../repositories/web/KnexWebCaptureReferenceRecorder.js';
import type { RunExecutionAuthority } from '../../../../domain/models/runs/RunExecutionSettings.js';
import { RunExecutionLeaseLostError } from '../../../../domain/errors/RunExecutionLeaseLostError.js';
import { assertRunLeaseOwnership } from './RunExecutionFence.js';

type PersistedMessage = { row: Record<string, unknown>; inserted: boolean };

@injectable()
export class KnexMessageDao implements MessageDao {
  private readonly knexClient: Knex;
  private static readonly MAX_SEQUENCE_RETRIES = 3;

  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.KnexClient) knexClient: Knex,
    @inject(CoreTypes.ConversationRecallMutationRecorder)
    private readonly recallMutationRecorder: ConversationRecallMutationRecorder,
    @inject(CoreTypes.MediaReferenceRecorder)
    private readonly mediaReferenceRecorder: MediaReferenceRecorder,
    @inject(CoreTypes.ConfigService) @optional() private readonly config?: ConfigService,
  ) {
    this.knexClient = knexClient;
  }

  public async save(message: Message, authority?: RunExecutionAuthority): Promise<Message> {
    return this.persist(message, authority);
  }

  public async saveForRun(message: Message, run: Run, captureOwnerTurn?: true): Promise<Message> {
    if (message.id !== run.triggerMessageId || message.conversationId !== run.conversationId) {
      throw new Error('Run trigger identity mismatch');
    }

    return this.persist(message, undefined, run, captureOwnerTurn);
  }

  private async persist(message: Message, authority?: RunExecutionAuthority, run?: Run, captureOwnerTurn?: true): Promise<Message> {
    assertNoResolvedMediaForPersistence(message.content);

    let lastError: unknown;

    for (let attempt = 0; attempt < KnexMessageDao.MAX_SEQUENCE_RETRIES; attempt += 1) {
      try {
        let captured=false;
        const result = await this.knexClient.transaction(async (trx) => {
          if (authority) await assertRunLeaseOwnership(trx, authority);
          if (run) await assertRunProjectAssignment(trx, run);

          const existing = run ? await this.findExistingRunTrigger(trx, message) : null;
          const result = existing ?? await this.insertOrReuseMessage(trx, message);

          if (run) {
            if (result.row.id !== run.triggerMessageId) throw new Error('Run trigger identity mismatch');

            await trx('runs').insert(run);
            if (captureOwnerTurn && run.origin === 'interactive' && run.projectId !== undefined)
              captured=!!await recordAuthorizedMemoryTurn(trx,run.userId,run.id,run.triggerMessageId,run.projectId,
                await mayCaptureIdentity(trx, this.config, run.userId));
          }

          return result;
        });

        if(captured) announceMemoryWork(this.knexClient);
        this.loggerService.info(result.inserted ? 'Message saved successfully' : 'Existing message reused');

        return this.mapRowToMessage(result.row, { includeIntermediate: true });
      } catch (err) {
        if (err instanceof RunExecutionLeaseLostError || (run && err instanceof AppError)) throw err;

        lastError = err;

        if (this.isSequenceConflict(err) && message.conversationId) {
          continue;
        }

        this.loggerService.error('Error saving message:', err);

        throw new Error(`Error saving message: ${err}`, { cause: err });
      }
    }

    this.loggerService.error('Error saving message after sequence retries:', lastError);

    throw new Error(`Error saving message: ${lastError}`, { cause: lastError });
  }

  private async findExistingRunTrigger(trx: Knex.Transaction, message: Message): Promise<PersistedMessage | null> {
    const row = await trx('messages').where({ id: message.id }).first();
    if (!row) return null;

    if (row.conversationId !== message.conversationId || row.role !== message.role) {
      throw new Error('Run trigger identity mismatch');
    }

    return { row, inserted: false };
  }

  private async insertOrReuseMessage(trx: Knex.Transaction, message: Message): Promise<PersistedMessage> {
    const existing = await this.findExistingRealtimeSourceMessage(trx, message);
    if (existing) return { row: existing, inserted: false };

    const nextSequence = await this.resolveNextSequence(trx, message);
    const insertedRows = await trx('messages').insert(this.mapMessageToRow(message, nextSequence)).returning('*');
    const row = insertedRows[0];

    // This row was just inserted; existing-message updates still replace references.
    await this.mediaReferenceRecorder.addReferences(trx, 'message', String(row.id), message.content);
    await new KnexWebCaptureReferenceRecorder().addReferences(trx, message, String(row.id));

    if (message.conversationId) {
      await this.recallMutationRecorder.markDirty(trx, {
        conversationId: message.conversationId,
        dirtyFromSequence: nextSequence ?? 1,
      });
    }

    return { row, inserted: true };
  }

  public async updateContent(messageId: string, content: Message['content']): Promise<Message | null> {
    assertNoResolvedMediaForPersistence(content);

    try {
      const updatedRows = await this.knexClient.transaction(async transaction => {
        const rows = await transaction('messages')
          .where({ id: messageId })
          .update({ content: JSON.stringify(content) })
          .returning('*');
        const updated = rows[0];

        if (!updated)
          return [];

        // UPDATE returns the canonical identity and sequence under the write lock.
        await this.mediaReferenceRecorder.replaceReferences(transaction, 'message', messageId, content);

        if (updated.conversationId) {
          await this.recallMutationRecorder.markDirty(transaction, {
            conversationId: updated.conversationId,
            dirtyFromSequence: updated.sequence ?? 1,
          });
        }

        return rows;
      });

      const updatedRow = updatedRows[0];

      if (!updatedRow) {
        return null;
      }

      this.loggerService.info(`Message ${messageId} content updated successfully`);

      return this.mapRowToMessage(updatedRow, { includeIntermediate: true });
    } catch (err) {
      this.loggerService.error('Error updating message content:', err);

      throw new Error(`Error updating message content: ${err}`, { cause: err });
    }
  }

  public async deleteMessages(conversationId: string): Promise<void> {
    try {
      await this.knexClient.transaction(async transaction => {
        const earliest = await transaction('messages')
          .where({ conversationId })
          .whereNotNull('sequence')
          .min<{ sequence: string | number | null }>({ sequence: 'sequence' })
          .first();
        const messageIds = await transaction('messages').where({ conversationId }).select('id');

        for (const row of messageIds) {
          await this.mediaReferenceRecorder.deleteReferences(transaction, 'message', String(row.id));
        }

        const deleted = await transaction('messages').where({ conversationId }).del();

        if (deleted > 0) {
          await this.recallMutationRecorder.markDirty(transaction, {
            conversationId,
            dirtyFromSequence: Number(earliest?.sequence ?? 1),
            fullRebuildRequired: true,
          });
        }
      });

      this.loggerService.info(`Messages deleted from convo ${conversationId} successfully`);
    } catch (err) {
      this.loggerService.error('Error deleting messages:', err);

      throw new Error(`Error deleting messages: ${err}`, { cause: err });
    }
  }

  public async getMessage(messageId: string): Promise<Message | null> {
    try {
      const row = await this.knexClient('messages').where({ id: messageId }).first();

      if (!row)
        return null;

      return this.mapRowToMessage(row, { includeIntermediate: true });
    } catch (err) {
      this.loggerService.error('Error retrieving message:', err);

      throw new Error(`Error retrieving message: ${err}`, { cause: err });
    }
  }

  public async getLatestSequence(conversationId: string): Promise<number | null> {
    const row = await this.knexClient('messages')
      .where({ conversationId })
      .max<{ latestSequence: string | number | null }>({ latestSequence: 'sequence' })
      .first();

    if (row?.latestSequence === null || row?.latestSequence === undefined) {
      return null;
    }

    return Number(row.latestSequence);
  }

  public async getLatestSequences(conversationIds: string[]): Promise<Map<string, number>> {
    if (conversationIds.length === 0) {
      return new Map();
    }

    const rows = await this.knexClient('messages')
      .select('conversationId')
      .max<{ conversationId: string; latestSequence: string | number }>({ latestSequence: 'sequence' })
      .whereIn('conversationId', conversationIds)
      .groupBy('conversationId');

    const normalizedRows = rows as unknown as Array<{ conversationId: string; latestSequence: string | number }>;

    return new Map(normalizedRows.map((row) => [
      row.conversationId,
      Number(row.latestSequence),
    ]));
  }

  getPage(conversationId: string, userId: string, input: PageQuery): Promise<MessagePage> {
    return readMessageWindow(this.knexClient, conversationId, userId, input, row =>
      this.mapRowToMessage(row, { includeIntermediate: this.shouldIncludeIntermediateMessages(input) }),
      this.config?.getOptionalBoolean('conversationRecall.enabled')
        && this.config.getOptionalBoolean('conversationNavigation.continuation') !== false
        ? { defaultEnabled: this.config.getOptionalBoolean('conversationRecall.userDefaultEnabled') ?? true }
        : undefined);
  }

  async getPlainTextHistory(conversationId: string, accept: (message: Message) => boolean): Promise<Message[] | undefined> {
    const postgres = this.knexClient.client.config.client === 'pg';
    return this.knexClient.transaction(async trx => {
      // Even a recording older than the budget can change admission. Check the partial index
      // in the same snapshot as the pages so a concurrent edit cannot bypass projection.
      const exception = await trx('messages').where({ conversationId })
        .whereRaw(messageHistoryExceptionV1(postgres)).first(trx.raw('1'));
      if (exception) return undefined;

      const selected: Message[] = [];
      const blockSize = 128;
      let before: number | undefined;
      for (;;) {
        const query = trx('messages').where({ conversationId }).orderBy('sequence', 'desc').limit(blockSize);
        if (before !== undefined) query.where('sequence', '<', before);
        const rows = await query;
        for (const row of rows) {
          const message = this.mapRowToMessage(row);
          if (!accept(message)) return selected.reverse();
          selected.push(message);
          before = message.sequence;
        }
        if (rows.length < blockSize) return selected.reverse();
      }
    }, postgres ? { isolationLevel: 'repeatable read', readOnly: true } : {});
  }

  public async getMessages(conversationId: string, filters?: any): Promise<Message[]> {
    try {
      let query = this.knexClient('messages').where({ conversationId });
      const limit = typeof filters?.limit === 'number' && filters.limit > 0
        ? Math.floor(filters.limit)
        : undefined;

      if (filters?.sessionId) {
        query = query.andWhere({ realtimeSessionId: filters.sessionId });
      }

      if (Number.isSafeInteger(filters?.beforeSequence) && filters.beforeSequence > 0)
        query = query.andWhere('sequence', '<', filters.beforeSequence);

      if (typeof filters?.earlierRecording?.userId === 'string') {
        query.andWhere({ role: 'user' }).whereExists(
          this.knexClient('media_references as ref').select(this.knexClient.raw('1'))
            .join('media', 'media.id', 'ref.mediaId')
            .where({ 'ref.ownerType': 'message', 'media.type': filters.earlierRecording.type, 'media.userId': filters.earlierRecording.userId })
            .whereRaw('?? = cast(?? as text)', ['ref.ownerId', 'messages.id']),
        );
      }

      if (filters?.role === 'assistant') query = query.andWhere({ role: 'assistant' });

      if (limit !== undefined) {
        query = query.limit(limit).orderBy('sequence', 'desc').orderBy('timestamp', 'desc');
      } else {
        query = query.orderBy('sequence', 'asc').orderBy('timestamp', 'asc');
      }

      const result = await query;

      this.loggerService.info('Messages retrieved by ID successfully');

      const orderedRows = limit !== undefined ? [...result].reverse() : result;
      const includeIntermediate = this.shouldIncludeIntermediateMessages(filters);

      return orderedRows.map((row) => this.mapRowToMessage(row, { includeIntermediate }));
    } catch (err) {
      this.loggerService.error('Error retrieving messages:', err);

      throw new Error(`Error retrieving messages: ${err}`, { cause: err });
    }
  }

  private async findExistingRealtimeSourceMessage(
    trx: Knex.Transaction,
    message: Message,
  ): Promise<Record<string, any> | null> {
    const source = message.realtime?.source;

    if (
      !message.conversationId
      || !source?.sessionId
      || !source.entryId
    ) {
      return null;
    }

    const existingRow = await trx('messages')
      .where({
        conversationId: message.conversationId,
        realtimeSessionId: source.sessionId,
        realtimeEntryId: source.entryId,
      })
      .first();

    return existingRow ?? null;
  }

  private async resolveNextSequence(trx: Knex.Transaction, message: Message): Promise<number | null> {
    if (message.sequence !== undefined && message.sequence !== null) {
      return message.sequence;
    }

    if (!message.conversationId) {
      return null;
    }

    const realtimeInsertionSequence = await this.resolveRealtimeInsertionSequence(trx, message);

    if (realtimeInsertionSequence !== null) {
      await this.shiftMessageSequencesFrom(trx, message.conversationId, realtimeInsertionSequence);

      return realtimeInsertionSequence;
    }

    const row = await trx('messages')
      .where({ conversationId: message.conversationId })
      .max<{ latestSequence: string | number | null }>({ latestSequence: 'sequence' })
      .first();

    const latestSequence = row?.latestSequence;

    return latestSequence === null || latestSequence === undefined
      ? 1
      : Number(latestSequence) + 1;
  }

  private async resolveRealtimeInsertionSequence(trx: Knex.Transaction, message: Message): Promise<number | null> {
    const source = message.realtime?.source;

    if (
      message.role !== 'user'
      || !message.conversationId
      || !source?.sessionId
      || !source.turnId
    ) {
      return null;
    }

    const row = await trx('messages')
      .where({
        conversationId: message.conversationId,
        realtimeSessionId: source.sessionId,
        realtimeTurnId: source.turnId,
        role: 'assistant',
      })
      .whereNotNull('sequence')
      .min<{ insertionSequence: string | number | null }>({ insertionSequence: 'sequence' })
      .first();

    if (row?.insertionSequence === null || row?.insertionSequence === undefined) {
      return null;
    }

    return Number(row.insertionSequence);
  }

  private async shiftMessageSequencesFrom(
    trx: Knex.Transaction,
    conversationId: string,
    insertionSequence: number,
  ): Promise<void> {
    const affectedRow = await trx('messages')
      .where({ conversationId })
      .whereNotNull('sequence')
      .where('sequence', '>=', insertionSequence)
      .max<{ latestSequence: string | number | null }>({ latestSequence: 'sequence' })
      .count<{ affectedCount: string | number }>({ affectedCount: '*' })
      .first();

    const affectedCount = Number(affectedRow?.affectedCount ?? 0);

    if (affectedCount === 0) {
      return;
    }

    const latestSequence = Number(affectedRow?.latestSequence ?? insertionSequence);
    const offset = latestSequence + affectedCount + 1;

    await trx('messages')
      .where({ conversationId })
      .whereNotNull('sequence')
      .where('sequence', '>=', insertionSequence)
      .increment('sequence', offset);

    await trx('messages')
      .where({ conversationId })
      .whereNotNull('sequence')
      .where('sequence', '>=', insertionSequence + offset)
      .update({ sequence: trx.raw('?? - ?', ['sequence', offset - 1]) });
  }

  private mapRowToMessage(row: Record<string, any>, options?: { includeIntermediate?: boolean }): Message {
    const content = typeof row.content === 'string'
      ? JSON.parse(row.content)
      : row.content;
    const realtime = this.mapRowToRealtimeMetadata(row);

    return {
      id: row.id,
      sequence: row.sequence === null || row.sequence === undefined ? undefined : Number(row.sequence),
      role: row.role,
      content: options?.includeIntermediate === true
        ? content
        : content.filter((item: any) => item?.type !== 'intermediate_text'),
      timestamp: row.timestamp == null ? row.timestamp : readDatabaseTimestamp(row.timestamp),
      conversationId: row.conversationId,
      ...(realtime ? { realtime } : {}),
      ...(row.voiceMetadata ? { voice: typeof row.voiceMetadata === 'string' ? JSON.parse(row.voiceMetadata) : row.voiceMetadata } : {}),
      ...(row.webSources ? { webSources: typeof row.webSources === 'string' ? JSON.parse(row.webSources) : row.webSources } : {}),
    };
  }

  private mapMessageToRow(message: Message, sequence: number | null): Record<string, unknown> {
    const source = message.realtime?.source;

    return {
      id: message.id,
      sequence,
      role: message.role,
      content: typeof message.content === 'string'
        ? message.content
        : JSON.stringify(message.content),
      timestamp: message.timestamp ?? new Date(),
      conversationId: message.conversationId,
      realtimeSessionId: source?.sessionId,
      realtimeTurnId: source?.turnId,
      realtimeEntryId: source?.entryId,
      realtimeTimelineItemId: source?.timelineItemId,
      realtimeContentItemId: source?.contentItemId,
      ...(message.voice ? { voiceMetadata: JSON.stringify(message.voice) } : {}),
      ...(message.webSources ? { webSources: JSON.stringify(message.webSources) } : {}),
    };
  }

  private mapRowToRealtimeMetadata(row: Record<string, any>): Message['realtime'] | undefined {
    const hasRealtimeMetadata = row.realtimeSessionId !== null && row.realtimeSessionId !== undefined
      || row.realtimeTurnId !== null && row.realtimeTurnId !== undefined
      || row.realtimeEntryId !== null && row.realtimeEntryId !== undefined
      || row.realtimeTimelineItemId !== null && row.realtimeTimelineItemId !== undefined
      || row.realtimeContentItemId !== null && row.realtimeContentItemId !== undefined;

    if (!hasRealtimeMetadata) {
      return undefined;
    }

    return {
      source: {
        sessionId: row.realtimeSessionId,
        turnId: row.realtimeTurnId,
        entryId: row.realtimeEntryId,
        timelineItemId: row.realtimeTimelineItemId,
        contentItemId: row.realtimeContentItemId,
      },
    };
  }

  private shouldIncludeIntermediateMessages(filters?: any): boolean {
    return filters?.includeIntermediate === true
      || filters?.includeIntermediate === 'true';
  }

  private isSequenceConflict(error: unknown): boolean {
    if (!error || typeof error !== 'object') {
      return false;
    }

    const code = 'code' in error ? String(error.code) : '';
    const message = 'message' in error ? String(error.message) : '';

    return code === '23505'
      || code === 'SQLITE_CONSTRAINT'
      || code === 'SQLITE_CONSTRAINT_UNIQUE'
      || message.includes('messages_conversation_sequence_unique')
      || message.toLowerCase().includes('unique constraint failed: messages.conversationid, messages.sequence');
  }
}
