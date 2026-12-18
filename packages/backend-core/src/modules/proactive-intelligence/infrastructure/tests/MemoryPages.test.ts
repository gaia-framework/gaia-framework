import { strict as assert } from 'node:assert';
import { Container } from 'inversify';
import CoreTypes from '../../../../core/infrastructure/di/types.js';
import { WatcherService } from '../../../watchers/application/WatcherService.js';
import type { InsightSettings } from '../../domain/Insight.js';
import type { SourceDiagnostic } from '../../application/Ports.js';
import { GaiaSources } from '../sources/GaiaSources.js';
import type { MemoryAppService } from '../../../../core/application/services/memory/MemoryAppService.js';
import type { LearnedMemory } from '../../../../core/domain/models/memories/ConsolidatedMemory.js';
import type { CognitiveMemoryStore } from '../../../../core/domain/ports/repositories/knowledge/CognitiveMemoryStore.js';
import { PERSONAL_CONTEXT_SCOPE as context } from '../../../../core/domain/models/projects/ContextScope.js';
import type { Account } from '../../application/Ports.js';
import { defaults, day } from '../../domain/Insight.js';
import { MemoryReader } from '../sources/MemoryReader.js';
import { learnedPages, savedPages } from '../sources/MemoryPages.js';

const now = Date.UTC(2027, 0, 20, 15);
const personal = { projectId: null, assistantId: null };
const owner = {
  userId: 'owner', since: now - 5 * day, revision: 1, due: now,
  settings: { ...defaults(), enabled: true, sources: ['learned', 'memory'] },
} satisfies Account;

function saved(id: string) {
  return {
    id, userId: owner.userId, createdAt: new Date(now - 3 * day),
    content: 'I will rehearse the ' + id + ' briefing.',
  };
}
function learned(id: string): LearnedMemory {
  return {
    id, kind: 'prospective', state: 'open', conversationId: 'chat', projectId: null,
    messageId: 'message-' + id, quote: 'I will finalize the ' + id + ' briefing.',
    observedAt: now - 3 * day, recordedAt: now - 2 * day, supersededAt: null,
    pinned: false, basis: 'owner_statement', previousId: null, verification: '',
  };
}
const first = Array.from({ length: 101 }, (_, i) => ({ ...learned(String(i)), observedAt: 0 }));
type SavedList = MemoryAppService['listMemories'];
type LearnedList = CognitiveMemoryStore['list'];
function reader(list: LearnedList, listMemories: SavedList, learning = async () => true) {
  const deps = [
    { list, learning, privateChat: async () => true },
    { listMemories },
    { getConversationById: async () => ({ userId: owner.userId }) },
    { forProject: async () => context, resolve: async () => context },
    {}, {}, {},
  ] as unknown as ConstructorParameters<typeof MemoryReader>;
  return new MemoryReader(...deps);
}

describe('Bounded Insights memory reads', () => {
  it('checks the resolved conversation policy again before volunteering a briefing', async () => {
    const deps = [
      { privateChat: async () => true },
      {},
      { getConversationById: async () => ({ userId: owner.userId }) },
      { resolve: async () => ({ ...context, workUpdates: 'on_request' }) },
      {}, {}, {},
    ] as unknown as ConstructorParameters<typeof MemoryReader>;
    const source = new MemoryReader(...deps);
    assert.equal(await source.authorized(owner.userId, personal, 'chat', undefined, true), false);
    assert.equal(await source.authorized(owner.userId, personal, 'chat'), true);
  });

  it('uses both native cursors and applies the same grant and scope checks on later pages', async () => {
    const list: LearnedList = async (user, scope, ...rest) => {
      assert.equal(user, owner.userId);
      assert.equal(scope, context);
      const page = rest[6]!;
      if (!page.after) return first;
      assert.deepEqual(page.after, { time: now - 2 * day, id: '99' });
      return [learned('late'), { ...learned('outside'), projectId: 'foreign' }];
    };
    const savedList: SavedList = async (user, options) => {
      assert.equal(user, owner.userId);
      assert.equal(options.projectId, null);
      if (!options.cursor) return { memories: [saved('one')], total: 3, nextCursor: 'opaque' };
      assert.equal(options.cursor, 'opaque');
      return { memories: [saved('two'), { ...saved('foreign'), userId: 'other' }], total: 3 };
    };
    const data = await reader(list, savedList).read(owner, personal, now);
    assert.deepEqual(data.records.map((s) => s.id), ['late', 'one', 'two']);
    assert.equal(data.health.get('memory'), 'incomplete');
    assert.equal(data.candidates.length, 3);
  });

  it('collapses identical overlap but rejects conflicting versions and cursor cycles', async () => {
    const run = (second: ReturnType<typeof saved>, nextCursor?: string) =>
      savedPages({
        listMemories: async (_, options) => options.cursor
          ? { total: 2, memories: [second, saved('two')], nextCursor }
          : { total: 2, memories: [saved('one')], nextCursor: 'again' },
      }, owner.userId, null);
    assert.equal((await run(saved('one'))).rows.length, 2);
    await assert.rejects(run({ ...saved('one'), content: 'edited' }), /incomplete/);
    await assert.rejects(run(saved('one'), 'again'), /incomplete/);
  });

  it('rejects changed earlier pages even when the count stays the same', async () => {
    let changed = false;
    const listMemories: SavedList = async (_, options) => {
      if (!options.cursor) return { memories: [saved(changed ? 'edited' : 'first')], total: 2, nextCursor: 'next' };
      changed = true;
      return { memories: [saved('second')], total: 2 };
    };
    await assert.rejects(savedPages({ listMemories }, owner.userId, null), /incomplete/);
  });

  it('stops on revocation without exposing earlier rows or suppressing the independent saved source', async () => {
    let permitted = true;
    let calls = 0;
    const source = reader(async () => {
      calls++;
      permitted = false;
      return [learned('first'), ...first.slice(1)];
    }, async () => ({ memories: [saved('independent')], total: 1 }), async () => permitted);
    const data = await source.read(owner, personal, now);
    assert.equal(calls, 1);
    assert.deepEqual(data.records.map((r) => r.id), ['independent']);
    assert.equal(data.health.get('memory'), 'ok');
    assert.equal(data.health.get('learned'), 'blocked');
  });

  it('stops a repeated learned cursor and bounds a source with endless new cursors', async () => {
    let calls = 0;
    const list: LearnedList = async () => { calls++; return first; };
    await assert.rejects(learnedPages({ list, learning: async () => true }, owner.userId, context), /incomplete/);
    assert.equal(calls, 2);
    calls = 0;
    const listMemories: SavedList = async (_, { cursor }) => {
      calls++;
      return { memories: [saved(cursor ?? '0')], total: 1000, nextCursor: String(Number(cursor ?? 0) + 1) };
    };
    const batch = await savedPages({ listMemories }, owner.userId, null);
    assert.equal(batch.rows.length, 3);
    assert.equal(batch.complete, false);
    assert.equal(calls, 5);
  });
});

