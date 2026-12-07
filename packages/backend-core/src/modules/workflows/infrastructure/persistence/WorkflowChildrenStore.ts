import { workflowDatabaseTime } from './WorkflowClaims.js';
import { appendWorkflowEvent } from './WorkflowEventJournal.js';
import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import type { WorkflowExecution, WorkflowDefinition } from '../../domain/Workflow.js';
import type { WorkflowClaim } from '../../domain/WorkflowRepository.js';
import { terminal } from '../../domain/WorkflowRepository.js';
import { childLimits, type ChildPlan, type ChildProgress } from '../../domain/WorkflowChildren.js';
import { matchesSchema } from '../../domain/WorkflowInterpreter.js';
import { clock, digest, versionRow, type ExecutionRow, type VersionRow } from './WorkflowRows.js';
import { withinBudget } from '../../domain/WorkflowValidation.js';

type Member = ChildPlan['members'][number];
type ChildRow = Pick<
  ExecutionRow,
  'id' | 'status' | 'branchKey' | 'output' | 'updatedAt' | 'cancelRequested' | 'parentStepId'
>;
type InsertExecution = (
  trx: Knex.Transaction,
  run: WorkflowExecution,
  definition: WorkflowDefinition,
  key: string,
  hash: string,
) => Promise<void>;
type JoinDecision = { type: 'drain'; result: ChildProgress } | { type: 'wait' } | { type: 'admit'; members: Member[] };
const active = (row: ChildRow) => !terminal(row.status);
function resultFor(plan: ChildPlan, rows: ChildRow[], winner: ChildRow | undefined): ChildProgress {
  if (plan.mode === 'any')
    return winner
      ? { status: 'completed', output: { branchId: winner.branchKey, output: JSON.parse(winner.output ?? 'null') } }
      : { status: 'failed', reason: 'workflow_children_failed' };
  const byKey = new Map(rows.map((r) => [r.branchKey, r]));
  const outputs = plan.members.map((m) => JSON.parse(byKey.get(m.key)?.output ?? 'null'));
  return { status: 'completed', output: plan.mode === 'single' ? outputs[0] : outputs };
}
function joinDecision(plan: ChildPlan, rows: ChildRow[], winner: ChildRow | undefined, stop: boolean): JoinDecision {
  if (stop) return { type: 'drain', result: { status: 'cancelled' } };
  if (plan.mode === 'any' && winner) return { type: 'drain', result: resultFor(plan, rows, winner) };
  if (plan.mode !== 'any' && rows.some((r) => r.status === 'failed' || r.status === 'cancelled'))
    return { type: 'drain', result: { status: 'failed', reason: 'workflow_child_failed' } };
  const live = rows.filter(active);
  const admitted = new Set(rows.map((r) => r.branchKey));
  const available = plan.maxConcurrency - live.length;
  const members = plan.members.filter((m) => !admitted.has(m.key)).slice(0, Math.max(0, available));
  if (members.length) return { type: 'admit', members };
  if (live.length) return { type: 'wait' };
  return { type: 'drain', result: resultFor(plan, rows, winner) };
}
async function childVersion(trx: Knex.Transaction, c: WorkflowClaim, member: Member) {
  const target = await trx('workflows')
    .where({ id: member.workflowId, userId: c.execution.userId, status: 'active' })
    .first('projectId');
  if (!target || target.projectId !== c.execution.projectId) return null;
  const row = await trx<VersionRow>('workflow_versions')
    .where({ workflowId: member.workflowId, version: member.version })
    .first();
  return row ? versionRow(row) : null;
}
async function targetsForBatch(trx: Knex.Transaction, c: WorkflowClaim, members: Member[]) {
  const targets = [];
  for (const member of members) {
    const version = await childVersion(trx, c, member);
    if (!version || !withinBudget(member.input) || !matchesSchema(version.definition.inputSchema, member.input))
      return null;
    targets.push({ member, version });
  }
  return targets;
}
async function cancelChild(trx: Knex.Transaction, id: string) {
  const table = 'workflow_executions';
  const run = await trx<ExecutionRow>(table).where({ id }).forUpdate().first();
  if (!run || terminal(run.status)) return;
  const now = clock();
  let commandId: string;
  if (run.cancelRequested) {
    // Repair an older parent cancellation that was committed without a wake event.
    const command = await trx('workflow_commands')
      .where({ executionId: id, kind: 'cancel', key: 'parent:cancel' })
      .whereNull('handledAt')
      .first('id');
    if (!command || (await trx('workflow_events').where({ executionId: id, type: 'command.cancel' }).first('sequence')))
      return;
    commandId = command.id;
  } else {
    commandId = randomUUID();
    await trx('workflow_commands').insert({
      id: commandId,
      executionId: id,
      kind: 'cancel',
      key: 'parent:cancel:' + commandId,
      hash: digest({ kind: 'cancel', payload: {} }),
      payload: '{}',
      createdAt: now,
    });
    await trx(table)
      .where({ id })
      .update({ cancelRequested: true, status: 'cancelling', readyAt: workflowDatabaseTime(trx), updatedAt: now });
  }
  await appendWorkflowEvent(
    trx,
    run,
    'command.cancel',
    null,
    { commandId, parentExecutionId: run.parentExecutionId },
    now,
  );
}

