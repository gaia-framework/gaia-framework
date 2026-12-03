import type { VoiceFirstToolProposal } from '../../../models/voice/VoiceFirstToolProposal.js';
import type { VoiceToolOperationAuthority } from '../../repositories/voice/VoiceToolOperationRepository.js';

/** Validate accepted task authority. V2 operation admission is ordered atomically with task changes. */
export interface VoiceRunGuard {
  assertProposalCurrent?(authority: VoiceToolOperationAuthority, proposal: VoiceFirstToolProposal): Promise<void>;
  assertCurrent(
    runId: string,
    userId: string,
    options?: {
      wait?: boolean;
      signal?: AbortSignal;
      afterAdmission?: boolean;
      recordingApproval?: boolean
    }
  ): Promise<void>;
}
