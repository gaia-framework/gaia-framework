import { outcomeAdvice } from './OutcomeAdvice.js';
import type { AdviceRequest } from './Contract.js';
import { routineLibrary } from './RoutineLibrary.js';
import { linkedPlan } from './LinkedPlan.js';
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
import { settings, investigate, replacement, measure, recommend } from './Assistance.js';
import { createRoutine, revise, defaults, resolveRoutine, routineDigest } from './Routine.js';
import type { Archive } from './Repository.js';
import { draft, permission, personalize, previewSummary } from './Planning.js';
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

  private async samples(owner: string, scope: Destination, data: RecordState) {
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
    return samples;
  }

  private async outcomes(owner: string, scope: Destination, data: RecordState) {
    return learn(await this.samples(owner, scope, data), new Set(data.routines.map(r => r.source)));
  }

  async advice(owner: string, request: AdviceRequest) {
    const scope = { projectId: request.projectId, assistantId: request.assistantId };
    const data = await this.load(owner, scope);
    if (!data.learnSince || !settings(this.service.capabilities, data))
      throw new AppError(404, 'Outcome advice unavailable.');
    if (data.revision !== request.revision) conflict();
    const samples = await this.samples(owner, scope, data);
    const target = await this.adviceTarget(owner, scope, data, request);
    const advice = outcomeAdvice(samples, target, data.dismissedAdvice);
    if ((await this.load(owner, scope)).revision !== data.revision) conflict();
    return { revision: data.revision, ...(advice && { advice }) };
  }

  private async adviceTarget(owner: string, scope: Destination, data: RecordState, request: AdviceRequest) {
    if ('steps' in request) {
      const routine = request.planId
        ? await this.adviceRoutine(owner, scope, data, request.planId)
        : undefined;
      return { steps: request.steps, routine };
    }
    if ('routineId' in request) {
      const r = find(data.routines, request.routineId);
      if (r.enabled === false) conflict();
      const source = await this.source(owner, scope, r.source);
      return { routine: { id: r.id, version: r.version ?? 1 }, steps: source.steps.map(s => s.label), unbound: true };
    }
    const assignment = await this.source(owner, scope, request.assignmentId);
    return { routine: assignment.routine, steps: assignment.steps.map(s => s.label), exclude: assignment.id };
  }

  // Only a draft saved in this destination can identify the routine version.
  // A manually edited step still has to match the evidence for that version.
  private async adviceRoutine(owner: string, scope: Destination, data: RecordState, planId: string) {
    const { plan, routineId } = data;
    if (!plan || plan.id !== planId) conflict();
    const source = plan.sourceId ? await this.source(owner, scope, plan.sourceId, plan.revision) : undefined;
    if (!routineId) return;
    const routine = find(data.routines, routineId);
    if (!source || routine.source !== source.id || routine.enabled === false || !successful(source)) conflict();
    return { id: routineId, version: routine.version ?? 1 };
  }

  async read(owner: string, scope: Destination): Promise<State> {
    const asOf = time(this.clock());
    const data = await this.load(owner, scope);
    const planning = settings(this.service.capabilities, data);
    const suggestions = recommend(planning?.autoReplan ? planning.maxReplans : 0);
    const visible = new Set<string>();
    const library = routineLibrary(data.routines, !!planning);
    const linked = new Set([
      ...data.goals.flatMap((g) => g.assignmentIds),
      ...data.routines.map((r) => r.source),
      data.plan?.sourceId,
    ]);
    const samples: Assignment[] = [];
    // Reuse the authorized scan. Never fetch one assignment per historical milestone.
    const summary = await briefing(this.activity, this.insights, owner, scope, data.since, (a) => {
      if (!matches(scope, a)) return;
      suggestions.observe(a);
      library.observe(a);
      if (linked.has(a.id)) visible.add(a.id);
      if (eligible(a, data)) {
        samples.push(a);
        if (samples.length >= 200) trimSamples(samples);
      }
    });
    trimSamples(samples);
    const learned = learn(
      samples,
      new Set(data.routines.map((r) => r.source)),
      planning?.suggestRoutines ? data.routines : [],
    );
    if (planning?.suggestRoutines === false) learned.suggestions = [];
    const linkableGoals = planning ? await this.linkable(owner, scope) : undefined;
    const routines = await library.read(visible, this.store, owner, scope);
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
      ...(planning && data.learnSince && { contextualAdvice: true }),
      learning: !!data.learnSince,
      goals,
      routines,
      ...learned,
      planning,
      linkableGoals,
      recommendations: planning ? suggestions.results() : undefined,
      reliability: planning && data.learnSince ? measure(samples) : undefined,
      plan: show ? personalize(plan, learned.lessons) : undefined,
    };
  }

  private async linkable(owner: string, scope: Destination) {
    const goals = await this.insights.delegationGoals(owner).catch(() => []);
    return goals
      .filter(
        (g) =>
          g.state === 'active' &&
          g.projectId === (scope.projectId ?? null) &&
          g.assistantId === (scope.assistantId ?? null),
      )
      .map(({ id, title }) => ({ id, title }));
  }

  private async linkedDigest(owner: string, scope: Destination, id: string) {
    return (await this.service.proof.goalDigest?.(owner, { ...scope, goalId: id })) ?? conflict();
  }

  private async outline(owner: string, scope: Destination, data: RecordState, c: PlanRequest) {
    const options = settings(this.service.capabilities, data);
    delete data.planGoalDigest;
    delete data.manualSuccessorId;
    if ('objective' in c && options?.suggestPlans && !c.milestones) return investigate(c.objective);
    if ('objective' in c) return draft(c.objective, c.milestones, !c.milestones);
    if ('assignmentId' in c) {
      const original = await this.source(owner, scope, c.assignmentId, c.assignmentRevision);
      const next = replacement(original, !!options);
      if (!options) data.manualSuccessorId = next.id;
      if (original.goalId) {
        data.planGoalDigest = await this.linkedDigest(owner, scope, original.goalId);
        if (data.planGoalDigest !== original.goalDigest)
          next.explanation.push(
            'The linked Insights goal changed. Confirm its current milestones before continuing.',
          );
        if (options?.suggestPlans)
          return linkedPlan(this.service, owner, scope, original.goalId, data.planGoalDigest, next);
      }
      return next;
    }
    if ('goalId' in c) {
      const g = find(data.goals, c.goalId);
      if (g.insightGoalId && !options) conflict();
      if (g.insightGoalId) data.planGoalDigest = await this.linkedDigest(owner, scope, g.insightGoalId);
      const last = g.assignmentIds.at(-1);
      const plan = segment(g, last ? await this.source(owner, scope, last) : undefined, this.clock());
      if (g.insightGoalId && data.planGoalDigest && options?.suggestPlans)
        return linkedPlan(this.service, owner, scope, g.insightGoalId, data.planGoalDigest, plan);
      return plan;
    }
    const routine = find(data.routines, c.routineId);
    const source = await this.source(owner, scope, routine.source);
    const bindings = 'inputs' in c ? c.inputs : undefined;
    if (routine.enabled === false || (!options && bindings)) conflict();
    if (options) return resolveRoutine(routine, source, bindings);
    if (!successful(source)) conflict();
    const result = draft(routine.title, routine.steps, false);
    result.sourceId = source.id;
    result.revision = source.revision;
    result.explanation.push(
      'Replace prompts with current targets before review. No dates, grants or effects are inherited.',
    );
    return result;
  }

  async previewByTitle(owner: string, scope: Destination, title: string, inputs?: Record<string, string>) {
    const data = await this.load(owner, scope);
    // A caller may say "the Orchid launch routine". Only a full name
    // qualifies, and a literal title with that suffix creates a tie.
    const requested = title.trim().toLowerCase();
    const matches = data.routines.filter((r) => {
      const name = r.title.trim().toLowerCase();
      return requested === name || requested === name + ' routine';
    });
    if (matches.length !== 1 || matches[0].enabled === false)
      return {
        resolution: 'unavailable' as const,
        guidance:
          'No unique available routine. Ask the owner to choose from get_briefing. Do not guess an ID or describe a plan.',
      };
    const routine = matches[0];
    const result = await this.preview(owner, scope, {
      action: 'plan',
      revision: data.revision,
      routineId: routine.id,
      ...(inputs && { inputs }),
    });
    if (result.fromBriefing?.revision !== data.revision) conflict();
    return {
      ...result,
      routine: { routineId: routine.id, title: routine.title, version: routine.version ?? 1 },
    };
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
    const fromBriefing =
      'objective' in c
        ? undefined
        : {
            ...source,
            ...('routineId' in c ? { routineDigest: routineDigest(owner, scope, c.routineId, plan) } : {}),
            ...(data.planGoalDigest ? { goalDigest: data.planGoalDigest } : {}),
            revision: data.revision,
          };
    const samples = await this.samples(owner, scope, data);
    const learned = learn(samples, new Set(data.routines.map(r => r.source)));
    const advice = settings(this.service.capabilities, data) && data.learnSince
      ? outcomeAdvice(samples, 'routineId' in c
        ? { ...await this.adviceTarget(owner, scope, data, { routineId: c.routineId, revision: data.revision }), steps: plan.steps, unbound: false }
        : { steps: plan.steps }, data.dismissedAdvice)
      : undefined;
    // Re-read after the outcome scan. Other devices can withdraw learning
    // consent, revoke a source or replace the reviewed defaults during it.
    const parent = plan.sourceId ? await this.source(owner, scope, plan.sourceId, plan.revision) : undefined;
    const goal = plan.goalId ? find(data.goals, plan.goalId).insightGoalId : parent?.goalId;
    if (
      data.planGoalDigest &&
      (!goal || (await this.linkedDigest(owner, scope, goal)) !== data.planGoalDigest)
    )
      conflict();
    if ((await this.load(owner, scope)).revision !== data.revision) conflict();
    return { ...(advice && { advice }), summary: previewSummary(plan), ...personalize(plan, learned.lessons), fromBriefing };
  }

  // Only the operator's saved inputs are eligible. Resolve the current
  // version here so a voice model never has to reproduce release targets.
  async proposeRoutine(
    owner: string,
    scope: Destination,
    request: { routineId: string; version: number; title: string },
  ) {
    const planning = this.service.capabilities.planning;
    if (!planning?.enabled || planning.shadow) conflict();
    const data = await this.load(owner, scope);
    const routine = find(data.routines, request.routineId);
    if (
      routine.enabled === false ||
      routine.version !== request.version ||
      routine.title.trim().toLowerCase() !== request.title.trim().toLowerCase() ||
      !routine.parameters?.length ||
      !routine.parameters.every((p) => !!p.value)
    )
      conflict();
    const ref = { action: 'plan' as const, routineId: routine.id, inputs: {}, revision: data.revision };
    const preview = await this.preview(owner, scope, ref);
    if (preview.fromBriefing?.revision !== data.revision || !preview.fromBriefing.routineDigest) conflict();
    const { id, revision, status, permission } = await this.fromConversation(
      owner,
      scope,
      ref,
      { objective: routine.title, permission: preview.permission },
      undefined,
      preview.fromBriefing.routineDigest,
    );
    return { id, revision, status, permission, title: routine.title, stepCount: preview.steps.length };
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
    goalDigest?: string,
    previewDigest?: string,
  ) {
    if ('objective' in source || input.expiresAt) conflict();
    const data = await this.load(owner, scope);
    if (data.revision !== source.revision) conflict();
    const pending = data.plan;
    const pendingRoutine = data.routineId;
    const pendingDigest = data.planGoalDigest;
    const pendingManual = data.manualSuccessorId;
    const plan = await this.outline(owner, scope, data, source);
    if (data.planGoalDigest !== goalDigest) conflict();
    if (
      previewDigest &&
      (!('routineId' in source) || routineDigest(owner, scope, source.routineId, plan) !== previewDigest)
    )
      conflict();
    // A legacy checklist can be verified by its exact steps. Resolved targets
    // also need the preview's source revision, even if the steps are repeated.
    if (!previewDigest && (!input.steps || 'inputs' in source)) conflict();
    if (input.steps && JSON.stringify(input.steps) !== JSON.stringify(plan.steps)) conflict();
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
      steps: plan.steps,
      planId: plan.id,
    });
    // A goal has only one current segment. A second preview of it is now stale,
    // even when the next device fetches the new continuity revision.
    if (!plan.goalId || plan.goalId !== pending?.goalId) {
      data.plan = pending;
      data.routineId = pendingRoutine;
      data.planGoalDigest = pendingDigest;
      data.manualSuccessorId = pendingManual;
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
    const parent = plan.sourceId ? await this.source(owner, scope, plan.sourceId, plan.revision) : undefined;
    const insight = plan.goalId
      ? find(data.goals, plan.goalId).insightGoalId
      : !data.routineId
        ? parent?.goalId
        : undefined;
    // A freshly rebuilt manual continuation retains the existing Insights goal.
    // No previously assisted preview can cross a rollback.
    if (insight && !settings(this.service.capabilities, data) && data.manualSuccessorId !== plan.id)
      conflict();
    if (insight && data.planGoalDigest !== (await this.linkedDigest(owner, scope, insight))) conflict();
    if (
      data.routineId &&
      (!parent || !successful(parent) || find(data.routines, data.routineId).enabled === false)
    )
      conflict();
    if (data.routineId && !settings(this.service.capabilities, data) && plan.permission !== 'track')
      conflict();
    if (plan.permission !== permission(c.steps))
      throw new AppError(400, 'The permission level changed. Create a new plan for these steps.');
    const a = await this.service.prepareProposal(owner, {
      ...scope,
      goalId: insight,
      objective: c.title,
      steps: c.steps,
      permission: plan.permission,
      changeLimit: plan.changeLimit,
    });
    if (insight && a.goalDigest !== data.planGoalDigest) conflict();
    if (parent && !data.routineId) a.replanDepth = (parent.replanDepth ?? 0) + 1;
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
    if (data.routineId) {
      const r = find(data.routines, data.routineId);

      a.routine = { id: r.id, version: r.version ?? 1 };
      r.uses++;
      a.events.push({ at: a.createdAt, message: 'Routine version ' + a.routine.version + ' · ' + r.title });
    }
    delete data.planGoalDigest;
    delete data.manualSuccessorId;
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
    const options = settings(this.service.capabilities, data);
    switch (c.action) {
      case 'planning': {
        if (!options || c.maxReplans > options.limit)
          throw new AppError(400, 'Choose a supported planning limit.');
        const { suggestPlans, autoReplan, suggestRoutines, maxReplans } = c;
        data.planning = {
          suggestPlans,
          autoReplan: autoReplan && maxReplans > 0,
          suggestRoutines,
          maxReplans,
        };
        break;
      }
      case 'editRoutine':
      case 'restoreRoutine': {
        if (!options) conflict();
        const r = find(data.routines, c.routineId);
        const src = await this.source(owner, scope, r.source);
        if (c.action === 'editRoutine') revise(r, src, c.version, c.title, c.enabled, c.defaults);
        else {
          if (!r.history?.some((v) => v.version === c.restoreVersion)) conflict();
          const snap = await this.store.snapshot?.(owner, scope, r.id, c.restoreVersion);
          if (!snap) conflict();
          revise(r, src, c.version, snap.title, snap.enabled ?? true, defaults(snap));
        }
        if (data.routineId === r.id) {
          delete data.plan;
          delete data.routineId;
        }
        break;
      }
      case 'settings':
        if (data.alerts !== c.alerts) data.alertsSince = time(now);
        data.alerts = c.alerts;
        if (!c.learning) {
          data.forgotten = [];
          delete data.dismissedAdvice;
        }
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
        if ('insightGoalId' in c) {
          if (!options) conflict();
          await this.linkedDigest(owner, scope, c.insightGoalId);
        }
        objective(data, c, now);
        break;
      case 'routine': {
        capacity(data.routines);
        const a = await this.source(owner, scope, c.assignmentId, c.assignmentRevision);
        if (!successful(a) || data.routines.some((r) => r.source === a.id)) conflict();
        data.routines.unshift(
          options
            ? createRoutine(a, c.title, randomUUID())
            : {
                id: randomUUID(),
                title: c.title,
                source: a.id,
                steps: template(a),
                uses: 0,
              },
        );
        break;
      }
      case 'deleteRoutine':
        data.routines = data.routines.filter((r) => r.id !== c.routineId);
        if (data.routineId === c.routineId) {
          delete data.plan;
          delete data.routineId;
        }
        break;
      case 'dismissAdvice':
        if (!options || !data.learnSince) conflict();
        data.dismissedAdvice = [...new Set([...(data.dismissedAdvice ?? []), c.adviceId])].slice(-100);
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
        delete data.manualSuccessorId;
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
    let archive: Archive | undefined;
    if (c.action === 'editRoutine' || c.action === 'restoreRoutine') {
      const { id: routineId, title, version = 1, parameters, enabled } = find(data.routines, c.routineId);
      archive = { routineId, before: { title, version, parameters, enabled } };
    } else if (c.action === 'deleteRoutine') archive = { routineId: c.routineId };
    const proposal = await this.apply(owner, scope, data, c);
    await this.service.authorized(owner, scope);
    if (!(await this.store.save(owner, scope, data, proposal, archive))) conflict();
    if (proposal) await this.service.proposalCreated(owner, proposal);
    return { ...(await this.read(owner, scope)), proposalId: proposal?.id };
  }
}