async function drain(trx: Knex.Transaction, rows: ChildRow[], result: ChildProgress): Promise<ChildProgress> {
  const live = rows.filter(active);
  if (!live.length) return result;
  for (const row of live) await cancelChild(trx, row.id);
  return { status: 'waiting', reference: live[0].id };
}
export class WorkflowChildrenStore {
  constructor(private readonly insert: InsertExecution) {}

  async sync(trx: Knex.Transaction, c: WorkflowClaim, plan: ChildPlan, stop: boolean): Promise<ChildProgress> {
    const rows = await trx<ChildRow>('workflow_executions')
      .where({ parentStepId: c.step.id })
      .select('id', 'status', 'branchKey', 'output', 'updatedAt', 'cancelRequested')
      .orderBy('updatedAt')
      .orderBy('branchKey');
    const winner = plan.mode === 'any' ? await this.winner(trx, c.step.id, rows) : undefined;
    const decision = joinDecision(plan, rows, winner, stop);
    if (decision.type === 'drain') return drain(trx, rows, decision.result);
    if (decision.type === 'wait') return { status: 'waiting', reference: rows.find(active)?.id };
    const targets = await targetsForBatch(trx, c, decision.members);
    if (!targets) return drain(trx, rows, { status: 'failed', reason: 'workflow_child_target_unavailable' });
    const parent = c.execution;
    const root = parent.rootExecutionId ?? parent.id;
    const depth = (parent.depth ?? 0) + 1;
    if (depth > childLimits.depth) return drain(trx, rows, { status: 'failed', reason: 'workflow_depth_exceeded' });
    const reserved = await trx('workflow_executions')
      .where({ id: root })
      .where('descendantsAdmitted', '<=', childLimits.descendants - targets.length)
      .increment('descendantsAdmitted', targets.length);
    if (!reserved) return drain(trx, rows, { status: 'failed', reason: 'workflow_descendant_limit' });
    let first: string | undefined;
    for (const { member, version } of targets) {
      const now = clock();
      const key = 'child:' + c.step.id + ':' + member.key;
      const child: WorkflowExecution = {
        ...parent,
        id: randomUUID(),
        binding: undefined,
        parentExecutionId: parent.id,
        parentStepId: c.step.id,
        branchKey: member.key,
        rootExecutionId: root,
        depth,
        workflowId: member.workflowId,
        version: member.version,
        input: member.input,
        output: null,
        currentNodeId: version.definition.entry,
        cancelRequested: false,
        status: 'pending',
        reason: null,
        createdAt: now,
        updatedAt: now,
        sequence: 1,
      };
      await this.insert(trx, child, version.definition, key, digest(member));
      first ??= child.id;
    }
    return { status: 'waiting', reference: first };
  }

  private async winner(trx: Knex.Transaction, stepId: string, rows: ChildRow[]): Promise<ChildRow | undefined> {
    const saved = await trx('workflow_steps').where({ id: stepId }).first('winnerKey');
    if (saved?.winnerKey) return rows.find((r) => r.branchKey === saved.winnerKey);
    const completed = rows.find((r) => r.status === 'completed');
    if (completed) await trx('workflow_steps').where({ id: stepId }).update({ winnerKey: completed.branchKey });
    return completed;
  }
}
