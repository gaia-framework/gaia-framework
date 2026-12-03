import { isDeepStrictEqual } from 'node:util';
import { inject, injectable } from 'inversify';
import type { Knex } from 'knex';
import type { ToolInvocation, ToolInvocationUpsertInput } from '../../../../domain/models/tools/ToolInvocation.js';
import { ToolInvocationDao } from '../ToolInvocationDao.js';
import CoreTypes from '../../../di/types.js';
import { acceptsToolInvocationStatus, allowedPriorToolInvocationStatuses } from '../../../../domain/models/tools/ToolInvocationStatusPolicy.js';
import { assertNoResolvedMediaForPersistence } from '../../../../domain/services/media/DurableMediaGuard.js';
import type { MediaReferenceRecorder } from '../../repositories/media/KnexMediaReferenceRecorder.js';

interface ToolInvocationRow extends Omit<ToolInvocation, 'displayArguments' | 'displayResult' | 'providerRefs'> {
  displayArguments?: string | ToolInvocation['displayArguments'] | null;
  displayResult?: string | ToolInvocation['displayResult'] | null;
  providerRefs?: string | ToolInvocation['providerRefs'] | null;
}

@injectable()
export class KnexToolInvocationDao implements ToolInvocationDao {
  private readonly terminalRunStatuses = ['completed', 'failed', 'cancelled'];

  constructor(
    @inject(CoreTypes.KnexClient) private readonly knexClient: Knex,
    @inject(CoreTypes.MediaReferenceRecorder)
    private readonly mediaReferenceRecorder: MediaReferenceRecorder,
  ) {}

  async upsert(invocation: ToolInvocationUpsertInput): Promise<ToolInvocation> {
    assertNoResolvedMediaForPersistence(invocation.displayArguments);
    assertNoResolvedMediaForPersistence(invocation.displayResult);
    const now = new Date();
    const record = this.serialize({
      ...invocation,
      createdAt: invocation.createdAt ?? now,
      updatedAt: now,
      providerRefs: this.mergeProviderRefs(invocation.providerRefs, invocation.providerRefs),
    });

    const saved = await this.knexClient.transaction(async trx => {
      const inserted = await trx('tool_invocations').insert(record).onConflict('id').ignore().returning('*');

      if (inserted.length) {
        // The INSERT owns this new row until commit; no prior state needs merging.
        // Keep reference tracking in the same transaction before exposing success.
        await this.mediaReferenceRecorder.replaceReferences(trx, 'tool_invocation', invocation.id, {
          displayArguments: invocation.displayArguments,
          displayResult: invocation.displayResult,
        });

        return this.mapRow(inserted[0] as ToolInvocationRow);
      }

      const row = await trx('tool_invocations').where({ id: invocation.id }).forUpdate().first();
      const current = this.mapRow(row as ToolInvocationRow);

      if (!current || !acceptsToolInvocationStatus(current.status, invocation.status))
        return current;

      const merged: ToolInvocation = {
        ...current,
        ...invocation,
        messageId: invocation.messageId ?? current.messageId,
        displayArguments: invocation.displayArguments ?? current.displayArguments,
        displayResult: invocation.displayResult ?? current.displayResult,
        providerRefs: this.mergeProviderRefs(current.providerRefs, invocation.providerRefs),
        createdAt: current.createdAt,
        updatedAt: now,
      };

      const updated = await trx('tool_invocations').where({ id: invocation.id })
        .update(this.serialize(merged)).returning('*');

      // Status changes preserve the references already committed with this row.
      if (!isDeepStrictEqual(current.displayArguments, merged.displayArguments)
        || !isDeepStrictEqual(current.displayResult, merged.displayResult)) {
        await this.mediaReferenceRecorder.replaceReferences(trx, 'tool_invocation', invocation.id, {
          displayArguments: merged.displayArguments,
          displayResult: merged.displayResult,
        });
      }

      return this.mapRow(updated[0] as ToolInvocationRow);
    });

    if (!saved) {
      throw new Error(`Tool invocation ${invocation.id} was not persisted`);
    }

    return saved;
  }

  async updateStatus(runId: string, id: string, status: ToolInvocation['status']): Promise<ToolInvocation> {
    const key = { runId, id };
    const [updated] = await this.knexClient('tool_invocations').where(key)
      .whereIn('status', allowedPriorToolInvocationStatuses(status))
      .update({ status, updatedAt: new Date() }).returning('*');

    // A replay can arrive after completion. Publish the canonical row in that case, too.
    const saved = this.mapRow(updated ?? await this.knexClient('tool_invocations').where(key).first());
    if (!saved) throw new Error(`Tool invocation ${id} was not persisted`);

    return saved;
  }

  async getById(id: string): Promise<ToolInvocation | null> {
    const row = await this.knexClient('tool_invocations').where({ id }).first();

    return this.mapRow(row as ToolInvocationRow | undefined);
  }

