import { readVoiceToolReceipt, type VoiceToolReceipt } from '../../../domain/models/voice/VoiceToolReceipt.js';
import { inject, injectable } from 'inversify';
import { buildToolInvocationId, buildToolInvocationContentItemId } from '../../../domain/services/tools/ToolInvocationIdentity.js';
import type { ToolInvocationContentItem, ToolInvocationDisplayValue } from '../../../domain/models/messages/Message.js';
import { toToolInvocationContentItem } from '../../../domain/models/tools/ToolInvocation.js';
import type { ToolInvocationRepository } from '../../../domain/ports/repositories/tools/ToolInvocationRepository.js';
import type {
  RecordProviderToolInvocationInput,
  ToolInvocationService,
  UpdateProviderToolInvocationInput,
} from '../../../domain/services/tools/ToolInvocationService.js';
import { ToolArgumentDisplayService } from '../../../domain/services/tools/ToolArgumentDisplayService.js';
import { ToolRegistry } from '../../ai/tools/registry/ToolRegistry.js';
import CoreTypes from '../../di/types.js';
import type { ContentMediaService } from '../../../domain/ports/services/media/ContentMediaService.js';

@injectable()
export class DefaultToolInvocationService implements ToolInvocationService {
  private readonly displayService = new ToolArgumentDisplayService();

  constructor(
    @inject(CoreTypes.ToolInvocationRepository)
    private readonly toolInvocationRepository: ToolInvocationRepository,
    @inject(CoreTypes.ToolRegistry)
    private readonly toolRegistry: ToolRegistry,
    @inject(CoreTypes.ContentMediaService)
    private readonly contentMediaService: ContentMediaService,
  ) {}

  readVoiceEvidence(item: ToolInvocationContentItem) {
    return this.toolRegistry.readVoiceEvidence(item);
  }

  readVoiceAnswer(item: ToolInvocationContentItem) {
    return this.toolRegistry.readVoiceAnswer(item);
  }

  readVoiceReceipt(item: ToolInvocationContentItem) {
    if (item.status !== 'completed' || !item.displayResult || item.displayResult.redactions?.length
      || item.displayResult.collapsed?.length) return undefined;

    const receipt = readVoiceToolReceipt(item.displayResult.value);
    if (!receipt) return undefined;

    const tool = this.toolRegistry.findToolForFunction(item.functionName);

    return tool && tool.id === item.toolId && this.toolRegistry.offersVoiceReceipt(item.functionName, tool) ? receipt : undefined;
  }

  async recoverVoiceReceipts(conversationId: string, authorizedRunIds: string[]): Promise<VoiceToolReceipt[]> {
    if (!authorizedRunIds.length) return [];

    const functions = [...this.toolRegistry.functionOwners()].flatMap(([name, owner]) =>
      this.toolRegistry.offersVoiceReceipt(name, owner) ? [name] : []);
    if (!functions.length) return [];

    const latest = new Map<string, VoiceToolReceipt>();
    for (let i = 0; i < authorizedRunIds.length; i += 200) {
      const results = await this.toolInvocationRepository.getCompletedResults(conversationId, authorizedRunIds.slice(i, i + 200), functions);
      for (const result of results) {
        const receipt = this.readVoiceReceipt(toToolInvocationContentItem(result));
        if (receipt && receipt.revision > (latest.get(receipt.resourceId)?.revision ?? 0))
          latest.set(receipt.resourceId, receipt);
      }
    }

    return [...latest.values()];
  }

  recordProviderToolInvocation(input: RecordProviderToolInvocationInput): Promise<ToolInvocationContentItem> {
    return this.upsertProviderToolInvocation(input);
  }

  updateProviderToolInvocation(input: UpdateProviderToolInvocationInput): Promise<ToolInvocationContentItem> {
    return this.upsertProviderToolInvocation(input);
  }

  pruneProviderRefsForTerminalRuns(cutoff: Date, limit: number): Promise<number> {
    return this.toolInvocationRepository.pruneProviderRefsForTerminalRuns(cutoff, limit);
  }

  private async upsertProviderToolInvocation(
    input: RecordProviderToolInvocationInput | UpdateProviderToolInvocationInput,
  ): Promise<ToolInvocationContentItem> {
    const toolInvocationId = buildToolInvocationId(input.runId, input.provider, input.providerToolCallId);
    const contentItemId = buildToolInvocationContentItemId(toolInvocationId);
    const tool = this.toolRegistry.findToolForFunction(input.functionName);
    const displayArguments = input.rawArguments === undefined
      ? undefined
      : await this.buildDisplayValue(input.functionName, input.rawArguments, {
        runId: input.runId,
        userId: input.userId,
        conversationId: input.conversationId,
        toolInvocationId,
        contentItemId,
      });
    const displayResult = 'rawResult' in input && input.rawResult !== undefined
      ? await this.buildDisplayValue(input.functionName, input.rawResult, {
        runId: input.runId,
        userId: input.userId,
        conversationId: input.conversationId,
        toolInvocationId,
        contentItemId,
      }, true)
      : undefined;

    const invocation = await this.toolInvocationRepository.upsert({
      id: toolInvocationId,
      runId: input.runId,
      conversationId: input.conversationId ?? null,
      contentItemId,
      toolId: tool?.id ?? 'unknown',
      functionName: input.functionName,
      status: input.status ?? 'started',
      ...(displayArguments ? { displayArguments } : {}),
      ...(displayResult ? { displayResult } : {}),
      providerRefs: [{
        provider: input.provider,
        providerResponseId: input.providerResponseId ?? null,
        providerOutputItemId: input.providerOutputItemId ?? null,
        providerToolCallId: input.providerToolCallId,
      }],
    });

    return toToolInvocationContentItem(invocation);
  }

  private async buildDisplayValue(
    functionName: string,
    value: unknown,
    context: {
      runId: string;
      userId?: string;
      conversationId?: string | null;
      toolInvocationId: string;
      contentItemId: string;
    },
    isResult = false,
  ): Promise<ToolInvocationDisplayValue> {
    const projector = isResult ? this.toolRegistry.getResultDisplayProjectorForFunction?.(functionName) : undefined;
    const displayValue = this.displayService.buildDisplayArguments({
      rawArguments: this.toJsonDisplayValue(projector ? projector(value) : value),
      displayPolicy: this.toolRegistry.getArgumentDisplayPolicyForFunction(functionName),
    });

    return await this.contentMediaService.storeDisplayMedia(displayValue, {
      userId: context.userId ?? 'unknown',
      conversationId: context.conversationId,
      runId: context.runId,
      scope: `tool-displays/${context.contentItemId}`,
      required: false,
    }) ?? displayValue;
  }

  private toJsonDisplayValue(value: unknown): any {
    if (value === undefined) {
      return null;
    }

    try {
      const serialized = JSON.stringify(value);
      return serialized === undefined ? null : JSON.parse(serialized);
    } catch {
      return String(value);
    }
  }
}
