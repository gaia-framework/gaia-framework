import { isTerminalReceipt } from '../domain/WorkflowRecovery.js';
import type { WorkflowRepository } from '../domain/WorkflowRepository.js';
import { terminal } from '../domain/WorkflowRepository.js';
import type { WorkflowStepExecutor } from './WorkflowStepExecutor.js';

export type TemporalAdvanceResult =
  { status: 'completed'; outcome: string } | { status: 'wait'; afterMs: number } | { status: 'terminal' };
export class TemporalProjectionActivities {
  constructor(
    private readonly repo: WorkflowRepository,
    private readonly steps: WorkflowStepExecutor,
  ) {}

  terminalReceipt(id: string) {
    return this.repo.terminalReceipt(id);
  }

  async repairTerminal(id: string, evidence: unknown) {
    if (!isTerminalReceipt(evidence) || evidence.executionId !== id) return false;
    return this.repo.repairTerminal(evidence);
  }

  hold(id: string, reason: string) {
    return this.repo.setRuntimeAttention(id, reason);
  }

  async loadPlan(id: string) {
    const snapshot = await this.repo.runtimeSnapshot(id, 'temporal');
    if (!snapshot) throw new Error('Unknown Temporal workflow execution');
    const plan = snapshot.version.definition;
    return {
      entry: plan.entry,
      edges: plan.edges.map(({ from, to, outcome }) => ({ from, to, outcome })),
      nodes: plan.nodes.map(({ id, kind }) => ({ id, kind })),
    };
  }

  async advance(id: string, nodeId: string, signal?: AbortSignal): Promise<TemporalAdvanceResult> {
    const snapshot = await this.repo.runtimeSnapshot(id, 'temporal');
    if (!snapshot) throw new Error('Unknown Temporal workflow execution');
    const prior = await this.repo.runtimeStep(id, nodeId);
    if (prior?.step.status === 'completed' && prior.outcome && prior.step.kind !== 'output')
      return { status: 'completed', outcome: prior.outcome };
    if (terminal(snapshot.execution.status)) return { status: 'terminal' };
    if (snapshot.execution.currentNodeId !== nodeId)
      throw new Error('Temporal workflow occurrence disagrees with the admitted plan');
    signal?.throwIfAborted();
    await this.steps.advanceTemporal(id, nodeId, signal);
    signal?.throwIfAborted();
    return this.recordedResult(id, nodeId);
  }

  private async recordedResult(id: string, nodeId: string): Promise<TemporalAdvanceResult> {
    const latest = await this.repo.runtimeSnapshot(id, 'temporal');
    const current = await this.repo.runtimeStep(id, nodeId);
    if (!latest || terminal(latest.execution.status)) return { status: 'terminal' };
    if (current?.step.status === 'completed' && current.outcome)
      return { status: 'completed', outcome: current.outcome };
    return this.waitForStep(current?.step, latest.execution.deadline);
  }

  private waitForStep(
    step: import('../domain/Workflow.js').WorkflowStep | undefined,
    deadline: string,
  ): TemporalAdvanceResult {
    const due = step?.dueAt;
    const delay = due ? Date.parse(due) - Date.now() : step?.kind === 'decision' ? 86400000 : 3000;
    return {
      status: 'wait',
      afterMs: Math.max(100, Math.min(delay, Date.parse(deadline) - Date.now(), 86400000)),
    };
  }

  async cancelExecution(id: string) {
    const snapshot = await this.repo.runtimeSnapshot(id, 'temporal');
    if (!snapshot || terminal(snapshot.execution.status)) return;
    await this.repo.command(snapshot.execution.userId, id, 'temporal:cancel', 'cancel', {});
    if (snapshot.execution.currentNodeId) await this.steps.advanceTemporal(id, snapshot.execution.currentNodeId);
    const latest = await this.repo.runtimeSnapshot(id, 'temporal');
    if (latest?.execution.status === 'cancelling') throw new Error('Outstanding effects are settling');
  }
}
