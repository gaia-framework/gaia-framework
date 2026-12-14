import * as visits from '../persistence/db/knex/migrations/insights/20261213000500_insight_reviews.js';
import * as continuity from '../persistence/db/knex/migrations/insights/20261214000300_insight_continuity.js';
import * as alerts from '../persistence/db/knex/migrations/insights/20261214000400_insight_alerts.js';
import * as controls from '../persistence/db/knex/migrations/insights/20261214000100_insight_controls.js';
import { memoryActionFingerprint } from '../../../../core/application/services/memory/MemoryActionService.js';
import { creationFingerprint } from './CreationProof.js';
import * as operations from '../persistence/db/knex/migrations/insights/20261213000300_insight_operations.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Container } from 'inversify';
import knex, { type Knex } from 'knex';
import sinon from 'sinon';
import CoreTypes from '../../../../core/infrastructure/di/types.js';
import type { Account, Item, Preview, Sources } from '../../application/Ports.js';
import { InsightService } from '../../application/InsightService.js';
import { InsightWorker } from '../../application/InsightWorker.js';
import { reference } from '../../application/Selection.js';
import { day, defaults, iso, personal, type Candidate } from '../../domain/Insight.js';
import { up as createInsights } from '../persistence/db/knex/migrations/insights/20261213000100_create_insights.js';
import { up, down } from '../persistence/db/knex/migrations/insights/20261213000200_initiative.js';
import { KnexInsightRepository } from '../persistence/KnexInsightRepository.js';
import { InitiativeService } from './InitiativeService.js';
import { MemoryReader } from '../sources/MemoryReader.js';
import {
  up as createReports,
  down as dropReports,
} from '../persistence/db/knex/migrations/insights/20261213000400_insight_reports.js';

describe('Procedure evidence for workflow drafts', () => {
  it('cites the actual verification and drops it when its scope or consent no longer matches', async () => {
    const now = Date.parse('2030-03-01T10:00:00Z');
    const quote = 'I verified all rows were present.';
    const source = {
      messageId: 'verified',
      conversationId: 'second',
      role: 'success_check',
      observedAt: now,
      quote,
    };
    const record = {
      id: randomUUID(),
      kind: 'procedural',
      state: 'verified',
      projectId: null,
      conversationId: 'first',
      messageId: 'main',
      observedAt: now - 3000,
      quote: 'I ran the import.',
      verification: quote,
      support: [source],
    };
    const deps = [
      { learning: async () => true, privateChat: async () => true, list: async () => [record] },
      {},
      { getConversationById: async () => ({ userId: 'owner' }) },
      { forProject: async () => personal, resolve: async () => personal },
      {},
      {},
      {},
    ] as unknown as ConstructorParameters<typeof MemoryReader>;
    const reader = new MemoryReader(...deps);
    const owner = {
      userId: 'owner',
      since: now - 5000,
      settings: { ...defaults(), sources: ['learned'] },
    } as Account;
    const read = () => reader.read(owner, personal, now);
    const result = await read();
    const proof = result.candidates[0].evidence[1];
    assert.equal(proof.conversationId, 'second');
    assert.equal(proof.messageId, 'verified');
    assert.equal(proof.observedAt, iso(now));
    source.observedAt = owner.since - 1;
    assert.equal((await read()).candidates.length, 0);
    source.observedAt = now;
    sinon.stub(reader, 'authorized').resolves(true).withArgs('owner', personal, 'second').resolves(false);
    assert.equal((await read()).candidates.length, 0);
  });
});

