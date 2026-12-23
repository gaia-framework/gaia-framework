import { AgentTeamsService } from './AgentTeamsService';
import type { TeamSummary, Conversation, GaiaFrameworkClient, MessageContentInput, RunDto, SubagentDto } from '@gaia-framework/browser-sdk';
import { ApiClientError } from '@gaia-framework/browser-sdk';
import { PendingSubagentFollowUps, type SubagentFollowUpScope } from './PendingSubagentFollowUps';

export const SUBAGENT_ACTIVITY_EVENT = 'gaia:subagent-activity';

export interface SubagentApprovalReceipt {
  runId: string;
  requestId: string;
  decision: 'approve' | 'reject';
  toolIdentities: string[];
}

export class SubagentCurrentWorkChangedError extends Error {
  constructor() {
    super("The subagent's current work changed. Review its current activity before stopping.");
    this.name = 'SubagentCurrentWorkChangedError';
  }
}

export class SubagentFollowUpPendingError extends Error {
  constructor() {
    super('An earlier follow-up has not been confirmed. Retry the original assignment before sending another.');
    this.name = 'SubagentFollowUpPendingError';
  }
}

export class SubagentsService {
  readonly teams: AgentTeamsService;
  private readonly pendingFollowUps: PendingSubagentFollowUps;
  private readonly approvalReceipts = new Map<string, SubagentApprovalReceipt>();

  constructor(private readonly client: GaiaFrameworkClient, followUpScope?: SubagentFollowUpScope) {
    this.teams = new AgentTeamsService(client.agentTeams, followUpScope);
    this.pendingFollowUps = new PendingSubagentFollowUps(followUpScope);
  }

  async listParentRuns(conversationId: string, signal?: AbortSignal) {
    // Filter before the limit so ordinary chat history does not trigger worker queries.
    const runs = await this.client.runs.listRuns(conversationId, { limit: 200, hasSubagents: true, signal });
    return runs.filter(run => run.conversationId === conversationId && !run.subagentId && !run.parentRunId);
  }

  /** Discover external tasks too, including a root that has not delegated yet. */
  async findActiveParentRun(conversationId: string, preferredRunId?: string, signal?: AbortSignal): Promise<RunDto | undefined> {
    const runs = await this.client.runs.listRuns(conversationId, { limit: 200, signal });
    const active = runs.filter(run => isActiveParentRun(run, conversationId));
    const candidate = active.find(run => run.id === preferredRunId) ?? active[0];
    if (!candidate || !await this.isDelegationEnabled(conversationId, signal)) return undefined;
    const current = await this.client.runs.getRun(candidate.id, { signal });
    return current.id === candidate.id && isActiveParentRun(current, conversationId) ? current : undefined;
  }

  private async isDelegationEnabled(conversationId: string, signal?: AbortSignal): Promise<boolean> {
    const conversation: Conversation = await this.client.conversations.getConversationById(conversationId, { signal });
    if (conversation.id !== conversationId) return false;
    if (conversation.delegation?.enabled !== undefined) return conversation.delegation.enabled === true;
    if (!conversation.assistantId) return false;
    const assistant = await this.client.assistants.getAssistant(conversation.assistantId, { signal });
    return assistant.id === conversation.assistantId && assistant.delegation?.enabled === true;
  }

  getParentRun(id: string, signal?: AbortSignal) {
    return this.client.runs.getRun(id, { signal });
  }

