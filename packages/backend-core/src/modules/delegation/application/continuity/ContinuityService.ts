import { enabled } from './Notices.js';
import { spoken } from './Spoken.js';
import { randomUUID } from 'node:crypto';
import { AppError } from '../../../../shared/types/errorTypes.js';
import type { Activity } from '../../../activity/application/Activity.js';
import type { InsightService } from '../../../proactive-intelligence/application/InsightService.js';
import { time, type Assignment } from '../../domain/Assignment.js';
import type { DelegationService } from '../DelegationService.js';
import type { Change, Destination, PlanRequest, State } from './Contract.js';
import { matches, type RecordState, type Repository } from './Repository.js';
import { briefing } from './Briefing.js';
import { eligible, learn, outcomeTime, successful, template } from './Learning.js';
import { draft, permission, personalize, successor } from './Planning.js';
import { capacity, conflict, find, objective, segment, updateGoal } from './Objectives.js';

function trimSamples(samples: Assignment[]) {
  samples.sort((a, b) => outcomeTime(b).localeCompare(outcomeTime(a)) || a.id.localeCompare(b.id));
  samples.splice(100);
}
export class ContinuityService {
  constructor(
    private readonly store: Repository,
    private readonly service: DelegationService,
    private readonly activity: Activity,
    private readonly insights: InsightService,
    private readonly clock = Date.now,
  ) {}

  async spoken(
    owner: string,
    request: Parameters<typeof spoken>[3],
    epoch: number,
    reserve: Parameters<typeof spoken>[5],
  ) {
    return spoken(this.store, this.service, owner, request, epoch, reserve, this.clock);
  }
  async alert(owner: string, a: Assignment, key: string) {
    const scope = { projectId: a.projectId, assistantId: a.assistantId };
    const current = async () => {
      const data = await this.store.read(owner, scope);
      if (!enabled(data, a)) return false;
      const latest = await this.service.store.load(owner, a.id);
      return !!latest && latest.revision === a.revision && (await this.service.visible(owner, latest));
    };
    if (!this.service.capabilities.enabled || !(await current())) return false;
    return this.insights.reserveActivityAlert(
      owner,
      { projectId: a.projectId ?? null, assistantId: a.assistantId ?? null },
      key,
      current,
    );
  }

  private async load(owner: string, scope: Destination) {
    if (!this.service.capabilities.enabled) throw new AppError(404, 'Delegation unavailable.');
    await this.service.authorized(owner, scope);
    return this.store.read(owner, scope);
  }

  private async source(owner: string, scope: Destination, id: string, revision?: number) {
    const a = await this.service.read(owner, id);
    if (!matches(scope, a) || (revision !== undefined && revision !== a.revision)) conflict();
    return a;
  }

  private async outcomes(owner: string, scope: Destination, data: RecordState) {
    const samples: Assignment[] = [];
    if (data.learnSince) {
      const db = this.service.store;
      const batches = db.scan?.(owner, 200) ?? [await db.list(owner)];
      for await (const batch of batches) {
        for (const a of batch)
          if (matches(scope, a) && eligible(a, data) && (await this.service.visible(owner, a)))
            samples.push(a);
        trimSamples(samples);
      }
    }
    return learn(samples, new Set(data.routines.map((r) => r.source)));
  }
  async read(owner: string, scope: Destination): Promise<State> {
    const asOf = time(this.clock());
    const data = await this.load(owner, scope);
    const visible = new Set<string>();
    const linked = new Set([
      ...data.goals.flatMap((g) => g.assignmentIds),
      ...data.routines.map((r) => r.source),
      data.plan?.sourceId,
    ]);
    const samples: Assignment[] = [];
    // Reuse the authorized scan. Never fetch one assignment per historical milestone.
    const summary = await briefing(this.activity, this.insights, owner, scope, data.since, (a) => {
      if (!matches(scope, a)) return;
      if (linked.has(a.id)) visible.add(a.id);
      if (eligible(a, data)) {
        samples.push(a);
        if (samples.length >= 200) trimSamples(samples);
      }
    });
    trimSamples(samples);
    const learned = learn(samples, new Set(data.routines.map((r) => r.source)));
    const routines = data.routines
      .filter((r) => visible.has(r.source))
      .map(({ source: _source, ...routine }) => routine);
    const goals = data.goals.map((goal) => ({
      ...goal,
      assignmentIds: goal.assignmentIds.filter((id) => visible.has(id)),
      next: goal.milestones[goal.completed],
    }));
    const plan = data.plan;
    const show = plan && (!plan.sourceId || visible.has(plan.sourceId));
    await this.service.authorized(owner, scope);
    if ((await this.store.read(owner, scope)).revision !== data.revision) conflict();
    return {
      asOf,
      revision: data.revision,
      since: data.since,
      ...summary,
      alerts: data.alerts,
      learning: !!data.learnSince,
      goals,
      routines,
      ...learned,
      plan: show ? personalize(plan, learned.lessons) : undefined,
    };
  }

