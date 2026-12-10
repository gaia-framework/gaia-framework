import type { VoiceFirstToolProposal } from '../../../domain/models/voice/VoiceFirstToolProposal.js';
import type { Message } from '../../../domain/models/messages/Message.js';
import { Run } from "../../../domain/models/runs/Run.js";
import type { RunExecutionAuthority } from '../../../domain/models/runs/RunExecutionSettings.js';
import { StaleInterruptedRunQuery, type OwnedRunState, type RunDispatchStateUpdate } from "../../../domain/ports/repositories/runs/RunRepository.js";

export interface RunDao {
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