  async listSubagents(parentRunId: string, signal?: AbortSignal, onSummary?: (summary: { team?: TeamSummary; teamMode?: boolean }) => void) {
    const subagents: SubagentDto[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.client.subagents.listSubagents(parentRunId, { cursor, limit: 100, signal }); // NOSONAR -- each page needs the cursor returned by the previous request.
      if (!cursor) onSummary?.({ team: page.team, teamMode: page.teamMode });
      subagents.push(...page.subagents);
      cursor = page.nextCursor;
    } while (cursor);

    // Recheck only acknowledged Runs: an older overview must not restore their approval badge.
    let next = 0;
    const refreshAcknowledged = async () => {
      while (next < subagents.length && !signal?.aborted) {
        const index = next++;
        const worker = subagents[index];
        const runId = worker.currentRunId || worker.latestRunId;
        if (!runId || !this.getApprovalReceipt(runId)) continue;

        try {
          const recovery = await this.recoverRun(runId, signal);
          if (recovery.runId !== runId) continue;
          const acknowledged = recovery.pendingApproval?.status === 'pending'
            && !!this.getApprovalReceipt(runId, recovery.pendingApproval.approvalRequestId);
          const detail = recovery.statusDetail === 'waiting_for_approval'
            && (acknowledged || recovery.pendingApproval?.status !== 'pending') ? undefined : recovery.statusDetail;
          subagents[index] = worker.currentRunId
            ? { ...worker, currentRunStatus: recovery.status, currentRunStatusDetail: detail }
            : { ...worker, latestRunStatus: recovery.status, latestRunStatusDetail: detail };
        } catch {
          // Keep the canonical overview if a fresh request cannot be verified.
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, subagents.length) }, refreshAcknowledged));
    return subagents;
  }

  getSubagent(id: string, signal?: AbortSignal) {
    return this.client.subagents.getSubagent(id, { signal });
  }

  async listRuns(id: string, signal?: AbortSignal) {
    const runs = [];
    let cursor: string | undefined;
    do {
      const page = await this.client.subagents.listRuns(id, { cursor, limit: 100, signal }); // NOSONAR -- each page needs the cursor returned by the previous request.
      runs.push(...page.runs);
      cursor = page.nextCursor;
    } while (cursor);
    return runs;
  }

  getPendingFollowUp(id: string) {
    return this.pendingFollowUps.peek(id);
  }

  async followUp(
    id: string,
    content: MessageContentInput[],
    idempotencyKey: string,
    parentRunId: string
  ) {
    const fingerprint = JSON.stringify({ content, parentRunId });
    const pending = this.pendingFollowUps.get(id);

    if (pending && pending.fingerprint !== fingerprint)
      throw new SubagentFollowUpPendingError();

    const operation = pending?.fingerprint === fingerprint ? pending : {
      text: content.flatMap(item => item.type === 'text' ? [item.text] : []).join('\n\n'),
      key: idempotencyKey,
      parentRunId,
      content: structuredClone(content),
      fingerprint,
    };
    const dispatchReceipt = this.pendingFollowUps.set(id, operation);

    try {
      const run = await this.client.subagents.createRun(
        id,
        { content: operation.content, parentRunId: operation.parentRunId },
        { idempotencyKey: operation.key }
      );

      if (this.pendingFollowUps.get(id) === operation)
        this.pendingFollowUps.delete(id);

      return run;
    } catch (error) {
      // A rejected replay cannot disprove an earlier admission whose response was lost.
      if (
        !pending
        && error instanceof ApiClientError
        && error.status !== undefined
        && error.retryable !== true
        && error.status >= 400
        && error.status < 500
        && (
          ![408, 409, 429].includes(error.status)
          || ['parent_run_closed', 'subagent_parent_closed'].includes(error.code ?? '')
        )
        && this.pendingFollowUps.get(id) === operation
      )
        this.pendingFollowUps.delete(id, dispatchReceipt);

      throw error;
    }
  }

  /** Replay the original request; never convert recovery into a new-parent assignment. */
  async recoverPendingFollowUp(id: string) {
    const pending = this.pendingFollowUps.get(id);

    if (!pending)
      return Promise.resolve(undefined);

    return this.followUp(id, pending.content, pending.key, pending.parentRunId);
  }

  close(id: string) {
    return this.client.subagents.closeSubagent(id);
  }

  async stopCurrentWork(id: string, expectedRunId: string) {
    const current = await this.client.subagents.getSubagent(id);
    if (current.currentRunId !== expectedRunId) throw new SubagentCurrentWorkChangedError();
    return this.client.runs.cancelRun(expectedRunId);
  }

  recoverRun(runId: string, signal?: AbortSignal) {
    return this.client.runs.getRunRecovery(runId, { signal });
  }

  watchRun(runId: string, after: number, onChange: () => void, signal: AbortSignal) {
    return this.client.runs.streamRunEvents(runId, {
      onEvent: event => {
        if (event.startsWith('run.') || event.startsWith('approval.') || event === 'message.completed' || event === 'subagent.progress') onChange();
      },
    }, { after, signal });
  }

  getApprovalReceipt(runId: string, requestId?: string) {
    if (requestId) return this.approvalReceipts.get(JSON.stringify([runId, requestId]));
    let latest: SubagentApprovalReceipt | undefined;
    for (const receipt of this.approvalReceipts.values()) if (receipt.runId === runId) latest = receipt;
    return latest;
  }

  async decideApproval(runId: string, approvalRequestId: string, decision: 'approve' | 'reject', toolIdentities: string[] = []) {
    const accepted = this.getApprovalReceipt(runId, approvalRequestId);
    if (accepted) {
      if (accepted.decision !== decision) throw new Error('A decision is already recorded for this request. Refresh its current activity.');
      return accepted;
    }

    // Recheck the exact child run before deciding; a stale card must not approve a newer checkpoint.
    const recovery = await this.client.runs.getRunRecovery(runId);
    if (recovery.pendingApproval?.status !== 'pending'
      || recovery.pendingApproval.approvalRequestId !== approvalRequestId) {
      throw new Error('This approval has changed. Refresh the worker to review its current request.');
    }
    if (decision === 'approve') await this.client.runs.approveRunApproval(runId, approvalRequestId);
    else await this.client.runs.rejectRunApproval(runId, approvalRequestId);

    const receipt = { runId, requestId: approvalRequestId, decision, toolIdentities: [...new Set(toolIdentities)] };
    this.approvalReceipts.set(JSON.stringify([runId, approvalRequestId]), receipt);
    // Keep recent navigation receipts bounded and memory-only in the authenticated app service.
    const oldest = this.approvalReceipts.keys().next().value;
    if (this.approvalReceipts.size > 512 && oldest) this.approvalReceipts.delete(oldest);
    return receipt;
  }
}

function isActiveParentRun(run: RunDto, conversationId: string): boolean {
  return run.conversationId === conversationId && !run.parentRunId && !run.subagentId
    && (!run.rootRunId || run.rootRunId === run.id) && ['queued', 'running'].includes(run.status)
    && run.statusDetail !== 'cancelling' && !run.completedAt
    && !('cancelRequestedAt' in run && run.cancelRequestedAt);
}
