import * as visits from '../persistence/db/knex/migrations/insights/20261213000500_insight_reviews.js';
import * as continuity from '../persistence/db/knex/migrations/insights/20261214000300_insight_continuity.js';
import * as alerts from '../persistence/db/knex/migrations/insights/20261214000400_insight_alerts.js';
import * as initiative from '../persistence/db/knex/migrations/insights/20261213000200_initiative.js';
import * as controls from '../persistence/db/knex/migrations/insights/20261214000100_insight_controls.js';
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { Container } from 'inversify';
import knex, { type Knex } from 'knex';
import CoreTypes from '../../../../core/infrastructure/di/types.js';
import { WatcherService } from '../../../watchers/application/WatcherService.js';
import { InsightService } from '../../application/InsightService.js';
import { InsightWorker } from '../../application/InsightWorker.js';
import type { Sources } from '../../application/Ports.js';
import { day, iso, type InsightSettings } from '../../domain/Insight.js';
import { GaiaSources } from '../sources/GaiaSources.js';
import { KnexInsightRepository } from '../persistence/KnexInsightRepository.js';
import * as base from '../persistence/db/knex/migrations/insights/20261213000100_create_insights.js';
import * as operations from '../persistence/db/knex/migrations/insights/20261213000300_insight_operations.js';

const owner = 'history-owner';
const start = Date.UTC(2027, 0, 20, 15);
const revision = 1;
const project = { revision, projectId: 'park' };
const request = { revision };
const stale = { statusCode: 409 };
const denied = { statusCode: 404 };
const settings = (): InsightSettings => ({
  enabled: true,
  shadow: false,
  memoryEnabled: true,
  actionsEnabled: true,
  deliveryEnabled: true,
  dailyNotificationLimit: 3,
  interruptionCategories: ['commitment'],
  dailyModelLimit: 1,
  model: '',
  reconcileIntervalMs: 60_000,
});

function saved(id: string, projectId: string | null = null, when = start - day) {
  return {
    id,
    projectId,
    createdAt: iso(when),
    content: 'I will review the ' + id + ' memo tomorrow at 15:20 UTC.',
  };
}

function fixture(db: Knex, config: InsightSettings) {
  const delivered: string[] = [];
  const lookup: Array<Record<string, unknown>> = [];
  const state = {
    revoked: false,
    fresh: false,
    memories: [saved('billing'), saved('design'), saved('repairs', 'park'), saved('private', 'outside')],
  };
  const container = new Container();
  container.bind(CoreTypes.KnexClient).toConstantValue(db);
  container.bind(CoreTypes.ProjectRepository).toConstantValue({
    get: async (id: string) => (id === 'park' && state.revoked ? undefined : { id }),
  });
  container.bind(CoreTypes.AssistantService).toConstantValue({
    getAssistantForUser: async (id: string) => ({ id }),
  });
  // Return a superset, including another project, to test the actual reader's filtering.
  container
    .bind(CoreTypes.MemoryAppService)
    .toConstantValue({ listMemories: async () => ({ memories: state.memories }) });
  container.bind(CoreTypes.CognitiveMemoryStore).toConstantValue({ privateChat: async () => true });
  container.bind(CoreTypes.ConversationRepository).toConstantValue({
    getConversationById: async () => ({ userId: owner, fresh: state.fresh }),
  });
  container.bind(CoreTypes.ContextScopeResolver).toConstantValue({
    forProject: async (_: string, projectId: string | null) => ({ projectId, fresh: false }),
    resolve: async () => ({ projectId: null, fresh: state.fresh }),
  });
  container.bind(CoreTypes.TaskDefinitionRepository).toConstantValue({});
  container.bind(CoreTypes.IdentityRepository).toConstantValue({});
  container.bind(WatcherService).toConstantValue({} as WatcherService);
  container.bind(CoreTypes.ConversationRecallSearchAppService).toConstantValue({
    search: async (input: Record<string, unknown>) => {
      lookup.push(input);
      if (!input.lexicalOnly) throw new Error('Embedding provider unavailable');
      const message = (role: string, text: string, at: number) => ({ role, text, createdAt: new Date(at) });
      return {
        results: [
          {
            conversationId: 'ordinary',
            messages: [
              message('user', 'before access', start - 1),
              message('assistant', 'generated', start + 5),
              message('user', 'Unrelated holiday', start + 6),
              message('user', 'permitted filing memo excerpt', start + 7),
            ],
          },
        ],
      };
    },
  });
  const adapter = new GaiaSources(container, config);
  const sources: Sources = {
    history: adapter.history.bind(adapter),
    valid: adapter.valid.bind(adapter),
    collect: adapter.collect.bind(adapter),
    destinations: adapter.destinations.bind(adapter),
    investigate: adapter.investigate.bind(adapter),
    catalog: async () =>
      ['memory', 'project:park', 'recall', 'assistant:reader'].map((id) => ({
        id,
        kind: id,
        label: id,
        description: id,
      })),
    channels: async () => ({ toast: true, push: true }),
    voiceAllowed: async () => true,
    notify: async (_, id) => {
      delivered.push(id);
    },
    rank: async () => [],
  };
  return { sources, state, delivered, lookup };
}

