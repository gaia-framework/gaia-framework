import 'reflect-metadata';
import type { ConfigService } from '@gaia-framework/config';
import { Container } from 'inversify';
import knex, { type Knex } from 'knex';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import sinon from 'sinon';
import { VoiceModelCatalogService } from '../../../../src/core/application/services/voice/session/VoiceModelCatalogService.js';
import { SpeechProviderFactory } from '../../../../src/core/domain/factories/speech/SpeechProviderFactory.js';
import { AzureLiveProvider } from '../../../../src/core/infrastructure/ai/llm/providers/azure/live/AzureLiveProvider.js';
import { FamiliarLiveProvider } from '../../../../src/core/infrastructure/ai/llm/providers/familiar/live/FamiliarLiveProvider.js';
import { GoogleLiveProvider } from '../../../../src/core/infrastructure/ai/llm/providers/google/live/GoogleLiveProvider.js';
import { MetaLiveProvider } from '../../../../src/core/infrastructure/ai/llm/providers/meta/live/MetaLiveProvider.js';
import { OpenAILiveMediaProvider } from '../../../../src/core/infrastructure/ai/llm/providers/openai/live/OpenAILiveMediaProvider.js';
import Types from '../../../../src/core/infrastructure/di/types.js';
import { up as realtime } from '../../../../src/core/infrastructure/persistence/db/knex/migrations/realtime/20260516000100_create_realtime_tables.js';
import { up as voice } from '../../../../src/core/infrastructure/persistence/db/knex/migrations/realtime/20260910000100_add_live_voice_state.js';
import { up as bindings } from '../../../../src/core/infrastructure/persistence/db/knex/migrations/realtime/20260911000500_add_voice_media_clips.js';
import { KnexMediaReferenceRecorder } from '../../../../src/core/infrastructure/persistence/repositories/media/KnexMediaReferenceRecorder.js';
import { KnexVoiceMediaLease } from '../../../../src/core/infrastructure/persistence/repositories/voice/KnexVoiceMediaLease.js';
import { KnexVoiceSessionRepository } from '../../../../src/core/infrastructure/persistence/repositories/voice/KnexVoiceSessionRepository.js';
import { VoiceMediaWorkerDirectory } from '../../../../src/core/infrastructure/services/voice/media/VoiceMediaWorkerDirectory.js';
import { managedCall } from '../../../../src/infrastructure/code/speech/ManagedCall.js';
import { startVoiceMediaHost } from '../../../../src/infrastructure/workers/voice/VoiceMediaHost.js';
import { workerRecordingPolicy } from '../../../../src/infrastructure/workers/voice/startVoiceMediaHostFromContainer.js';
import { KnexUserDao } from '../../../../src/modules/user/infrastructure/persistence/dao/knex/KnexUserDao.js';
import { up as users } from '../../../../src/modules/user/infrastructure/persistence/db/knex/migrations/users/20250623001214_create_users_table.js';

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((accept, decline) => {
    resolve = accept;
    reject = decline;
  });
  return { promise, resolve, reject };
}

