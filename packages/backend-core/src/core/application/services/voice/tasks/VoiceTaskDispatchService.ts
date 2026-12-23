import { inject, injectable } from 'inversify';
import { randomUUID } from 'node:crypto';
import CoreTypes from '../../../../infrastructure/di/types.js';
import type { VoiceTaskDispatchRepository } from '../../../../domain/ports/repositories/voice/VoiceTaskDispatchRepository.js';
import type { VoiceDelegationRecord, VoiceIdentity } from '../../../../domain/models/voice/VoiceSession.js';
import type { VoiceRunAdmission } from '../runs/VoiceRunAdmission.js';
import { AppError } from '../../../../../shared/types/errorTypes.js';
import { classifyAIExecutionFailure } from '../../../../domain/errors/AIExecutionFailure.js';

@injectable()
export class VoiceTaskDispatchService {
  constructor(
    @inject(CoreTypes.VoiceTaskDispatchRepository) private readonly dispatches: VoiceTaskDispatchRepository,
    @inject(CoreTypes.VoiceRunAdmission) private readonly admission: VoiceRunAdmission
  ) { }

  async dispatch(identity: VoiceIdentity, delegationId: string): Promise<VoiceDelegationRecord | undefined> {
    const lease = await this.dispatches.claim(identity, delegationId, randomUUID(), Date.now());

    if (!lease)
      return undefined;

    let owned = true;
    const renewal = setInterval(() => {
      void this.dispatches.renew(lease, Date.now()).then(current => {
        owned = current;
      }).catch(() => {
        owned = false;
      });
    }, 15_000);
    renewal.unref();

    try {
      const record = lease.delegation;

      if (!record.triggerMessageId)
        throw new AppError(422, 'Voice task input is missing.', { code: 'voice_input_missing' });

      // The reserved Run ID and its GAIA execution snapshot are the retry boundary. Admission never
      // restarts a running/terminal Run or directly retries an uncertain tool operation.
      const context = record.requestContext;
      const utterances = context && context.instruction === record.acceptedInput
        ? context.evidence.filter(item => context.supportingEvidenceIds?.includes(item.id))
          .map(item => item.text.trim()).filter(Boolean)
        : [];
      const run = await this.admission.createVoiceRun({
        runId: record.runId,
        userId: lease.identity.userId,
        supportsSubagents: lease.identity.supportsSubagents === true,
        supportsAgentTeams: lease.identity.supportsAgentTeams === true,
        ...(lease.identity.backendModels?.run ? { model: lease.identity.backendModels.run } : {}),

        ...(lease.identity.backendModels?.runReasoningEffort
          ? { reasoningEffort: lease.identity.backendModels.runReasoningEffort } : {}),
        ...(record.firstToolProposal ? { firstToolProposal: record.firstToolProposal } : {}),
        ...(record.correctedToolAnswer ? { correctedToolAnswer: record.correctedToolAnswer } : {}),
        acceptedInput: record.acceptedInput,
        ...(utterances.length && utterances.join('\n') !== record.acceptedInput?.trim()
          ? { reviewedUtterances: utterances } : {}),
        requestMediaIds: record.requestContext?.mediaIds ?? record.requestSourceResolution?.mediaIds,
        conversationId: lease.identity.conversationId,
        triggerMessageId: record.triggerMessageId,
        sessionId: record.sessionId,
        taskId: record.taskId ?? record.id,
        contextRevision: record.contextRevision,
        taskRevision: record.taskRevision,
        reconcilesRunIds: record.reconcilesRunIds,
        tools: lease.tools
      });

      if (!owned)
        return undefined;

      return await this.dispatches.complete(
        lease,
        run.status === 'completed' ? 'completed'
          : ['failed', 'cancelled'].includes(run.status) ? 'failed' : 'dispatched'
      );
    } catch (error) {
      if (error instanceof AppError && error.code === 'voice_input_changed' && lease.delegation.firstToolProposal)
        return await this.dispatches.withdrawChangedCaption(lease);

      const code = classifyAIExecutionFailure(error).code;
      const terminal = lease.attempts >= 5 || error instanceof AppError && error.statusCode >= 400
        && error.statusCode < 500 && ![408, 409, 429].includes(error.statusCode);

      await this.dispatches.fail(lease, code, Date.now() + Math.min(60_000, 1000 * 2 ** lease.attempts), terminal);

      throw error;
    } finally {
      clearInterval(renewal);
    }
  }
}
