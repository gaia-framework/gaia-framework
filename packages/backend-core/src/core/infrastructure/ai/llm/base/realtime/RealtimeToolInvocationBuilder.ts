import crypto from 'node:crypto';
import { ToolInvocationContentItem, ToolInvocationDisplayValue } from '../../../../../domain/models/messages/Message.js';
import type { PendingRunApproval } from '../../../../../domain/models/runs/RunApproval.js';
import { ToolArgumentDisplayService } from '../../../../../domain/services/tools/ToolArgumentDisplayService.js';
import { ToolRegistry } from '../../../tools/registry/ToolRegistry.js';

export class RealtimeToolInvocationBuilder {
  private readonly toolArgumentDisplayService = new ToolArgumentDisplayService();

  constructor(
    protected readonly providerId: string,
    private readonly toolRegistry: ToolRegistry,
  ) {
  }

  buildRealtimeToolInvocationContentItem(params: {
    responseId: string;
    providerOutputItemId?: string | null;
    providerToolCallId: string;
    functionName: string;
    rawArguments?: unknown;
    rawResult?: unknown;
    pendingApproval?: PendingRunApproval;
    status: ToolInvocationContentItem['status'];
  }): ToolInvocationContentItem {
    const toolInvocationId = this.buildStableId(
      'rt:tool_invocation',
      this.providerId,
      params.responseId,
      params.providerToolCallId,
    );
    const tool = this.toolRegistry.findToolForFunction(params.functionName);
    const displayArguments = params.rawArguments === undefined
      ? undefined
      : this.buildDisplayValue(params.functionName, params.rawArguments);
    const displayResult = params.rawResult === undefined
      ? undefined
      : this.buildDisplayValue(params.functionName, params.rawResult);

    return {
      type: 'tool_invocation',
      toolInvocationId,
      contentItemId: this.buildStableId('rt:content:tool_invocation', toolInvocationId),
      toolId: tool?.id ?? 'unknown',
      functionName: params.functionName,
      status: params.status,
      ...(displayArguments ? { displayArguments } : {}),
      ...(displayResult ? { displayResult } : {}),
      ...(params.pendingApproval ? { pendingApproval: params.pendingApproval } : {}),
    };
  }

  protected buildStableId(prefix: string, ...parts: Array<string | number | null | undefined>): string {
    const hash = crypto.createHash('sha256')
      .update(parts.map(part => part ?? '').join(':'))
      .digest('hex')
      .slice(0, 32);

    return `${prefix}:${hash}`;
  }

  private buildDisplayValue(functionName: string, value: unknown): ToolInvocationDisplayValue {
    return this.toolArgumentDisplayService.buildDisplayArguments({
      rawArguments: this.toJsonDisplayValue(value),
      displayPolicy: this.toolRegistry.getArgumentDisplayPolicyForFunction(functionName),
    });
  }

  private toJsonDisplayValue(value: unknown): any {
    if (typeof value === 'string') {
      try {
        return JSON.parse(value);
      } catch {
        return value;
      }
    }

    if (value === undefined) {
      return null;
    }

    try {
      const serialized = JSON.stringify(value);
      return serialized === undefined ? null : JSON.parse(serialized);
    } catch {
      return typeof value === 'bigint' ? value.toString() : '[Unserializable value]';
    }
  }

}
