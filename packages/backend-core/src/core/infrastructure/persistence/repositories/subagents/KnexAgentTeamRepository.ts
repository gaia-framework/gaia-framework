import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import { inject, injectable, optional } from 'inversify';
import { attachKnowledge } from './TeamProjectKnowledge.js';
import { refreshClaims } from './TeamResourceLeases.js';
import { sampleTeamHealth } from './teamHealth.js';
import { TeamObserver } from './TeamObserver.js';
import type { MetricsService } from '../../../../domain/ports/metrics/MetricsService.js';
import CoreTypes from '../../../di/types.js';
import type { AgentTeamRepository, PresetMutation } from '../../../../domain/ports/repositories/subagents/AgentTeamRepository.js';
import { type AgentTeam, type TeamOperation, type TeamPreset, teamConflict, teamMissing } from '../../../../domain/models/subagents/AgentTeam.js';
import { decide, planTeam } from '../../../../domain/services/subagents/AgentTeamPlan.js';
import { exchangeNotes } from '../../../../domain/services/subagents/AgentTeamNotes.js';
import { publishArtifact } from '../../../../domain/services/subagents/TeamWorkspace.js';
import { loadBoard, receipt, reconcileBoard, replayTeam, saveBoard } from './agentTeamFinalization.js';

type Id = { userId: string; rootRunId: string };

/** Serialize changes with the same parent row that guards admission and finalization. */
async function lockParent(trx: Knex.Transaction, id: Id) {
  const where = { id: id.rootRunId, userId: id.userId };
  if (!await trx('runs').where(where).update({ status: trx.ref('status') })) teamMissing();
  return trx('runs').where(where).first('status', 'cancelRequestedAt', 'subagentId');
}

function parse<T>(row: { data: string }): T {
  return JSON.parse(row.data);
}

@injectable()
export class KnexAgentTeamRepository implements AgentTeamRepository {
  constructor(
    @inject(CoreTypes.KnexClient) private readonly db: Knex,
    @inject(CoreTypes.MetricsService) @optional() private readonly metrics?: MetricsService,
  ) {}

  async sampleHealth() {
    if (this.metrics?.isEnabled?.()) await sampleTeamHealth(this.db, this.metrics);
  }

  snapshot(userId: string, rootRunId: string) {
    return loadBoard(this.db, { userId, rootRunId });
  }

  async get(userId: string, rootRunId: string, seen = false) {
    const id = { userId, rootRunId };
    const snapshot = await this.snapshot(userId, rootRunId);
    if (!snapshot || !['active', 'sealed'].includes(snapshot.status)) return snapshot;

    if (!seen && !await this.needsRepair(rootRunId)) return snapshot;

    return this.db.transaction(async trx => {
      const parent = await lockParent(trx, id);
      const observer = new TeamObserver(this.db, this.metrics);
      const board = await reconcileBoard(trx, id, observer, parent.status);
      if (seen && board)
        await trx('subagent_boards').where(id).update({ seenRevision: board.revision, wakeRevision: null });
      return board;
    });
  }

  /** The dispatcher repairs missed terminal notifications, including sealed plans after a restart. */
  private repairs() {
    const settled = ['completed', 'failed', 'cancelled'];

    return this.db('subagent_boards as b')
      .join('runs as parent', 'parent.id', 'b.rootRunId')
      .whereIn('b.status', ['active', 'sealed'])
      .where(query => query.whereIn('parent.status', settled).orWhereExists(
        this.db('subagent_board_pending as p')
          .join('runs as child', 'child.id', 'p.childRunId')
          .where('p.rootRunId', this.db.ref('b.rootRunId'))
          .whereIn('child.status', settled)
          .select('p.childRunId'),
      ));
  }

  private async needsRepair(rootRunId: string) {
    return await this.repairs().where('b.rootRunId', rootRunId).first('b.rootRunId');
  }

  async reconcilePending(limit: number): Promise<AgentTeam[]> {
    const rows = await this.repairs().select('b.userId', 'b.rootRunId').limit(limit);
    const changed: AgentTeam[] = [];

    for (const { userId, rootRunId } of rows) {
      const id = { userId, rootRunId };
      const board = await this.db.transaction(async trx => {
        const parent = await lockParent(trx, id);
        const before = await trx('subagent_boards').where(id).first('revision');
        const result = await reconcileBoard(trx, id, new TeamObserver(this.db, this.metrics, true), parent.status);

        return result?.revision !== before?.revision ? result : undefined;
      });

      if (board) changed.push(board);
    }

    return changed;
  }

  async renewClaims() {
    await refreshClaims(this.db);
  }

  async deferDispatch(rootRunId: string, revision: number) {
    await this.db('subagent_boards').where({ rootRunId, revision, status: 'active' })
      .update({ dispatchRevision: revision, dispatchAfter: Date.now() + 3000 });
  }

  async dueBoards(limit: number) {
    return this.db('subagent_boards').whereNotNull('dispatchRevision')
      .where(q => q.whereNull('dispatchAfter').orWhere('dispatchAfter', '<=', Date.now()))
      .select('userId', 'rootRunId', 'dispatchRevision').orderBy('dispatchRevision').orderBy('rootRunId').limit(limit);
  }

  async acknowledgeDispatch(rootRunId: string, dispatchRevision: number) {
    await this.db('subagent_boards').where({ rootRunId, dispatchRevision }).where(q => q.whereNull('dispatchAfter').orWhere('dispatchAfter', '<=', Date.now())).update({ dispatchRevision: null, dispatchAfter: null });
  }

  async events(userId: string, rootRunId: string, after: number, limit: number) {
    const rows = await this.db('subagent_board_events').where({ rootRunId, userId })
      .where('sequence', '>', after).orderBy('sequence').limit(limit + 1);
    return {
      items: rows.slice(0, limit).map(parse),
      nextCursor: rows.length > limit ? Number(rows[limit - 1].sequence) : undefined,
    };
  }

