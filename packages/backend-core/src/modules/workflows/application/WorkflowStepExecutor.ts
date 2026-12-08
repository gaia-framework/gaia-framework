import { previewPlan } from '../domain/WorkflowInputPreview.js';
import { resolveWorkflowNode } from '../domain/WorkflowResourceBindings.js';
import type { WorkflowNode } from '../domain/Workflow.js';
import { type ChildPlan } from '../domain/WorkflowChildren.js';
import { completedOutput, nextNode, planNode, type NodePlan } from '../domain/WorkflowInterpreter.js';
import { withinBudget } from '../domain/WorkflowValidation.js';
import type { Settlement, WorkflowClaim, WorkflowRepository } from '../domain/WorkflowRepository.js';
import type {
  WorkflowExecutionTelemetry,
  WorkflowEffectCommand,
  WorkflowEffects,
  WorkflowEffectResult,
} from './WorkflowEffects.js';

function isExternalEffect(kind: WorkflowNode['kind']): kind is WorkflowEffectCommand['kind'] {
  return kind === 'agent' || kind === 'tool' || kind === 'device' || kind === 'notification';
}

const POLL_MS = 3000;
const stamp = (ms: number) => new Date(ms).toISOString();
export class WorkflowStepExecutor {
  constructor(
    private readonly repo: WorkflowRepository,
    private readonly effects: WorkflowEffects,
    private readonly telemetry?: WorkflowExecutionTelemetry,
  ) {}

  advanceNextNative(): Promise<boolean> {
    return this.advance('native');
  }

  advanceTemporal(executionId: string, nodeId: string, signal?: AbortSignal): Promise<boolean> {
    return this.advance('temporal', executionId, nodeId, signal);
  }

  private async advance(
    kind: 'native' | 'temporal',
    id?: string,
    nodeId?: string,
    signal?: AbortSignal,
  ): Promise<boolean> {
    const claim = await this.repo.claim(kind, id, nodeId);
    if (!claim) return false;
    const execute = () => this.executeClaim(claim, signal);
    return this.telemetry ? this.telemetry.step(claim, execute) : execute();
  }

  private async executeClaim(claim: WorkflowClaim, external?: AbortSignal): Promise<boolean> {
    const controller = new AbortController();
    const signal = external ? AbortSignal.any([external, controller.signal]) : controller.signal;
    const heartbeat = setInterval(() => {
      void this.repo
        .renew(claim)
        .then((held) => {
          if (!held) controller.abort();
        })
        .catch(() => controller.abort());
    }, 15_000);
    heartbeat.unref();
    try {
      const transition = await this.process(claim, signal);
      if (!transition || signal.aborted) return false;
      const accepted = await this.repo.settle(claim, transition);
      this.telemetry?.settled(claim, transition, accepted);
      return accepted;
    } finally {
      clearInterval(heartbeat);
    }
  }

  private command(
    c: WorkflowClaim,
    kind: WorkflowEffectCommand['kind'],
    input: Record<string, unknown>,
  ): WorkflowEffectCommand {
    return {
      kind,
      input,
      operationId: c.step.operationId,
      supersedesOccurrenceId: c.step.supersedesOccurrenceId ?? undefined,
      workflowRunId: c.execution.id,
      stepId: c.step.id,
      ownerId: c.execution.userId,
      projectId: c.execution.projectId ?? undefined,
      conversationId: c.execution.conversationId ?? undefined,
      contextScope: c.execution.contextScope,
    };
  }

  private next(c: WorkflowClaim, outcome: string, output: unknown): Settlement {
    if (!withinBudget(output)) return { kind: 'needs_attention', reason: 'workflow_output_exceeds_limit' };
    const next = nextNode(c.version.definition, c.step.nodeId, outcome);
    return next ? { kind: 'advance', outcome, next, output } : { kind: 'failed', reason: 'workflow_outcome_missing' };
  }

  private waiting(c: WorkflowClaim, at: number, extra: { reference?: string; dueAt?: string } = {}): Settlement {
    return { kind: 'wait', readyAt: stamp(Math.min(at, Date.parse(c.execution.deadline))), ...extra };
  }

  private retry(c: WorkflowClaim, reason: string): Settlement {
    const policy = c.version.definition.nodes.find((n) => n.id === c.step.nodeId)?.retry ?? {
      maxAttempts: 3,
      initialDelayMs: 1000,
      maxDelayMs: 30000,
    };
    const attempt = c.step.attempts + (c.step.effectPhase === 'unstarted' ? 1 : 0);
    if (attempt >= policy.maxAttempts)
      return { kind: 'failed', reason: 'workflow_retry_exhausted:' + reason.slice(0, 160) };
    const backoff = Math.min(policy.initialDelayMs * 2 ** Math.max(0, attempt - 1), policy.maxDelayMs ?? 900000);
    return {
      kind: 'retry',
      readyAt: stamp(Math.min(Date.now() + backoff, Date.parse(c.execution.deadline))),
      reason: reason.slice(0, 200),
    };
  }

  private effectOutcome(c: WorkflowClaim, result: WorkflowEffectResult): Settlement {
    switch (result.status) {
      case 'completed':
        return this.next(c, 'success', result.output ?? null);
      case 'retryable':
        return this.retry(c, result.code);
      case 'waiting':
        return this.waiting(c, Date.now() + POLL_MS, { reference: result.reference });
      case 'failed':
      case 'needs_attention':
        return { kind: result.status, reason: result.code.slice(0, 240) };
    }
  }

