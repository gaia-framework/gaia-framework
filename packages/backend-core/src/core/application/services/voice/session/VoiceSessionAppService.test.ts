import { ActiveVoiceSession } from './ActiveVoiceSession.js';
import { WinstonLoggerService } from '../../../../infrastructure/services/logging/WinstonLoggerService.js';
import { flushLatencyDiagnostics } from '../../../../../shared/utils/diagnostics/LatencyDiagnostics.js';
import type { VoiceSessionRecord } from '../../../../domain/models/voice/VoiceSession.js';
import type { VoiceRecordingSegment } from '../../../../domain/models/voice/VoiceSession.js';
import assert from 'node:assert/strict';
import sinon from 'sinon';
import { VoiceSessionAppService } from './VoiceSessionAppService.js';
import { VoiceModelCatalogService } from './VoiceModelCatalogService.js';
import { VoiceContextService } from './VoiceContextService.js';
import { VoiceTranscriptService } from '../intake/VoiceTranscriptService.js';
import { VoiceDelegationCoordinator } from '../tasks/VoiceDelegationCoordinator.js';
import { VoiceInputService } from '../intake/VoiceInputService.js';
import { VoiceToolSelection } from '../review/VoiceToolSelection.js';
import { ConfigService } from '@gaia-framework/config';
import { OpenAILiveProvider } from '../../../../infrastructure/ai/llm/providers/openai/live/OpenAILiveProvider.js';
import { KnexVoiceSessionRepository } from '../../../../infrastructure/persistence/repositories/voice/KnexVoiceSessionRepository.js';
import { GaiaVoiceRecordingService } from '../../../../infrastructure/services/voice/recordings/GaiaVoiceRecordingService.js';
import { DefaultContentMediaService } from '../../media/DefaultContentMediaService.js';
import { KnexVoiceClipRepository } from '../../../../infrastructure/persistence/repositories/voice/KnexVoiceClipRepository.js';
import type { VoiceMessageClip } from '../../../../domain/models/voice/VoiceMessageClip.js';
import type { ConfigureVoiceSession } from './VoiceSessionContract.js';

