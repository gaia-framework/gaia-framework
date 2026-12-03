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

  async saveMemory(input: PersistMemoryInput): Promise<Memory> {
    const id = uuidv4();
    const now = new Date();
    const projectId = input.contextScope?.projectId ?? null;
    const scopeKey = projectId ?? 'personal';

    await this.knexClient('memories')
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

    const row = await this.knexClient<MemoryRow & { contentHash: string }>('memories')
      .where({ userId: input.userId, scopeKey, contentHash: input.contentHash })
      .first();

    if (!row) {
      throw new Error('Memory persistence did not return the inserted or existing record');
    }

    return this.mapRow(row);
  }

  async getMemoriesByUserId(userId: string, contextScope?: ContextScope): Promise<Memory[]> {
    const rows = await this.knexClient<MemoryRow>('memories')
      .where({ userId })
      .modify(query => applyContextScope(query, 'memories.projectId', userId, contextScope))
      .orderBy('updatedAt', 'desc')
      .orderBy('createdAt', 'desc')
      .orderBy('id', 'asc');

    return rows.map((row: MemoryRow) => this.mapRow(row));
  }

  async getCollectionSummary(userId: string, contextScope?: ContextScope): Promise<MemoryCollectionSummary> {
    const row = await this.knexClient('memories')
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
    const rows = await this.knexClient<MemoryRow>('memories')
      .where({ userId })
      .modify(query => applyContextScope(query, 'memories.projectId', userId, contextScope))
      .orderBy('updatedAt', 'desc')
      .orderBy('createdAt', 'desc')
      .orderBy('id', 'asc')
      .limit(limit);

    return rows.map((row: MemoryRow) => this.mapRow(row));
  }

  async listMemories(input: ListMemoriesInput): Promise<MemoryPage> {
    const baseQuery = this.knexClient<MemoryRow>('memories').where({ userId: input.userId });

    applyContextScope(baseQuery, 'memories.projectId', input.userId, input.contextScope);
    if (input.projectId !== undefined) baseQuery.where({ projectId: input.projectId });

    if (input.query) {
      const escapedQuery = input.query.toLowerCase().replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_');
      baseQuery.andWhereRaw("LOWER(??) LIKE ? ESCAPE '\\'", ['content', `%${escapedQuery}%`]);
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

        await transaction('memories')
          .where({ id: input.id, userId: input.userId })
          .update({ content: input.content, contentHash: input.contentHash, updatedAt: new Date() });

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

      await trx('memories').where({ id, userId }).update({ projectId, scopeKey: projectId ?? 'personal', updatedAt: new Date() });
      return true;
    }).catch(error => {
      if (this.isUniqueConstraintViolation(error)) throw new DuplicateMemoryError();
      throw error;
    });
  }

  async clearMemoriesForUser(userId: string, contextScope?: ContextScope, projectId?: string | null): Promise<number> {
    return this.knexClient<Memory>('memories').where({ userId })
      .modify(query => applyContextScope(query, 'memories.projectId', userId, contextScope))
      .modify(query => { if (projectId !== undefined) query.where({ projectId }); }).del();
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
