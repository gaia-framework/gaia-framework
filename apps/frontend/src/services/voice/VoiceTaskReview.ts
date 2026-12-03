import type { RecoverRunResponse, RunChatService } from '../RunChatService';

type RunReviewPort = Pick<RunChatService, 'recoverRun' | 'approveRunApproval' | 'rejectRunApproval' | 'cancelRun'>
  & Partial<Pick<RunChatService, 'answerVoiceClarification'>>;

type Decision = 'approve' | 'reject';

type DecisionStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

interface PendingDecision {
  requestId: string;
  action: Decision
}

interface PendingAnswer {
  holdId: string;
  commandId: string;
  text: string;
  confirmed: boolean
}

/** Review only: ending or disposing the call never cancels its accepted Run. */
export class VoiceTaskReview {
  state?: RecoverRunResponse;
  error?: string;
  decision: Decision | null = null;
  cancelling = false;
  answering = false;
  answerSubmittedFor?: string;
  retryAnswerText?: string;
  private pendingAnswer?: PendingAnswer;
  private pending?: PendingDecision;
  private busy = false;
  private readonly abort = new AbortController();
  private reading?: Promise<boolean>;
  private readonly key: string;

  constructor(
    private readonly service: RunReviewPort,
    private readonly runId: string,
    private readonly conversationId: string,
    private readonly changed: () => void,
    private readonly store?: DecisionStore
  ) {
    this.key = `gaia.voice.approval.${runId}`;

    try {
      const answer = JSON.parse(store?.getItem(`${this.key}.clarification`) ?? 'null') as PendingAnswer | null;

      if (answer && typeof answer.holdId === 'string' && typeof answer.commandId === 'string'
        && typeof answer.text === 'string')
        this.pendingAnswer = answer;
    } catch { /* Invalid local data cannot authorize a task change. */ }

    const stored = store?.getItem(this.key);

    if (stored) {
      try {
        const value = JSON.parse(stored) as PendingDecision;

        if (typeof value.requestId === 'string' && (value.action === 'approve' || value.action === 'reject'))
          this.pending = value;
      } catch { /* An invalid marker cannot authorize a decision. */ }
    }
  }

  async refresh(fresh = false): Promise<boolean> {
    if (this.abort.signal.aborted)
      return false;

    if (this.reading) {
      if (!fresh)
        return this.reading;

      await this.reading;

      if (this.abort.signal.aborted)
        return false;
    }

    const reading = this.load();
    this.reading = reading;

    try {
      return await reading;
    }
    finally {
      if (this.reading === reading)
        this.reading = undefined;
    }
  }

  async decide(requestId: string, action: Decision): Promise<void> {
    if (this.abort.signal.aborted || this.busy || this.pending)
      return;

    const displayed = this.state?.snapshot.pendingApproval;

    if (!displayed || displayed.approvalRequestId !== requestId || displayed.status !== 'pending')
      return;

    this.busy = true;
    this.decision = action;
    this.notify();

    try {
      const fresh = await this.refresh(true);

      if (this.abort.signal.aborted)
        return;

      const current = this.state?.snapshot.pendingApproval;

      if (!fresh || JSON.stringify(displayed) !== JSON.stringify(current)) {
        this.error = 'This approval changed. Review the current request before deciding.';

        return;
      }

      // Persist before sending. A lost response must not make this request actionable after reload.
      const marker = { requestId, action };
      this.store?.setItem(this.key, JSON.stringify(marker));
      this.pending = marker;

      if (action === 'approve')
        await this.service.approveRunApproval(this.runId, requestId, { signal: this.abort.signal });
      else
        await this.service.rejectRunApproval(this.runId, requestId, { signal: this.abort.signal });

      await this.refresh(true);
    } catch {
      this.error = this.pending
        ? 'Decision delivery is unconfirmed. Waiting for the current task state; this decision will not be resent.'
        : 'Unable to verify the current approval. Try refreshing task status.';
    } finally {
      this.busy = false;
      this.decision = this.pending?.action ?? null;
      this.notify();
    }
  }

