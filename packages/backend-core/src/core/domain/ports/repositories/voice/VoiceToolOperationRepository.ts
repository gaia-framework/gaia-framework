import type { VoiceFirstToolProposal } from '../../../models/voice/VoiceFirstToolProposal.js';

export interface VoiceToolOperation {
  id: string;
  sessionId: string;
  userId: string;
  runId: string;
  taskId: string;
  taskRevision: number;
  providerCallId: string;
  functionName: string;
  state: 'started' | 'completed' | 'uncertain' | 'not_executed';
}

export type VoiceToolOperationAuthority = Pick<VoiceToolOperation, 'sessionId' | 'taskId' | 'taskRevision' | 'userId' | 'runId'>;

/** The claim is written before invoking a tool. Expiry never authorizes another invocation. */
export interface VoiceToolOperationRepository {
  assertProposalCurrent(authority: VoiceToolOperationAuthority, proposal: VoiceFirstToolProposal): Promise<void>;
  claim(operation: VoiceToolOperation, proposal?: VoiceFirstToolProposal): Promise<boolean>;
  finish(id: string, state: 'completed' | 'uncertain' | 'not_executed'): Promise<void>;
  list(runId: string, userId: string): Promise<VoiceToolOperation[]>;
}