  replay(op: TeamOperation) {
    return replayTeam(this.db, op.userId, op.rootRunId, op.idempotencyKey, op.hash);
  }

  async execute(op: TeamOperation) {
    const { userId, rootRunId } = op;
    const id = { userId, rootRunId };

    return this.db.transaction(async trx => {
      const parent = await lockParent(trx, id);
      const prior = await replayTeam(trx, userId, rootRunId, op.idempotencyKey, op.hash);
      if (prior !== undefined) return { result: prior };

      if (parent.subagentId || parent.cancelRequestedAt || !['running', 'queued'].includes(parent.status))
        teamConflict('The parent Run has ended.');

      const root = await trx('subagent_roots').where(id).first('admissionClosedAt');
      if (root?.admissionClosedAt) teamConflict('Team admissions have ended.');

      const observer = new TeamObserver(this.db, this.metrics);
      const board = await reconcileBoard(trx, id, observer, parent.status);
      if (board && board.status !== 'active') teamConflict('The plan has closed.');

      const commit = await this.apply(trx, op, observer, board);
      await receipt(trx, op, commit.result);
      return commit;
    });
  }

  private async apply(trx: Knex.Transaction, op: TeamOperation, observer: TeamObserver, existing?: AgentTeam) {
    const { userId, rootRunId, command, actor } = op;
    const id = { userId, rootRunId };
    const event = { actor, kind: command.kind };

    if (command.kind === 'plan' || command.kind === 'edit') {
      if (existing && actor !== 'owner' &&
          (existing.strategy === 'supervised' || existing.strictRoles ||
           command.tasks?.some(item => existing.tasks.some(prior => prior.key === item.key &&
             (prior.expectedResult || prior.resultSchema || prior.maxAttempts || prior.maxRequests || prior.requiredArtifacts?.length || prior.requiredFindings?.length ||
              prior.independentReview || prior.readResources?.length || prior.resources?.length)))))
        teamConflict('Only the owner can change protected task requirements.');
      const board = planTeam(rootRunId, command, existing);
      const knowledge = command.kind === 'plan' && op.knowledgeScope
        ? await attachKnowledge(trx, userId, board, op.knowledgeScope) : undefined;
      await saveBoard(trx, id, board, observer, event);
      if (knowledge) await trx('subagent_boards').where(id).update(knowledge);
      return { result: board, board };
    }

    const board = existing ?? teamMissing();
    if (command.kind === 'decide') {
      if (actor === 'scheduler' && board.strategy !== 'automatic')
        teamConflict('Automatic review was disabled before acceptance.');
      if (board.strategy === 'supervised' && actor !== 'owner') teamConflict('Waiting for owner review.');
      decide(board, command.key, command.decision);
      await saveBoard(trx, id, board, observer, {
        ...event, taskKey: command.key, kind: command.decision.decision, reason: command.decision.reason,
      });
      return { result: board, board };
    }

    if (command.kind === 'assign') return teamConflict('Use transactional subagent admission.');

    const now = new Date();
    if (command.kind === 'publish') {
      const artifact = publishArtifact(board, command, now);
      await saveBoard(trx, id, board, observer, { ...event, taskKey: artifact.taskKey });
      return { result: { key: artifact.key, version: artifact.version }, board };
    }
    const queued = command.kind === 'inbox'
      ? board.notes.filter(note => note.recipientRunId === command.runId && !note.deliveredAt)
      : [];
    const notes = exchangeNotes(board, command, randomUUID(), now);
    const delivered = queued.filter(note => note.deliveredAt);
    if (command.kind !== 'ack') observer.messages(trx, command.kind, delivered.map(note => now.getTime() - Date.parse(note.createdAt)));
    if (command.kind !== 'inbox' || delivered.length) {
      const source = board.tasks.find(task => task.attempts.at(-1)?.childRunId === command.runId);
      await saveBoard(trx, id, board, observer, { ...event, taskKey: source?.key });
    }
    return { result: notes, board };
  }

  async presets(userId: string): Promise<TeamPreset[]> {
    const rows = await this.db('subagent_presets').where({ userId }).orderBy('id');
    return rows.map(row => parse<TeamPreset>(row));
  }

  async changePreset(userId: string, key: string, hash: string, mutation: PresetMutation) {
    return this.db.transaction(async trx => {
      await trx('users').where({ id: userId }).update({ id: trx.ref('id') });
      const prior = await replayTeam(trx, userId, 'presets', key, hash);
      if (prior !== undefined) return prior as TeamPreset | null;

      const { preset, expectedRevision } = mutation;
      const id = mutation.id ?? randomUUID();
      const query = trx('subagent_presets').where({ userId, id });
      const revision = (expectedRevision ?? 0) + 1;
      const result = preset ? { ...preset, id, revision } : null;
      const values = { revision, data: JSON.stringify(result) };

      if (!mutation.id) {
        await trx('subagent_presets').insert({ userId, id, ...values });
      } else {
        const current = await query.clone().forUpdate().first('revision', 'data');
        if (!current) teamMissing();
        if (current.revision !== expectedRevision) teamConflict();
        if (!preset?.shareKnowledge || parse<TeamPreset>(current).projectId !== preset.projectId)
          await trx('subagent_boards').where({ userId, knowledgePreset: id })
            .update({ knowledgePreset: null, knowledgeProject: null, knowledgeAt: null });
        if (preset) await query.update(values);
        else await query.delete();
      }

      await trx('subagent_board_commands').insert({ userId, scope: 'presets', key, hash, response: values.data });
      return result;
    });
  }
}
