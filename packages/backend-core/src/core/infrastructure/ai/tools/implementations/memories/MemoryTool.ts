import { AdaptiveIdentityService } from '../../../../../application/services/identity/AdaptiveIdentityService.js';
import { identityFunctions } from './IdentityFunctions.js';
import { isIdentityFunction } from '../../../../../domain/services/memory/FreshChatPolicy.js';
import type { ToolAvailabilityRequest } from '../../base/Tool.js';
import type { ToolExecutionContext } from '../../../../../domain/models/tools/ToolExecutionContext.js';
import { inject, injectable } from "inversify";
import { BaseTool } from "../../base/BaseTool.js";
import { ToolFunctionSpec } from "../../base/ToolSpec.js";
import { MemoryToolService } from "./MemoryToolService.js";
import { memoryToolSchemas } from "./schemas.js";
import CoreTypes from "../../../../di/types.js";
import { normalizeMemoryContent, requiresPersonalMemoryApproval } from '../../../../../domain/services/memory/MemoryPolicy.js';

interface CreateMemoryToolInput {
  readonly content: string;
  readonly destination?: 'current' | 'personal';
}

@injectable()
export class MemoryTool extends BaseTool {
  id: string = "memory";
  description: string = "Memory tool";

  constructor(
    @inject(CoreTypes.MemoryToolService) private readonly memoryToolService: MemoryToolService,
    @inject(AdaptiveIdentityService) private readonly identity?: AdaptiveIdentityService,
  ) {
    super();
  }

  async prepareArguments(name: string, args: unknown): Promise<unknown> {
    if (name !== 'create_memory' || !args || typeof args !== 'object'
      || !('destination' in args) || args.destination !== 'personal') return args;

    if (!('content' in args) || typeof args.content !== 'string' || Object.keys(args).length !== 2) {
      throw new TypeError('Expected only memory content and destination.');
    }

    return { content: normalizeMemoryContent(args.content), destination: 'personal' };
  }

  async isAvailableForUser(name: string, userId: string, request?: ToolAvailabilityRequest) {
    if (!isIdentityFunction(name)) return true;
    const identity = this.identity;
    if (!identity || !request?.conversationId || request.contextScope?.fresh) return false;
    const active = await request.snapshot(identity, () => identity.runtime(userId, request.conversationId, request.contextScope));
    if (!active) return false;
    return name !== 'propose_self_memory' ||
      (active.settings.mode === 'learn' && active.settings.learningAvailable && !active.settings.shadow);
  }

  getFunctions(): ToolFunctionSpec[] {
    return [
      ...identityFunctions(this.identity),
      {
        schema: memoryToolSchemas.create_memory,
        voiceReceipt: { coverage: 'Whether the requested fact was saved to personal or project memory.' },
        approval: {
          mode: 'allow',
          mandatoryWhen: requiresPersonalMemoryApproval,
          preview: 'exact',
          approvalCategory: 'personal_memory',
          summary: 'Save this exact memory to Personal, for use in regular chats and Default projects?',
        },
        handler: (args: CreateMemoryToolInput, userId: string, conversationId?: string, context?: ToolExecutionContext) =>
          this.memoryToolService.createUserMemory(args, userId, conversationId, context),
      },
      {
        schema: memoryToolSchemas.query_memory,
        handler: (args: unknown, userId: string, conversationId?: string, context?: ToolExecutionContext) =>
          this.memoryToolService.queryMemory(args, userId, conversationId, context),
      },
      {
        schema: memoryToolSchemas.search_memories,
        handler: (args: { query: string; maxResults?: number }, userId: string, conversationId?: string, context?: ToolExecutionContext) =>
          this.memoryToolService.searchUserMemories(args, userId, conversationId, context),
      },
      {
        schema: memoryToolSchemas.update_memory,
        handler: (args: { memoryId: string; content: string }, userId: string, conversationId?: string, context?: ToolExecutionContext) =>
          this.memoryToolService.updateUserMemory(args, userId, conversationId, context),
      },
      {
        schema: memoryToolSchemas.delete_memory,
        handler: (args: { memoryId: string }, userId: string, conversationId?: string, context?: ToolExecutionContext) =>
          this.memoryToolService.deleteUserMemory(args, userId, conversationId, context),
      },
    ];
  }
}
