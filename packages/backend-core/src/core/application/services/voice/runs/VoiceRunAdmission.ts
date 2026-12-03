import type { VoiceTaskIntent } from '../review/VoiceTaskIntentResolver.js';
import type { CreateVoiceRunRequest } from '../../../dtos/runs/CreateVoiceRunRequest.js';

export interface VoiceRunAdmission {
  decideFirstTool?(input: CreateVoiceRunRequest, speech: string, evidenceId: string, signal: AbortSignal):
    Promise<VoiceTaskIntent | undefined>;
  createVoiceRun(input: CreateVoiceRunRequest): Promise<{
    runId: string;
    conversationId: string;
    triggerMessageId: string;
    status: string;
  }>;
}
