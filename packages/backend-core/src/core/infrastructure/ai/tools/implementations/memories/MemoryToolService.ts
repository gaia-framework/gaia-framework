import { requireChatMemory } from '../../../../../domain/services/memory/FreshChatPolicy.js';
import type { ConversationRecallSearchAppService } from '../../../../../application/services/conversation-recall/ConversationRecallSearchAppService.js';
import { MemoryNotFoundError } from '../../../../../domain/errors/MemoryManagementErrors.js';
import type { MemoryRepository } from '../../../../../domain/ports/repositories/knowledge/MemoryRepository.js';
import { z } from 'zod';
import { queryHistoricalMemory } from "../../../../../application/services/memory/HistoricalMemoryQuery.js";
import { calendarDay } from "../../../../../domain/models/memories/MemoryCalendar.js";
import { durableKinds, type LearnedMemory } from '../../../../../domain/models/memories/ConsolidatedMemory.js';
import type { CognitiveMemoryStore } from '../../../../../domain/ports/repositories/knowledge/CognitiveMemoryStore.js';
import type { ToolExecutionContext } from '../../../../../domain/models/tools/ToolExecutionContext.js';
import type { ContextScopeResolver } from '../../../../../domain/ports/services/ContextScopeResolver.js';
import { inject, injectable } from "inversify";
import { LoggerService } from "../../../../../domain/ports/services/LoggerService.js";
import CoreTypes from "../../../../di/types.js";
import { MemorySearchAppService } from "../../../../../application/services/memory/MemorySearchAppService.js";
import { MemoryAppService } from "../../../../../application/services/memory/MemoryAppService.js";
import { PERSONAL_CONTEXT_SCOPE } from '../../../../../domain/models/projects/ContextScope.js';
import { requiresPersonalMemoryApproval } from '../../../../../domain/services/memory/MemoryPolicy.js';
import { ToolExecutionFailure } from '../../executors/ToolExecutionFailure.js';