describe('Private initiative controls', () => {
  let db: Knex;
  let owner: Account;
  let item: Item;
  let candidate: Candidate;
  let repository: KnexInsightRepository;
  let service: InitiativeService;
  let now: number;
  let model: string;
  let modelLimit: number;
  let enabled: boolean;
  const userId = 'owner';
  const createConversation = sinon.stub();
  const createRun = sinon.stub();
  const getRun = sinon.stub();
  const handle = sinon.stub();
  const hasCreatedAction = sinon.stub();

  beforeEach(async () => {
    db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    await db.raw('PRAGMA foreign_keys = ON');
    await db.schema.createTable('users', (t) => t.string('id').primary());
    await db('users').insert({ id: userId });
    await createInsights(db);
    await operations.up(db);
    await visits.up(db);
    await continuity.up(db);
    await alerts.up(db);
    await up(db);
    await createReports(db);
    await controls.up(db);
    repository = new KnexInsightRepository(db);
    now = Date.parse('2030-03-01T10:00:00Z');
    model = 'test-model';
    modelLimit = 10;
    enabled = true;

    const config = {
      getOptionalBoolean: (path: string) => !path.endsWith('.shadow') && enabled,
      getOptionalString: () => model,
      getOptionalNumber: (path: string) =>
        path === 'proactiveIntelligence.dailyModelLimit' ? modelLimit : undefined,
    };
    const container = new Container();
    container.bind(CoreTypes.KnexClient).toConstantValue(db);
    container.bind(CoreTypes.ConfigService).toConstantValue(config);
    createConversation.reset();
    createRun.reset();
    createConversation.callsFake(async (input) => ({ ...input, id: 'private' }));
    createRun.resolves({ runId: 'run', status: 'queued', conversationId: 'private' });
    container.bind(CoreTypes.ConversationAppService).toConstantValue({ createConversation });
    getRun.reset();
    getRun.resolves({ status: 'running' });
    handle.reset();
    handle.resolves({ id: 'temporary' });
    hasCreatedAction.reset();
    hasCreatedAction.resolves(true);
    container.bind(CoreTypes.CognitiveMemoryStore).toConstantValue({ hasCreatedAction });
    container.bind(CoreTypes.RunAppService).toConstantValue({ createRun, getRun });
    container.bind(CoreTypes.ToolRegistry).toConstantValue({
      findToolForFunction: (name: string) => ({
        id: name === 'create_scheduled_task' ? 'scheduledTasks' : 'insights',
        handle,
      }),
      resolveForUser: async () => [{ name: 'create_scheduled_task' }],
    });

    service = new InitiativeService(container, () => now);
    const prefs = {
      ...defaults(),
      revision: 1,
      enabled: true,
      model: true,
      investigate: true,
      sources: ['activity'],
    };
    await repository.save(await repository.account(userId), prefs, now);
    owner = await repository.account(userId);
    candidate = {
      ...personal,
      title: 'Example',
      key: 'check',
      kind: 'failure',
      summary: 'Needs review',
      why: 'Recent failure',
      classification: 'verified',
      urgent: false,
      verifiedAt: iso(now),
      expiresAt: iso(now + 3 * day),
      actions: ['draft'],
      evidence: [
        { source: 'activity', label: 'Test task', excerpt: 'Sensitive source text', observedAt: iso(now) },
      ],
    };
    item = reference(owner, candidate, now);
    await db('insight_items').insert(item);
  });

  afterEach(async () => {
    await controls.down(db);
    await dropReports(db);
    await alerts.down(db);
    await continuity.down(db);
    await visits.down(db);
    await operations.down(db);
    await down(db);
    await db.destroy();
  });

  async function preview(action: string) {
    const intent: Preview = {
      id: randomUUID(),
      userId,
      itemId: item.id,
      revision: item.revision,
      epoch: owner.revision,
      action,
      expires: now + 300000,
      used: false,
    };
    await repository.preview(intent);
    const description = await service.describe(owner, candidate, action, intent.id);
    assert.equal(await repository.consume(intent, now), true);
    return { intent, description };
  }

  async function execute(action: string) {
    const { intent } = await preview(action);
    return service.execute(owner, candidate, intent);
  }

  const apply = () => service.applyStanding(owner, candidate, item, now);

  async function learnedCommitment() {
    await repository.save(owner, { ...owner.settings, revision: 2, sources: ['learned'] }, now);
    owner = await repository.account(userId);
    candidate.kind = 'commitment';
    candidate.classification = 'supported';
    candidate.key = 'memory:' + randomUUID();
    candidate.evidence[0].source = 'learned';
    candidate.evidence[0].messageId = randomUUID();
    item = reference(owner, candidate, now);
    await db('insight_items').insert(item);
    return preview('create_reminder');
  }

  it('respects lower owner budgets when offering delegation and linked approvals', async () => {
    modelLimit = 10;
    owner.settings.dailyModelLimit = 0;
    assert.ok(!(await service.actions(owner, candidate)).includes('delegate_checklist'));
    owner.settings.dailyModelLimit = 1;
    assert.ok((await service.actions(owner, candidate)).includes('delegate_checklist'));
    await assert.rejects(learnedCommitment());
    assert.ok(!(await service.actions(owner, candidate)).includes('create_reminder'));
  });

  it('leaves the last model slot available when a two-request automation cannot start', async () => {
    modelLimit = 2;
    const { intent } = await learnedCommitment();
    const bucket = 'model:2030-03-01';
    assert.ok(await repository.reserve(userId, owner.revision, 'first', bucket, modelLimit, now, 0));
    now += 61000;
    const receipt = await service.execute(owner, candidate, intent);
    assert.equal(receipt.status, 'limited');
    assert.equal(createConversation.callCount, 0);
    assert.equal(createRun.callCount, 0);
    assert.deepEqual(await db('insight_reservations').where({ userId }).pluck('effect'), ['first']);
    assert.ok(await repository.reserve(userId, owner.revision, 'last', bucket, modelLimit, now, 60000));
  });

  it('does not consume a proposal slot when the continuation was already reserved', async () => {
    const { intent } = await learnedCommitment();
    const continuation = 'automation:result:' + intent.id;
    assert.ok(
      await repository.reserve(userId, owner.revision, continuation, 'model:2030-03-01', modelLimit, now, 0),
    );
    now += 61000;
    assert.equal((await service.execute(owner, candidate, intent)).status, 'limited');
    assert.equal(createRun.callCount, 0);
    assert.deepEqual(await db('insight_reservations').where({ userId }).pluck('effect'), [continuation]);
  });

  it('admits only one complete pair when two workers compete for three model slots', async () => {
    const reserve = (id: string) =>
      repository.reserve(
        userId,
        owner.revision,
        [id + ':proposal', id + ':result'],
        'model:2030-03-01',
        3,
        now,
        0,
      );
    const outcomes = await Promise.all([reserve('a'), reserve('b')]);
    assert.equal(outcomes.filter(Boolean).length, 1);
    const winner = outcomes[0] ? 'a' : 'b';
    const keys = await db('insight_reservations').where({ userId }).orderBy('effect').pluck('effect');
    assert.deepEqual(keys, [winner + ':proposal', winner + ':result']);
    assert.ok(await repository.reserve(userId, owner.revision, 'last', 'model:2030-03-01', 3, now, 0));
  });

  it('enforces the rolling cap, spacing, current epoch and replay protection for pairs', async () => {
    now = Date.parse('2030-03-01T23:59:59Z');
    const pair = ['proposal', 'result'] as const;
    const reserve = () => repository.reserve(userId, owner.revision, pair, 'model:2030-03-02', 3, now, 60000);
    assert.ok(await repository.reserve(userId, owner.revision, 'prior', 'model:2030-03-01', 3, now, 0));
    now += 1000;
    assert.equal(await reserve(), false);
    now += 59000;
    assert.equal(await repository.reserve(userId, 0, pair, 'model:2030-03-02', 3, now, 0), false);
    assert.ok(await reserve());
    assert.equal(
      await repository.reserve(userId, owner.revision, 'extra', 'model:2030-03-02', 3, now, 0),
      false,
    );
    now += day;
    assert.equal(
      await repository.reserve(userId, owner.revision, pair, 'model:2030-03-03', 3, now, 0),
      false,
    );
    const keys = await db('insight_reservations').where({ userId }).orderBy('effect').pluck('effect');
    assert.deepEqual(keys, ['prior', 'proposal', 'result']);
  });

  it('prevents a second Run, changed payload, mismatched Run or repeated dispatch', async () => {
    const { intent } = await learnedCommitment();
    const second = await preview('create_reminder');
    const receipt = await service.execute(owner, candidate, intent);
    assert.equal(receipt.status, 'review_requested');
    assert.equal(createConversation.firstCall.args[0].assistantId, null);
    assert.equal(createConversation.firstCall.args[0].fresh, false);
    assert.equal((await service.actions(owner, candidate)).includes('create_reminder'), false);
    await assert.rejects(service.execute(owner, candidate, second.intent));
    assert.equal(createRun.callCount, 1);
    const input = await service.prepared(owner, candidate, intent);
    const ctx = { userId, runId: 'run', conversation: { id: 'private' }, authorizeDispatch: async () => {} };
    await assert.rejects(service.dispatch(owner, candidate, intent, { ...input, parameters: {} }, ctx));
    await assert.rejects(service.dispatch(owner, candidate, intent, input, { ...ctx, runId: 'other' }));
    assert.equal(handle.callCount, 0);
    assert.equal((await service.dispatch(owner, candidate, intent, input, ctx)).status, 'created');
    await assert.rejects(service.dispatch(owner, candidate, intent, input, ctx));
    assert.equal(handle.callCount, 1);
    assert.equal(handle.firstCall.args[0], 'create_scheduled_task');
  });

  it('allows a new review only when the original Run is known to have ended without dispatch', async () => {
    const { intent } = await learnedCommitment();
    await service.execute(owner, candidate, intent);
    getRun.resolves({ id: 'run', userId, conversationId: 'other', status: 'completed' });
    assert.ok(!(await service.actions(owner, candidate)).includes('create_reminder'));
    getRun.resolves({ id: 'run', userId, conversationId: 'private', status: 'completed' });
    assert.ok((await service.actions(owner, candidate)).includes('create_reminder'));
    assert.equal((await service.activity(owner, item))[0].status, 'not_created');
    assert.equal(handle.callCount, 0);
  });

  it('reconciles an uncertain dispatch only against the exact native reservation after the intent expires', async () => {
    const { intent } = await learnedCommitment();
    await service.execute(owner, candidate, intent);
    const input = await service.prepared(owner, candidate, intent);
    const ctx = { userId, runId: 'run', conversation: { id: 'private' }, authorizeDispatch: async () => {} };
    handle.rejects(new Error('Lost completion'));
    await assert.rejects(service.dispatch(owner, candidate, intent, input, ctx));
    const { commitmentMemoryId, ...payload } = handle.firstCall.args[1];
    const fingerprint = memoryActionFingerprint(payload);
    const row = await db('insight_initiative_receipts').where({ id: intent.id }).first();
    assert.equal(row.effectFingerprint, fingerprint);
    assert.equal(row.status, 'uncertain');
    assert.doesNotMatch(JSON.stringify(row), /Sensitive source text/);
    now += 300001;
    await db('insight_intents').where({ id: intent.id }).del();
    hasCreatedAction.rejects(new Error('Unavailable'));
    await apply();
    assert.equal((await service.activity(owner, item))[0].status, 'uncertain');
    hasCreatedAction.resolves(false);
    assert.ok(!(await service.actions(owner, candidate)).includes('create_reminder'));
    assert.equal((await service.activity(owner, item))[0].status, 'uncertain');
    hasCreatedAction.withArgs(userId, null, commitmentMemoryId, 'reminder', fingerprint).resolves(true);
    await Promise.all([apply(), apply()]);
    assert.equal((await service.activity(owner, item))[0].status, 'created');
    assert.ok(!(await service.actions(owner, candidate)).includes('create_reminder'));
    assert.equal(createRun.callCount, 1);
    assert.equal(handle.callCount, 1);
  });

  it('does not treat handler responses or completed runs as proof after dispatch', async () => {
    const { intent } = await learnedCommitment();
    await service.execute(owner, candidate, intent);
    const input = await service.prepared(owner, candidate, intent);
    const ctx = { userId, runId: 'run', conversation: { id: 'private' }, authorizeDispatch: async () => {} };
    hasCreatedAction.resolves(false);
    const result = await service.dispatch(owner, candidate, intent, input, ctx);
    assert.equal(result.status, 'uncertain');
    getRun.resolves({ id: 'run', userId, conversationId: 'private', status: 'completed' });
    assert.ok(!(await service.actions(owner, candidate)).includes('create_reminder'));
    await assert.rejects(service.dispatch(owner, candidate, intent, input, ctx));
    assert.equal((await service.activity(owner, item))[0].status, 'uncertain');
    assert.equal(handle.callCount, 1);
  });

  it('binds watcher and workflow proofs to native arguments including the project', () => {
    const draft = { name: 'Draft', draft: { schemaVersion: 1 } };
    assert.equal(
      creationFingerprint('p', { procedureMemoryId: 'id', ...draft }),
      memoryActionFingerprint({ ...draft, projectId: 'p' }),
    );
    assert.equal(
      creationFingerprint(null, { commitmentMemoryId: 'id', name: 'Watch' }),
      memoryActionFingerprint({ name: 'Watch' }),
    );
  });

  it('rechecks a crashed dispatch only for its original target, never on a missing or revoked source', async () => {
    const { intent } = await learnedCommitment();
    await service.execute(owner, candidate, intent);
    const input = await service.prepared(owner, candidate, intent);
    const ctx = { userId, runId: 'run', conversation: { id: 'private' }, authorizeDispatch: async () => {} };
    hasCreatedAction.resolves(false);
    await service.dispatch(owner, candidate, intent, input, ctx);
    const receipts = 'insight_initiative_receipts';
    await db(receipts).where({ id: intent.id }).update({ status: 'dispatching' });
    hasCreatedAction.resetHistory();
    hasCreatedAction.resolves(true);
    await apply();
    assert.equal(hasCreatedAction.callCount, 0);
    now += 300001;
    await service.applyStanding(owner, { ...candidate, key: 'memory:' + randomUUID() }, item, now);
    await service.applyStanding(owner, candidate, { ...item, userId: 'other' }, now);
    await service.applyStanding(
      { ...owner, settings: { ...owner.settings, sources: [] } },
      candidate,
      item,
      now,
    );
    assert.equal(hasCreatedAction.callCount, 0);
    await apply();
    assert.equal((await service.activity(owner, item))[0].status, 'created');
    assert.equal(hasCreatedAction.callCount, 1);
    assert.equal(handle.callCount, 1);
  });

  it('prepares topic-specific checks and corroboration using only finite codes from the existing grant', async () => {
    candidate.kind = 'dependency';
    candidate.confirmedDueAt = iso(now + 2 * day);
    candidate.evidence.push({ ...candidate.evidence[0], source: 'memory', label: 'Second source' });
    await repository.save(owner, { ...owner.settings, revision: 2, sources: ['activity', 'memory'] }, now);
    owner = await repository.account(userId);
    item = reference(owner, candidate, now);
    await db('insight_items').insert(item);
    await execute('allow_checklist_refresh');
    await apply();
    const prepared = await db('insight_checklists').where({ userId, itemId: item.id }).first();
    assert.deepEqual(JSON.parse(prepared.plan), ['deadline', 'corroborate', 'handoff', 'owner', 'resolve']);
    const receipt = await execute('review_checklist');
    assert.match(receipt.summary, /Compare the sources/);
    assert.match(receipt.summary, /dependency cleared/);
    assert.ok(receipt.summary.includes(candidate.confirmedDueAt));
    assert.equal(handle.callCount + createRun.callCount, 0);
  });

  it('keeps report and checklist grants independent and stores only aggregate report data', async () => {
    await execute('allow_report_refresh');
    await execute('allow_checklist_refresh');
    await apply();
    const report = await db('insight_reports').where({ userId }).first();
    assert.deepEqual(JSON.parse(report.plan), { total: 1, sources: 1, recent: 1 });
    assert.match((await execute('review_report')).summary, /Sensitive source text/);
    await execute('revoke_report_refresh');
    assert.equal((await db('insight_reports')).length, 0);
    assert.equal((await execute('review_checklist')).status, 'reviewed');
    await assert.rejects(execute('review_report'));
  });

  function reviewServices() {
    const sources: Sources = {
      initiative: service,
      collect: async () => [candidate],
      destinations: async () => [personal],
      valid: async () => true,
      catalog: async () => [],
      channels: async () => ({ toast: false, push: false }),
      notify: async () => {
        throw new Error('Unexpected delivery');
      },
      voiceAllowed: async () => false,
      investigate: async () => '',
      rank: async () => [],
    };
    const policy = {
      enabled: true,
      shadow: false,
      actionsEnabled: true,
      model,
      dailyModelLimit: 1,
      dailyNotificationLimit: 0,
      reconcileIntervalMs: 60000,
    };
    const inbox = new InsightService(repository, sources, policy, () => now);
    const worker = new InsightWorker(repository, sources, policy, () => now);
    return { inbox, worker };
  }

  const choices = [
    ['deadline', 1800],
    ['before_15m', 1785],
    ['before_1h', 1740],
    ['morning', 1380],
    ['custom', 25],
    ['in_1h', 60],
  ] as const;

  for (const [reminderTiming, minutes] of choices) {
    it('binds the preview and approval to the same ' + reminderTiming + ' reminder instant', async () => {
      candidate.confirmedDueAt = iso(now + 1800 * 60000);
      await learnedCommitment();
      const { inbox } = reviewServices();
      const action = 'create_reminder';
      const revision = item.revision;
      const expected = iso(now + minutes * 60000);
      const request = {
        action,
        revision,
        reminderTiming,
        ...(reminderTiming === 'custom' ? { remindAt: expected } : {}),
      };
      const view = await inbox.preview(userId, item.id, request);
      assert.ok(view.description.includes(expected));
      assert.equal((await repository.intent(userId, view.id))?.remindAt, expected);
      assert.equal(createRun.callCount + handle.callCount, 0);
      now += 3000;
      await inbox.confirm(userId, item.id, { revision, previewId: view.id });
      const input = await inbox.approvedAutomation(userId, view.id, action);
      const intent = await repository.intent(userId, view.id);
      assert.ok(intent);
      const ctx = {
        userId,
        runId: 'run',
        conversation: { id: 'private' },
        authorizeDispatch: async () => {},
      };
      const result = await service.dispatch(owner, candidate, intent, input, ctx);
      assert.equal(result.status, 'created');
      assert.equal(handle.firstCall.args[1].schedule.dueAt, expected);
    });
  }

  it('rejects tampered times and changed deadlines between preview and confirmation', async () => {
    candidate.confirmedDueAt = iso(now + day);
    await learnedCommitment();
    const { inbox } = reviewServices();
    const request = {
      action: 'create_reminder',
      revision: item.revision,
      reminderTiming: 'deadline' as const,
    };
    const first = await inbox.preview(userId, item.id, request);
    await db('insight_intents')
      .where({ id: first.id })
      .update({ remindAt: iso(now + day / 2) });
    const confirm = (previewId: string) =>
      inbox.confirm(userId, item.id, { revision: item.revision, previewId });
    await assert.rejects(confirm(first.id));
    const second = await inbox.preview(userId, item.id, request);
    candidate.confirmedDueAt = iso(now + 120000);
    await assert.rejects(confirm(second.id));
    assert.equal(createRun.callCount + handle.callCount, 0);
  });

  it('keeps the legacy one-hour choice and withholds deadline choices without a confirmed date', async () => {
    await learnedCommitment();
    const { inbox } = reviewServices();
    const request = { action: 'create_reminder', revision: item.revision };
    for (const reminderTiming of ['deadline', 'before_15m', 'before_1h', 'morning'] as const) {
      await assert.rejects(inbox.preview(userId, item.id, { ...request, reminderTiming }));
    }
    const legacy = await inbox.preview(userId, item.id, request);
    assert.ok(legacy.description.includes(iso(now + 3600000)));
    const at = (time: number) =>
      inbox.preview(userId, item.id, {
        ...request,
        reminderTiming: 'custom',
        remindAt: iso(time),
      });
    await assert.rejects(at(now + 365 * day + 1));
    assert.ok((await at(now + 365 * day)).description.includes(iso(now + 365 * day)));
    const passing = await at(now + 1000);
    now += 1000;
    await assert.rejects(inbox.confirm(userId, item.id, { revision: item.revision, previewId: passing.id }));
    assert.equal(createRun.callCount + handle.callCount, 0);
  });

  it('rejects past and late reminders and rechecks time when the claim begins', async () => {
    candidate.confirmedDueAt = iso(now + 120000);
    await learnedCommitment();
    const { inbox } = reviewServices();
    const request = { action: 'create_reminder', revision: item.revision };
    await assert.rejects(inbox.preview(userId, item.id, request));
    for (const offset of [-1, 0, 120001, 366 * day]) {
      await assert.rejects(
        inbox.preview(userId, item.id, {
          ...request,
          reminderTiming: 'custom',
          remindAt: iso(now + offset),
        }),
      );
    }
    const view = await inbox.preview(userId, item.id, { ...request, reminderTiming: 'deadline' });
    await inbox.confirm(userId, item.id, { revision: item.revision, previewId: view.id });
    const intent = await repository.intent(userId, view.id);
    assert.ok(intent);
    const input = await service.prepared(owner, candidate, intent);
    const ctx = {
      userId,
      runId: 'run',
      conversation: { id: 'private' },
      authorizeDispatch: async () => {
        now += 120000;
      },
    };
    await assert.rejects(service.dispatch(owner, candidate, intent, input, ctx), /time has passed/);
    assert.equal(handle.callCount, 0);
  });

  it('exercises the owner preview, worker sweep, review and changed-evidence path through the inbox', async () => {
    const { inbox, worker } = reviewServices();
    async function confirm(action: string) {
      const revision = item.revision;
      const preview = await inbox.preview(userId, item.id, { action, revision });
      return inbox.confirm(userId, item.id, { revision, previewId: preview.id });
    }

    const { items } = await inbox.list(userId, {});
    assert.ok(items[0].actions.includes('allow_checklist_refresh'));
    await confirm('allow_checklist_refresh');
    await worker.sweep();
    const refreshed = await inbox.get(userId, item.id);
    assert.ok(refreshed.actions.includes('review_checklist'));
    assert.match((await confirm('review_checklist')).summary, /Test task/);

    const stale = await inbox.preview(userId, item.id, {
      action: 'delegate_checklist',
      revision: item.revision,
    });
    candidate.summary = 'Source correction';
    now += 120000;
    await worker.sweep();
    await assert.rejects(inbox.confirm(userId, item.id, { revision: item.revision, previewId: stale.id }));
    assert.equal((await inbox.get(userId, item.id)).actions.includes('review_checklist'), false);
    assert.equal(createRun.callCount, 0);
  });

  it('prepares local checklists at the granted cadence, revokes and deletes derived data', async () => {
    await apply();
    assert.deepEqual(await service.activity(owner, item), []);
    const { description, intent } = await preview('allow_checklist_refresh');
    assert.match(description, /24 hours/);
    assert.equal((await service.execute(owner, candidate, intent)).status, 'granted');
    await assert.rejects(service.execute(owner, candidate, intent), /changed/);
    await Promise.all([apply(), apply()]);
    const prepared = await db('insight_checklists').where({ userId }).first();
    assert.deepEqual(JSON.parse(prepared.plan), ['retry', 'resolve']);
    assert.doesNotMatch(JSON.stringify(prepared), /Sensitive source text/);
    now += 6 * 3600000;
    await apply();
    const receipts = await service.activity(owner, item);
    assert.equal(receipts.filter((a) => a.action === 'refresh_checklist').length, 2);
    assert.doesNotMatch(JSON.stringify(receipts), /Sensitive/);
    assert.match((await execute('review_checklist')).summary, /Test task/);
    assert.equal((await execute('revoke_checklist_refresh')).status, 'revoked');
    now += 6 * 3600000;
    await apply();
    assert.equal((await service.actions(owner, candidate)).includes('review_checklist'), false);
    assert.equal(createRun.callCount, 0);
    await db('insight_items').delete();
    assert.deepEqual(await service.activity(owner, item), []);
  });

  it('requires the exact destination and an active or elapsed snooze before offering actions', async () => {
    const account = { ...owner, grantedAt: { activity: now + 1 } };
    assert.deepEqual(await service.actions(account, candidate), []);
    await db('insight_items').where({ id: item.id }).update({ projectId: 'different-project' });
    assert.deepEqual(await service.actions(owner, candidate), []);
    await db('insight_items')
      .where({ id: item.id })
      .update({ projectId: null, assistantId: 'another-assistant' });
    assert.deepEqual(await service.actions(owner, candidate), []);
    await db('insight_items')
      .where({ id: item.id })
      .update({ assistantId: null, state: 'snoozed', snooze: now + 100 });
    assert.deepEqual(await service.actions(owner, candidate), []);
    now += 100;
    assert.equal((await execute('allow_checklist_refresh')).status, 'granted');
  });

  it('checks the operator switch, expiry, scope and the current source on each background check', async () => {
    await execute('allow_checklist_refresh');
    enabled = false;
    await apply();
    enabled = true;
    await service.applyStanding(owner, { ...candidate, title: 'Modified' }, item, now);
    await service.applyStanding(owner, candidate, { ...item, projectId: 'project' }, now);
    await service.applyStanding({ ...owner, revision: 2 }, candidate, item, now);
    await service.applyStanding({ ...owner, userId: 'other' }, candidate, item, now);
    now += day;
    await apply();
    assert.equal((await service.activity(owner, item)).length, 1);
    assert.deepEqual(await service.activity({ ...owner, userId: 'other' }, item), []);
  });

  it('requires current consent and an unmodified model before admitting a separate tool-free Run', async () => {
    const { description, intent } = await preview('delegate_checklist');
    assert.match(description, /test-model/);
    assert.match(description, /Sensitive source text/);
    model = 'new-model';
    await assert.rejects(service.execute(owner, candidate, intent), /changed/);
    assert.equal(createRun.callCount, 0);

    const next = await preview('delegate_checklist');
    const receipt = await service.execute(owner, candidate, next.intent);
    assert.equal(receipt.runId, 'run');
    assert.equal(receipt.status, 'queued');
    assert.equal(createConversation.firstCall.args[0].fresh, true);
    assert.equal(createConversation.firstCall.args[0].delegation.enabled, false);
    const request = createRun.firstCall.args[0];
    assert.equal(request.userId, userId);
    assert.deepEqual(request.tools, []);
    assert.equal(request.execution.budget.maxRequests, 1);
    assert.equal(request.execution.budget.maxAdmissions, 0);
    await assert.rejects(service.execute(owner, candidate, next.intent), /changed/);
    assert.equal((await execute('delegate_checklist')).status, 'limited');
    assert.equal(createRun.callCount, 1);
  });

  it('only reconciles terminal checklist status from the exact approved private Run', async () => {
    const receipt = await execute('delegate_checklist');
    assert.equal(receipt.status, 'queued');
    const run = { id: 'run', userId, conversationId: 'private', status: 'completed' };
    getRun.resolves({ ...run, userId: 'other' });
    assert.equal((await service.activity(owner, item))[0].status, 'queued');
    getRun.resolves(run);
    assert.equal((await service.activity(owner, item))[0].status, 'completed');
    getRun.resetHistory();
    assert.equal((await service.activity(owner, item))[0].status, 'completed');
    assert.equal(getRun.callCount, 0);
    assert.equal(createRun.callCount, 1);
  });

  it('denies changes after preview and keeps uncertainty visible without a retry', async () => {
    const { intent } = await preview('delegate_checklist');
    await db('insight_accounts').where({ userId }).update({ enabled: false });
    await assert.rejects(service.execute(owner, candidate, intent), /changed/);
    assert.equal(createRun.callCount, 0);
    await db('insight_accounts').where({ userId }).update({ enabled: true });
    createRun.rejects(new Error('Unknown admission'));
    assert.equal((await execute('delegate_checklist')).status, 'uncertain');
    assert.equal(createRun.callCount, 1);
    assert.equal((await service.activity(owner, item))[0].conversationId, 'private');
    assert.equal((await service.activity(owner, item))[0].status, 'uncertain');
  });
});
