import type { VoiceToolReceipt } from '../../models/voice/VoiceToolReceipt.js';
import type { ToolInvocationContentItem, ToolInvocationStatus } from '../../models/messages/Message.js';
import type { RunApprovalJsonValue } from '../../models/runs/RunApproval.js';

export interface RecordProviderToolInvocationInput {
  runId: string;
  userId?: string;
  conversationId?: string | null;
  provider: string;
  providerResponseId?: string | null;
  providerOutputItemId?: string | null;
  providerToolCallId: string;
  functionName: string;
  rawArguments?: RunApprovalJsonValue;
  status?: ToolInvocationStatus;
}

export interface UpdateProviderToolInvocationInput extends RecordProviderToolInvocationInput {
  status: ToolInvocationStatus;
  rawResult?: RunApprovalJsonValue;
}

export interface ToolInvocationService {
  recoverVoiceReceipts?(conversationId: string, authorizedRunIds: string[]): Promise<VoiceToolReceipt[]>;
  readVoiceEvidence?(item: ToolInvocationContentItem): string | undefined;
  readVoiceAnswer?(item: ToolInvocationContentItem): string | undefined;
  readVoiceReceipt?(item: ToolInvocationContentItem): VoiceToolReceipt | undefined;
  recordProviderToolInvocation(input: RecordProviderToolInvocationInput): Promise<ToolInvocationContentItem>;
  updateProviderToolInvocation(input: UpdateProviderToolInvocationInput): Promise<ToolInvocationContentItem>;
  pruneProviderRefsForTerminalRuns(cutoff: Date, limit: number): Promise<number>;
}
