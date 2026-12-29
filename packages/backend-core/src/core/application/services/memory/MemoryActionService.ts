import { compareOrdinalStrings } from '@gaia-framework/workspace-machine-protocol/ordinal';
import { createHash } from 'node:crypto';
import { inject, injectable } from 'inversify';
import type { MemoryActionKind } from '../../../domain/models/memories/ConsolidatedMemory.js';
import type { CognitiveMemoryStore } from '../../../domain/ports/repositories/knowledge/CognitiveMemoryStore.js';
import type { ToolExecutionContext } from '../../../domain/models/tools/ToolExecutionContext.js';
import type { ContextScopeResolver } from '../../../domain/ports/services/ContextScopeResolver.js';
import { requireChatMemory } from '../../../domain/services/memory/FreshChatPolicy.js';
import CoreTypes from '../../../infrastructure/di/types.js';

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => compareOrdinalStrings(a, b))
        .map(([key, v]) => [key, canonical(v)]),
    );
  return value;
}

/** Exact identity shared by native action reservation and read-only receipt verification. */
export function memoryActionFingerprint(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(canonical(payload))).digest('hex');
}

@injectable()
export class MemoryActionService {
  constructor(
    @inject(CoreTypes.CognitiveMemoryStore) private readonly store: CognitiveMemoryStore,
    @inject(CoreTypes.ContextScopeResolver) private readonly scopes: ContextScopeResolver,
  ) {}
  async activate<T>(input: {
    userId: string;
    conversationId?: string;
    context?: ToolExecutionContext;
    kind: MemoryActionKind;
    memoryId: string;
    payload: unknown;
    read: (id: string) => Promise<T | null>;
    create: (id: string) => Promise<T>;
  }): Promise<T> {
    const { userId, context, conversationId } = input;
    if (
      !conversationId ||
      !context?.runId ||
      context.userId !== userId ||
      context.conversation?.id !== conversationId
    )
      throw new Error('Memory activation requires an owner-scoped Run');
    if (input.kind !== 'workflow_draft') {
      if (!context.authorizeDispatch) throw new Error('Confirm this linked automation in GAIA');
      await context.authorizeDispatch();
    }
    const scope = await this.scopes.resolve(userId, conversationId, context.contextScope);
    requireChatMemory(scope);
    const key = memoryActionFingerprint(input.payload);
    const link = await this.store.reserveAction(userId, scope.projectId, input.memoryId, input.kind, key);
    context.abortSignal?.throwIfAborted();
    const existing = await input.read(link.resourceId);
    if (existing) {
      await this.store.confirmAction(link.resourceId);
      return existing;
    }
    if (link.status === 'created') throw new Error('The previously created resource is no longer available');
    let result: T;
    try {
      result = await input.create(link.resourceId);
    } catch (error) {
      const recovered = await input.read(link.resourceId);
      if (!recovered) throw error;
      result = recovered;
    }
    await this.store.confirmAction(link.resourceId);
    return result;
  }
}
