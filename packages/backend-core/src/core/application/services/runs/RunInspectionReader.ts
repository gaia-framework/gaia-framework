import type { Run, RunStatus } from '../../../domain/models/runs/Run.js';
import type { ModelRequestUsage } from '../../../domain/models/runs/ModelRequestUsage.js';
import type { ToolInvocationStatus } from '../../../domain/models/messages/Message.js';
import type { RunApprovalStatus } from '../../../domain/models/runs/RunApproval.js';

/** Project only metadata. Never load message history, event payloads, tool arguments or results. */
export interface InspectionRecords {
  run: Pick<Run, 'id' | 'status' | 'statusDetail' | 'origin' | 'createdAt' | 'completedAt'>;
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

export interface RunInspectionReader {
  read(userId: string, runId: string): Promise<InspectionRecords | null>;
}