  async getCompletedResults(conversationId: string, runIds: string[], functionNames: string[]): Promise<ToolInvocation[]> {
    const rows = await this.knexClient('tool_invocations')
      .where({ conversationId, status: 'completed' })
      .whereIn('runId', runIds)
      .whereIn('functionName', functionNames)
      .whereNotNull('displayResult')
      .select('id', 'runId', 'conversationId', 'toolId', 'functionName', 'status', 'displayResult', 'createdAt', 'updatedAt');

    return rows.map(row => this.mapRow(row)).filter(invocation => invocation !== null);
  }

  async getByRunId(runId: string): Promise<ToolInvocation[]> {
    const rows = await this.knexClient('tool_invocations').where({ runId }).orderBy('createdAt').orderBy('id');

    return rows.flatMap(row => {
      const invocation = this.mapRow(row as ToolInvocationRow);

      return invocation ? [invocation] : [];
    });
  }

  private mergeProviderRefs(
    current: ToolInvocation['providerRefs'],
    incoming: ToolInvocation['providerRefs']
  ): ToolInvocation['providerRefs'] {
    const refs = [...(current ?? [])];

    for (const next of incoming ?? []) {
      const index = refs.findIndex(ref => ref.provider === next.provider
        && ref.providerToolCallId === next.providerToolCallId);

      if (index < 0)
        refs.push(next);
      else
        refs[index] = {
          ...refs[index],
          ...next,
          providerResponseId: next.providerResponseId ?? refs[index].providerResponseId,
          providerOutputItemId: next.providerOutputItemId ?? refs[index].providerOutputItemId,
        };
    }

    return refs;
  }

  async linkToMessageByRunId(runId: string, messageId: string): Promise<number> {
    return this.knexClient('tool_invocations')
      .where({ runId })
      .whereNull('messageId')
      .update({
        messageId,
        updatedAt: new Date(),
      });
  }

  async pruneProviderRefsForTerminalRuns(cutoff: Date, limit: number): Promise<number> {
    if (limit <= 0) {
      return 0;
    }

    const rows = await this.knexClient('tool_invocations')
      .join('runs', 'tool_invocations.runId', 'runs.id')
      .whereIn('runs.status', this.terminalRunStatuses)
      .whereNotNull('tool_invocations.providerRefs')
      .andWhere((builder: any) => {
        builder
          .where('runs.completedAt', '<=', cutoff)
          .orWhere((nested: any) => {
            nested.whereNull('runs.completedAt').andWhere('runs.updatedAt', '<=', cutoff);
          });
      })
      .orderBy('tool_invocations.updatedAt', 'asc')
      .limit(limit)
      .select('tool_invocations.id');

    const ids = rows.map((row: { id: string }) => row.id);

    if (ids.length === 0) {
      return 0;
    }

    await this.knexClient('tool_invocations')
      .whereIn('id', ids)
      .update({
        providerRefs: null,
        updatedAt: new Date(),
      });

    return ids.length;
  }

  private serialize(invocation: ToolInvocation): Record<string, unknown> {
    return {
      id: invocation.id,
      runId: invocation.runId,
      conversationId: invocation.conversationId ?? null,
      messageId: invocation.messageId ?? null,
      contentItemId: invocation.contentItemId ?? null,
      toolId: invocation.toolId,
      functionName: invocation.functionName,
      status: invocation.status,
      displayArguments: invocation.displayArguments ? JSON.stringify(invocation.displayArguments) : null,
      displayResult: invocation.displayResult ? JSON.stringify(invocation.displayResult) : null,
      providerRefs: invocation.providerRefs ? JSON.stringify(invocation.providerRefs) : null,
      createdAt: invocation.createdAt,
      updatedAt: invocation.updatedAt,
    };
  }

  private mapRow(row?: ToolInvocationRow): ToolInvocation | null {
    if (!row) {
      return null;
    }

    return {
      id: row.id,
      runId: row.runId,
      conversationId: row.conversationId ?? null,
      messageId: row.messageId ?? null,
      contentItemId: row.contentItemId ?? null,
      toolId: row.toolId,
      functionName: row.functionName,
      status: row.status,
      displayArguments: this.parseJson(row.displayArguments) as ToolInvocation['displayArguments'],
      displayResult: this.parseJson(row.displayResult) as ToolInvocation['displayResult'],
      providerRefs: this.parseJson(row.providerRefs) as ToolInvocation['providerRefs'],
      createdAt: new Date(row.createdAt),
      updatedAt: new Date(row.updatedAt),
    };
  }

  private parseJson(value: unknown): unknown {
    if (typeof value !== 'string') {
      return value ?? undefined;
    }

    try {
      return JSON.parse(value);
    } catch {
      return undefined;
    }
  }
}
