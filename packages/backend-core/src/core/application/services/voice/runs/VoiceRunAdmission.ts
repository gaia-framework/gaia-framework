import type { VoiceTaskIntent } from '../review/VoiceTaskIntentResolver.js';
import type { CreateVoiceRunRequest } from '../../../dtos/runs/CreateVoiceRunRequest.js';

export interface VoiceRunAdmission {
  /** Shadow results are diagnostic only. A handoff must make its own decision. */
  decideFirstTool?(input: CreateVoiceRunRequest, speech: string, evidenceId: string, signal: AbortSignal, mode?: 'shadow'):
    Promise<VoiceTaskIntent | undefined>;
  createVoiceRun(input: CreateVoiceRunRequest): Promise<{
    runId: string;
    conversationId: string;
    triggerMessageId: string;
    status: string;
  }>;
}
