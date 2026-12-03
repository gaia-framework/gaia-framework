import 'reflect-metadata';
import assert from 'node:assert/strict';
import knex, { type Knex } from 'knex';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sinon from 'sinon';
import VoiceServiceImpl from '../../../src/core/domain/services/media/VoiceServiceImpl.js';
import { SpeechProviderFactory } from '../../../src/core/domain/factories/speech/SpeechProviderFactory.js';
import { ElevenLabsCloningProvider } from '../../../src/core/infrastructure/ai/speech/cloning/ElevenLabsCloningProvider.js';
import { VoiceRepositoryImpl } from '../../../src/core/infrastructure/persistence/repositories/media/VoiceRepositoryImpl.js';
import {
  up as reserveNames,
  down as dropReservations,
} from '../../../src/core/infrastructure/persistence/db/knex/migrations/voices/20261114193000_create_voice_name_reservations.js';
import { KnexVoiceDao } from '../../../src/core/infrastructure/persistence/dao/knex/KnexVoiceDao.js';
import { up } from '../../../src/core/infrastructure/persistence/db/knex/migrations/voices/20260105192429_create_voices_table.js';

describe('Personal voice persistence', () => {
  let database: Knex;
  let secondDatabase: Knex;
  let directory: string;
  const sandbox = sinon.createSandbox();

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'gaia-personal-voices-'));
    const config = {
      client: 'better-sqlite3',
      connection: { filename: join(directory, 'voices.sqlite') },
      useNullAsDefault: true,
    };

    database = knex(config);
    secondDatabase = knex(config);
    await up(database);
    await reserveNames(database);
  });

  afterEach(async () => {
    sandbox.restore();
    await Promise.all([database.destroy(), secondDatabase.destroy()]);
    await rm(directory, { recursive: true, force: true });
  });

  function service(
    client: Knex,
    provider: sinon.SinonStubbedInstance<ElevenLabsCloningProvider>,
  ) {
    const factory = sandbox.createStubInstance(SpeechProviderFactory);
    factory.getCloningProvider.returns(provider);

    return new VoiceServiceImpl([], factory, new VoiceRepositoryImpl(new KnexVoiceDao(client)));
  }

  it('rejects a concurrent same-owner/name request across connections before paid creation', async () => {
    const provider = sandbox.createStubInstance(ElevenLabsCloningProvider);
    let finish!: () => void;
    let entered!: () => void;
    const providerEntered = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const completion = new Promise<void>((resolve) => {
      finish = resolve;
    });
    provider.cloneVoice.callsFake(async () => {
      entered();
      await completion;
      return { externalVoiceId: 'created', provider: 'elevenlabs' };
    });
    const first = service(database, provider).cloneVoice('owner', '', 'Personal', []);
    await providerEntered;

    try {
      await assert.rejects(
        service(secondDatabase, provider).cloneVoice('owner', '', 'Personal', []),
        { status: 409 },
      );
      sinon.assert.calledOnce(provider.cloneVoice);
      assert.deepEqual(await new KnexVoiceDao(secondDatabase).getVoicesByUser('owner'), []);
    } finally {
      finish();
      await first;
    }

    await assert.rejects(
      service(secondDatabase, provider).cloneVoice('owner', '', 'Personal', []),
      { status: 409 },
    );
    sinon.assert.calledOnce(provider.cloneVoice);
    assert.equal((await database('voices')).length, 1);
    assert.equal((await database('voice_name_reservations')).length, 0);
  });

  it('isolates reservations by owner and name and protects another reservation from release', async () => {
    const first = new KnexVoiceDao(database);
    const second = new KnexVoiceDao(secondDatabase);

    assert.equal(await first.reserveVoiceName('one', 'Personal', 'first'), true);
    assert.equal(await second.reserveVoiceName('one', 'Other', 'other-name'), true);
    assert.equal(await second.reserveVoiceName('two', 'Personal', 'other-owner'), true);
    await second.releaseVoiceName('not-the-owner');
    assert.equal(await second.reserveVoiceName('one', 'Personal', 'contender'), false);
    await first.releaseVoiceName('first');

    assert.equal(await second.reserveVoiceName('one', 'Personal', 'replacement'), true);
    assert.equal((await database('voice_name_reservations')).length, 3);
  });

  it('releases a name after provider failure and allows an explicit later attempt', async () => {
    const provider = sandbox.createStubInstance(ElevenLabsCloningProvider);
    provider.cloneVoice.onFirstCall().rejects(new Error('provider denied'));
    provider.cloneVoice.onSecondCall().resolves({ externalVoiceId: 'created', provider: 'elevenlabs' });
    const voices = service(database, provider);

    await assert.rejects(voices.cloneVoice('owner', '', 'Personal', []), /provider denied/);
    assert.equal((await database('voice_name_reservations')).length, 0);
    const saved = await voices.cloneVoice('owner', '', 'Personal', []);

    assert.equal(saved.externalVoiceId, 'created');
    sinon.assert.calledTwice(provider.cloneVoice);
    sinon.assert.notCalled(provider.deleteVoice);
  });

  for (const failure of ['readback', 'conversion']) {
    it(`rolls back the insert before compensating a ${failure} failure`, async () => {
      const provider = sandbox.createStubInstance(ElevenLabsCloningProvider);
      provider.cloneVoice.resolves({ externalVoiceId: 'created', provider: 'elevenlabs' });
      provider.deleteVoice.resolves();

      if (failure === 'readback') {
        database.client.config.postProcessResponse = (result: unknown) => {
          if (result && typeof result === 'object' && 'externalVoiceId' in result) {
            throw new Error('readback failed');
          }

          return result;
        };
      } else {
        await database.raw(`CREATE TRIGGER break_voice_metadata AFTER INSERT ON voices
          BEGIN UPDATE voices SET metadata = '{' WHERE id = NEW.id; END`);
      }

      await assert.rejects(service(database, provider).cloneVoice('owner', '', 'Personal', []));

      assert.equal((await secondDatabase('voices')).length, 0);
      assert.equal((await secondDatabase('voice_name_reservations')).length, 0);
      sinon.assert.calledOnceWithExactly(provider.deleteVoice, 'created');
      sinon.assert.calledOnce(provider.cloneVoice);
    });
  }

  it('migrates without deleting or renaming historic duplicate voices and can roll back', async () => {
    await dropReservations(database);

    const dao = new KnexVoiceDao(database);

    for (const id of ['historic-one', 'historic-two']) {
      await dao.saveVoice({
        id,
        userId: 'owner',
        name: 'Personal',
        provider: 'elevenlabs',
        externalVoiceId: id,
        createdAt: new Date('2026-01-01T00:00:00Z'),
      });
    }

    const before = await database('voices').orderBy('id');

    await reserveNames(database);
    const provider = sandbox.createStubInstance(ElevenLabsCloningProvider);
    await assert.rejects(
      service(database, provider).cloneVoice('owner', '', 'Personal', []),
      { status: 409 },
    );
    await dropReservations(database);

    assert.deepEqual(await database('voices').orderBy('id'), before);
    sinon.assert.notCalled(provider.cloneVoice);
  });

  it('maps SQLite UTC text and epoch timestamps without using the server timezone', async () => {
    const previousTimezone = process.env.TZ;
    process.env.TZ = 'America/New_York';

    try {
      await database('voices').insert({
        id: 'historic',
        userId: 'owner',
        provider: 'elevenlabs',
        externalVoiceId: 'remote',
        name: 'Historic',
        createdAt: '2026-01-01 12:34:56',
        updatedAt: 0,
      });

      const voice = await new KnexVoiceDao(database).getVoiceById('historic');

      assert.equal(voice?.createdAt.toISOString(), '2026-01-01T12:34:56.000Z');
      assert.equal(voice?.updatedAt?.toISOString(), '1970-01-01T00:00:00.000Z');
    } finally {
      if (previousTimezone === undefined) delete process.env.TZ;
      else process.env.TZ = previousTimezone;
    }
  });

  it('rejects malformed PostgreSQL IDs before acquiring a connection while preserving canonical IDs', async () => {
    const postgres = knex({ client: 'pg' });
    const acquire = sandbox
      .stub(postgres.client, 'acquireConnection')
      .rejects(new Error('connection sentinel'));
    const provider = sandbox.createStubInstance(ElevenLabsCloningProvider);

    try {
      await assert.rejects(service(postgres, provider).deleteVoice('owner', 'not-a-uuid'), {
        status: 404,
      });
      sinon.assert.notCalled(acquire);
      sinon.assert.notCalled(provider.deleteVoice);

      // PostgreSQL UUID storage does not require a particular RFC version/variant.
      await assert.rejects(
        new KnexVoiceDao(postgres).getVoiceById('00000000-0000-0000-0000-000000000001'),
        /connection sentinel/,
      );
      sinon.assert.calledOnce(acquire);
    } finally {
      await postgres.destroy();
    }
  });

  it('round-trips owner metadata and timestamps through actual SQLite storage', async () => {
    const dao = new KnexVoiceDao(database);
    await dao.saveVoice({
      id: 'voice-one',
      userId: 'one',
      provider: 'elevenlabs',
      externalVoiceId: 'remote-one',
      name: 'Personal',
      metadata: { requiresVerification: true },
      createdAt: new Date('2026-01-01T00:00:00Z'),
    });
    await dao.saveVoice({
      id: 'voice-two',
      userId: 'two',
      provider: 'elevenlabs',
      externalVoiceId: 'remote-two',
      name: 'Personal',
      createdAt: new Date('2026-01-01T00:00:00Z'),
    });

    const voices = await dao.getVoicesByUser('one');

    assert.equal(voices.length, 1);
    assert.deepEqual(voices[0].metadata, { requiresVerification: true });
    assert.equal(voices[0].createdAt.toISOString(), '2026-01-01T00:00:00.000Z');
    assert.equal(
      (await dao.getVoiceByNameAndUserId('Personal', 'two'))?.externalVoiceId,
      'remote-two',
    );
    await dao.deleteVoice('voice-one');
    assert.equal((await dao.getVoicesByUser('one')).length, 0);
    assert.equal((await dao.getVoicesByUser('two')).length, 1);
  });
});
