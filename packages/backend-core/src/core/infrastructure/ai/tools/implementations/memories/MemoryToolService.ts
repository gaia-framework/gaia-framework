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

      if (requiresPersonalMemoryApproval(params, source)) {
        await this.confirmPersonalSave(userId, context);
      }

      const destination = params.destination === 'personal' ? PERSONAL_CONTEXT_SCOPE : source;
      await this.memoryAppService.createMemory(userId, params.content, destination, sourceConversationId);

      return 'Memory created successfully';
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

  async searchUserMemories(
    params: { query: string; maxResults?: number },
    userId: string,
    conversationId?: string,
    context?: ToolExecutionContext,
  ): Promise<{ memories: Array<{ id: string; content: string }>; resultCount: number } | string> {
    try {
      const scope = await this.scopes.resolve(userId, context?.conversation?.id ?? conversationId, context?.contextScope);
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
      const memory = await this.memoryAppService.updateMemory(params.memoryId, userId, params.content, scope);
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
      const deleted = await this.memoryAppService.deleteMemoryForUser(params.memoryId, userId, scope);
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
