import { createHash } from 'node:crypto';
import { savedPledgePredicate } from './CommitmentIndex.js';
import type { MemorySaveResult } from '../../../../domain/models/memories/Memory.js';
import { DuplicateMemoryError } from '../../../../domain/errors/MemoryManagementErrors.js';
import { applyContextScope } from './ContextScopeQuery.js';
import type { ContextScope } from '../../../../domain/models/projects/ContextScope.js';
import { inject, injectable } from 'inversify';
import type { Knex } from 'knex';
import { MemoryDao, PersistMemoryInput } from '../MemoryDao.js';
import {
  ListMemoriesInput,
  Memory,
  MemoryPage,
  UpdateMemoryInput,
  UpdateMemoryResult,
} from '../../../../domain/models/memories/Memory.js';
import { MemoryCollectionSummary } from '../../../../domain/models/memories/MemorySearch.js';
import { v4 as uuidv4 } from 'uuid';
import CoreTypes from '../../../di/types.js';
import { DatabaseTimestamp, readDatabaseTimestamp } from './DatabaseTimestamp.js';

type MemoryRow = Omit<Memory, 'createdAt' | 'updatedAt'> & {
  scopeKey: string;
  createdAt?: DatabaseTimestamp | null;
  updatedAt?: DatabaseTimestamp | null;
};

@injectable()
export class KnexMemoryDao implements MemoryDao {
  private readonly knexClient: Knex;

  constructor(@inject(CoreTypes.KnexClient) knexClient: Knex) {
    this.knexClient = knexClient;
  }

  async saveMemory(input: PersistMemoryInput): Promise<MemorySaveResult> {
    const id = uuidv4();
    const now = new Date();
    const projectId = input.contextScope?.projectId ?? null;
    const scopeKey = projectId ?? 'personal';

    const operationKey = input.assertion ? createHash('sha256').update(JSON.stringify([input.userId,
      input.assertion.runId,input.assertion.invocationId])).digest('hex') : undefined;
    return this.knexClient.transaction(async tx => {
      if (input.sourceConversationId) {
        const origin = await tx('conversations').where({ id: input.sourceConversationId, userId: input.userId }).forUpdate().first();
        if (origin?.fresh) throw new Error('Cannot save memory from a Fresh chat.');
      }
      await tx('memories')
        .insert({
          id,
          projectId,
          scopeKey,
          sourceConversationId: input.sourceConversationId ?? null,
          content: input.content,
          contentHash: input.contentHash,
          userId: input.userId,
          createdAt: now,
          updatedAt: now,
        })
        .onConflict(['userId', 'scopeKey', 'contentHash'])
        .ignore();

      const row = await tx<MemoryRow & { contentHash: string }>('memories')
        .where({ userId: input.userId, scopeKey, contentHash: input.contentHash })
        .forUpdate().first();

      if (!row) {
        throw new Error('Memory persistence did not return the inserted or existing record');
      }

      const repeated = operationKey ? await tx('memory_assertions').where({operationKey}).first() : undefined;
      const inactive = await tx('memory_supersessions').where({memoryId:row.id}).forUpdate().first();
      if (!repeated) await tx('memory_assertion_versions').insert({memoryId:row.id,version:1}).onConflict('memoryId').merge({version:tx.raw('?? + 1',['memory_assertion_versions.version'])});
      if (inactive && repeated) throw new Error('Previous memory assertion was superseded');
      if (inactive) {
        if (inactive.replacementId) await tx('learned_memories').where({id:inactive.replacementId}).update({supersededAt:now.getTime()});
        await tx('memory_supersessions').where({memoryId:row.id}).delete();
        await tx('memories').where({id:row.id}).update({updatedAt:now});
        await tx('memory_revisions').insert({memoryId:row.id,content:row.content,recordedAt:now});
        row.updatedAt = now;
      }
      if (operationKey && input.assertion) {
        const run = input.sourceConversationId ? await tx('runs').where({ id:input.assertion.runId, userId:input.userId,
          conversationId:input.sourceConversationId }).first('triggerMessageId') : undefined;
        await tx('memory_assertions').insert({ operationKey,userId:input.userId,memoryId:row.id,scopeKey,
          messageId:run?.triggerMessageId ?? null,contentHash:input.contentHash }).onConflict('operationKey').ignore();
        const receipt = await tx('memory_assertions').where({ operationKey }).first();
        if (receipt.revoked || receipt.contentHash !== input.contentHash || receipt.memoryId !== row.id || receipt.scopeKey !== scopeKey)
          throw new Error('Memory assertion has changed or was forgotten');
      }
      const version = operationKey && await tx('memory_assertion_versions').where({ memoryId: row.id }).first('version');
      return { ...this.mapRow(row), ...(version && { assertionVersion: Number(version.version) }), saveStatus: inactive ? 'reactivated' : row.id === id ? 'created' : 'already_saved' };
    });
  }

