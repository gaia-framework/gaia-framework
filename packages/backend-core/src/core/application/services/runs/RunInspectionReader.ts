import type { RunVersions, TeamInspection, TeamTurnSummary } from '../../dtos/runs/RunInspectionDto.js';
import type { Run, RunStatus } from '../../../domain/models/runs/Run.js';
import type { ModelRequestUsage } from '../../../domain/models/runs/ModelRequestUsage.js';
import type { ToolInvocationStatus } from '../../../domain/models/messages/Message.js';
import type { RunApprovalStatus } from '../../../domain/models/runs/RunApproval.js';

/** Project only metadata. Never load message history, event payloads, tool arguments or results. */
export interface InspectionRecords {
  team?: TeamInspection;
  diagnostics?: import('../../dtos/runs/RunInspectionDto.js').RunDiagnostics;
  feedback?: import('../../dtos/runs/RunInspectionDto.js').RunFeedback;
  descendants?: Array<{
    id: string;
    parentRunId: string;
    createdAt: Date;
    completedAt?: Date;
    status: string;
    model?: string;
    reservations: InspectionRecords['reservations'];
  }>;
  partialTree?: boolean;
  run: Pick<Run, 'id' | 'status' | 'statusDetail' | 'origin' | 'createdAt' | 'completedAt'>;
  versions?: RunVersions;
  snapshot?: {
    model: string;
    admissionTraceId?: string;
    historyMessages?: number;
    availableTools?: number;
    memoryClaims?: number;
    scope?: 'default' | 'project-only';
  };
  continuation?: { compactions?: number; contextCountingSkips?: number };
  hasRetainedEvents: boolean;
  events: Array<{ type: string; createdAt: Date }>;
  tools: Array<{ createdAt: Date; functionName: string; status: ToolInvocationStatus }>;
  approvals: Array<{ createdAt: Date; status: RunApprovalStatus; decidedAt?: Date }>;
  children: Array<{ createdAt: Date; id: string; status: RunStatus; completedAt?: Date }>;
  reservations: Array<{
    createdAt: Date;
    actualUsage?: ModelRequestUsage;
    reservedCostMicroUnits?: number;
    estimatedCostMicroUnits?: number;
  }>;
  truncated: boolean;
}

export interface ConversationRecords {
  roots: Array<Pick<Run, 'id' | 'status' | 'createdAt' | 'completedAt'> & {
    model?: string;
    historyMessages?: number;
    inputContextTokens?: number;
    team?: TeamTurnSummary;
    versions?: RunVersions;
  }>;
  children: Array<{ id: string; rootRunId: string }>;
  tools: Array<{ runId: string; count: number }>;
  requests: Array<InspectionRecords['reservations'][number] & { runId: string; model?: string }>;
  partial: boolean;
  nextBefore?: string;
}

export interface RunInspectionReader {
  conversation?(userId: string, conversationId: string, before?: string): Promise<ConversationRecords | null>;
  saveFeedback?(userId: string, runId: string, feedback: import('../../dtos/runs/RunInspectionDto.js').RunFeedback): Promise<boolean>;
  read(userId: string, runId: string): Promise<InspectionRecords | null>;
}
