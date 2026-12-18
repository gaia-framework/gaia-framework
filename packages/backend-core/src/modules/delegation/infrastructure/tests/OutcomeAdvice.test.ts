import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Activity } from '../../../activity/application/Activity.js';
import type { InsightService } from '../../../proactive-intelligence/application/InsightService.js';
import { adviceRequest, adviceResponse, change } from '../../application/continuity/Contract.js';
import { ContinuityService } from '../../application/continuity/ContinuityService.js';
import { lessonId } from '../../application/continuity/Learning.js';
import { outcomeAdvice } from '../../application/continuity/OutcomeAdvice.js';
import type { Assignment } from '../../domain/Assignment.js';
import { ContinuityStore } from '../persistence/ContinuityStore.js';
import { epoch, fixture, worker } from './recovery/Worker.test.fixture.js';

const repo = 'example/orchid';
const next = 'e'.repeat(40);
const sync = (commit: string, repository = repo) => 'sync ' + repository + ' ' + commit + ' main';
const build = (commit: string, repository = repo) => 'build ' + repository + ' ' + commit + ' iOS';
const target = { steps: [sync(next)] };

describe('Advice from prior outcomes', function () {
  this.timeout(30000);
  let f: Awaited<ReturnType<typeof fixture>>;
  beforeEach(async () => {
    f = await fixture();
  });
  afterEach(async () => f.close());

  function setup() {
    let now = epoch;
    const clock = () => now;
    const { db, owner } = f;
    const app = worker(db, clock);
    app.capabilities.planning = { enabled: true, maxReplans: 3, shadow: false };
    const insights = {
      briefingItems: async () => [],
      delegationGoals: async () => [],
    } as unknown as InsightService;
    const store = new ContinuityStore(db);
    const desk = new ContinuityService(store, app, new Activity(app, {}), insights, clock);
    const read = () => store.read(owner, {});
    const update = async (body: object) =>
      desk.update(owner, change.parse({ revision: (await read()).revision, ...body }));
    const learn = (learning: boolean) => {
      now += 1000;
      return update({ action: 'settings', alerts: 'inbox', learning });
    };
    const ask = async (body: object = target) =>
      adviceResponse.parse(
        await desk.advice(owner, adviceRequest.parse({ revision: (await read()).revision, ...body })),
      );

    async function record(steps: string[], fields: Partial<Assignment> = {}) {
      now += 60000;
      const proposal = await app.prepareProposal(owner, {
        permission: 'track',
        objective: 'Verify release ' + (now - epoch) / 60000,
        steps,
      });
      const a: Assignment = { ...proposal, status: 'completed', ...fields };
      for (const step of a.steps) {
        if (a.status === 'failed' && step === a.steps.at(-1)) step.status = 'failed';
        else {
          step.status = 'verified';
          step.verifiedAt = a.createdAt;
        }
      }
      await app.store.create(owner, a);
      return a;
    }
    async function verified(hex: string, fields?: Partial<Assignment>) {
      const pin = hex.repeat(40);
      return record([sync(pin), build(pin)], fields);
    }
    return { app, desk, ask, update, read, learn, record, verified };
  }

  it('uses only the current bound repository and commit for routine previews without saving or starting work', async () => {
    const { app, desk, learn, record, update, verified, read, ask } = setup();
    await learn(true);
    const source = await record([sync('a'.repeat(40))]);
    const state = await update({
      action: 'routine',
      assignmentId: source.id,
      assignmentRevision: source.revision,
      title: 'Verify Orchid',
    });
    const routine = { id: state.routines[0].id, version: 1 };
    const a = await verified('b', { routine });
    const b = await verified('c', { routine });
    await verified('d', { routine: { ...routine, version: 2 } });
    const before = await read();
    const preview = (repository: string) =>
      desk.preview(
        f.owner,
        {},
        {
          action: 'plan',
          routineId: routine.id,
          revision: before.revision,
          inputs: { p1: repository, p2: next, p3: 'main' },
        },
      );
    const result = await preview(repo);
    assert.deepEqual(result.steps, target.steps);
    assert(result.advice);
    assert.equal(result.advice.check, build(next));
    assert.deepEqual(
      result.advice.examples.map((row) => row.assignmentId),
      [b.id, a.id],
    );
    assert.equal((await preview('example/unrelated')).advice, undefined);
    assert.equal((await ask({ routineId: routine.id })).advice?.check, undefined);
    assert.deepEqual(await read(), before);
    assert.equal((await app.store.list(f.owner)).length, 4);
    const saved = await update({
      action: 'plan',
      routineId: routine.id,
      inputs: { p1: repo, p2: next, p3: 'main' },
    });
    assert(saved.plan);
    const request = { planId: saved.plan.id, steps: saved.plan.steps };
    assert.equal((await ask(request)).advice?.check, build(next));
    assert.equal((await ask({ steps: request.steps })).advice, undefined);
    assert.equal((await ask({ ...request, steps: [sync(next, 'other/project')] })).advice, undefined);
    await assert.rejects(ask({ ...request, planId: randomUUID() }));
    await update({ action: 'discard', planId: saved.plan.id });
    await assert.rejects(ask(request));
    assert.deepEqual(await f.db('receipts').select(), []);
  });

  it('excludes pre-consent, foreign, hidden and forgotten evidence and requires the current revision', async () => {
    const { app, ask, read, learn, update, verified } = setup();
    await verified('a');
    await assert.rejects(ask());
    await learn(true);
    await verified('b', { projectId: randomUUID() });
    await verified('c', { assistantId: randomUUID() });
    const hidden = await verified('d');
    const one = await verified('f');
    app.proof.visible = async (_, a) => a.id !== hidden.id;
    assert.equal((await ask()).advice, undefined);
    const before = await read();
    app.proof.visible = async () => true;
    const result = await ask();
    assert(result.advice);
    assert.equal(result.advice.check, build(next));
    assert.deepEqual(
      result.advice.examples.map((row) => row.assignmentId),
      [one.id, hidden.id],
    );
    assert.deepEqual(await read(), before);
    await update({ action: 'forget', lessonId: lessonId(hidden.id) });
    assert.equal((await ask()).advice, undefined);
    await assert.rejects(ask({ ...target, revision: before.revision }));
    await learn(false);
    await assert.rejects(ask());
    await learn(true);
    assert.equal((await ask()).advice, undefined);
  });

  it('persists an explicit dismissal without changing the saved draft, assignment or approval history', async () => {
    const { app, ask, learn, verified, update, read } = setup();
    await learn(true);
    await verified('a');
    await verified('b');
    await update({ action: 'plan', objective: 'Verify release', milestones: target.steps });
    const before = await read();
    const assignments = await app.store.list(f.owner);
    const { advice } = await ask();
    assert(advice);
    const dismissal = { action: 'dismissAdvice', adviceId: advice.id, revision: before.revision };
    await update(dismissal);
    await assert.rejects(update(dismissal));
    assert.deepEqual((await read()).plan, before.plan);
    assert.equal((await setup().ask()).advice, undefined);
    assert.deepEqual(await app.store.list(f.owner), assignments);
  });

  it('distinguishes repeated recent failures from recovery and excludes the reviewed assignment itself', async () => {
    const { ask, learn, record } = setup();
    await learn(true);
    await record([sync('a'.repeat(40))]);
    const failed = { status: 'failed' as const };
    await record([sync('b'.repeat(40))], failed);
    assert.equal((await ask()).advice, undefined);
    const last = await record([sync('c'.repeat(40))], failed);
    const { advice } = await ask();
    assert(advice);
    assert.match(advice.detail, /2 of 3/);
    assert.match(advice.detail, /unconfirmed/);
    assert.equal(advice.check, undefined);
    assert.equal((await ask({ assignmentId: last.id })).advice, undefined);
    await record([sync('d'.repeat(40))]);
    assert.equal((await ask()).advice, undefined);
  });

  it('bounds examples and suppresses an outdated success pattern when the owner corrects an outcome', async () => {
    const { record, ask, learn } = setup();
    await learn(true);
    const ids: string[] = [];
    for (const hex of 'abcdef') ids.unshift((await record([sync(hex.repeat(40))])).id);
    const { advice } = await ask();
    assert(advice);
    assert.equal(advice.check, undefined);
    assert.match(advice.detail, /6 comparable/);
    assert.deepEqual(
      advice.examples.map((row) => row.assignmentId),
      ids.slice(0, 5),
    );
    await record([sync('7'.repeat(40))], { feedback: 'wrong_result' });
    assert.equal((await ask()).advice, undefined);
  });

  it('never treats an identical release retry or a hex-shaped branch name as independent support', async () => {
    const { record, verified } = setup();
    const first = await verified('a');
    const retry = await verified('a');
    assert.equal(outcomeAdvice([retry, first], target), undefined);
    const branch = 'b'.repeat(40);
    const history: Assignment[] = [];
    for (const pin of ['c'.repeat(40), 'd'.repeat(40)]) {
      history.push(await record(['sync ' + repo + ' ' + pin + ' ' + branch, build(pin)]));
    }
    const preview = (ref: string) => outcomeAdvice(history, { steps: ['sync ' + repo + ' ' + next + ' ' + ref] });
    assert.equal(preview(branch)?.check, build(next));
    assert.equal(preview('f'.repeat(40)), undefined);
  });

  it('declines unverifiable, corrected, conflicting or duplicate checks and never reuses historical pins', async () => {
    const { verified } = setup();
    const first = await verified('a');
    const second = await verified('b');
    const history = [second, first];
    const changed = (fields: Partial<Assignment>) => outcomeAdvice([{ ...second, ...fields }, first], target);
    assert.equal(outcomeAdvice(history, target)?.check, build(next));
    const routine = { id: randomUUID(), version: 1 };
    assert.equal(changed({ routine }), undefined);
    const runs = history.map((row) => ({ ...row, routine }));
    assert.equal(outcomeAdvice(runs, target), undefined);
    assert.equal(outcomeAdvice(runs, { ...target, routine })?.check, build(next));
    assert.equal(outcomeAdvice(runs, { ...target, routine: { ...routine, version: 2 } }), undefined);
    assert.equal(outcomeAdvice(history, { steps: [sync(next), build(next)] }), undefined);
    assert.equal(outcomeAdvice(history, { steps: [sync(next, 'example/other')] }), undefined);
    assert.equal(outcomeAdvice(history, { steps: ['sync example/orchid incomplete'] }), undefined);
    assert.equal(changed({ status: 'uncertain' }), undefined);
    assert.equal(changed({ feedback: 'wrong_context' }), undefined);
    assert.equal(changed({ replanDepth: 1 }), undefined);
    assert.equal(changed({ auditWarning: 'evidence revoked' }), undefined);
    const [base, check] = second.steps;
    assert.equal(changed({ steps: [base, { ...check, verifiedAt: undefined }] }), undefined);
    assert.equal(changed({ steps: [base, { ...check, dependsOn: [1] }] }), undefined);
    assert.equal(
      changed({ steps: [base, { ...check, label: check.label.replace('iOS', 'Android') }] }),
      undefined,
    );
    assert.equal(changed({ steps: [base, { ...check, label: build('f'.repeat(40)) }] }), undefined);
  });
});