// Use the registered adapters, worker control and PCM channels, real admission
// lease and a disposable database. Only the cloud side of the worker is synthetic.
function fixture(db: Knex, journal: DatabaseSync) {
  const directory = new VoiceMediaWorkerDirectory();
  directory.configure(['http://127.0.0.1:0'], randomUUID());
  const values: Record<string, string> = {
    'ai.speech.live.azure.endpoint': 'https://example.openai.azure.com',
    'ai.speech.live.azure.deployment': 'fixture',
  };
  const config = {
    getOptionalString: (key: string) => (key.endsWith('.apiKey') ? 'fixture' : values[key]),
    getOptionalBoolean: (key: string) => key.endsWith('.enabled'),
    getOptionalNumber: () => undefined,
    getOptional: () => undefined,
  } as unknown as ConfigService;
  const catalog = new VoiceModelCatalogService(new SpeechProviderFactory([], [], [], [], []), [
    new AzureLiveProvider(config, directory),
    new GoogleLiveProvider(config, directory, 'gemini-live-1'),
    new GoogleLiveProvider(config, directory, 'gemini-live-duplex-1'),
    new OpenAILiveMediaProvider(config, directory, 'gpt-live-1.1'),
    new OpenAILiveMediaProvider(config, directory, 'gpt-live-1.2'),
    new FamiliarLiveProvider(config, directory),
    new MetaLiveProvider(config, directory),
  ]);
  const dao = new KnexUserDao(db, {
    email: false,
    msentra: false,
    apple: false,
    google: false,
    passkey: { enabled: false, allowedAaguids: null },
  });
  const sessions = new KnexVoiceSessionRepository(db, new KnexMediaReferenceRecorder());
  const lifetime = new AbortController();
  const fail = sinon.spy();
  const verify = sinon.stub().resolves();
  const current = sinon.stub().returns(true);
  const warn = sinon.spy();
  const authorize = sinon.spy(async (userId: string, id: string) => {
    assert.ok(await db('conversations').where({ userId, id }).first());
  });
  const deleteUser = sinon.spy((id: string) => dao.purgeAndDeleteUser(id));
  const container = new Container();
  container.bind(Types.ConfigService).toConstantValue(config);
  container.bind(Types.VoiceModelCatalogService).toConstantValue(catalog);
  container.bind(Types.VoiceSessionRepository).toConstantValue(sessions);
  container.bind(Types.VoiceContextService).toConstantValue({ authorize });
  container.bind(Types.LoggerService).toConstantValue({ warn });
  container.bind(Types.UserAppService).toConstantValue({
    async createUser({ name, type, role, createdBy }: Record<string, string>) {
      const actor = { id: randomUUID(), name, type, role, createdBy, status: 'active' };
      await db('users').insert(actor);
      return actor;
    },
    findByUserId: (id: string) => dao.findByUserId(id),
    deleteUser,
  });
  container.bind(Types.ConversationAppService).toConstantValue({
    async createConversation(
      { userId, fresh, delegation }: { userId: string; fresh: boolean; delegation: { enabled: boolean } },
      _mutation: undefined,
      { conversationId }: { conversationId: string },
    ) {
      assert.ok(fresh && !delegation.enabled);
      await db('conversations').insert({ id: conversationId, userId });
    },
  });
  const open = (model = catalog.list()[0], voice = model.defaultVoice, startedAt?: number) =>
    managedCall(
      { owner: 'person', journal, voice, model, verify, current, fail, signal: lifetime.signal, startedAt },
      container,
    );
  return {
    open,
    sessions,
    warn,
    fail,
    verify,
    current,
    authorize,
    lifetime,
    catalog,
    directory,
    deleteUser,
    values,
  };
}