  async getMemoriesByUserId(userId: string, contextScope?: ContextScope): Promise<Memory[]> {
    const rows = await this.knexClient<MemoryRow>('eligible_memories as memories')
      .where({ userId })
      .modify(query => applyContextScope(query, 'memories.projectId', userId, contextScope))
      .orderBy('updatedAt', 'desc')
      .orderBy('createdAt', 'desc')
      .orderBy('id', 'asc');

    return rows.map((row: MemoryRow) => this.mapRow(row));
  }

  async getCollectionSummary(userId: string, contextScope?: ContextScope): Promise<MemoryCollectionSummary> {
    const row = await this.knexClient('eligible_memories as memories')
      .where({ userId })
      .modify(query => applyContextScope(query, 'memories.projectId', userId, contextScope))
      .count({ recordCount: '*' })
      .sum({
        contentCharacters: this.knexClient.raw('length(??)', ['content']),
      })
      .first() as { recordCount?: string | number; contentCharacters?: string | number | null } | undefined;

    return {
      recordCount: Number(row?.recordCount ?? 0),
      contentCharacters: Number(row?.contentCharacters ?? 0),
    };
  }

  async getRecentMemories(userId: string, limit: number, contextScope?: ContextScope): Promise<Memory[]> {
    const rows = await this.knexClient<MemoryRow>('eligible_memories as memories')
      .where({ userId })
      .modify(query => applyContextScope(query, 'memories.projectId', userId, contextScope))
      .orderBy('updatedAt', 'desc')
      .orderBy('createdAt', 'desc')
      .orderBy('id', 'asc')
      .limit(limit);

    return rows.map((row: MemoryRow) => this.mapRow(row));
  }

  async listMemories(input: ListMemoriesInput): Promise<MemoryPage> {
    const baseQuery = this.knexClient<MemoryRow>('eligible_memories as memories').where({ userId: input.userId });
    if (input.commitmentCandidates)
      baseQuery.whereRaw(savedPledgePredicate(this.knexClient.client.dialect === 'postgresql'));

    applyContextScope(baseQuery, 'memories.projectId', input.userId, input.contextScope);
    if (input.projectId !== undefined) baseQuery.where({ projectId: input.projectId });

    if (input.query) {
      const escapedQuery = input.query.toLowerCase().replaceAll('\\', '\\\\').replaceAll('%', String.raw`\%`).replaceAll('_', String.raw`\_`);
      baseQuery.andWhereRaw(String.raw`LOWER(??) LIKE ? ESCAPE '\'`, ['content', `%${escapedQuery}%`]);
    }

    const countRow = await baseQuery.clone().clearSelect().clearOrder().count({ total: '*' }).first() as
      | { total?: string | number }
      | undefined;

    const pageQuery = baseQuery.clone();

    if (input.cursor) {
      const { updatedAt, createdAt, id } = input.cursor;
      pageQuery.andWhere(builder => {
        builder
          .where('updatedAt', '<', updatedAt)
          .orWhere(subquery => {
            subquery.where('updatedAt', updatedAt).andWhere('createdAt', '<', createdAt);
          })
          .orWhere(subquery => {
            subquery
              .where('updatedAt', updatedAt)
              .andWhere('createdAt', createdAt)
              .andWhere('id', '>', id);
          });
      });
    }

    const rows = await pageQuery
      .orderBy('updatedAt', 'desc')
      .orderBy('createdAt', 'desc')
      .orderBy('id', 'asc')
      .limit(input.limit + 1);

    return {
      memories: rows.slice(0, input.limit).map(row => this.mapRow(row)),
      total: Number(countRow?.total ?? 0),
      hasMore: rows.length > input.limit,
    };
  }

