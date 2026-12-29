import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Activity } from '../../../activity/application/Activity.js';
import type { InsightService } from '../../../proactive-intelligence/application/InsightService.js';
import { ContinuityService } from '../../application/continuity/ContinuityService.js';
import { change, state } from '../../application/continuity/Contract.js';
import {
  measure,
  investigate,
  reconsiderOnSave,
  recommend,
} from '../../application/continuity/Assistance.js';
import { draft, successor, previewSummary } from '../../application/continuity/Planning.js';
import { createRoutine, resolveRoutine } from '../../application/continuity/Routine.js';
import { bindings, resolvedLabel, validateBindings } from '../../domain/ReleaseBindings.js';
import type { Step } from '../../domain/Assignment.js';
import { ContinuityStore } from '../persistence/ContinuityStore.js';
import { fixture, worker, epoch, decision } from './recovery/Worker.test.fixture.js';

describe('Assisted planning qualification', function () {
  this.timeout(30000);

  let f: Awaited<ReturnType<typeof fixture>>;
  beforeEach(async () => {
    f = await fixture();
  });
  afterEach(async () => f.close());

  it('separates the step count and publication budget, warning only on misplaced checks for that target', () => {
    const release = 'publish owner/core 12 v2.0.0 ' + 'a'.repeat(40);
    const check = 'dependency owner/app ' + 'b'.repeat(40) + ' . demo@2.0.0';
    const plan = draft('Launch', [release, check], false);
    assert.match(previewSummary(plan), /2 total steps, 1 potential change.+owner\/core/);
    assert.doesNotMatch(plan.explanation.join(' '), /prerequisite/);
    const late = draft('Launch', [release, check.replace('owner/app', 'owner/core')], false);
    assert.match(late.explanation.join(' '), /prerequisite/);
  });

  function setup() {
    let now = epoch;
    const clock = () => now;
    const { owner, db } = f;
    const app = worker(db, clock);
    app.capabilities.planning = { enabled: true, maxReplans: 3, shadow: false };
    const goal = randomUUID();
    let hash = 'one';
    app.proof.goal = async () => ['npm widget@1.0.1', 'workflow ' + randomUUID(), 'Check the notes'];
    app.proof.goalDigest = async (_, s) => (s.goalId === goal ? hash : undefined);
    const insights = {
      briefingItems: async () => [],
      delegationGoals: async () => [
        { id: goal, title: 'Release', projectId: null, assistantId: null, state: 'active' },
      ],
    } as unknown as InsightService;
    const store = new ContinuityStore(db);
    const desk = new ContinuityService(store, app, new Activity(app, {}), insights, clock);
    const read = () => desk.read(owner, {});
    const post = async (c: object) =>
      state.parse(await desk.update(owner, change.parse({ revision: (await read()).revision, ...c })));
    const advance = (ms: number) => {
      now += ms;
    };
    return {
      app,
      post,
      read,
      desk,
      store,
      goal,
      advance,
      invalidate: () => {
        hash = 'two';
      },
    };
  }
  const options = {
    action: 'planning',
    suggestPlans: true,
    autoReplan: true,
    suggestRoutines: true,
    maxReplans: 2,
  };
  it('keeps the effective setting off at a zero personal or deployment limit', async () => {
    const { post, read, app } = setup();
    assert.equal((await post({ ...options, maxReplans: 0 })).planning?.autoReplan, false);
    assert.equal((await post(options)).planning?.autoReplan, true);
    app.capabilities.planning!.maxReplans = 0;
    const { planning } = await read();
    assert.equal(planning?.maxReplans, 0);
    assert.equal(planning?.autoReplan, false);
  });

  it('binds a linked goal on preview, refuses stale evidence and rejects another destination', async () => {
    const { post, read, goal, invalidate, desk } = setup();
    assert.equal((await read()).linkableGoals?.[0].id, goal);
    assert.deepEqual((await desk.read(f.owner, { projectId: randomUUID() })).linkableGoals, []);
    await assert.rejects(post({ ...options, maxReplans: 4 }));
    await post(options);
    const create = { action: 'objective', title: 'Release', milestones: ['Check status'] };
    await assert.rejects(post({ ...create, insightGoalId: randomUUID() }));
    const g = (await post({ ...create, insightGoalId: goal })).goals[0];
    const preview = (await post({ action: 'plan', goalId: g.id })).plan!;
    assert.deepEqual(preview.steps, ['Check status', 'after none: npm widget@1.0.1']);
    invalidate();
    await assert.rejects(
      post({ action: 'propose', planId: preview.id, title: g.title, steps: preview.steps }),
    );
    assert.equal((await read()).goals[0].assignmentIds.length, 0);
  });
  it('rechecks learning consent before returning a conversational preview', async () => {
    const { app, post, desk, store } = setup();
    await post({ action: 'settings', alerts: 'inbox', learning: true });
    app.store.scan = async function* () {
      const data = await store.read(f.owner, {});
      delete data.learnSince;
      assert(await store.save(f.owner, {}, data));
      yield [];
    };
    await assert.rejects(
      desk.preview(f.owner, {}, { action: 'plan', revision: 1, objective: 'Review release' }),
      /changed/,
    );
  });

  it('keeps the goal fence on successors, including when assistance is withdrawn', async () => {
    const { app, post, goal, read, invalidate } = setup();
    const a = await app.prepareProposal(f.owner, {
      objective: 'Original',
      permission: 'track',
      steps: ['Review the issue'],
      goalId: goal,
    });
    a.status = 'failed';
    await app.store.create(f.owner, a);
    const request = { action: 'plan', assignmentId: a.id, assignmentRevision: a.revision };
    const plan = (await post(request)).plan!;
    app.capabilities.planning!.enabled = false;
    const proposal = { action: 'propose', planId: plan.id, title: plan.title, steps: plan.steps };
    await assert.rejects(post(proposal));
    app.capabilities.planning!.enabled = true;
    invalidate();
    await assert.rejects(post(proposal));
    assert.equal((await read()).plan?.id, plan.id);
    const current = (await post(request)).plan!;
    const result = await post({ ...proposal, planId: current.id });
    const next = await app.read(f.owner, result.proposalId!);
    assert.equal(next.goalId, goal);
    assert.equal(next.goalDigest, 'two');
  });

  for (const shadow of [false, true]) {
    it('keeps manual goal successors available without assistance, shadow=' + shadow, async () => {
      const { app, post, goal, invalidate } = setup();
      app.capabilities.planning = { enabled: shadow, shadow, maxReplans: 1 };
      await assert.rejects(
        post({ action: 'objective', title: 'New', milestones: ['Check'], insightGoalId: goal }),
      );
      const parent = await app.prepareProposal(f.owner, {
        objective: 'Original',
        permission: 'track',
        steps: ['Check inventory'],
        goalId: goal,
      });
      parent.status = 'failed';
      await app.store.create(f.owner, parent);
      const request = { action: 'plan', assignmentId: parent.id, assignmentRevision: parent.revision };
      const first = (await post(request)).plan!;
      const propose = (plan: typeof first) =>
        post({ action: 'propose', planId: plan.id, title: plan.title, steps: plan.steps });
      invalidate();
      await assert.rejects(propose(first));
      const refreshed = (await post(request)).plan!;
      const next = await app.read(f.owner, (await propose(refreshed)).proposalId!);
      assert.equal(next.goalId, goal);
      assert.equal(next.goalDigest, 'two');
      assert.equal(next.status, 'proposed');
    });
  }

  it('suggests a separate improved routine only after two independently verified uses with the same added check', async () => {
    const { app, post, read } = setup();
    await post({ action: 'settings', learning: true, alerts: 'inbox' });
    await post(options);
    const source = await app.prepareProposal(f.owner, {
      objective: 'Check a version',
      permission: 'track',
      steps: ['Confirm the launch'],
    });
    source.status = 'completed';
    source.steps[0].status = 'confirmed';
    await app.store.create(f.owner, source);
    const original = (
      await post({
        action: 'routine',
        assignmentId: source.id,
        assignmentRevision: source.revision,
        title: 'Launch',
      })
    ).routines[0];
    const run = async (version: string) => {
      const use = await app.prepareProposal(f.owner, {
        objective: 'Launch ' + version,
        permission: 'track',
        steps: ['npm demo@' + version, 'Confirm the launch'],
      });
      use.status = 'completed';
      use.steps[0].status = 'verified';
      use.steps[0].verifiedAt = use.createdAt;
      use.steps[1].status = 'confirmed';
      use.routine = { id: original.id, version: 1 };
      use.continuation = { id: source.id, origin: 'routine', revision: source.revision };
      await app.store.create(f.owner, use);
      return use;
    };
    await run('1.0.0');
    assert.deepEqual((await read()).suggestions, []);
    const second = await run('1.0.1');
    const suggested = await read();
    assert.equal(suggested.suggestions.length, 1);
    assert.match(suggested.suggestions[0].detail, /npm availability check at step 1/);
    const runs = suggested.routines[0].executions;
    assert.equal(runs?.length, 2);
    assert(runs?.some((run) => run.assignmentId === second.id && run.version === 1));
    assert.deepEqual(suggested.routines, [{ ...original, executions: runs }]);
    assert.deepEqual((await post({ ...options, suggestRoutines: false })).suggestions, []);
    await post(options);
    const saved = await post({
      action: 'routine',
      assignmentId: second.id,
      assignmentRevision: second.revision,
      title: 'Verified launch',
    });
    assert.deepEqual(saved.suggestions, []);
    assert.equal(saved.routines.length, 2);
    assert.deepEqual(saved.routines[1], suggested.routines[0]);
    assert.equal(saved.routines[0].parameters?.[0].value, undefined);
  });

  it('restores immutable defaults under optimistic concurrency and never inherits prior approval', async () => {
    const { app, post, read, store } = setup();
    await post({ action: 'settings', learning: true, alerts: 'inbox' });
    const a = await app.prepareProposal(f.owner, {
      objective: 'Release',
      steps: ['npm demo@1.0.0'],
      permission: 'track',
    });
    a.status = 'completed';
    a.steps[0].status = 'verified';
    a.steps[0].verifiedAt = a.createdAt;
    await app.store.create(f.owner, a);
    const r = (
      await post({ action: 'routine', assignmentId: a.id, assignmentRevision: a.revision, title: 'Release' })
    ).routines[0];
    assert.equal((await read()).reliability?.verified, 1);
    const routineId = r.id;
    assert.equal(r.parameters?.[0].value, undefined);
    const update = {
      action: 'editRoutine',
      routineId,
      title: 'Pinned',
      defaults: { p1: 'demo@2.0.0' },
      enabled: true,
      version: 1,
    };
    await assert.rejects(post({ ...update, defaults: { p1: 'demo@2.0.0 notify' } }));
    await assert.rejects(post({ ...update, defaults: { p2: 'other@1.0.0' } }));
    const revision = (await read()).revision;
    const edits = await Promise.allSettled([post({ ...update, revision }), post({ ...update, revision })]);
    assert.equal(edits.filter((e) => e.status === 'fulfilled').length, 1);
    assert.equal((await store.snapshot(f.owner, {}, routineId, 1))?.title, 'Release');
    assert.equal(await store.snapshot(randomUUID(), {}, routineId, 1), undefined);
    const preview = { action: 'plan', routineId };
    assert(!(await post(preview)).plan?.steps[0].includes('demo@'));
    const pin = (await post({ ...preview, inputs: {} })).plan!;
    assert.deepEqual(pin.steps, ['npm demo@2.0.0']);
    await post({ ...update, version: 2, enabled: false });
    await assert.rejects(post(preview));
    await assert.rejects(post({ action: 'propose', planId: pin.id, title: 'Release', steps: pin.steps }));
    const restored = await post({ action: 'restoreRoutine', routineId, version: 3, restoreVersion: 2 });
    assert.equal(restored.routines[0].version, 4);
    const changes = restored.routines[0].history!;
    assert.equal(changes[0].enabled, false);
    assert.equal(changes[1].parameters?.[0].value, 'demo@2.0.0');
    assert.equal((await store.history(randomUUID(), {}, [routineId])).size, 0);
    const current = (await post({ ...preview, inputs: { p1: 'demo@3.0.0' } })).plan!;
    assert.deepEqual(current.steps, ['npm demo@3.0.0']);
    const result = await post({
      action: 'propose',
      planId: current.id,
      title: 'Release',
      steps: current.steps,
    });
    const fresh = await app.read(f.owner, result.proposalId!);
    assert.equal(fresh.status, 'proposed');
    assert.equal(fresh.releaseGrant, undefined);
    assert.equal(fresh.routine?.version, 4);
    await post({ action: 'deleteRoutine', routineId });
    assert.equal(await store.snapshot(f.owner, {}, routineId, 2), undefined);
  });
  it('rebuilds a spoken routine proposal without trusting substituted steps, approvals or stale inputs', async () => {
    const { app, read, post, desk } = setup();
    const source = await app.prepareProposal(f.owner, {
      objective: 'Check a package',
      permission: 'track',
      steps: ['npm demo@1.0.0'],
    });
    source.status = 'completed';
    source.steps[0].status = 'verified';
    source.steps[0].verifiedAt = source.createdAt;
    await app.store.create(f.owner, source);
    const r = (
      await post({
        action: 'routine',
        title: 'Review package',
        assignmentId: source.id,
        assignmentRevision: source.revision,
      })
    ).routines[0];
    const request = {
      action: 'plan' as const,
      routineId: r.id,
      inputs: { p1: 'demo@2.0.0' },
      revision: (await read()).revision,
    };
    const preview = await desk.preview(f.owner, {}, request);
    assert.match(preview.summary, /1 step, 0 potential changes/);
    const digest = preview.fromBriefing?.routineDigest;
    assert(digest);
    const cmd = { objective: preview.title, permission: preview.permission };
    const submit = (input: typeof cmd & { steps?: string[] }, fingerprint?: string) =>
      desk.fromConversation(f.owner, {}, request, input, undefined, fingerprint);
    await assert.rejects(submit(cmd));
    await assert.rejects(submit({ ...cmd, steps: preview.steps }));
    await assert.rejects(
      desk.fromConversation(
        f.owner,
        {},
        { ...request, inputs: { p1: 'other@4.0.0' } },
        { ...cmd, steps: ['npm other@4.0.0'] },
      ),
    );
    await assert.rejects(submit(cmd, '0'.repeat(64)));
    await assert.rejects(submit({ ...cmd, steps: ['npm bad@5.0.0'] }, digest));
    await assert.rejects(
      desk.fromConversation(f.owner, {}, { ...request, inputs: { p1: 'bad@2.0.0' } }, cmd, undefined, digest),
    );
    const saved = await submit(cmd, digest);
    assert.equal(saved.status, 'proposed');
    assert.equal(saved.steps[0].label, 'npm demo@2.0.0');
    assert.equal(saved.changesUsed, 0);
    await assert.rejects(submit(cmd, digest));
    const requestDefault = { routineId: r.id, title: r.title, version: 1 };
    await assert.rejects(desk.proposeRoutine(f.owner, {}, requestDefault));
    await post({ action: 'editRoutine', ...requestDefault, enabled: true, defaults: { p1: 'demo@3.0.0' } });
    await assert.rejects(desk.proposeRoutine(f.owner, {}, requestDefault));
    await assert.rejects(desk.proposeRoutine(f.owner, {}, { ...requestDefault, title: 'Other', version: 2 }));
    const named = await desk.previewByTitle(f.owner, {}, 'Review Package', {});
    assert('routine' in named);
    assert.equal(named.routine.routineId, r.id);
    assert.equal(named.routine.version, 2);
    assert.equal(named.steps[0], 'npm demo@3.0.0');
    const qualified = await desk.previewByTitle(f.owner, {}, 'Review Package routine', {});
    assert('routine' in qualified && qualified.routine.routineId === r.id);
    assert.equal((await desk.previewByTitle(f.owner, {}, 'Review', {})).resolution, 'unavailable');
    const other = { ...source, id: randomUUID() };
    await app.store.create(f.owner, other);
    await post({
      action: 'routine',
      title: 'Review Package routine',
      assignmentId: other.id,
      assignmentRevision: other.revision,
    });
    assert.equal(
      (await desk.previewByTitle(f.owner, {}, 'Review Package routine', {})).resolution,
      'unavailable',
    );
    const next = await desk.proposeRoutine(f.owner, {}, { ...requestDefault, version: 2 });
    assert.equal(next.status, 'proposed');
    const proposal = await app.get(f.owner, next.id);
    assert.equal(proposal.steps[0].label, 'npm demo@3.0.0');
    assert.equal(proposal.changesUsed, 0);
  });

  it('prepares one bounded suggestion on expiry without displacing another device draft', async () => {
    const { read, post, app, advance } = setup();
    await post(options);
    const initial = (await post({ action: 'plan', objective: 'Watch owner/core#7 and @demo/sdk@2.0.0' }))
      .plan!;
    assert.equal(initial.steps[1], 'after none: npm @demo/sdk@2.0.0');
    const old = await app.propose(f.owner, {
      objective: 'Missed window',
      permission: 'track',
      expiresAt: new Date(epoch + 60000).toISOString(),
    });
    await app.change(f.owner, old.id, decision(old.revision, 'start'));
    advance(86400000);
    await app.sweep();
    const row = await app.read(f.owner, old.id);
    assert.equal(row.status, 'expired');
    assert(row.planningDecision?.steps);
    assert.equal((await read()).plan?.id, initial.id);
    assert.equal((await read()).recommendations?.[0].assignmentId, old.id);
    const list = recommend(1);
    list.observe({ ...row, replanDepth: 1 });
    assert.equal(list.results().length, 0);
    await post({ ...options, autoReplan: false });
    assert.deepEqual((await read()).recommendations, []);
  });
  it('compares hypothetical decisions without producing drafts, dispatches or approvals', async () => {
    const { app, read } = setup();
    app.capabilities.planning!.shadow = true;
    const row = await app.prepareProposal(f.owner, { objective: 'Watch a release', permission: 'track' });
    row.status = 'failed';
    await reconsiderOnSave(f.owner, row, app.store, app.capabilities);
    assert.equal(row.planningDecision?.shadow, true);
    assert.equal(row.planningDecision?.steps, undefined);
    assert.equal((await read()).planning, undefined);
    assert.equal((await read()).plan, undefined);
    assert.deepEqual(await f.db('receipts'), []);
    assert.equal(measure([row]).failed, 1);
    assert.equal(measure([{ ...row, status: 'completed' }]).uncertain, 1);
  });
  it('binds a draft number only to its own verified repository and refuses ambiguous arguments', async () => {
    const { app } = setup();
    const sha = 'a'.repeat(40);
    const first: Step = {
      kind: 'draft-pr',
      label: 'draft-pr owner/core release/one main',
      status: 'verified',
      executionId: '27',
      authorizedAt: new Date(epoch).toISOString(),
      detail: '',
    };
    const check: Step = {
      kind: 'checks',
      label: 'checks owner/core#@1 ' + sha + ' verify',
      status: 'pending',
      detail: '',
    };
    assert.equal(resolvedLabel([first, check], check), check.label.replace('@1', '27'));
    assert.throws(() => bindings([first], check.label.replace('core', 'other')));
    assert.throws(() => bindings([first], check.label.replace('@1', '@2')));
    assert.throws(() => resolvedLabel([{ ...first, status: 'running' }, check], check));
    assert.throws(() => resolvedLabel([{ ...first, executionId: '7 text' }, check], check));
    assert.equal(validateBindings([first], check.label), check.label.replace('@1', '1'));
    const a = await app.prepareProposal(f.owner, { objective: 'Verify release', permission: 'track' });
    a.steps = [first, { ...check, status: 'verified' }];
    a.status = 'completed';
    const r = createRoutine(a, 'Test', randomUUID());
    assert.match(r.parameters![1].label, /Source branch/);
    assert.match(r.parameters![2].label, /Target branch/);
    const obsolete = structuredClone(r);
    obsolete.parameters![1].kind = 'tag';
    assert.throws(() => resolveRoutine(obsolete, a, {}));
    const plan = resolveRoutine(r, a, {
      p1: 'new/project',
      p2: 'release/two',
      p3: 'main',
      p4: sha,
      p5: 'ci',
    });
    assert.equal(plan.steps[1], 'checks new/project#@1 ' + sha + ' ci');
    assert.equal(plan.permission, 'review');
    assert.deepEqual(successor(a).steps, ['checks owner/core#27 ' + sha + ' verify']);
    a.steps = [{ ...first, kind: 'remind', label: 'remind 2029-01-01T10:00:00Z Private old reminder' }];
    a.steps.push({
      kind: 'manual',
      label: 'Check the calendar',
      detail: 'Reviewed',
      status: 'confirmed',
      dependsOn: [1],
    });
    const mixed = createRoutine(a, 'Wait for delivery', randomUUID());
    const related = resolveRoutine(mixed, a, { p1: '2030-05-01T13:00:00Z', p2: 'Confirm the meeting' });
    assert.equal(related.steps[1], 'after 1: Check the calendar');
    a.steps.pop();
    const reminder = createRoutine(a, 'Tomorrow', randomUUID());
    assert(!JSON.stringify(reminder).includes('Private old'));
    const fresh = resolveRoutine(reminder, a, { p1: '2030-05-01T13:00:00Z', p2: 'Confirm the meeting' });
    assert.deepEqual(fresh.steps, ['remind 2030-05-01T13:00:00Z Confirm the meeting']);
    assert.throws(() => resolveRoutine(reminder, a, { p1: 'today', p2: 'Confirm the meeting' }));
    assert.equal(investigate('Please publish unconfirmed work').permission, 'track');
    assert(
      draft('Example', [
        'after none: publish owner/core 1 v1 ' + sha,
        'dependency owner/core ' + sha + ' . dep@1.0.1',
      ]).explanation.some((e) => e.includes('premature')),
    );
  });
});
