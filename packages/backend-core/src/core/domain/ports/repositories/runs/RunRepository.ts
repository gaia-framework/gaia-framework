import type { VoiceFirstToolProposal } from '../../../models/voice/VoiceFirstToolProposal.js';
import type { Message } from '../../../models/messages/Message.js';
import { Run } from "../../../models/runs/Run.js";
import type { RunExecutionAuthority } from '../../../models/runs/RunExecutionSettings.js';

export interface StaleInterruptedRunQuery {
  updatedBefore: Date;
  limit: number;
  /** Candidate pages use unique ID order with a fixed startup cutoff. */
  after?: { id: string };
}

export interface RunDispatchStateUpdate {
  executionId?: string;
  clearDeferredStatus?: boolean;
  expectedUpdatedAt: Date;
}

export type OwnedRunState = Pick<Run, 'conversationId' | 'status' | 'statusDetail' | 'cancelRequestedAt'>;

export interface RunRepository {
  save(run: Run): Promise<Run>;
  saveWithVoiceProposal?(run: Run, sessionId: string, proposal: VoiceFirstToolProposal): Promise<Run>;
  /** Atomically admit a Run and persist or reuse its trigger message. */
  saveWithTrigger(run: Run, trigger: Message, captureOwnerTurn?: true): Promise<Message>;
  getById(runId: string): Promise<Run | null>;
  getRunState?(runId: string, userId: string): Promise<OwnedRunState | null>;
  update(run: Run, authority?: RunExecutionAuthority): Promise<Run>;
  recordDispatchState?(runId: string, update: RunDispatchStateUpdate): Promise<boolean>;
  resumeInterruptedRun?(runId: string, userId: string, expectedUpdatedAt: Date): Promise<Run | null>;
  listByConversation(conversationId: string, limit?: number, hasSubagents?: boolean, activeOnly?: boolean): Promise<Run[]>;
  listStaleInterruptedInMemoryRuns(query: StaleInterruptedRunQuery): Promise<Run[]>;
  failStaleInterruptedInMemoryRun(runId: string, updatedBefore: Date, errorMessage: string, failedAt: Date): Promise<Run | null>;
  deleteTerminalRunsOlderThan(cutoff: Date, limit: number): Promise<number>;
}