  async updateMemory(
    input: UpdateMemoryInput & { readonly contentHash: string },
  ): Promise<UpdateMemoryResult> {
    try {
      return await this.knexClient.transaction(async transaction => {
        const currentQuery = transaction<MemoryRow & { contentHash: string }>('memories')
          .where({ id: input.id, userId: input.userId });
        applyContextScope(currentQuery, 'memories.projectId', input.userId, input.contextScope);

        if (transaction.client.config.client === 'pg') {
          currentQuery.forUpdate();
        }

        const current = await currentQuery.first();

        if (!current) {
          return { status: 'not_found' };
        }

        if (current.contentHash === input.contentHash) {
          return { status: 'unchanged', memory: this.mapRow(current) };
        }

        const duplicate = await transaction('memories')
          .where({ userId: input.userId, scopeKey: current.projectId ?? 'personal', contentHash: input.contentHash })
          .whereNot({ id: input.id })
          .first('id');

        if (duplicate) {
          return { status: 'duplicate' };
        }

        const last = await transaction('memory_revisions').where({memoryId:input.id}).orderBy('sequence','desc').first('sequence');
        if (last) await transaction('memory_revisions').where({sequence:last.sequence}).whereNull('endedAt').update({endedAt:Date.now()});
        await transaction('memories')
          .where({ id: input.id, userId: input.userId })
          .update({ content: input.content, contentHash: input.contentHash, updatedAt: new Date() });

        const suppression = await transaction('memory_supersessions').where({memoryId:input.id}).first('replacementId');
        if (suppression?.replacementId) await transaction('learned_memories').where({id:suppression.replacementId}).update({supersededAt:Date.now()});
        await transaction('memory_supersessions').where({memoryId:input.id}).delete();
        const updated = await transaction<MemoryRow>('memories')
          .where({ id: input.id, userId: input.userId })
          .first();

        if (!updated) {
          return { status: 'not_found' };
        }

        return { status: 'updated', memory: this.mapRow(updated) };
      });
    } catch (error) {
      if (this.isUniqueConstraintViolation(error)) {
        return { status: 'duplicate' };
      }

      throw error;
    }
  }

  async deleteMemoryForUser(id: string, userId: string, contextScope?: ContextScope): Promise<boolean> {
    const deletedCount = await this.knexClient<Memory>('memories').where({ id, userId })
      .modify(query => applyContextScope(query, 'memories.projectId', userId, contextScope)).del();
    return deletedCount > 0;
  }

  async moveMemory(id: string, userId: string, projectId: string | null): Promise<boolean> {
    return this.knexClient.transaction(async trx => {
      if (projectId && !(await trx('projects').where({ id: projectId, userId }).forUpdate().first())) return false;
      const memory = await trx('memories').where({ id, userId }).forUpdate().first();
      if (!memory) return false;
      if ((memory.projectId ?? null) === projectId) return true;

      const eligible = await trx('eligible_memories').where({ id,userId }).first('content','contentHash');
      if (!eligible) return false;
      const now = new Date();
      // The transfer covers the currently visible fact. Earlier project content stays out of the destination.
      await trx('memories').where({id,userId}).update({projectId,scopeKey:projectId??'personal',content:eligible.content,
        contentHash:eligible.contentHash,sourceConversationId:null,updatedAt:now});
      await trx('memory_supersessions').where({memoryId:id}).delete();
      await trx('memory_revisions').where({memoryId:id}).delete();
      await trx('memory_revisions').insert({memoryId:id,content:eligible.content,recordedAt:now});
      return true;
    }).catch(error => {
      if (this.isUniqueConstraintViolation(error)) throw new DuplicateMemoryError();
      throw error;
    });
  }

  async clearMemoriesForUser(userId: string, contextScope?: ContextScope, projectId?: string | null): Promise<number> {
    return this.knexClient.transaction(async tx => {
      await tx('memory_learning').where({ userId }).forUpdate().first();
      const eligible = (table: string) => tx(table).where({ userId })
        .modify(q => applyContextScope(q, table + '.projectId', userId, contextScope))
        .modify(q => { if (projectId !== undefined) q.where({ projectId }); });
      const keys = projectId !== undefined ? [projectId ?? 'personal'] : !contextScope ? ['*'] :
        contextScope.mode === 'project-only' ? [contextScope.projectId!] :
          ['personal', ...(await tx('projects').where({ userId, memoryMode: 'default' }).pluck('id'))];
      for (const scopeKey of keys) {
        const cutoff = Date.now();
        await tx('memory_scope_cutoffs').insert({ userId, scopeKey, cutoff }).onConflict(['userId','scopeKey']).merge({ cutoff });
      }
      const total = await tx('learned_memories').whereIn('messageId',eligible('memory_sources').select('messageId')).count({ n: '*' }).first();
      await eligible('memory_sources').delete();
      return Number(total?.n ?? 0) + await eligible('memories').del();
    });
  }

  private mapRow(row: MemoryRow): Memory {
    return {
      id: row.id,
      userId: row.userId,
      content: row.content,
      projectId: row.projectId ?? null,
      sourceConversationId: row.sourceConversationId ?? null,
      createdAt: row.createdAt == null ? undefined : readDatabaseTimestamp(row.createdAt),
      updatedAt: row.updatedAt == null ? undefined : readDatabaseTimestamp(row.updatedAt),
    };
  }

  private isUniqueConstraintViolation(error: unknown): boolean {
    if (!error || typeof error !== 'object') {
      return false;
    }
    const candidate = error as { code?: string; errno?: number };
    return candidate.code === '23505' || candidate.code === 'SQLITE_CONSTRAINT' || candidate.errno === 19;
  }
}
