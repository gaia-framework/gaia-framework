import type { Knex } from 'knex';
import type { TeamInspection } from '../../../../application/dtos/runs/RunInspectionDto.js';
import type { InspectionRecords } from '../../../../application/services/runs/RunInspectionReader.js';
import { inspectTeam, type AdmissionMetadata } from '../../../../application/services/runs/teamInspection.js';
import type { AgentTeam } from '../../../../domain/models/subagents/AgentTeam.js';
import { counter } from './inspectionFields.js';

const dimensions = [
  ['admissions', 'maxAdmissionsPolicy', 'admissionCount'],
  ['requests', 'maxRequests', 'modelRequestCount'],
  ['inputTokens', 'maxReservedInputTokens', 'reservedInputTokens', 'unknownInputRequests'],
  ['outputTokens', 'maxReservedOutputTokens', 'reservedOutputTokens'],
  ['costMicroUnits', 'maxReservedCostMicroUnits', 'reservedCostMicroUnits', 'unknownCostRequests'],
] as const;

function allowances(row?: Record<string, unknown>): TeamInspection['allowances'] {
  if (!row || row.legacyUsagePolicyUnknown) return [];

  return dimensions.flatMap(([resource, cap, consumed, unknown]) => {
    const limit = counter(row[cap]);
    const used = counter(row[consumed]);

    if (limit == null || used == null || (unknown && Number(row[unknown]) > 0)) return [];

    return [{ resource, limit, used, remaining: Math.max(0, limit - used) }];
  });
}

/** Project the bounded plan inside the same owner snapshot. Never follow links to messages or tool data. */
export async function readTeamInspection(db: Knex, userId: string, records: InspectionRecords) {
  const identity = { userId, rootRunId: records.run.id };
  const row = await db('subagent_boards').where(identity).first('data');
  if (!row) return;

  const board: AgentTeam & { observation?: { startedAt?: number; finishedAt?: number; admissions?: AdmissionMetadata[] } } = JSON.parse(row.data);
  const budget = await db('subagent_roots').where(identity).first();
  // An attempt only retains its last decision. Project the immutable events in board order.
  const events = await db('subagent_board_events').where(identity)
    .select('data').orderBy('sequence').limit(501);
  const reviews = events.slice(0, 500).flatMap(row => {
    const { taskKey, kind, actor, attempt, createdAt } = JSON.parse(row.data);
    if (!taskKey || !['accept', 'revise', 'block', 'abandon'].includes(kind)) return [];

    return [{ taskKey, decision: kind, actor, attempt, decidedAt: createdAt }];
  });

  const childIds = (records.descendants ?? []).map(child => child.id);
  const rows = await db('run_approval_requests').where({ userId }).whereIn('runId', childIds)
    .select('runId', 'createdAt', 'decidedAt', 'status')
    .orderBy('createdAt').orderBy('id').limit(501);

  return inspectTeam(board, records, {
    admissions: board.observation?.admissions,
    startedAt: board.observation?.startedAt,
    finishedAt: board.observation?.finishedAt,
    allowances: allowances(budget),
    reviews,
    partial: rows.length > 500 || events.length > 500,
    approvals: rows.slice(0, 500).map(item => ({
      runId: item.runId,
      status: item.status,
      createdAt: new Date(item.createdAt).getTime(),
      decidedAt: item.decidedAt == null ? undefined : new Date(item.decidedAt).getTime(),
    })),
  });
}