@injectable()
export class MemoryToolService {
  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.MemoryAppService) private readonly memoryAppService: MemoryAppService,
    @inject(CoreTypes.MemorySearchAppService) private readonly memorySearchAppService: MemorySearchAppService,
    @inject(CoreTypes.ContextScopeResolver) private readonly scopes: ContextScopeResolver,
    @inject(CoreTypes.CognitiveMemoryStore) private readonly learned?: CognitiveMemoryStore,
    @inject(CoreTypes.MemoryRepository) private readonly saved?: MemoryRepository,
    @inject(CoreTypes.ConversationRecallSearchAppService) private readonly recall?: ConversationRecallSearchAppService,
  ) {
  }

  async createUserMemory(
    params: { content: string; destination?: 'current' | 'personal' },
    userId: string,
    conversationId?: string,
    context?: ToolExecutionContext,
  ) {
    this.loggerService.info(`Creating memory for user ${userId}`);

    try {
      if (params.destination !== undefined && params.destination !== 'current' && params.destination !== 'personal') {
        throw new TypeError('Unknown memory destination.');
      }

      const sourceConversationId = context?.conversation?.id ?? conversationId;
      const source = await this.scopes.resolve(userId, sourceConversationId, context?.contextScope);
      requireChatMemory(source);

      if (requiresPersonalMemoryApproval(params, source)) {
        await this.confirmPersonalSave(userId, context);
      }

      const destination = params.destination === 'personal' ? PERSONAL_CONTEXT_SCOPE : source;
      const invocationId = context?.invocation?.toolInvocationId ?? context?.invocation?.providerToolCallId;
      const assertion = invocationId && context?.userId === userId && context.runId && context.invocation?.functionName === 'create_memory'
        ? { runId:context.runId, invocationId } : undefined;
      const saved = await this.memoryAppService.createMemory(userId, params.content, destination, sourceConversationId,
        ...(assertion ? [assertion] : []));

      const destinationName = saved.projectId ? 'project' : 'personal';
      const confirmation = saved.saveStatus === 'already_saved'
        ? `That is already in your ${destinationName} memory.`
        : `That fact is now in your ${destinationName} memory.`;
      return { ...(saved.assertionVersion && { resourceId: saved.id, revision: saved.assertionVersion, confirmation }),
        message: "Memory created successfully", memoryId: saved.id, status: saved.saveStatus, destination: saved.projectId ? 'project' : 'personal', projectId: saved.projectId ?? null };
    } catch (error: unknown) {
      if (params.destination === 'personal' || context?.abortSignal?.aborted) throw error;

      this.loggerService.error("Memory creation failed", {
        userId,
        reason: error instanceof Error ? error.name : "UnknownError",
      });
      return "Memory could not be stored at this time";
    }
  }

  private async confirmPersonalSave(userId: string, context?: ToolExecutionContext): Promise<void> {
    if (context?.userId !== userId || !context.runId || !context.authorizeDispatch
      || context.invocation?.functionName !== 'create_memory') {
      throw new ToolExecutionFailure('tool_approval_required', false, 'not_executed',
        'Confirm the exact Personal memory in GAIA before saving it.');
    }

    await context.authorizeDispatch();
    context.abortSignal?.throwIfAborted();
  }

  async queryMemory(input: unknown, userId: string, conversationId?: string, context?: ToolExecutionContext) {
    const { kind, query, history, asOf } = z.object({ asOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(s => calendarDay(s) === s).optional(), history: z.boolean().optional(), kind: z.enum(durableKinds).optional(), query: z.string().max(256).optional() }).strict().parse(input);
    const scope = await this.scopes.resolve(userId, context?.conversation?.id ?? conversationId, context?.contextScope);
    requireChatMemory(scope);
    if (asOf) return queryHistoricalMemory(this.learned!,userId,scope,asOf,kind,query);
    const activeId = context?.conversation?.id ?? conversationId;
    // Matching an earlier message is not a request for every commitment it
    // contains. Keep explicit searches and typed commitment lookups available.
    const quiet = scope.workUpdates === 'on_request' && kind !== 'prospective';
    const related = (row: LearnedMemory) => !quiet || row.kind !== 'prospective';
    let fromRecall: LearnedMemory[] = [];
    if (query && this.recall) {
      try {
        const evidence = await this.recall.search({userId,contextScope:scope,query,maxResults:5,
          ...(activeId && {activeContext:{conversationId:activeId,workingContextMessageIds:context?.conversation?.workingContext?.messageIds}})});
        const ids = evidence.results.flatMap(r => r.messages.map(m => m.messageId));
        if (ids.length) fromRecall = (await this.learned!.list(userId,scope,kind,undefined,history,ids))
          .filter(related)
          .sort((a,b) => ids.indexOf(a.messageId) - ids.indexOf(b.messageId));
      } catch { this.loggerService.debug('Source recall unavailable for typed memory query'); }
    }
    // Canonical reads follow any remote retrieval delay. A recalled source is only a nomination.
    const results = await this.learned!.list(userId, scope, kind, query, history);
    const lexical = query?.trim() ? results : results.filter(related);
    const fused = new Map<string, { row: LearnedMemory; rank: number }>();
    for (const ranking of [lexical,fromRecall]) ranking.forEach((row,i) => {
      const candidate = fused.get(row.id) ?? {row,rank:0}; candidate.rank += 1/(61+i); fused.set(row.id,candidate);
    });
    const matched = [...fused.values()].sort((a,b) => b.rank-a.rank).map(v => v.row);
    const recentFallback = !!query && !matched.length && !quiet;
    const observations = recentFallback ? await this.learned!.list(userId,scope,kind,undefined,history) : matched;
    const selectedIds = new Set(observations.slice(0, 10).map(row => row.id));
    const sourceIds = [...new Set(observations.slice(0, 5).map(row => row.messageId))];
    const relatedMemories = sourceIds.length
      ? (await this.learned!.list(userId, scope, undefined, undefined, history, sourceIds))
          .filter(row => !selectedIds.has(row.id) && related(row))
          .slice(0, 6)
      : [];
    const openCommitments = !quiet && !history && (!kind || kind === 'prospective')
      ? (await this.learned!.list(userId, scope, 'prospective', undefined, false, undefined, 'open')).slice(0, 5)
      : [];
    const typedPreferences=kind==='user_model' ? await this.learned!.explicitPreferences(userId,scope,query) : [];
    const includeReceipts = !kind || kind === 'episodic' || kind === 'prospective' || kind === 'procedural';
    let linked: LearnedMemory[] = [];
    if (includeReceipts) {
      linked = quiet
        ? observations.slice(0, 10).filter(row => row.supersededAt === null)
        : await this.learned!.list(userId, scope, undefined, undefined, false, undefined, undefined, true);
    }
    const verifiedActivity=linked.flatMap(m=>(m.actions??[]).flatMap(a=>{
      const receipt=a.deliveryReceipt??a.executionReceipt;
      return receipt ? [{basis:'system_receipt',kind:a.kind,resourceId:a.resourceId,receiptId:receipt.id,status:receipt.status,at:receipt.at,memoryId:m.id,conversationId:m.conversationId}] : [];
    })).sort((a,b)=>b.at.localeCompare(a.at)).slice(0,10);
    const facts = !kind || kind === 'semantic' ? await this.saved?.listMemories({userId,contextScope:scope,query,limit:10}) : undefined;
    return { ...(history && (!kind || kind === 'semantic') && {historicalFacts:await this.learned!.historicalFacts(userId,scope,query)}), savedFacts:kind==='user_model' ? typedPreferences.map(r=>({...r,kind,basis:'explicit_save'})) : facts?.memories.map(m => ({id:m.id,content:m.content,projectId:m.projectId,sourceConversationId:m.sourceConversationId})) ?? [],
      ...((kind === 'episodic' || (!kind && (!quiet || query?.trim()))) && {
        runReceipts: await this.learned!.runReceipts(userId, scope, query),
      }),
      ...((!kind || kind === 'semantic' || kind === 'user_model') && {
        unresolvedQuestions: (await this.learned!.list(userId, scope, kind, query, false, undefined, 'uncertain'))
          .filter(related)
          .slice(0, 5),
      }),
      verifiedActivity,relatedMemories,openCommitments, match:recentFallback ? 'recent_context' : 'query', memories: observations.slice(0, 10) };
  }

  async searchUserMemories(
    params: { query: string; maxResults?: number },
    userId: string,
    conversationId?: string,
    context?: ToolExecutionContext,
  ): Promise<{ memories: Array<{ id: string; content: string }>; resultCount: number } | string> {
    try {
      const scope = await this.scopes.resolve(userId, context?.conversation?.id ?? conversationId, context?.contextScope);
      requireChatMemory(scope);
      const result = await this.memorySearchAppService.search(userId, { ...params, contextScope: scope });
      this.loggerService.info("Memory search completed", {
        userId,
        resultCount: result.memories.length,
        mode: result.mode,
      });
      return {
        memories: result.memories.map(memory => ({ id: memory.id, content: memory.content })),
        resultCount: result.memories.length,
      };
    } catch (error) {
      this.loggerService.error("Memory search failed", {
        userId,
        reason: error instanceof Error ? error.name : "UnknownError",
      });
      return "Memories are temporarily unavailable";
    }
  }

  async updateUserMemory(
    params: { memoryId: string; content: string },
    userId: string,
    conversationId?: string,
    context?: ToolExecutionContext,
  ): Promise<{ id: string; content: string } | string> {
    try {
      const scope = await this.scopes.resolve(userId, context?.conversation?.id ?? conversationId, context?.contextScope);
      requireChatMemory(scope);
      const memory = await this.memoryAppService.updateMemory(params.memoryId, userId, params.content, scope).catch(async error => {
        if (!(error instanceof MemoryNotFoundError) || !this.learned) throw error;
        const content = z.string().trim().min(1).max(1200).parse(params.content);
        const id = await this.learned.manage(userId,params.memoryId,{content},scope);
        if (!id) throw error;
        return {id,content};
      });
      return { id: memory.id, content: memory.content };
    } catch (error) {
      this.loggerService.warn("Memory update failed", {
        userId,
        memoryId: params.memoryId,
        reason: error instanceof Error ? error.name : "Unknown error",
      });
      return "The memory could not be updated. Search again to verify the exact memory and ask the user if the target is ambiguous.";
    }
  }

  async deleteUserMemory(params: { memoryId: string }, userId: string, conversationId?: string, context?: ToolExecutionContext): Promise<string> {
    try {
      const scope = await this.scopes.resolve(userId, context?.conversation?.id ?? conversationId, context?.contextScope);
      requireChatMemory(scope);
      const deleted = await this.memoryAppService.deleteMemoryForUser(params.memoryId, userId, scope) ||
        await this.learned?.forget(userId, params.memoryId, scope);
      return deleted
        ? "Memory deleted successfully"
        : "The memory was not found. Search again to verify the exact memory.";
    } catch (error) {
      this.loggerService.warn("Memory deletion failed", {
        userId,
        memoryId: params.memoryId,
        reason: error instanceof Error ? error.name : "Unknown error",
      });
      return "The memory could not be deleted at this time";
    }
  }
}
