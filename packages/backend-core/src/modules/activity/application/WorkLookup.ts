import { createHash, randomUUID } from 'node:crypto';
import type {
  RunWorkReader,
  WorkRequest,
  WorkRun,
} from '../../../core/application/services/runs/RunWorkReader.js';
import type { InsightService } from '../../proactive-intelligence/application/InsightService.js';
import type { DelegationService } from '../../delegation/application/DelegationService.js';
import type { Destination } from '../../delegation/application/continuity/Contract.js';
import { matches, type Repository } from '../../delegation/application/continuity/Repository.js';
import type { Activity, Row } from './Activity.js';
import { WorkMatches, type Candidate, type WorkQuery } from './WorkMatches.js';

export interface WorkReceipt {
  key: string;
  revision: number;
  updatedAt?: string;
  expires: number;
}
export interface References {
  remember(owner: string, binding: string, id: string, value: WorkReceipt, now: number): Promise<void>;
  recall(owner: string, binding: string, id: string, now: number): Promise<WorkReceipt | undefined>;
}

type Origin = Omit<WorkRequest, 'completedSince'>;
type Access = Pick<DelegationService, 'authorized' | 'settings'>;

function activityItem(r: Row): Candidate {
  return {
    type: r.source === 'delegation' ? 'assignment' : r.source,
    id: r.sourceId,
    title: r.title,
    status: r.status,
    summary: r.detail,
    updatedAt: r.updatedAt,
    revision: r.revision,
    needsDecision: r.needsYou,
    conversationId: r.conversationId,
    done: r.done,
    total: r.total,
  };
}

function runItem(r: WorkRun): Candidate {
  const status = r.statusDetail || r.status;
  return {
    type: 'run',
    id: r.id,
    title: r.title,
    status,
    updatedAt: new Date(r.updatedAt).toISOString(),
    summary: 'Chat run ' + status.replaceAll('_', ' ') + '. This does not verify any external action.',
    needsDecision: status === 'waiting_for_approval',
    revision: 0,
    conversationId: r.conversationId,
    sameCall: r.sameCall,
  };
}

export class WorkLookup {
  constructor(
    private readonly activity: Pick<Activity, 'highlights'>,
    private readonly runs: Pick<RunWorkReader, 'interactive'>,
    private readonly objectives: Pick<Repository, 'read'>,
    private readonly insights: Pick<InsightService, 'briefingItems'>,
    private readonly access: Access,
    private readonly references: References,
    private readonly clock = Date.now,
  ) {}

  private async binding(owner: string, origin: Origin) {
    const settings = await this.access.settings(owner);
    if (!settings.context) return;
    const { conversationId, projectId, assistantId } = origin;
    return createHash('sha256')
      .update(
        JSON.stringify([
          'find_work:v1',
          owner,
          conversationId,
          projectId,
          assistantId,
          settings.policyRevision,
        ]),
      )
      .digest('hex');
  }

  private async collect(owner: string, scope: Destination, req: WorkRequest, result: WorkMatches) {
    const partial: string[] = [];
    const read = async (name: string, source: () => Promise<void>) => {
      try {
        await source();
      } catch {
        partial.push(name);
      }
    };
    await Promise.all([
      read('activity', async () => {
        const aliases = new Map<string, string[]>();
        const page = await this.activity.highlights(
          owner,
          (row) => {
            if (matches(scope, row)) result.consider(activityItem(row), aliases.get(row.id));
            aliases.delete(row.id);
            return false;
          },
          (a) => {
            if (matches(scope, a))
              aliases.set(
                a.id,
                a.steps.map((s) => s.label),
              );
          },
        );
        partial.push(...page.partial);
      }),
      read('run', async () => {
        for await (const batch of this.runs.interactive(owner, req))
          for (const run of batch) result.consider(runItem(run));
      }),
      read('objective', async () => {
        const data = await this.objectives.read(owner, scope);
        for (const g of data.goals)
          result.consider({
            type: 'objective',
            id: g.id,
            title: g.title,
            status: g.status,
            revision: data.revision,
            done: g.completed,
            total: g.milestones.length,
            needsDecision: false,
            summary: g.status === 'active' ? (g.milestones[g.completed] ?? g.status) : g.status,
          });
      }),
      read('insight', async () => {
        for (const i of await this.insights.briefingItems(owner, scope))
          result.consider({
            type: 'insight',
            id: i.id,
            title: i.title,
            status: 'active',
            revision: 0,
            summary: i.summary,
            updatedAt: i.updatedAt,
            needsDecision: i.urgent,
          });
      }),
    ]);
    return partial.sort((a, b) => a.localeCompare(b));
  }

  async find(owner: string, origin: Origin, query: WorkQuery) {
    const scope = { projectId: origin.projectId, assistantId: origin.assistantId };
    await this.access.authorized(owner, scope);
    const binding = await this.binding(owner, origin);
    const now = this.clock();
    const ref =
      query.reference && binding
        ? await this.references.recall(owner, binding, query.reference, now)
        : undefined;
    if (query.reference && !ref) return { resolution: 'unavailable' };
    const since = new Date(now - 30 * 86400000);
    const result = new WorkMatches(origin.conversationId, query, ref?.key, since);
    const completedSince = query.includeCompleted || ref ? since : undefined;
    const partial = await this.collect(owner, scope, { ...origin, completedSince }, result);
    await this.access.authorized(owner, scope);
    if (binding !== (await this.binding(owner, origin)) || (ref && ref.expires <= this.clock()))
      return { resolution: 'unavailable' };
    const answer = result.answer(partial.length > 0);
    if (!answer.work) return { ...answer, partial };
    const { revision, updatedAt, type, id } = answer.work;
    const changed = ref && (ref.revision !== revision || ref.updatedAt !== updatedAt);
    if (!binding) return { ...answer, partial };
    const reference = randomUUID();
    const expires = this.clock() + 300000;
    await this.references.remember(
      owner,
      binding,
      reference,
      {
        key: type + ':' + id,
        revision,
        updatedAt,
        expires,
      },
      this.clock(),
    );
    return { ...answer, partial, changed, reference, expiresAt: new Date(expires).toISOString() };
  }
}