  private async effect(
    c: WorkflowClaim,
    p: Extract<NodePlan, { kind: 'effect' }>,
    signal: AbortSignal,
  ): Promise<Settlement | null> {
    const sent = c.step.effectPhase === 'dispatched';
    const command = this.command(c, p.effect, c.effectInput ?? p.input);
    if (!sent && !(await this.repo.beginEffect(c, command.input))) return null;
    if (signal.aborted) return null;
    try {
      const result = sent ? await this.effects.reconcile(command, signal) : await this.effects.execute(command, signal);
      return this.effectOutcome(c, result);
    } catch {
      // The external service may have committed. The original operation ID must be inspected.
      return this.waiting(c, Date.now() + POLL_MS, { reference: c.step.operationId });
    }
  }

  private async cancelOrExpire(c: WorkflowClaim, expired: boolean, signal: AbortSignal): Promise<Settlement> {
    const kind = c.step.kind;
    if (['forEach', 'parallel', 'subworkflow'].includes(kind))
      return this.join(c, { mode: 'all', members: [], maxConcurrency: 0 }, true);
    if (c.step.effectPhase === 'dispatched' && c.effectInput && isExternalEffect(kind)) {
      const command = this.command(c, kind, c.effectInput);
      try {
        await this.effects.cancel?.(command);
        const result = await this.effects.reconcile(command, signal);
        if (result.status === 'needs_attention') return { kind: 'needs_attention', reason: result.code };
        if (result.status === 'waiting')
          return { kind: 'wait', readyAt: stamp(Date.now() + POLL_MS), reference: result.reference };
        // The receipt belongs in the step even if cancellation overtook completion.
        if (result.status === 'completed' && !expired) return this.next(c, 'success', result.output ?? null);
      } catch {
        return { kind: 'needs_attention', reason: 'workflow_cancellation_outcome_unknown' };
      }
    }
    return expired ? { kind: 'failed', reason: 'workflow_deadline_elapsed' } : { kind: 'cancelled' };
  }

  private processDecision(c: WorkflowClaim, node: Extract<WorkflowNode, { kind: 'decision' }>): Settlement {
    if (c.command?.kind === 'signal')
      return this.next(c, String(c.command.payload.decision), { decision: c.command.payload.decision });
    const due = c.step.dueAt ?? (node.timeoutMs === undefined ? undefined : stamp(Date.now() + node.timeoutMs));
    if (due && Date.parse(due) <= Date.now()) return this.next(c, 'timeout', { decision: 'timeout' });
    return this.waiting(c, due ? Date.parse(due) : Date.parse(c.execution.deadline), due ? { dueAt: due } : {});
  }

  private async process(c: WorkflowClaim, signal: AbortSignal): Promise<Settlement | null> {
    const node = c.version.definition.nodes.find((n) => n.id === c.step.nodeId);
    if (!node) return { kind: 'failed', reason: 'workflow_node_missing' };
    if (c.command?.kind === 'resolve') {
      return c.command.payload.outcome === 'completed'
        ? this.next(c, 'success', c.command.payload.output ?? null)
        : { kind: 'failed', reason: 'workflow_effect_resolution_failed' };
    }
    if (c.execution.cancelRequested || Date.parse(c.execution.deadline) <= Date.now())
      return this.cancelOrExpire(c, !c.execution.cancelRequested, signal);
    if (node.kind === 'decision') {
      c.mappedInput = previewPlan({ kind: 'decision', prompt: node.prompt, timeoutMs: node.timeoutMs });
      return this.processDecision(c, node);
    }
    return this.evaluateNode(c, node, signal);
  }

  private async join(c: WorkflowClaim, plan: ChildPlan, cancelling: boolean): Promise<Settlement> {
    const state = await this.repo.syncChildren(c, plan, cancelling);
    switch (state.status) {
      case 'completed':
        return this.next(c, 'success', state.output);
      case 'failed':
        return { kind: 'failed', reason: state.reason };
      case 'cancelled':
        return { kind: 'cancelled' };
      case 'waiting':
        return { kind: 'wait', readyAt: stamp(Date.now() + 1000), reference: state.reference };
    }
  }

  private async evaluateNode(c: WorkflowClaim, node: WorkflowNode, signal: AbortSignal): Promise<Settlement | null> {
    let p: NodePlan;
    try {
      p = planNode(resolveWorkflowNode(node, c.version.resourceBindings), c.execution.input, c.outputs);
      if (c.step.mappedInput === undefined) c.mappedInput = previewPlan(p);
    } catch {
      return { kind: 'failed', reason: 'workflow_mapping_invalid' };
    }
    switch (p.kind) {
      case 'children':
        return this.join(c, p.plan, false);
      case 'advance':
        return this.next(c, p.outcome, p.output);
      case 'complete':
        try {
          return { kind: 'complete', output: completedOutput(c.version.definition, p.output) };
        } catch {
          return { kind: 'failed', reason: 'workflow_output_schema_mismatch' };
        }
      case 'effect':
        return this.effect(c, p, signal);
      case 'timer': {
        const due = c.step.dueAt ?? stamp(Date.now() + p.delayMs);
        return Date.parse(due) <= Date.now()
          ? this.next(c, 'success', null)
          : this.waiting(c, Date.parse(due), { dueAt: due });
      }
      case 'decision':
        throw new Error('Decision must be processed by its pending wait');
    }
  }
}
