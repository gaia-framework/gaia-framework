import assert from 'node:assert/strict';
import knex from 'knex';
import sinon from 'sinon';
import type { ConfigService } from '@gaia-framework/config';
import { PERSONAL_CONTEXT_SCOPE } from '../../../src/core/domain/models/projects/ContextScope.js';
import { ToolRegistry } from '../../../src/core/infrastructure/ai/tools/registry/ToolRegistry.js';
import { SpotifyTool } from '../../../src/core/infrastructure/ai/tools/implementations/spotify/SpotifyTool.js';
import { SpotifyToolService } from '../../../src/core/infrastructure/ai/tools/implementations/spotify/SpoitifyToolService.js';
import { GaiaWatcherRuntime } from '../../../src/modules/watchers/infrastructure/execution/GaiaWatcherRuntime.js';
import { WatcherService } from '../../../src/modules/watchers/application/WatcherService.js';
import { KnexWatcherRepository } from '../../../src/modules/watchers/infrastructure/persistence/KnexWatcherRepository.js';
import { up } from '../../../src/modules/watchers/infrastructure/persistence/db/knex/migrations/watchers/20261206000100_create_watchers.js';
import { up as addMatchFacts } from '../../../src/modules/watchers/infrastructure/persistence/db/knex/migrations/watchers/20261206000200_create_watcher_match_facts.js';

describe('Spotify watcher checkpoints across days', () => {
  it('reads every page, preserves the baseline on failure, and gives the evaluator only the newly present songs', async () => {
    const db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    const sandbox = sinon.createSandbox();
    const ids = Array.from({ length: 2000 }, (_, index) => String(index));
    const config = { getOptional: () => undefined } as unknown as ConfigService;
    const accounts = { findAllByUser: async () => [{ isPrimary: true, providerAccountId: 'listener', accessToken: 'fixture' }] };
    const spotify = new SpotifyTool(new SpotifyToolService({} as never, accounts as never, {} as never, config, {} as never));
    const registry = new ToolRegistry(config, [spotify]);
    let failedPage = false;
    let now = Date.parse('2026-01-01T18:00:00Z');
    const invoke = sandbox.stub().resolves({
      role: 'assistant', content: [{ type: 'text', text: JSON.stringify({ decision: 'notify', summary: 'One new song matches.' }) }],
    });
    const notifications = sandbox.stub().callsFake(async id => ({ id }));
    const runtime = new GaiaWatcherRuntime({
      config, registry, scopes: { resolve: async () => PERSONAL_CONTEXT_SCOPE } as never,
      conversations: {} as never, assistants: {} as never, devices: {} as never, runs: {} as never,
      executor: { execute: async ({ toolName, toolArguments, context }) => spotify.handle(toolName, toolArguments, context.userId) },
      models: { isValidModel: async () => true, getDefaultModel: () => 'test-model' } as never,
      agents: { invoke }, memory: { composeInstructions: async () => 'The listener likes jazz.' } as never,
      notifications: { createNotificationOnce: notifications } as never,
    });

    sandbox.stub(globalThis, 'fetch').callsFake(async input => {
      const url = new URL(String(input));
      assert.equal(url.hostname, 'api.spotify.com');
      if (url.searchParams.has('fields')) return Response.json({ snapshot_id: String(now), items: {} });

      const offset = Number(url.searchParams.get('offset') ?? 0);
      if (failedPage && offset === 50) return new Response(null, { status: 503 });

      const page = ids.slice(offset, offset + 50).map(id => ({ item: {
        id, name: 'Song ' + id, artists: [{ name: 'Fixture artist' }],
      } }));
      url.searchParams.set('offset', String(offset + page.length));

      return Response.json({ items: page, offset, total: ids.length, next: offset + page.length < ids.length ? url.href : null });
    });

    try {
      await db.schema.createTable('users', table => table.string('id').primary());
      await db('users').insert({ id: 'owner' });
      await up(db);
      await addMatchFacts(db);
      const repository = new KnexWatcherRepository(db);
      const createWorker = () => new WatcherService(repository, runtime, () => new Date(now));
      const worker = createWorker();
      const watcher = await worker.create('owner', {
        name: 'New songs', instruction: 'Tell me when new songs match my preferences.',
        observe: { kind: 'tool', function: 'get_playlist_items', arguments: { playlistId: 'discoveries' } },
        schedule: { intervalSeconds: 86400 }, matchBehavior: 'new_match',
      });

      await worker.runCycle();
      const first = await worker.get('owner', watcher.id);
      assert(first.lastGoodCheckId);
      assert.equal(invoke.callCount, 0);

      now += 86_400_000;
      ids.reverse();
      await createWorker().runCycle();
      const reordered = await worker.get('owner', watcher.id);
      assert.notEqual(reordered.lastGoodCheckId, first.lastGoodCheckId);
      assert.equal(invoke.callCount, 0);

      now += 86_400_000;
      ids.push('new-jazz-song');
      failedPage = true;
      await worker.runCycle();
      assert.equal((await worker.get('owner', watcher.id)).lastGoodCheckId, reordered.lastGoodCheckId);
      assert.equal(notifications.callCount, 0);

      failedPage = false;
      now += 10_000;
      await createWorker().runCycle();
      const input = JSON.parse(invoke.firstCall.args[0].input);
      assert.deepEqual(input.evidence.additions.map((item: { id: string }) => item.id), ['new-jazz-song']);
      assert.equal(input.previousAt, '2026-01-02T18:00:00.000Z');
      assert.equal(invoke.callCount, 1);
      assert.equal(notifications.callCount, 1);
      assert.equal((await worker.history('owner', watcher.id))[0].deliveryStatus, 'delivered');

      // A second copy of an already present song, followed by removal of both,
      // must stay quiet while each complete snapshot advances the baseline.
      now += 86_400_000;
      ids.push('new-jazz-song');
      await createWorker().runCycle();

      now += 86_400_000;
      ids.splice(-2);
      await createWorker().runCycle();
      assert.equal(invoke.callCount, 1);
      assert.equal(notifications.callCount, 1);

      // The removed song is new again. Multiple copies in this batch represent
      // one newly present song, and the second distinct song shares its alert.
      now += 86_400_000;
      ids.push('new-jazz-song', 'second-track', 'new-jazz-song');
      await createWorker().runCycle();

      const nextInput = JSON.parse(invoke.secondCall.args[0].input);
      assert.deepEqual(nextInput.evidence.additions.map((item: { id: string }) => item.id), ['new-jazz-song', 'second-track']);
      assert.equal(notifications.callCount, 2);
    } finally {
      sandbox.restore();
      await db.destroy();
    }
  });
});