  private async outline(owner: string, scope: Destination, data: RecordState, c: PlanRequest) {
    if ('objective' in c) return draft(c.objective, c.milestones, !c.milestones);
    if ('assignmentId' in c)
      return successor(await this.source(owner, scope, c.assignmentId, c.assignmentRevision));
    if ('goalId' in c) {
      const g = find(data.goals, c.goalId);
      const last = g.assignmentIds.at(-1);
      return segment(g, last ? await this.source(owner, scope, last) : undefined, this.clock());
    }
    const routine = find(data.routines, c.routineId);
    const source = await this.source(owner, scope, routine.source);
    if (!successful(source)) conflict();
    const result = draft(routine.title, routine.steps, false);
    result.sourceId = source.id;
    result.revision = source.revision;
    result.explanation.push(
      'Replace prompts with current targets before review. No dates, grants or effects are inherited.',
    );
    return result;
  }

  // Conversations can inspect alternatives without modifying a device's pending preview.
  async preview(owner: string, scope: Destination, c: PlanRequest) {
    const data = await this.load(owner, scope);
    const plan = await this.outline(owner, scope, data, c);
    const {
      action: _action,
      revision: _revision,
      projectId: _project,
      assistantId: _assistant,
      ...source
    } = c;
    const fromBriefing = 'objective' in c ? undefined : { ...source, revision: data.revision };
    return { ...personalize(plan, (await this.outcomes(owner, scope, data)).lessons), fromBriefing };
  }

  async fromConversation(
    owner: string,
    scope: Destination,
    source: PlanRequest,
    input: {
      objective: string;
      steps?: string[];
      permission: string;
      changeLimit?: number;
      expiresAt?: string;
    },
  ) {
    if ('objective' in source || !input.steps || input.expiresAt) conflict();
    const data = await this.load(owner, scope);
    if (data.revision !== source.revision) conflict();
    const pending = data.plan;
    const pendingRoutine = data.routineId;
    const plan = await this.outline(owner, scope, data, source);
    if (
      plan.permission !== input.permission ||
      (input.changeLimit !== undefined && input.changeLimit !== plan.changeLimit)
    )
      conflict();
    data.plan = plan;
    data.routineId = 'routineId' in source ? source.routineId : undefined;
    const proposal = await this.propose(owner, scope, data, {
      ...scope,
      revision: data.revision,
      action: 'propose',
      title: input.objective,
      steps: input.steps,
      planId: plan.id,
    });
    // A goal has only one current segment. A second preview of it is now stale,
    // even when the next device fetches the new continuity revision.
    if (!plan.goalId || plan.goalId !== pending?.goalId) {
      data.plan = pending;
      data.routineId = pendingRoutine;
    }
    await this.service.authorized(owner, scope);
    if (!(await this.store.save(owner, scope, data, proposal))) conflict();
    await this.service.proposalCreated(owner, proposal);
    return this.service.get(owner, proposal.id);
  }

