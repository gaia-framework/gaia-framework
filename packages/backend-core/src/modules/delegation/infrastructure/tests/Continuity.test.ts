import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { noticeId } from '../../application/continuity/Notices.js';
import { Activity } from '../../../activity/application/Activity.js';
import { ContinuityService } from '../../application/continuity/ContinuityService.js';
import { change, state } from '../../application/continuity/Contract.js';
import { draft, successor } from '../../application/continuity/Planning.js';
import { ContinuityStore } from '../persistence/ContinuityStore.js';
import { time, type Assignment } from '../../domain/Assignment.js';
import { InsightService } from '../../../proactive-intelligence/application/InsightService.js';
import { defaults } from '../../../proactive-intelligence/domain/Insight.js';
import { decision, epoch, fixture, worker } from './recovery/Worker.test.fixture.js';

describe('Activity across destinations and devices', function () {
  this.timeout(30000);
  let f: Awaited<ReturnType<typeof fixture>>;
  let now = epoch;
  const clock = () => now;
  let granted = true;
  let active = true;
  let busy = false;
  let p = defaults();
  const keys = new Set<string>();
  function setup(db = f.db) {
    const app = worker(db, clock);
    app.proof.visible = async () => granted;
    const insights = {
      briefingItems: async () => {
        if (!active) throw new Error('offline');
        return [];
      },
      reserveActivityAlert: async () => true,
    } as unknown as InsightService;
    const desk = new ContinuityService(new ContinuityStore(db), app, new Activity(app, {}), insights, clock);
    const read = () => desk.read(f.owner, {});
    const post = async (c: object) =>
      desk.update(f.owner, change.parse({ revision: (await read()).revision, ...c }));
    return { app, desk, read, post };
  }
  beforeEach(async () => {
    now = epoch;
    granted = true;
    active = true;
    busy = false;
    keys.clear();
    p = defaults();
    f = await fixture();
  });
  afterEach(async () => f.close());

  it('retains decisions, exposes incomplete sources and blocks stale or cross-scope plans', async () => {
    const { app, desk, read, post } = setup();
    const a = await app.propose(f.owner, { objective: 'Decision', permission: 'track' });
    const projectId = randomUUID();
    await app.propose(f.owner, { objective: 'Private', permission: 'track', projectId });
    now += 1000;
    const before = state.parse(await read());
    assert.deepEqual(
      before.items.map((r) => r.title),
      ['Decision'],
    );
    assert.equal((await desk.read(f.owner, { projectId })).total, 1);
    assert.equal((await desk.read(randomUUID(), {})).total, 0);
    await post({ action: 'seen', asOf: before.asOf });
    assert.equal((await read()).items[0].sourceId, a.id);
    active = false;
    assert.deepEqual((await read()).partial, ['insight']);
    await assert.rejects(post({ action: 'seen', asOf: before.asOf }));
    await assert.rejects(
      post({ action: 'plan', assignmentId: a.id, assignmentRevision: a.revision, projectId }),
    );
    assert(
      !change.safeParse({ action: 'plan', revision: 1, goalId: randomUUID(), objective: 'ambiguous' })
        .success,
    );
    assert(
      !change.safeParse({
        action: 'settings',
        revision: 1,
        learning: true,
        alerts: 'important',
        userId: 'other',
      }).success,
    );
  });

  it('refuses to advance when a connector reports partial results without throwing', async () => {
    const { app } = setup();
    const settings = { ...defaults(), enabled: true, sources: ['memory'] };
    const insight = new InsightService(
      ...([
        { account: async () => ({ userId: f.owner, revision: 1, settings, since: 0 }) },
        {
          valid: async () => true,
          collect: async (_a: unknown, _s: unknown, _n: unknown, report: (item: unknown) => void) => {
            report({ source: 'memory', status: 'timeout', checkedAt: now });
            return [];
          },
        },
        { enabled: true },
        clock,
      ] as unknown as ConstructorParameters<typeof InsightService>),
    );
    const desk = new ContinuityService(new ContinuityStore(f.db), app, new Activity(app, {}), insight, clock);
    const current = await desk.read(f.owner, {});
    assert.deepEqual(current.partial, ['insight']);
    await assert.rejects(
      desk.update(f.owner, { action: 'seen', asOf: current.asOf, revision: current.revision }),
    );
    assert.equal((await desk.read(f.owner, {})).since, undefined);
  });
  it('atomically proposes one segment, survives restart and follows an objective into the next year', async () => {
    const { post, app } = setup();
    const a = await post({
      action: 'objective',
      title: 'Ship',
      targetAt: time(epoch + 400 * 86400000),
      milestones: Array.from({ length: 19 }, (_, i) => 'Check ' + i),
    });
    const goalId = a.goals[0].id;
    const preview = await post({ action: 'plan', goalId });
    assert.equal(preview.plan?.steps.length, 16);
    const cmd = change.parse({
      revision: preview.revision,
      action: 'propose',
      planId: preview.plan?.id,
      title: 'Part 1',
      steps: preview.plan?.steps,
    });
    const race = await Promise.allSettled([
      setup().desk.update(f.owner, cmd),
      setup(f.other).desk.update(f.owner, cmd),
    ]);
    assert.equal(race.filter((x) => x.status === 'fulfilled').length, 1);
    const [row] = await app.store.list(f.owner);
    assert.equal((await app.store.list(f.owner)).length, 1);
    assert.equal(row.status, 'proposed');
    assert.equal((await setup(f.other).read()).goals[0].assignmentIds[0], row.id);
    await assert.rejects(post({ action: 'plan', goalId }));
    now += 366 * 86400000;
    await app.sweep();
    assert.equal((await app.read(f.owner, row.id)).status, 'expired');
    await post({ action: 'pause', goalId });
    await assert.rejects(post({ action: 'plan', goalId }));
    await post({ action: 'resume', goalId });
    for (let i = 0; i < 16; i++) await post({ action: 'advance', goalId });
    const next = await post({ action: 'plan', goalId });
    assert.deepEqual(next.plan?.steps, ['Check 16', 'Check 17', 'Check 18']);
    await post({ action: 'finish', goalId });
    assert.equal((await setup().read()).plan, undefined);
    assert.equal((await post({ action: 'deleteGoal', goalId })).goals.length, 0);
  });

  it('learns only opted-in patterns, withdraws stale evidence, and forgets without removing source history', async () => {
    const { app, post, read } = setup();
    async function complete() {
      const a = await app.propose(f.owner, {
        permission: 'track',
        objective: 'Check package',
        steps: ['Check artifact'],
      });
      const start = await app.change(f.owner, a.id, decision(a.revision, 'start'));
      now += 120000;
      return app.change(f.owner, a.id, decision(start.revision, 'confirm'));
    }
    await complete();
    await post({ action: 'settings', alerts: 'important', learning: true });
    const one = await complete();
    const two = await complete();
    const current = await read();
    assert.equal(current.lessons.length, 2);
    assert.equal(current.suggestions.length, 1);
    assert.match(current.lessons[0].detail, /2 min/);
    const preview = await post({ action: 'plan', objective: 'Check package' });
    assert.equal(preview.plan?.explanation.filter((line) => line.includes('2 min')).length, 1);
    assert.equal(preview.lessons.length, 2);
    const saved = await post({
      action: 'routine',
      assignmentId: one.id,
      assignmentRevision: one.revision,
      title: 'Validation',
    });
    const routineId = saved.routines[0].id;
    const plan = await post({ action: 'plan', routineId });
    assert.equal(plan.plan?.permission, 'track');
    granted = false;
    const revoked = await read();
    assert.deepEqual(revoked.routines, []);
    assert.equal(revoked.plan, undefined);
    assert.equal(revoked.lessons.length, 0);
    granted = true;
    await app.change(f.owner, two.id, decision(two.revision, 'wrong_result'));
    const updated = await read();
    const item = updated.lessons.find((l) => l.assignmentId === two.id)!;
    assert.match(item.detail, /independently/);
    assert.equal((await post({ action: 'forget', lessonId: item.id })).lessons.length, 1);
    assert.equal((await post({ action: 'settings', alerts: 'inbox', learning: false })).lessons.length, 0);
    assert.equal((await read()).routines.length, 1);
    assert.equal((await app.store.list(f.owner)).length, 3);
  });
  it('retains a durable successor link and refuses to replay a past operation or propose against changed evidence', async () => {
    const { app, post } = setup();
    const original = await app.propose(f.owner, {
      objective: 'Release process',
      permission: 'track',
      steps: ['Review instructions'],
    });
    const started = await app.change(f.owner, original.id, decision(original.revision, 'start'));
    const finished = await app.change(f.owner, original.id, decision(started.revision, 'confirm'));
    const preview = await post({
      action: 'plan',
      assignmentId: finished.id,
      assignmentRevision: finished.revision,
    });
    const propose = () =>
      post({ action: 'propose', planId: preview.plan?.id, title: 'Review', steps: preview.plan?.steps });
    await assert.rejects(
      post({
        action: 'propose',
        planId: preview.plan?.id,
        title: 'Change',
        steps: ['workflow ' + randomUUID()],
      }),
    );
    const next = await propose();
    assert.deepEqual((await app.read(f.owner, next.proposalId!)).continuation, {
      id: finished.id,
      revision: finished.revision,
      origin: 'successor',
    });
    assert.equal((await app.read(f.owner, original.id)).revision, finished.revision);
    const stale = await post({
      action: 'plan',
      assignmentId: finished.id,
      assignmentRevision: finished.revision,
    });
    await app.change(f.owner, finished.id, decision(finished.revision, 'wrong_result'));
    await assert.rejects(
      post({ action: 'propose', planId: stale.plan?.id, title: 'Review', steps: stale.plan?.steps }),
    );
    assert.equal((await app.store.list(f.owner)).length, 2);
  });
  it('keeps free-text objectives manual in successor plans and saved routines', async () => {
    const { app, post } = setup();
    for (const objective of [
      'workflow ' + randomUUID(),
      'pr example/project#123',
      'Wait for review',
      'Review notes\nCheck the ledger',
    ]) {
      const first = await app.propose(f.owner, { permission: 'track', objective });
      const start = await app.change(f.owner, first.id, decision(first.revision, 'start'));
      const end = await app.change(f.owner, first.id, decision(start.revision, 'confirm'));
      const source = { assignmentId: first.id, assignmentRevision: end.revision };
      const saved = await post({ action: 'routine', ...source, title: 'Manual routine' });
      for (const input of [source, { routineId: saved.routines[0].id }]) {
        const { plan } = await post({ action: 'plan', ...input });
        assert.equal(plan?.permission, 'track');
        assert.equal(plan.changeLimit, 0);
        assert.doesNotMatch(plan.steps[0], /[\r\n]/);
        const result = await post({ action: 'propose', planId: plan.id, title: plan.title, steps: plan.steps });
        const next = await app.read(f.owner, result.proposalId!);
        assert.equal(next.status, 'proposed');
        assert.deepEqual(next.steps.map((s) => s.kind), ['manual']);
      }
    }
  });

  it('distinguishes consecutive owner decisions and keeps elapsed time stable after a later edit', async () => {
    const { app, post, read } = setup();
    await post({ action: 'settings', learning: true, alerts: 'important' });
    const a = await app.propose(f.owner, { permission: 'track', objective: 'Review', steps: ['One', 'Two'] });
    const first = await app.change(f.owner, a.id, decision(a.revision, 'start'));
    const key = noticeId(f.owner, await app.read(f.owner, a.id));
    now += 60000;
    const second = await app.change(f.owner, a.id, decision(first.revision, 'confirm'));
    const next = noticeId(f.owner, await app.read(f.owner, a.id));
    assert.ok(key && next && key !== next);
    now += 60000;
    const result = await app.change(f.owner, a.id, decision(second.revision, 'confirm'));
    const original = (await read()).lessons[0];
    assert.match(original.detail, /2 min/);
    now += 86400000;
    await app.change(f.owner, a.id, decision(result.revision, 'bad_timing'));
    const changed = (await read()).lessons[0];
    assert.equal(changed.createdAt, original.createdAt);
    assert.match(changed.detail, /timing/);
  });
  it('links a conversation proposal without overwriting a separate client draft or granting authority', async () => {
    const { desk, post, read } = setup();
    const goal = await post({ action: 'objective', title: 'Launch', milestones: ['Verify release'] });
    const saved = await post({ action: 'plan', objective: 'Keep this plan' });
    const request = { action: 'plan' as const, revision: saved.revision, goalId: goal.goals[0].id };
    const preview = await desk.preview(f.owner, {}, request);
    assert.deepEqual(preview.fromBriefing, { revision: saved.revision, goalId: request.goalId });
    const command = { objective: preview.title, steps: preview.steps, permission: preview.permission };
    const result = await desk.fromConversation(f.owner, {}, request, command);
    assert.equal(result.status, 'proposed');
    const current = await read();
    assert.equal(current.plan?.id, saved.plan?.id);
    assert.deepEqual(current.goals[0].assignmentIds, [result.id]);
    await assert.rejects(desk.fromConversation(f.owner, {}, request, command));
  });
  it('retires the matching device preview when chat proposes the same objective segment', async () => {
    const { desk, post, read } = setup();
    const goal = await post({ action: 'objective', title: 'Launch', milestones: ['Verify release'] });
    const goalId = goal.goals[0].id;
    const saved = await post({ action: 'plan', goalId });
    const request = { action: 'plan' as const, revision: saved.revision, goalId };
    const preview = await desk.preview(f.owner, {}, request);
    const result = await desk.fromConversation(f.owner, {}, request, {
      objective: preview.title,
      steps: preview.steps,
      permission: preview.permission,
    });
    const current = await read();
    await assert.rejects(
      post({ action: 'propose', planId: saved.plan?.id, title: preview.title, steps: preview.steps }),
    );
    assert.equal(current.plan, undefined);
    assert.deepEqual((await read()).goals[0].assignmentIds, [result.id]);
  });

  it('binds offers to one call, destination and revision and consumes each answer only once', async () => {
    const { desk, post, app } = setup();
    await post({ action: 'settings', learning: false, alerts: 'important' });
    const a = await app.propose(f.owner, { permission: 'track', objective: 'Blue delivery' });
    const current = await app.change(f.owner, a.id, decision(a.revision, 'start'));
    const call = { sessionId: randomUUID(), conversationId: randomUUID() };
    const read = async () => {
      const offer = await desk.spoken(f.owner, { ...call, briefing: true }, 2, async (_key, check) =>
        check(),
      );
      assert.ok(offer.offerId);
      assert(!offer.announcement?.includes('Blue'));
      return { ...call, offerId: offer.offerId, answer: 'accept' as const };
    };
    const pending = await read();
    const answer = (c: Parameters<typeof desk.spoken>[1]) => desk.spoken(f.owner, c, 2, async () => false);
    assert(!(await answer({ ...pending, sessionId: randomUUID() })).briefing);
    assert.match((await answer(pending)).briefing ?? '', /Blue delivery/);
    assert(!(await answer(pending)).briefing);
    const expired = await read();
    now += 60001;
    assert(!(await answer(expired)).briefing);
    const declined = await read();
    await answer({ ...declined, answer: 'decline' });
    assert(!(await answer(declined)).briefing);
    const stale = await read();
    await app.change(f.owner, a.id, decision(current.revision, 'confirm'));
    assert(!(await answer(stale)).briefing);
  });
  it('protects unresolved effects and creates independent checks only for exact targets', () => {
    assert.deepEqual(draft('Check team/api#1 and team/web#9').steps.slice(0, 2), [
      'pr team/api#1',
      'after none: pr team/web#9',
    ]);
    const previous = {
      id: randomUUID(),
      revision: 4,
      objective: 'Recheck',
      status: 'failed',
      steps: [
        { kind: 'workflow', status: 'running', label: 'workflow ' + randomUUID(), authorizedAt: time(now) },
        { kind: 'manual', status: 'pending', label: 'Check result' },
      ],
    } as Assignment;
    assert.throws(() => successor(previous));
    previous.steps[0].status = 'verified';
    const result = successor(previous);
    assert.equal(result.preserved.length, 1);
    assert.deepEqual(result.steps, ['Check result']);
    assert.equal(result.changeLimit, 0);
    assert.deepEqual(draft('pr team/a#1  \tThEn   pr team/b#9').steps, ['pr team/a#1', 'after 1: pr team/b#9']);
    assert.deepEqual(draft('pr team/a#1 then pr team/b#9').steps, ['pr team/a#1', 'after 1: pr team/b#9']);
    previous.steps.push(
      { kind: 'pr', label: 'pr team/a#1', detail: '', status: 'pending' },
      { kind: 'pr', label: 'pr team/b#9', status: 'pending', detail: '', dependsOn: [3] },
    );
    assert.deepEqual(successor(previous).steps, ['Check result', 'pr team/a#1', 'after 2: pr team/b#9']);
    previous.steps[2].dependsOn = [1];
    assert.deepEqual(successor(previous).steps.slice(2), ['after 1: pr team/a#1', 'after 3: pr team/b#9']);
  });
  it('gates opt-in alerts through the existing shared channel, quiet, focus, availability and reservation policy', async () => {
    const { desk, app, post } = setup();
    const proposed = await app.propose(f.owner, { permission: 'track', objective: 'Review' });
    const old = await app.read(f.owner, proposed.id);
    assert.equal(await desk.alert(f.owner, old, 'test'), false);
    now += 3000;
    await post({ action: 'settings', learning: false, alerts: 'important' });
    assert.equal(await desk.alert(f.owner, old, 'test'), false);
    const waiting = await app.change(f.owner, old.id, decision(old.revision, 'start'));
    const a = await app.read(f.owner, waiting.id);
    assert.equal(await desk.alert(f.owner, a, 'test'), true);
    const final = await app.change(f.owner, a.id, decision(a.revision, 'confirm'));
    assert.equal(await desk.alert(f.owner, await app.read(f.owner, final.id), 'test'), false);
    let activeDevice = true;
    const args = [
      {
        account: async () => ({ settings: p, revision: 1, userId: f.owner }),
        reserve: async (_u: string, _e: number, key: string) => {
          if (keys.has(key)) return false;
          keys.add(key);
          return true;
        },
      },
      {
        channels: async () => ({ push: true }),
        hasPushEndpoint: async () => activeDevice,
        busy: async () => busy,
        destinations: async () => [],
      },
      { enabled: true, dailyNotificationLimit: 3, interruptionCategories: ['commitment'] },
      clock,
    ] as unknown as ConstructorParameters<typeof InsightService>;
    const service = new InsightService(...args);
    const attempt = () =>
      service.reserveActivityAlert(
        f.owner,
        { projectId: null, assistantId: null },
        'unique',
        async () => true,
      );
    assert.equal(await attempt(), false);
    Object.assign(p, {
      enabled: true,
      push: true,
      shadow: false,
      respectAvailability: true,
      level: 'balanced',
      timeZone: 'UTC',
      quietStart: '22:00',
      quietEnd: '06:00',
    });
    assert.equal(await attempt(), false);
    now += 11 * 3600000;
    busy = true;
    assert.equal(await attempt(), false);
    busy = false;
    p.focusUntil = time(now + 5000);
    assert.equal(await attempt(), false);
    now += 6000;
    activeDevice = false;
    assert.equal(await attempt(), false);
    assert.equal(keys.size, 0);
    activeDevice = true;
    assert.equal(await attempt(), true);
    assert.equal(await attempt(), false);
  });
});
