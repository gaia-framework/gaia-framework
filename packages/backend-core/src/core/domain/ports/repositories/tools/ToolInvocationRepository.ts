import type { ToolInvocation, ToolInvocationUpsertInput } from '../../../models/tools/ToolInvocation.js';

export interface ToolInvocationRepository {
  upsert(invocation: ToolInvocationUpsertInput): Promise<ToolInvocation>;
  updateStatus?(runId: string, id: string, status: ToolInvocation['status']): Promise<ToolInvocation>;
  getById(id: string): Promise<ToolInvocation | null>;
  getByRunId(runId: string): Promise<ToolInvocation[]>;
  getCompletedResults(conversationId: string, runIds: string[], functionNames: string[]): Promise<ToolInvocation[]>;
  linkToMessageByRunId(runId: string, messageId: string): Promise<number>;
  pruneProviderRefsForTerminalRuns(cutoff: Date, limit: number): Promise<number>;
}