  private async propose(
    owner: string,
    scope: Destination,
    data: RecordState,
    c: Extract<Change, { action: 'propose' }>,
  ) {
    const plan = data.plan;
    if (!plan || plan.id !== c.planId) conflict();
    if (plan.sourceId) await this.source(owner, scope, plan.sourceId, plan.revision);
    if (plan.permission !== permission(c.steps))
      throw new AppError(400, 'The permission level changed. Create a new plan for these steps.');
    const a = await this.service.prepareProposal(owner, {
      ...scope,
      objective: c.title,
      steps: c.steps,
      permission: plan.permission,
      changeLimit: plan.changeLimit,
    });
    if (plan.sourceId && plan.revision) {
      a.continuation = {
        id: plan.sourceId,
        revision: plan.revision,
        origin: data.routineId ? 'routine' : 'successor',
      };
      a.events.push({
        at: a.createdAt,
        message:
          (data.routineId ? 'Routine from' : 'Continues') +
          ' assignment ' +
          plan.sourceId +
          ' at revision ' +
          plan.revision +
          '. Previous approvals stay with the original.',
      });
    }
    if (plan.goalId) {
      const goal = find(data.goals, plan.goalId);
      capacity(goal.assignmentIds, 200);
      goal.assignmentIds.push(a.id);
    }
    if (data.routineId) find(data.routines, data.routineId).uses++;
    delete data.plan;
    delete data.routineId;
    return a;
  }

  private async apply(
    owner: string,
    scope: Destination,
    data: RecordState,
    c: Change,
  ): Promise<Assignment | undefined> {
    const now = this.clock();
    switch (c.action) {
      case 'settings':
        if (data.alerts !== c.alerts) data.alertsSince = time(now);
        data.alerts = c.alerts;
        if (!c.learning) data.forgotten = [];
        data.learnSince = c.learning ? (data.learnSince ?? time(now)) : undefined;
        break;
      case 'seen': {
        const checkpoint = Date.parse(c.asOf);
        if (checkpoint > now || (data.since && checkpoint < Date.parse(data.since))) conflict();
        if ((await briefing(this.activity, this.insights, owner, scope, data.since)).partial.length)
          conflict();
        data.since = time(checkpoint);
        break;
      }
      case 'objective':
        objective(data, c, now);
        break;
      case 'routine': {
        capacity(data.routines);
        const a = await this.source(owner, scope, c.assignmentId, c.assignmentRevision);
        if (!successful(a) || data.routines.some((r) => r.source === a.id)) conflict();
        data.routines.unshift({
          id: randomUUID(),
          title: c.title,
          source: a.id,
          steps: template(a),
          uses: 0,
        });
        break;
      }
      case 'deleteRoutine':
        data.routines = data.routines.filter((r) => r.id !== c.routineId);
        if (data.routineId === c.routineId) {
          delete data.plan;
          delete data.routineId;
        }
        break;
      case 'forget':
        find((await this.outcomes(owner, scope, data)).lessons, c.lessonId);
        data.forgotten.push(c.lessonId);
        break;
      case 'plan':
        data.plan = await this.outline(owner, scope, data, c);
        data.routineId = 'routineId' in c ? c.routineId : undefined;
        break;
      case 'discard':
        if (data.plan?.id !== c.planId) conflict();
        delete data.plan;
        delete data.routineId;
        break;
      case 'propose':
        return this.propose(owner, scope, data, c);
      default:
        updateGoal(data, c);
    }
  }
  async update(owner: string, c: Change) {
    const scope = { projectId: c.projectId, assistantId: c.assistantId };
    const data = await this.load(owner, scope);
    if (data.revision !== c.revision) conflict();
    const proposal = await this.apply(owner, scope, data, c);
    await this.service.authorized(owner, scope);
    if (!(await this.store.save(owner, scope, data, proposal))) conflict();
    if (proposal) await this.service.proposalCreated(owner, proposal);
    return { ...(await this.read(owner, scope)), proposalId: proposal?.id };
  }
}