describe('Code managed voice admission', () => {
  let db: Knex;
  let journal: DatabaseSync;

  beforeEach(async () => {
    journal = new DatabaseSync(':memory:');
    db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    await db.raw('PRAGMA foreign_keys=ON');
    await users(db);
    await db.schema.createTable('owner_bootstrap', (t) => t.string('id').primary());
    await db('owner_bootstrap').insert({ id: 'primary' });
    await db.schema.createTable('conversations', (t) => {
      t.string('id').primary();
      t.string('userId');
    });
    await realtime(db);
    await voice(db);
    await bindings(db);
    await db('users').insert({ id: 'person', role: 'owner' });
    await db('conversations').insert({ id: 'personal', userId: 'person' });
  });

  afterEach(async () => {
    sinon.restore();
    journal.close();
    await db.destroy();
  });

  async function assertClean() {
    assert.deepEqual(await db('users').pluck('id'), ['person']);
    assert.deepEqual(await db('conversations').pluck('id'), ['personal']);
    for (const table of [
      'realtime_sessions',
      'voice_sessions',
      'voice_epochs',
      'voice_media_bindings',
      'voice_transcript_fragments',
      'voice_entry_projections',
      'voice_recording_segments',
    ]) {
      assert.equal(await db(table).first(), undefined, table);
    }
  }

  it('runs all seven managed model routes over authenticated loopback with private epochs and PCM', async () => {
    const f = fixture(db, journal);
    const secret = randomUUID();
    const lease = new KnexVoiceMediaLease(db, 'test-worker');
    const host = await startVoiceMediaHost({
      sharedSecret: secret,
      host: '127.0.0.1',
      maxSessions: 2,
      authorize: (identity) => lease.admitOrRenew(identity),
      retired: (identity) => lease.retire(identity),
      provider(input, receive) {
        receive({
          type: 'ready',
          providerSessionId: 'remote-' + input.model,
          model: input.model,
          voice: input.voice,
          sampleRate: 24_000,
        });
        return {
          appendAudio: (pcm) => receive({ type: 'audio', pcm }),
          appendContext() {},
          setMicrophoneMuted() {},
          async close() {
            receive({ type: 'closed' });
          },
        };
      },
    });
    f.directory.configure([host.endpoint], secret);
    try {
      const seen = new Set<string>();
      for (const model of f.catalog.list()) {
        const { provider, voice } = f.catalog.resolveLive(model.id);
        const handle = await f.open(model);
        const { session } = handle;
        const ready = deferred<void>();
        const output = deferred<Uint8Array>();
        const controller = new AbortController();
        const connection = provider.connect(
          {
            session,
            model: model.providerModel,
            voice,
            instructions: '',
            history: [],
            signal: controller.signal,
          },
          (event) => {
            if (event.type === 'ready') ready.resolve(handle.ready(event.providerSessionId));
            if (event.type === 'audio') output.resolve(event.pcm);
            if (event.type === 'error') ready.reject(new Error(event.code));
          },
        );
        try {
          await ready.promise;
          assert.equal(await f.sessions.hasActiveCall('person', Date.now()), false);
          const saved = await f.sessions.find(session.sessionId, session.userId);
          assert.ok(saved);
          assert.equal(saved.status, 'active');
          assert.equal(saved.modelId, model.id);
          assert.equal(saved.voice, voice);
          assert.equal(saved.assistantRecordingScope, 'off');
          assert.equal(saved.fullCallRecordingEnabled, false);
          assert.deepEqual(saved.tools, []);
          assert.notEqual(saved.userId, 'person');
          assert.notEqual(saved.conversationId, 'personal');
          assert.equal(await db('voice_transcript_fragments').first(), undefined);
          assert.equal(
            await db('voice_media_bindings')
              .where({ sessionId: saved.sessionId })
              .first('transport')
              .then((row) => row?.transport),
            'websocket',
          );
          const epoch = await db('voice_epochs').where({ sessionId: saved.sessionId }).first();
          const route = model.provider === 'azure' ? model.id : model.providerModel;
          assert.equal(epoch.providerSessionId, 'remote-' + route);
          seen.add(session.ownerId);
          const frame = Buffer.alloc(4800, 7);
          connection.appendAudio(frame);
          assert.deepEqual(Buffer.from(await output.promise), frame);
        } finally {
          await connection.close();
          await Promise.all([handle.close(), handle.close()]);
        }
        await assertClean();
      }
      assert.equal(seen.size, 7);
      assert.equal(f.authorize.callCount, 7);
      assert.equal(f.deleteUser.callCount, 7);
      sinon.assert.notCalled(f.warn);
    } finally {
      await host.stop();
    }
  });

  it('preserves existing Assistant defaults, session-only, message and Familiar policies', () => {
    for (const scope of [undefined, 'session', 'message', 'off'] as const) {
      for (const enabled of [true, false]) {
        for (const full of [true, false]) {
          const save = enabled && scope !== 'off';
          assert.deepEqual(workerRecordingPolicy(scope, 'gpt-live-1.2', enabled, full), {
            saveAssistant: save,
            sessionAudio: save && scope === 'session',
            fullCallAllowed: save && full,
          });
          assert.deepEqual(workerRecordingPolicy(scope, 'familiar-1', enabled, full), {
            saveAssistant: false,
            sessionAudio: false,
            fullCallAllowed: false,
          });
        }
      }
    }
  });

  it('requires deployment transport, exact model and voice and current paired device', async () => {
    const f = fixture(db, journal);
    const model = f.catalog.list()[0];
    await assert.rejects(f.open(model, 'unknown'), /voice is unavailable/);
    await assert.rejects(f.open({ ...model, provider: 'openai' }), /different connection/);
    f.values['ai.speech.live.clientTransport'] = 'webrtc';
    await assert.rejects(f.open(model), /different connection/);
    delete f.values['ai.speech.live.clientTransport'];
    f.verify.rejects(new Error('revoked'));
    await assert.rejects(f.open(), /revoked/);
    sinon.assert.notCalled(f.deleteUser);
    await assertClean();
  });

  it('discards the temporary actor if access changes during admission or before ready', async () => {
    const f = fixture(db, journal);
    f.verify.onSecondCall().rejects(new Error('revoked'));
    await assert.rejects(f.open(), /revoked/);
    await assertClean();
    const handle = await f.open();
    f.current.returns(false);
    await assert.rejects(handle.ready('provider'), /ended/);
    await handle.close();
    sinon.assert.calledOnce(f.fail);
    await assertClean();
  });

  it('keeps the initial call deadline when replacing a lost provider socket', async () => {
    const f = fixture(db, journal);
    const now = Date.now();
    const start = now - 1_800_000 + 15_000;
    const handle = await f.open(undefined, undefined, start);
    try {
      assert.equal(handle.session.startedAt, start);
      await handle.ready('replacement');
      const { sessionId, userId } = handle.session;
      const saved = await f.sessions.find(sessionId, userId);
      assert.equal(saved?.leaseExpiresAt, now + 15_000);
    } finally {
      await handle.close();
    }
    await assert.rejects(f.open(undefined, undefined, start - 20_000), /expired/);
  });

  it('renews only while the paired device is authorized and releases the lease on revocation', async () => {
    const f = fixture(db, journal);
    const clock = sinon.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    const handle = await f.open();
    await handle.ready('provider');
    const { sessionId, userId } = handle.session;
    const saved = deferred<void>();
    const update = f.sessions.update.bind(f.sessions);
    sinon.stub(f.sessions, 'update').callsFake(async (record) => {
      const ok = await update(record);
      saved.resolve();
      return ok;
    });
    await clock.tickAsync(10_000);
    await saved.promise;
    assert.equal((await f.sessions.find(sessionId, userId))?.leaseExpiresAt, Date.now() + 30_000);
    f.verify.rejects(new Error('revoked'));
    await clock.tickAsync(10_000);
    await handle.close();
    sinon.assert.calledOnce(f.fail);
    await assertClean();
  });

  it('cannot revive an expired lease or remove a replacement generation', async () => {
    const f = fixture(db, journal);
    const handle = await f.open();
    const { sessionId, userId, leaseExpiresAt } = handle.session;
    const replacement = await f.sessions.replace(sessionId, userId, 'new-owner', leaseExpiresAt + 1);
    assert.equal(replacement?.generation, 2);
    await assert.rejects(handle.ready('late'));
    await handle.close();
    sinon.assert.notCalled(f.deleteUser);
    assert.equal((await f.sessions.find(sessionId, userId))?.ownerId, 'new-owner');
  });

  it('rejects stale provider readiness after the persisted model or owner changes', async () => {
    const f = fixture(db, journal);
    for (const change of [{ ownerId: randomUUID() }, { modelId: 'openai:gpt-live-1.2' }]) {
      const handle = await f.open();
      await f.sessions.update({ ...handle.session, ...change });
      await assert.rejects(handle.ready('wrong-session'), /ownership changed/);
      await handle.close();
      assert.equal(await db('voice_epochs').first(), undefined);
    }
    assert.equal(f.fail.callCount, 2);
    assert.equal(f.deleteUser.callCount, 1);
  });

  it('refuses a late heartbeat even if the worker has not yet retired the expired lease', async () => {
    const f = fixture(db, journal);
    const clock = sinon.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    const handle = await f.open();
    clock.setSystemTime(handle.session.leaseExpiresAt + 1);
    await assert.rejects(handle.ready('late'), /ended/);
    await handle.close();
    sinon.assert.calledOnce(f.fail);
    await assertClean();
  });

  it('shuts down exactly once if the host aborts during startup', async () => {
    const f = fixture(db, journal);
    const handle = await f.open();
    f.lifetime.abort();
    await assert.rejects(handle.ready('late'));
    await handle.close();
    sinon.assert.calledOnce(f.fail);
    sinon.assert.calledOnce(f.deleteUser);
    await assertClean();
  });

  it('serializes shutdown behind an in-flight renewal and leaves no live identity', async () => {
    const f = fixture(db, journal);
    const clock = sinon.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    const handle = await f.open();
    await handle.ready('provider');
    const writing = deferred<void>();
    const finish = deferred<void>();
    const update = f.sessions.update.bind(f.sessions);
    sinon.stub(f.sessions, 'update').callsFake(async (record) => {
      if (record.status === 'active') {
        writing.resolve();
        await finish.promise;
      }
      return update(record);
    });
    await clock.tickAsync(10_000);
    await writing.promise;
    f.lifetime.abort();
    sinon.assert.notCalled(f.deleteUser);
    finish.resolve();
    await handle.close();
    sinon.assert.calledOnce(f.deleteUser);
    assert.deepEqual(journal.prepare('SELECT * FROM code_voice_workers').all(), []);
    await assertClean();
  });

  it('reaps at most four expired managed actors on the next admission, preserving active calls', async () => {
    const clock = sinon.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    const old = fixture(db, journal);
    const abandoned = [];
    for (let i = 0; i < 5; i++) abandoned.push(await old.open());
    // Simulate a process exit. The previous host never heartbeats or retires.
    clock.setSystemTime(Date.now() + 65_000);
    const next = fixture(db, journal);
    const first = await next.open();
    assert.equal(next.deleteUser.callCount, 4);
    const second = await next.open();
    assert.equal(next.deleteUser.callCount, 5);
    journal.exec('UPDATE code_voice_workers SET checkAt=0');
    const third = await next.open();
    assert.equal(next.deleteUser.callCount, 5);
    for (const handle of [first, second, third, ...abandoned]) await handle.close();
    sinon.assert.notCalled(old.deleteUser);
    await assertClean();
  });

  it('refuses to reap foreign owners, changed generations, unrelated identities and Assistant sessions', async () => {
    const clock = sinon.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    const old = fixture(db, journal);
    const actor = await old.open();
    const owned = await old.open();
    const moved = await old.open();
    const personal = await old.open();
    await db('users').where({ id: actor.session.userId }).update({ createdBy: 'other' });
    journal
      .prepare('UPDATE code_voice_workers SET owner=? WHERE sessionId=?')
      .run('other', owned.session.sessionId);
    await old.sessions.update({ ...moved.session, ownerId: 'other-worker' });
    await old.sessions.update({ ...personal.session, assistantRecordingScope: 'message' });
    clock.setSystemTime(Date.now() + 65_000);
    const next = fixture(db, journal);
    const handle = await next.open();
    sinon.assert.notCalled(next.deleteUser);
    await handle.close();
    for (const call of [actor, owned, moved, personal]) await call.close();
    assert.equal(old.deleteUser.callCount, 1);
    assert.equal(old.deleteUser.firstCall.args[0], owned.session.userId);
  });
});