describe('Explicit historical review and scoped investigation', () => {
  let db: Knex;
  let repository: KnexInsightRepository;
  let api: InsightService;
  let worker: InsightWorker;
  let config: InsightSettings;
  let harness: ReturnType<typeof fixture>;
  let now: number;
  const preview = () => api.operations.preview(owner, request);
  const enable = (userId = owner) =>
    api.save(userId, {
      revision: 0,
      enabled: true,
      sources: ['memory', 'project:park', 'recall', 'assistant:reader'],
      voice: true,
      briefingTime: '15:00',
      level: 'proactive',
      investigate: true,
    });
  const selection = async () => {
    const p = await preview();
    assert.equal(p.items.length, 2);
    return { revision, previewId: p.previewId, ids: [p.items[0].id] };
  };
  beforeEach(async () => {
    db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    await db.raw('PRAGMA foreign_keys=ON');
    await db.schema.createTable('users', (t) => t.string('id').primary());
    await db('users').insert([{ id: owner }, { id: 'other' }]);
    await base.up(db);
    await operations.up(db);
    await visits.up(db);
    await initiative.up(db);
    await controls.up(db);
    await continuity.up(db);
    await alerts.up(db);
    now = start;
    config = settings();
    repository = new KnexInsightRepository(db);
    harness = fixture(db, config);
    api = new InsightService(repository, harness.sources, config, () => now);
    worker = new InsightWorker(repository, harness.sources, config, () => now);
    await enable();
  });
  afterEach(async () => {
    await db.destroy();
  });

  it('imports only selected evidence, once, with no alerts, voice, investigations or briefing', async () => {
    await worker.sweep();
    const selected = await selection();
    assert.deepEqual((await api.list(owner, {})).items, []);
    assert.deepEqual(await api.operations.confirm(owner, selected), { imported: 1 });
    await assert.rejects(api.operations.confirm(owner, selected), stale);
    await worker.sweep();
    const rows = (await api.list(owner, {})).items;
    assert.equal(rows.length, 1);
    const item = rows[0];
    assert.match(item.summary, /billing/);
    assert.equal(item.urgent, false);
    assert.deepEqual(item.actions, []);
    await assert.rejects(
      api.preview(owner, item.id, { revision: item.revision, action: 'investigate' }),
      denied,
    );
    assert.equal(
      (await api.voice(owner, { sessionId: 'active', conversationId: 'regular' })).announcement,
      null,
    );
    assert.deepEqual(harness.delivered, []);
    assert.equal((await api.operations.diagnostics(owner)).interruptions, 0);
    assert.equal((await preview()).items.length, 1);
    assert.deepEqual((await api.list(owner, {}, true)).items, []);
  });

  it('rejects forged references without triggering a fresh sweep or consuming the valid preview', async () => {
    await worker.sweep();
    const before = await repository.account(owner);
    const selected = await selection();
    now += 1000;
    await assert.rejects(api.operations.confirm(owner, { ...selected, previewId: randomUUID() }), stale);
    await assert.rejects(api.operations.confirm(owner, { ...selected, ids: ['0'.repeat(64)] }), stale);
    await assert.rejects(
      api.operations.confirm(owner, { ...selected, ids: [...selected.ids, ...selected.ids] }),
      stale,
    );
    assert.equal((await repository.account(owner)).due, before.due);
    assert.deepEqual(await repository.operations.grants(owner), []);
    assert.equal((await api.operations.confirm(owner, selected)).imported, 1);
  });

  it('rejects superseded, expired and concurrently replayed confirmations', async () => {
    const first = await selection();
    const second = await selection();
    await assert.rejects(api.operations.confirm(owner, first), stale);
    now += 300000;
    await assert.rejects(api.operations.confirm(owner, second), stale);
    const latest = await selection();
    const outcomes = await Promise.allSettled([
      api.operations.confirm(owner, latest),
      api.operations.confirm(owner, latest),
    ]);
    assert.equal(outcomes.filter((x) => x.status === 'fulfilled').length, 1);
    assert.equal((await repository.operations.grants(owner)).length, 1);
  });

  it('binds exact source content, not just an old memory ID', async () => {
    const selected = await selection();
    harness.state.memories[0].content = 'I will ship the revised file tomorrow at 15:20 UTC.';
    await assert.rejects(api.operations.confirm(owner, selected), stale);
    assert.deepEqual(await repository.operations.grants(owner), []);
  });

  it('isolates another owner, project and assistant even for a valid preview ID', async () => {
    await enable('other');
    const selection = await api.operations.preview(owner, project);
    assert.equal(selection.items.length, 1);
    assert.match(selection.items[0].summary, /repairs/);
    const body = { ...project, previewId: selection.previewId, ids: [selection.items[0].id] };
    await assert.rejects(api.operations.confirm('other', body), stale);
    await assert.rejects(api.operations.confirm(owner, { ...body, projectId: undefined }), stale);
    await assert.rejects(api.operations.confirm(owner, { ...body, assistantId: 'reader' }), stale);
    await api.operations.confirm(owner, body);
    await worker.sweep();
    assert.equal((await api.list(owner, { projectId: 'park' })).items.length, 1);
    assert.deepEqual((await api.list(owner, {})).items, []);
    assert.deepEqual((await api.list('other', { projectId: 'park' })).items, []);
    harness.state.revoked = true;
    assert.deepEqual((await api.list(owner, { projectId: 'park' })).items, []);
    await assert.rejects(api.operations.preview(owner, project), denied);
  });

  it('revocation invalidates pending approvals, grants and already shared links', async () => {
    await api.operations.confirm(owner, await selection());
    await worker.sweep();
    const [row] = (await api.list(owner, {})).items;
    const pending = await preview();
    await api.save(owner, { revision, sources: [] });
    await assert.rejects(
      api.operations.confirm(owner, { revision, previewId: pending.previewId, ids: [pending.items[0].id] }),
      stale,
    );
    await assert.rejects(api.get(owner, row.id), denied);
    assert.deepEqual(await repository.operations.grants(owner), []);
    await api.save(owner, { revision: 2, sources: ['memory'] });
    assert.deepEqual((await api.list(owner, {})).items, []);
  });

  it('does not import while paused, disabled or shadowed', async () => {
    const selected = await selection();
    config.shadow = true;
    await assert.rejects(api.operations.confirm(owner, selected), denied);
    config.shadow = false;
    config.enabled = false;
    await assert.rejects(preview(), denied);
    config.enabled = true;
    await api.save(owner, { revision, paused: true });
    await assert.rejects(api.operations.preview(owner, { revision: 2 }), denied);
    assert.deepEqual(await repository.operations.grants(owner), []);
  });

  it('discards history if a grant is withdrawn during a read', async () => {
    const read = harness.sources.history!;
    harness.sources.history = async (...args) => {
      const result = await read(...args);
      await api.save(owner, { revision, sources: [] });
      return result;
    };
    await assert.rejects(preview(), stale);
    assert.deepEqual(await repository.operations.grants(owner), []);
  });

  it('rechecks project ownership after the last evidence read, even without a preference update', async () => {
    const selection = await api.operations.preview(owner, project);
    const read = harness.sources.history!;
    harness.sources.history = async (...args) => {
      const result = await read(...args);
      harness.state.revoked = true;
      return result;
    };
    const body = { ...project, previewId: selection.previewId, ids: [selection.items[0].id] };
    await assert.rejects(api.operations.confirm(owner, body), stale);
    assert.deepEqual(await repository.operations.grants(owner), []);
  });

  it('keeps investigations lexical by default and limits authorized semantic calls to their own budget', async () => {
    harness.state.memories = [saved('filing', null, start + 60)];
    now += 300;
    const investigate = async () => {
      await worker.sweep();
      const [item] = (await api.list(owner, {})).items;
      const p = await api.preview(owner, item.id, { revision: item.revision, action: 'investigate' });
      return api.confirm(owner, item.id, { revision: item.revision, previewId: p.id });
    };
    assert.equal((await investigate()).summary, 'permitted filing memo excerpt');
    assert.equal(harness.lookup[0].lexicalOnly, true);
    assert.equal(harness.lookup[0].conversationAssistantId, null);
    assert.equal(
      harness.lookup[0].identityAssistantId,
      undefined,
      'ordinary conversations must not require identity journal entries',
    );
    const zero = await api.save(owner, { revision, semantic: true, dailyModelLimit: 0 });
    assert.equal((await investigate()).summary, 'permitted filing memo excerpt');
    assert.equal((await api.operations.diagnostics(owner)).modelRequests, 0);
    const capped = await api.save(owner, { revision: zero.revision, dailyModelLimit: 20 });
    assert.equal(capped.dailyModelLimit, 1);
    assert.equal((await investigate()).summary, 'permitted filing memo excerpt');
    harness.state.fresh = true;
    const response = await investigate();
    assert.doesNotMatch(response.summary, /permitted filing memo excerpt/);
    assert.deepEqual(
      harness.lookup.map((q) => Boolean(q.lexicalOnly)),
      [true, true, false, true, true],
    );
    assert.equal((await api.operations.diagnostics(owner)).modelRequests, 1);
  });
});