async function collect(list: LearnedList, listMemories: SavedList, unavailableChat?: string) {
  const services = new Container();
  services.bind(CoreTypes.KnexClient).toConstantValue({});
  services.bind(CoreTypes.ConfigService).toConstantValue({ getOptionalBoolean: () => false });
  services.bind(CoreTypes.CognitiveMemoryStore).toConstantValue({
    list,
    learning: async () => true,
    privateChat: async (_: string, id: string) => {
      if (id === unavailableChat) throw new Error('Private provider error');
      return true;
    },
  });
  services.bind(CoreTypes.MemoryAppService).toConstantValue({ listMemories });
  services.bind(CoreTypes.ConversationRepository).toConstantValue({
    getConversationById: async () => ({ userId: owner.userId }),
  });
  services.bind(CoreTypes.ContextScopeResolver).toConstantValue({
    forProject: async () => context,
    resolve: async () => context,
  });
  services.bind(CoreTypes.TaskDefinitionRepository).toConstantValue({});
  services.bind(CoreTypes.IdentityRepository).toConstantValue({});
  services.bind(WatcherService).toConstantValue({} as WatcherService);
  const sources = new GaiaSources(services, { memoryEnabled: true } as InsightSettings);
  const diagnostics: SourceDiagnostic[] = [];
  const items = await sources.collect(owner, personal, now, (event) => diagnostics.push(event));
  return { diagnostics, items };
}

describe('Independent memory source diagnostics', () => {
  it('keeps a successful learned commitment while reporting an inconsistent saved stream', async () => {
    const result = await collect(
      async () => [learned('healthy')],
      async () => ({ memories: [saved('broken')], total: 5, nextCursor: 'loop' }),
    );
    assert.deepEqual(result.diagnostics, [
      { source: 'learned', status: 'ok', checkedAt: now },
      { source: 'memory', status: 'incomplete', checkedAt: now },
    ]);
    assert.equal(result.items.length, 1);
    assert.match(result.items[0].summary, /healthy/);
  });

  it('distinguishes complete failure from dropped rows without exposing provider errors', async () => {
    const result = await collect(
      async () => { throw new Error('Sensitive source detail'); },
      async () => ({ memories: [saved('ready'), { ...saved('skip'), sourceConversationId: 'missing' }], total: 2 }),
      'missing',
    );
    assert.deepEqual(result.diagnostics, [
      { source: 'learned', status: 'unavailable', checkedAt: now },
      { source: 'memory', status: 'incomplete', checkedAt: now },
    ]);
    assert.equal(result.items.length, 1);
    assert.match(result.items[0].summary, /ready/);
  });

  it('reports a truncated scan even when the other source is complete and empty', async () => {
    const result = await collect(
      async () => [],
      async (_, { cursor }) => ({ memories: [saved(cursor ?? '0')], total: 4, nextCursor: String(Number(cursor ?? 0) + 1) }),
    );
    assert.deepEqual(result.diagnostics.map((event) => event.status), ['ok', 'incomplete']);
  });
});
