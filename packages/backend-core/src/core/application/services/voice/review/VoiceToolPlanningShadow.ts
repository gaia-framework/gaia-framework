import { randomUUID } from 'node:crypto';
import type { LoggerService } from '../../../../domain/ports/services/LoggerService.js';
import type { VoiceFirstToolProposal } from '../../../../domain/models/voice/VoiceFirstToolProposal.js';
import { voiceProposalHash } from '../../../../domain/models/voice/VoiceFirstToolProposal.js';
import type { VoiceDelegationSession } from '../tasks/VoiceDelegationSession.js';
import type { VoiceRunAdmission } from '../runs/VoiceRunAdmission.js';

const QUIET_MS = 400;
const SAMPLE_TTL_MS = 8_000;

type Selector = NonNullable<VoiceRunAdmission['decideFirstTool']>;
type Outcome = 'changed' | 'closed' | 'expired' | 'unavailable' | 'error' | 'late' | 'no_decision' | 'different' | 'match';

function fingerprint(proposal: VoiceFirstToolProposal): string {
  return voiceProposalHash([
    proposal.messageId, proposal.contextRevision, proposal.caption, proposal.sourceHash, proposal.contextHash,
    proposal.name, proposal.schemaHash, JSON.parse(proposal.arguments), proposal.receiptAnswersRequest === true
  ]);
}

/**
 * Sample at most the first spoken turn of a fresh call. No Run admission, task
 * dispatch, provider commentary or caller-visible events are available here.
 * Only a digest survives prediction, and it can never seed a real decision.
 */
export class VoiceToolPlanningShadow {
  private timer?: NodeJS.Timeout;
  private sealed = false;
  private active?: {
    revision: number;
    controller: AbortController;
    started: number;
    result?: { hash: string; ready: number };
  };

  constructor(
    private readonly select: Selector,
    private readonly logger: Pick<LoggerService, 'info'>
  ) {}

  observe(session: VoiceDelegationSession): void {
    if (this.active && this.active.revision !== session.contextRevision)
      this.finish('changed');

    if (this.sealed) return;
    clearTimeout(this.timer);

    const { identity, contextRevision } = session;
    const models = identity.backendModels;
    if (identity.epoch !== 1 || identity.delegationMode === 'responses' || !identity.tools?.length
      || models?.intent !== models?.run
      || (models?.intentReasoningEffort && models.intentReasoningEffort !== models.runReasoningEffort)) return;

    this.timer = setTimeout(() => {
      if (!this.sealed && session.contextRevision === contextRevision)
        void this.sample(session).catch(() => this.finish('error'));
    }, QUIET_MS).unref();
  }

  handoff(): void {
    if (!this.active) clearTimeout(this.timer);
    this.sealed = true;
  }

  close(): void {
    this.handoff();
    this.finish('closed');
  }

  compare(proposal: VoiceFirstToolProposal | undefined, modelStarted: number): void {
    const sample = this.active;
    if (!sample) return;
    if (!proposal) return this.finish('no_decision');
    if (!sample.result) return this.finish('late');

    try {
      this.finish(sample.result.hash === fingerprint(proposal) ? 'match' : 'different', modelStarted);
    } catch {
      this.finish('error');
    }
  }

  private async sample(session: VoiceDelegationSession): Promise<void> {
    const { identity, contextRevision } = session;
    const users = session.entries().filter(entry => entry.speaker === 'user');
    const entry = users[0];
    if (users.length !== 1 || entry.sessionId !== identity.sessionId || entry.epoch !== identity.epoch
      || entry.text.trim().length < 20) return;

    this.handoff();
    const controller = new AbortController();
    this.active = { revision: contextRevision, controller, started: performance.now() };
    this.timer = setTimeout(() => this.finish('expired'), SAMPLE_TTL_MS).unref();

    const intent = await this.select({
      userId: identity.userId, conversationId: identity.conversationId, sessionId: identity.sessionId,
      runId: randomUUID(), taskId: randomUUID(), triggerMessageId: entry.messageId,
      caption: { entryId: entry.id, revision: entry.revision }, contextRevision,
      model: identity.backendModels?.run, reasoningEffort: identity.backendModels?.runReasoningEffort,
      tools: identity.tools, supportsSubagents: identity.supportsSubagents === true
    }, entry.text, randomUUID(), controller.signal, 'shadow');

    if (controller.signal.aborted) return;
    if (session.contextRevision !== contextRevision) return this.finish('changed');
    if (!intent?.firstToolProposal) return this.finish('unavailable');

    this.active.result = { hash: fingerprint(intent.firstToolProposal), ready: performance.now() };
  }

  private finish(outcome: Outcome, modelStarted?: number): void {
    const sample = this.active;
    if (!sample) return;

    this.active = undefined;
    clearTimeout(this.timer);
    sample.controller.abort();

    try {
      // Positive lead means the prediction was ready before normal selection began.
      this.logger.info('Voice shadow planning', {
        outcome,
        elapsedMs: Math.round((sample.result?.ready ?? performance.now()) - sample.started),
        ...(modelStarted !== undefined && sample.result && {
          leadMs: Math.round(modelStarted - sample.result.ready)
        })
      });
    } catch {
      // Measurement failure must never interrupt the actual review.
    }
  }
}