  async cancel(): Promise<void> {
    if (this.abort.signal.aborted || this.cancelling)
      return;

    this.cancelling = true;
    this.notify();

    try {
      await this.service.cancelRun(this.runId, { signal: this.abort.signal });
      await this.refresh(true);
    }
    catch {
      this.error = 'Task cancellation could not be confirmed. Refresh task status.';
    }
    finally {
      this.cancelling = false;
      this.notify();
    }
  }

  async answer(text: string): Promise<void> {
    const context = this.state?.snapshot.voiceContext;

    if (!context || !text.trim() || this.answering || this.answerSubmittedFor === context.holdId
      || this.abort.signal.aborted)
      return;

    if (!this.service.answerVoiceClarification) {
      this.error = 'Clarification is unavailable. Refresh this page.';
      this.notify();

      return;
    }

    this.answering = true;
    this.notify();

    try {
      const pending = this.pendingAnswer?.holdId === context.holdId ? this.pendingAnswer
        : {
          holdId: context.holdId,
          commandId: crypto.randomUUID(),
          text,
          confirmed: false
        };
      this.pendingAnswer = pending;
      this.store?.setItem(`${this.key}.clarification`, JSON.stringify(pending));

      await this.service.answerVoiceClarification(context, pending.text, pending.commandId, { signal: this.abort.signal });

      pending.confirmed = true;
      this.answerSubmittedFor = context.holdId;
      this.retryAnswerText = undefined;
      this.store?.setItem(`${this.key}.clarification`, JSON.stringify(pending));

      await this.refresh(true);
    } catch {
      this.retryAnswerText = this.pendingAnswer?.confirmed ? undefined : this.pendingAnswer?.text;
      this.error = this.pendingAnswer?.confirmed ? 'Answer submitted. Task status is temporarily unavailable.'
        : 'Answer delivery is unconfirmed. Retry uses the same answer and request ID.';
    }
    finally {
      this.answering = false;
      this.notify();
    }
  }

  dispose(): void {
    this.abort.abort();
  }

  private async load(): Promise<boolean> {
    try {
      const result = await this.service.recoverRun(this.runId, { signal: this.abort.signal });

      if (this.abort.signal.aborted)
        return false;

      if (result.run.id !== this.runId || result.snapshot.runId !== this.runId
        || result.run.conversationId !== this.conversationId || result.snapshot.conversationId !== this.conversationId) {
        throw new Error('Task identity changed');
      }

      if (!Number.isSafeInteger(result.snapshot.latestSequence)
        || result.snapshot.latestSequence < (this.state?.snapshot.latestSequence ?? 0))
        return false;

      const terminal = this.state && !['queued', 'running'].includes(this.state.run.status);

      if (terminal && ['queued', 'running'].includes(result.run.status))
        return false;

      this.state = result;

      if (this.pendingAnswer && this.pendingAnswer.holdId !== result.snapshot.voiceContext?.holdId) {
        this.store?.removeItem(`${this.key}.clarification`);
        this.pendingAnswer = undefined;
      }

      this.answerSubmittedFor = this.pendingAnswer?.confirmed ? this.pendingAnswer.holdId : undefined;
      this.retryAnswerText = this.pendingAnswer && !this.pendingAnswer.confirmed ? this.pendingAnswer.text : undefined;
      const approval = result.snapshot.pendingApproval;

      if (this.pending && (approval?.approvalRequestId !== this.pending.requestId || approval.status !== 'pending')) {
        this.store?.removeItem(this.key);
        this.pending = undefined;
      }

      if (!this.busy)
        this.decision = this.pending?.action ?? null;

      this.error = this.pending ? 'Waiting for confirmation of the submitted decision.' : undefined;
      this.notify();

      return true;
    } catch (error) {
      if (!this.abort.signal.aborted) {
        this.error = 'Task status is temporarily unavailable.';
        this.notify();
      }

      throw error;
    }
  }

  private notify(): void {
    if (!this.abort.signal.aborted)
      this.changed();
  }
}
