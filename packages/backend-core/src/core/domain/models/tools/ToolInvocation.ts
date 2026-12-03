import type {
  ToolInvocationContentItem,
  ToolInvocationDisplayValue,
  ToolInvocationStatus,
} from '../messages/Message.js';

export type ToolInvocationProvider = string;

export interface ProviderToolCallRef {
  provider: ToolInvocationProvider;
  providerResponseId?: string | null;
  providerOutputItemId?: string | null;
  providerToolCallId?: string | null;
}

export interface ToolInvocation {
  id: string;
  runId: string;
  conversationId?: string | null;
  messageId?: string | null;
  contentItemId?: string | null;
  toolId: string;
  functionName: string;
  status: ToolInvocationStatus;
  displayArguments?: ToolInvocationDisplayValue;
  displayResult?: ToolInvocationDisplayValue;
  providerRefs?: ProviderToolCallRef[] | null;
  createdAt: Date;
  updatedAt: Date;
}

export type ToolInvocationUpsertInput = Omit<ToolInvocation, 'createdAt' | 'updatedAt'> & {
  createdAt?: Date;
  updatedAt?: Date;
};

export function toToolInvocationContentItem(invocation: ToolInvocation): ToolInvocationContentItem {
  return {
    type: 'tool_invocation',
    toolInvocationId: invocation.id,
    ...(invocation.contentItemId ? { contentItemId: invocation.contentItemId } : {}),
    toolId: invocation.toolId,
    functionName: invocation.functionName,
    status: invocation.status,
    ...(invocation.displayArguments ? { displayArguments: invocation.displayArguments } : {}),
    ...(invocation.displayResult ? { displayResult: invocation.displayResult } : {}),
  };
}