describe('Voice service process drain', () => {
  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  const command: ConfigureVoiceSession = {
    version: 1,
    id: 'configure',
    type: 'voice.session.configure',
    payload: { conversationId: 'conversation', modelId: 'openai:gpt-live-1.1' }
  };

  function fixture() {
    const config = sandbox.createStubInstance(ConfigService);
    const provider = sandbox.createStubInstance(OpenAILiveProvider);
    const catalog = sandbox.createStubInstance(VoiceModelCatalogService);
    catalog.resolveLive.returns({ voice: 'marin', model: new OpenAILiveProvider(config).model(), provider });
    const context = sandbox.createStubInstance(VoiceContextService);
    const repository = sandbox.createStubInstance(KnexVoiceSessionRepository);
    const recordings = sandbox.createStubInstance(GaiaVoiceRecordingService);
    recordings.drain.resolves();
    const clips = sandbox.createStubInstance(KnexVoiceClipRepository);
    const media = sandbox.createStubInstance(DefaultContentMediaService);
    const logger = sandbox.createStubInstance(WinstonLoggerService);
    const service = new VoiceSessionAppService(
      config,
      catalog,
      context,
      repository,
      sandbox.createStubInstance(VoiceTranscriptService),
      recordings,
      sandbox.createStubInstance(VoiceDelegationCoordinator),
      media,
      sandbox.createStubInstance(VoiceInputService),
      sandbox.createStubInstance(VoiceToolSelection),
      clips,
      logger
    );

    return {
      service,
      catalog,
      logger,
      context,
      provider,
      repository,
      recordings,
      config,
      clips,
      media
    };
  }

  async function closingFixture() {
    const f = fixture();
    const original = await f.service['admit']('owner', command, 'marin');
    let saved: VoiceSessionRecord = {
      ...original,
      status: 'active'
    };
    let finish!: () => void;
    const closing = new Promise<void>(resolve => {
      finish = resolve;
    });
    const old = sandbox.createStubInstance(ActiveVoiceSession);

    Object.defineProperty(old, 'identity', {
      value: {
        ...original,
        status: 'closing'
      }
    });
    Object.defineProperty(old, 'closingCompletion', { value: closing, configurable: true });
    f.service['active'].set('old-connection', old);
    f.repository.find.callsFake(async () => ({
      ...saved
    }));
    f.repository.replace.callsFake(async (_id, _user, ownerId, now) => {
      if (saved.status === 'closed' || saved.leaseExpiresAt > now)
        return undefined;

      saved = {
        ...saved,
        ownerId,
        epoch: saved.epoch + 1,
        generation: saved.generation + 1,
        status: 'connecting',
        leaseExpiresAt: now + 30_000,
        updatedAt: now
      };

      return {
        ...saved
      };
    });

    const recovery = {
      ...command,
      payload: {
        ...command.payload,
        recoverSessionId: original.sessionId
      }
    };

    return {
      ...f,
      old,
      original,
      recovery,
      saved: () => saved,
      retire: (change: Partial<VoiceSessionRecord> = {}) => {
        saved = {
          ...saved,
          status: 'disconnected',
          leaseExpiresAt: 0,
          ...change
        };
        finish();
      }
    };
  }

  it('closing recovery waits for the exact retiring local owner before one fresh epoch claim', async () => {
    const f = await closingFixture();
    const clock = sandbox.useFakeTimers({ now: Date.now(), toFake: ['Date'] });
    const pending = f.service['admit']('owner', f.recovery, 'marin');
    // A fast client replacement can arrive before provider close/durable drain releases the lease.
    const observed = pending.then(value => value, error => error as Error);

    await new Promise<void>(resolve => setImmediate(resolve));

    sinon.assert.notCalled(f.repository.replace);
    sinon.assert.notCalled(f.old.close);
    sinon.assert.notCalled(f.provider.connect);

    clock.tick(750);

    const beforeRelease = Date.now();

    f.retire();

    const result = await observed;

    assert(!(result instanceof Error));

    assert.equal(result.epoch, 2);
    assert.equal(result.generation, 2);
    sinon.assert.calledOnce(f.repository.replace);

    assert(f.repository.replace.firstCall.args[3] >= beforeRelease);

    assert.equal(f.repository.find.callCount, 2, 'Reread authoritative identity after retirement');
    flushLatencyDiagnostics();
    const replaced = f.logger.info.args.find(([, data]) => data?.stage === 'voice.connection.replaced');
    assert.equal(replaced?.[1].epoch, 2);
    assert.equal(replaced?.[1].elapsedMs, 750);
    assert.equal(replaced?.[1].previousLeaseReleased, true);
  });

  it('closing recovery preserves one CAS claimant when two replacements wait on retirement', async () => {
    const f = await closingFixture();
    const first = f.service['admit']('owner', f.recovery, 'marin');
    const second = f.service['admit']('owner', f.recovery, 'marin');
    const results = Promise.allSettled([first, second]);

    await new Promise<void>(resolve => setImmediate(resolve));

    sinon.assert.notCalled(f.repository.replace);

    f.retire();

    const settled = await results;

    assert.equal(settled.filter(r => r.status === 'fulfilled').length, 1);
    assert.equal(settled.filter(r => r.status === 'rejected').length, 1);
    assert.equal(f.saved().epoch, 2);
  });

  it('closing recovery never turns an authoritative manual End into a replacement', async () => {
    const f = await closingFixture();
    const pending = f.service['admit']('owner', f.recovery, 'marin');
    const rejected = assert.rejects(pending, /still closing or has ended/);

    await new Promise<void>(resolve => setImmediate(resolve));
    f.retire({ status: 'closed' });
    await rejected;

    sinon.assert.notCalled(f.repository.replace);
    assert.equal(f.saved().epoch, 1);
  });

  it('closing recovery fences a changed owner or generation after the wait', async () => {
    const f = await closingFixture();
    const pending = f.service['admit']('owner', f.recovery, 'marin');
    const rejected = assert.rejects(pending, /still closing or has ended/);

    await new Promise<void>(resolve => setImmediate(resolve));
    f.retire({
      ownerId: 'new-owner',
      epoch: 2,
      generation: 2
    });
    await rejected;

    sinon.assert.notCalled(f.repository.replace);
  });

  it('closing recovery cancellation stops admission without cancelling the old retirement', async () => {
    const f = await closingFixture();
    const abort = new AbortController();
    const pending = f.service['admit']('owner', f.recovery, 'marin', abort.signal);
    const rejected = assert.rejects(pending, /cancelled replacement/);

    await new Promise<void>(resolve => setImmediate(resolve));
    abort.abort(new Error('cancelled replacement'));
    await rejected;

    sinon.assert.notCalled(f.repository.replace);

    assert(f.saved().leaseExpiresAt > 0);
    f.retire();

    sinon.assert.notCalled(f.old.close);
  });

  it('closing recovery timeout preserves the old lease and never invokes replace', async () => {
    const f = await closingFixture();
    const clock = sandbox.useFakeTimers({ now: Date.now(), toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const pending = f.service['admit']('owner', f.recovery, 'marin');
    const rejected = assert.rejects(pending, /still closing or has ended/);

    await clock.tickAsync(25_001);
    await rejected;

    sinon.assert.notCalled(f.repository.replace);

    assert(f.saved().leaseExpiresAt > 0);
    f.retire();
  });

  it('closing recovery uses the original startup deadline after slow authorization', async () => {
    const f = await closingFixture();
    const clock = sandbox.useFakeTimers({ now: Date.now(), toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    let authorized!: () => void;

    f.context.authorize.returns(new Promise(resolve => {
      authorized = () => resolve({} as Awaited<ReturnType<VoiceContextService['authorize']>>);
    }));

    const pending = f.service.configure('recover', 'owner', f.recovery, () => { });
    const rejected = assert.rejects(pending, /still closing or has ended/);

    await clock.tickAsync(20_000);
    authorized();
    await clock.tickAsync(5_001);
    await rejected;

    sinon.assert.notCalled(f.repository.replace);
    assert.equal(f.service['startup'].has('recover'), false);

    f.retire();
  });

  it('closing recovery rechecks cancellation after the authoritative reread before CAS', async () => {
    const f = await closingFixture();
    const abort = new AbortController();

    f.repository.find.onSecondCall().callsFake(async () => {
      abort.abort(new Error('cancelled after reread'));

      return {
        ...f.saved()
      };
    });

    const pending = f.service['admit']('owner', f.recovery, 'marin', abort.signal);
    const rejected = assert.rejects(pending, /cancelled after reread/);

    await new Promise<void>(resolve => setImmediate(resolve));
    f.retire();
    await rejected;

    sinon.assert.notCalled(f.repository.replace);
  });

  for (const mismatch of ['live', 'foreign-owner', 'stale-generation', 'foreign-user'] as const) {
    it(`closing recovery does not wait for or stop a ${mismatch} connection`, async () => {
      const f = await closingFixture();

      if (mismatch === 'live')
        Object.defineProperty(f.old, 'closingCompletion', { value: undefined });
      else if (mismatch === 'foreign-owner')
        f.old.identity.ownerId = 'foreign-instance';
      else if (mismatch === 'stale-generation')
        f.old.identity.generation++;
      else f.old.identity.userId = 'foreign-user';

      await assert.rejects(f.service['admit']('owner', f.recovery, 'marin'), /still closing or has ended/);

      sinon.assert.calledOnce(f.repository.replace);
      sinon.assert.notCalled(f.old.close);
      assert.equal(f.repository.find.callCount, 1);

      f.retire();
    });
  }

  for (const aligned of [true, false]) {
    it(`keeps worker ownership with WebSocket clients when aligned recording is ${aligned}`, async () => {
      const f = fixture();
      const model = f.catalog.resolveLive(command.payload.modelId).model;

      model.capabilities.assistantRecording = true;
      model.capabilities.alignedAssistantRecording = aligned;
      f.repository.update.resolves(false);

      // End admission at the ownership fence, before opening any live connection.
      await assert.rejects(f.service.configure('socket', 'owner', command, () => {}), /ownership changed/);

      const [saved] = f.repository.update.firstCall.args;

      assert.equal(saved.clientTransport, 'websocket');
      assert.equal(saved.mediaGeneration, saved.generation);
      assert.equal(saved.assistantRecordingScope, aligned ? 'message' : 'session');
    });
  }

  it('keeps recovery sources available internally without putting them in sequential playlists', async () => {
    const f = fixture();
    const session = await f.service['admit']('owner', command, 'marin');
    const original: VoiceRecordingSegment = {
      id: 'original', sessionId: session.sessionId, epoch: 1, index: 0,
      kind: 'assistant', status: 'available', startMs: 0, endMs: 1000,
      sampleRate: 24000, channels: 1, timing: 'provider_timestamp',
      outputProvenance: 'generated', gaps: []
    };
    const patch = { ...original, id: 'patch', index: 1, sourceOnly: true };
    f.repository.find.resolves(session);
    session.assistantRecordingScope = 'message';
    f.repository.entries.resolves([]);
    f.repository.delegations.resolves([]);
    f.repository.recordings.resolves([original, patch]);

    const snapshot = await f.service.get(session.sessionId, 'owner');
    const playlist = await f.service.getRecordings(session.sessionId, 'owner');

    assert.equal('assistantRecordingScope' in snapshot.session, false);
    assert.deepEqual(snapshot.recordings.map(segment => segment.id), ['original']);
    assert.deepEqual(playlist.recordings.map(segment => segment.id), ['original']);
    assert.equal((await f.repository.recordings(session.sessionId, 'owner')).length, 2);
  });

  it('keeps a retired-model session separate from a new model on reconnect', async () => {
    const f = await closingFixture();

    const historical = { ...f.original, modelId: 'openai:gpt-live-1' };
    f.repository.find.resolves(historical);

    await assert.rejects(f.service.configure('reconnect', 'owner', f.recovery, () => {}), {
      code: 'voice_session_not_found',
    });

    sinon.assert.notCalled(f.repository.replace);
    sinon.assert.notCalled(f.repository.update);
    sinon.assert.notCalled(f.provider.connect);
  });

  it('pins backend models across recovery without mutating configuration', async () => {
    const f = fixture();
    const models = { intent: 'azure/gpt-5.6-luna', run: 'azure/gpt-6-astra' };
    f.config.getOptional.withArgs('voiceMedia.backendModels').returns(models);
    f.config.get.withArgs('voiceMedia.backendModels').returns(models);
    const created = await f.service['admit']('owner', command, 'marin');
    models.intent = 'azure/gpt-6-astra';

    assert.equal(created.backendModels?.intent, 'azure/gpt-5.6-luna');

    f.repository.find.resolves(created);
    f.repository.replace.resolves({ ...created, epoch: 2, generation: 2 });
    const restored = await f.service['admit']('owner', { ...command, payload: { ...command.payload, recoverSessionId: created.sessionId } }, 'marin');

    assert.deepEqual(restored.backendModels, created.backendModels);
    assert.equal((await f.service['admit']('owner', command, 'marin')).backendModels?.intent, models.intent);
  });

  it('enforces client-only delegation even with a hosted assistant or server default', async () => {
    const f = fixture();
    f.config.getOptional.withArgs('voiceMedia.delegationMode').returns('responses');
    const admit = (mode?: 'responses' | 'client') => f.service['admit']('owner', {
      ...command,
      payload: { ...command.payload, modelId: 'google:gemini-live-duplex-1', delegationMode: mode },
    }, 'Fola', undefined, undefined, { voiceDelegationMode: 'responses' }, true, ['client']);

    assert.equal((await admit()).delegationMode, 'client');
    assert.equal((await admit('client')).delegationMode, 'client');
    await assert.rejects(admit('responses'), /Unsupported delegation mode/);
  });

  it('resolves delegation on new calls and preserves the original selection during recovery', async () => {
    const f = fixture();
    const admit = (mode?: 'client' | 'responses') => f.service['admit']('owner', command, 'marin',
      undefined, undefined, mode ? { voiceDelegationMode: mode } : undefined);
    assert.equal((await admit()).delegationMode, 'client');
    f.config.getOptional.withArgs('voiceMedia.delegationMode').returns('responses');
    const hosted = await admit();
    assert.equal(hosted.delegationMode, 'responses');
    assert.equal((await admit('client')).delegationMode, 'client');
    f.config.getOptional.withArgs('voiceMedia.delegationMode').returns('client');
    assert.equal((await admit('responses')).delegationMode, 'responses');
    const override = { ...command, payload: { ...command.payload, delegationMode: 'client' as const } };
    assert.equal((await f.service['admit']('owner', override, 'marin', undefined, undefined, {
      voiceDelegationMode: 'responses'
    })).delegationMode, 'client');

    f.repository.find.resolves(hosted);
    await assert.rejects(f.service['admit']('owner', { ...override,
      payload: { ...override.payload, recoverSessionId: hosted.sessionId } }, 'marin'), /Tool handling cannot change/);
    sinon.assert.notCalled(f.repository.replace);

    for (const saved of [hosted, { ...hosted, delegationMode: undefined }]) {
      f.repository.find.resolves(saved);
      f.repository.replace.resolves({ ...saved, epoch: 2, generation: 2 });
      const resumed = await f.service['admit']('owner', {...command,
        payload: { ...command.payload, recoverSessionId: saved.sessionId }}, 'marin');
      assert.equal(resumed.delegationMode, saved.delegationMode);
    }
  });

  it('requires both review capabilities to start or recover a Live team', async () => {
    const f = fixture();
    const team = { ...command, payload: { ...command.payload,
      clientCapabilities: { transports: ['websocket' as const], subagents: true, agentTeams: true } } };
    const created = await f.service['admit']('owner', team, 'marin');
    assert.equal(created.supportsAgentTeams, true);

    f.repository.find.resolves(created);
    const older = { ...team, payload: { ...team.payload, recoverSessionId: created.sessionId,
      clientCapabilities: { transports: ['websocket' as const], subagents: true } } };
    await assert.rejects(f.service['admit']('owner', older, 'marin'), /Agent Teams support/);
    sinon.assert.notCalled(f.repository.replace);

    const noInspector = { ...team, payload: { ...team.payload,
      clientCapabilities: { transports: ['websocket' as const], agentTeams: true } } };
    assert.equal((await f.service['admit']('owner', noInspector, 'marin')).supportsAgentTeams, false);
  });

  it('requires explicit child review support and pins it across reconnect', async () => {
    const f = fixture();
    const legacy = await f.service['admit']('owner', command, 'marin');
    assert.equal(legacy.supportsSubagents, false);
    const capable = { ...command, payload: { ...command.payload,
      clientCapabilities: { transports: ['websocket' as const], subagents: true } } };
    const created = await f.service['admit']('owner', capable, 'marin');
    assert.equal(created.supportsSubagents, true);
    f.repository.find.resolves(created);
    f.repository.replace.resolves({ ...created, epoch: 2, generation: 2 });
    const restored = await f.service['admit']('owner', { ...capable,
      payload: { ...capable.payload, recoverSessionId: created.sessionId } }, 'marin');
    assert.equal(restored.supportsSubagents, true);
    f.repository.replace.resetHistory();
    await assert.rejects(f.service['admit']('owner', { ...command,
      payload: { ...command.payload, recoverSessionId: created.sessionId } }, 'marin'), /requires a client/);
    sinon.assert.notCalled(f.repository.replace);
    f.repository.find.resolves({ ...legacy, supportsSubagents: undefined });
    f.repository.replace.resolves({ ...legacy, supportsSubagents: undefined, epoch: 2, generation: 2 });
    const oldCall = await f.service['admit']('owner', { ...capable,
      payload: { ...capable.payload, recoverSessionId: legacy.sessionId } }, 'marin');
    assert.equal(oldCall.supportsSubagents, undefined, 'Upgraded clients recover legacy calls without enabling new delegation');
    sinon.assert.calledOnce(f.repository.replace);
  });

  it('pins review profile at creation and preserves it through recovery after rollback', async () => {
    const f = fixture();
    f.config.get.withArgs('voiceMedia.scopedIntentReview').returns(true);
    const created = await f.service['admit']('owner', command, 'marin');

    assert.equal(created.intentReviewProfile, 'scoped');

    f.config.get.withArgs('voiceMedia.scopedIntentReview').returns(false);
    const recovery = { ...created, epoch: 2, generation: 2 };
    f.repository.find.resolves(created);
    f.repository.replace.resolves(recovery);
    const restored = await f.service['admit']('owner', { ...command, payload: { ...command.payload, recoverSessionId: created.sessionId } }, 'marin');

    assert.equal(restored.intentReviewProfile, 'scoped');
    assert.equal((await f.service['admit']('owner', command, 'marin')).intentReviewProfile, 'legacy');
  });

  it('fences new admissions and waits for cancelled authorization before releasing recording/storage resources', async () => {
    const f = fixture();
    let authorize!: () => void;
    f.context.authorize.returns(new Promise(resolve => {
      authorize = () => resolve({} as Awaited<ReturnType<VoiceContextService['authorize']>>);
    }));
    const pending = f.service.configure('socket', 'user', command, () => {});
    const rejected = assert.rejects(pending, /aborted/);
    const drain = f.service.drain();

    await assert.rejects(f.service.configure('late', 'user', command, () => {}), /restarting/);
    sinon.assert.notCalled(f.recordings.drain);

    authorize();

    await rejected;
    await drain;

    sinon.assert.notCalled(f.repository.create);
    sinon.assert.notCalled(f.provider.connect);
    sinon.assert.calledOnce(f.recordings.drain);
    sinon.assert.calledWith(f.context.release, 'socket');
  });

  it('bounds a stalled finalizer and signals cancellation while leaving durable recovery responsible for unfinished media', async () => {
    const clock = sandbox.useFakeTimers();
    const f = fixture();
    f.recordings.drain.returns(new Promise<void>(() => {}));
    const drain = f.service.drain();
    const rejected = assert.rejects(drain, /deadline/);

    await clock.tickAsync(20_001);
    await rejected;

    assert.equal(f.recordings.drain.firstCall.args[0].aborted, true);
  });

  it('authorizes conversation history before listing and exposes only the summary read model', async () => {
    const f = fixture();
    f.context.authorize.rejects(new Error('Foreign conversation'));

    await assert.rejects(f.service.list('conversation', 'foreign'), /Foreign/);
    sinon.assert.notCalled(f.repository.listByConversation);

    f.context.authorize.resolves();
    const record = {
      sessionId: 'call',
      conversationId: 'conversation',
      userId: 'owner',
      ownerId: 'instance',
      voiceInstructions: 'private configuration',
      modelId: 'openai:gpt-live-1',
      voice: 'marin',
      status: 'closed' as const,
      epoch: 1,
      generation: 1,
      contextRevision: 0,
      recordingStatus: 'off' as const,
      startedAt: 100,
      updatedAt: 200,
      leaseExpiresAt: 0,
      usageComplete: false
    };
    f.repository.listByConversation.resolves(Array.from({ length: 26 }, (_, index) => ({ ...record, sessionId: `call-${index}` })));
    const result = await f.service.list('conversation', 'owner');

    assert.equal(result.sessions.length, 25);
    assert.equal(result.nextCursor, 'call-24');
    assert.equal(result.sessions[0].modelId, 'openai:gpt-live-1');
    assert.equal('ownerId' in result.sessions[0], false);
    assert.equal('voiceInstructions' in result.sessions[0], false);
  });

  it('overlaps caption and ownership reads but reads the clip only after both settle', async () => {
    const f = fixture();
    f.repository.find.resolves({ sessionId: 'call', userId: 'owner', generation: 1, mediaGeneration: 1 } as never);
    let resolveEntries!: (entries: Awaited<ReturnType<typeof f.repository.entries>>) => void;
    let resolveOwnership!: (owned: boolean) => void;
    f.repository.entries.returns(new Promise(resolve => { resolveEntries = resolve; }));
    f.repository.mediaFinalizationOwned.returns(new Promise(resolve => { resolveOwnership = resolve; }));
    const lookup = f.service.getEntryReplay('call', 'entry', 'owner');
    await new Promise<void>(resolve => setImmediate(resolve));
    sinon.assert.calledOnce(f.repository.entries);
    sinon.assert.calledOnce(f.repository.mediaFinalizationOwned);
    sinon.assert.notCalled(f.clips.current);

    resolveEntries([{ id: 'entry', speaker: 'assistant', revision: 7 }] as never);
    await new Promise<void>(resolve => setImmediate(resolve));
    sinon.assert.notCalled(f.clips.current);
    resolveOwnership(true);
    const pending = await lookup;
    assert.equal(pending.status, 'preparing');
    assert.equal(pending.mediaId, undefined);
    sinon.assert.notCalled(f.media.resolveContentMedia);
  });

  it('waits for finalization before resolving immutable replay media, then reads the final clip afresh', async () => {
    const f = fixture();
    f.repository.find.resolves({
      sessionId: 'call',
      userId: 'owner',
      generation: 1,
      mediaGeneration: 1,
      status: 'closed'
    } as never);
    f.repository.entries.resolves([{ id: 'entry', speaker: 'assistant', revision: 7 }] as never);
    const interim: VoiceMessageClip = {
      id: 'clip',
      sessionId: 'call',
      epoch: 1,
      entryId: 'entry',
      revision: 7,
      status: 'partial',
      reason: 'missing_audio',
      mediaId: 'interim',
      startSample: 54000,
      endSample: 177600,
      sources: [],
      gaps: [{ startSample: 129600, endSample: 134400 }, { startSample: 168000, endSample: 177600 }]
    };
    f.clips.current.resolves(interim);
    f.media.resolveContentMedia.resolves([{ type: 'audio', mediaId: 'interim', url: '/interim.wav' }]);
    f.repository.mediaFinalizationOwned.resolves(true);
    const pending = await f.service.getEntryReplay('call', 'entry', 'owner');

    assert.equal(pending.scope, 'message');
    assert.equal(pending.status, 'preparing');
    assert.equal(pending.media, undefined);
    assert.equal(pending.mediaId, undefined);
    sinon.assert.calledOnce(f.clips.current);
    sinon.assert.notCalled(f.media.resolveContentMedia);

    f.repository.mediaFinalizationOwned.callsFake(async () => {
      f.clips.current.resolves({
        ...interim,
        mediaId: 'final',
        endSample: 138000,
        gaps: interim.gaps.slice(0, 1)
      });

      return false;
    });
    f.media.resolveContentMedia.resolves([{ type: 'audio', mediaId: 'final', url: '/final.wav' }]);
    const ready = await f.service.getEntryReplay('call', 'entry', 'owner');

    assert.equal(ready.status, 'partial');
    assert.equal(ready.mediaId, 'final');
    assert.equal(ready.coverage?.endSample, 138000);
    assert.deepEqual(ready.coverage?.gaps, interim.gaps.slice(0, 1));
    sinon.assert.calledOnceWithExactly(f.media.resolveContentMedia, [{ type: 'audio', mediaId: 'final' }], 'delivery', 'owner');
  });

  it('serves a finalized partial clip while other clips drain, but fences stale generation, media and revision markers', async () => {
    const f = fixture();
    f.repository.find.resolves({ sessionId: 'call', userId: 'owner', generation: 2, mediaGeneration: 3, status: 'closed' } as never);
    f.repository.entries.resolves([{ id: 'entry', speaker: 'assistant', revision: 7, epoch: 1 }] as never);
    f.repository.mediaFinalizationOwned.resolves(true);
    const clip: VoiceMessageClip = {
      id: 'clip', sessionId: 'call', epoch: 1, entryId: 'entry', revision: 7,
      status: 'partial', reason: 'missing_audio', mediaId: 'final',
      finalized: { generation: 2, mediaGeneration: 3, boundaryKey: '[]' },
      startSample: 0, endSample: 48000, sources: [], gaps: [{ startSample: 40000, endSample: 44800 }]
    };
    f.clips.current.resolves(clip);
    f.media.resolveContentMedia.resolves([{ type: 'audio', mediaId: 'final', url: '/final.wav' }]);
    const ready = await f.service.getEntryReplay('call', 'entry', 'owner');

    assert.equal(ready.status, 'partial');
    assert.equal(ready.mediaId, 'final');
    assert.deepEqual(ready.coverage?.gaps, clip.gaps);

    for (const stale of [
      { ...clip, finalized: undefined },
      { ...clip, finalized: { generation: 2, mediaGeneration: 3, boundaryKey: 'older-neighbor' } },
      { ...clip, finalized: { generation: 1, mediaGeneration: 3, boundaryKey: '[]' } },
      { ...clip, finalized: { generation: 2, mediaGeneration: 2, boundaryKey: '[]' } },
      { ...clip, revision: 6 },
      { ...clip, epoch: 2 },
      { ...clip, status: 'preparing' as const },
      { ...clip, mediaId: undefined }
    ]) {
      f.clips.current.resolves(stale);
      const pending = await f.service.getEntryReplay('call', 'entry', 'owner');
      assert.equal(pending.status, 'preparing');
      assert.equal(pending.mediaId, undefined);
    }
    sinon.assert.calledOnce(f.media.resolveContentMedia);
  });

  it('requires an owned assistant entry and returns original session audio without fabricating a caption clip', async () => {
    const f = fixture();
    f.repository.find.resolves(undefined);

    await assert.rejects(f.service.getEntryReplay('call', 'entry', 'foreign'), /not found/);
    sinon.assert.notCalled(f.repository.entries);

    f.repository.find.resolves({ sessionId: 'call', userId: 'owner' } as never);
    f.repository.entries.resolves([{ id: 'entry', speaker: 'user' }] as never);

    await assert.rejects(f.service.getEntryReplay('call', 'entry', 'owner'), /not found/);

    f.repository.entries.resolves([{ id: 'entry', speaker: 'assistant' }] as never);
    sandbox.stub(f.service, 'getRecordings').resolves({
      status: 'off',
      recordings: [
        {
          id: 'b',
          kind: 'assistant',
          epoch: 2,
          index: 0,
          status: 'partial',
          media: { url: '/b' }
        },
        {
          id: 'a',
          kind: 'assistant',
          epoch: 1,
          index: 0,
          status: 'available',
          media: { url: '/a' }
        },
        {
          id: 'private-input',
          kind: 'full_call',
          epoch: 1,
          index: 0,
          status: 'available',
          media: { url: '/input' }
        },
        {
          id: 'pending',
          kind: 'assistant',
          epoch: 1,
          index: 1,
          status: 'finalizing'
        },
      ]
    } as never);
    const result = await f.service.getEntryReplay('call', 'entry', 'owner');

    assert.equal(result.scope, 'session');
    assert.equal(result.reason, 'message_timing_unavailable');
    assert.deepEqual(result.recordings.map(item => item.id), ['a', 'b']);
    assert.equal('startMs' in result, false);

    // Managed session-only audio has a worker lease, even without per-message timing.
    f.repository.find.resolves({
      sessionId: 'call', userId: 'owner', generation: 1, mediaGeneration: 1, assistantRecordingScope: 'session'
    } as never);
    f.repository.mediaFinalizationOwned.resolves(true);
    f.clips.current.resetHistory();

    const managed = await f.service.getEntryReplay('call', 'entry', 'owner');

    assert.deepEqual(managed, result);
    sinon.assert.notCalled(f.clips.current);
  });
});
