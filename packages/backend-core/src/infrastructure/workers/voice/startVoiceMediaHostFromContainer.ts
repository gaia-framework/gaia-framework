import 'reflect-metadata';
import { VoiceMessageClipRecovery } from '../../../core/application/services/voice/recordings/VoiceMessageClipRecovery.js';
import { GaiaVoiceRecordingService } from '../../../core/infrastructure/services/voice/recordings/GaiaVoiceRecordingService.js';
import { startVoiceMediaRecoveryHost } from './startVoiceMediaRecoveryHost.js';
import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import OpenAI from 'openai';
import { setTimeout as delay } from 'node:timers/promises';
import type { VoiceMediaPeerFactory } from '../../../core/domain/ports/speech/VoiceMediaPeer.js';
import type { VoiceProviderConnection, VoiceProviderEvent, VoiceProviderStart } from '../../../core/domain/ports/speech/VoiceProvider.js';
import type { VoiceSessionRepository } from '../../../core/domain/ports/repositories/voice/VoiceSessionRepository.js';
import type { VoiceSessionRecord } from '../../../core/domain/models/voice/VoiceSession.js';
import type { LoggerService } from '../../../core/domain/ports/services/LoggerService.js';
import { GoogleLiveConnection } from '../../../core/infrastructure/ai/llm/providers/google/live/GoogleLiveConnection.js';
import { MetaLiveConnection } from '../../../core/infrastructure/ai/llm/providers/meta/live/MetaLiveConnection.js';
import { META_LIVE_MODEL, META_LIVE_VOICES, metaLiveKey, metaLiveOptions } from '../../../core/infrastructure/ai/llm/providers/meta/live/MetaLiveConfig.js';
import { googleLiveKey, googleVideoEnabled, GOOGLE_LIVE_VOICES, isGoogleLiveModel } from '../../../core/infrastructure/ai/llm/providers/google/live/GoogleLiveConfig.js';
import { FamiliarLiveConnection } from '../../../core/infrastructure/ai/llm/providers/familiar/live/FamiliarLiveConnection.js';
import { familiarLiveEnabled, FAMILIAR_LIVE_BASE_URL, FAMILIAR_LIVE_MODEL, FAMILIAR_LIVE_VOICES } from '../../../core/infrastructure/ai/llm/providers/familiar/live/FamiliarLiveConfig.js';
import { OpenAILiveRtcConnection } from '../../../core/infrastructure/ai/llm/providers/openai/live/OpenAILiveRtcConnection.js';
import { AZURE_LIVE_ID, azureLiveConfig } from '../../../core/infrastructure/ai/llm/providers/azure/live/AzureLiveConfig.js';
import { OPENAI_LIVE_MODEL, OPENAI_LIVE_VIDEO_MODEL, OPENAI_LIVE_VOICES } from '../../../core/infrastructure/ai/llm/providers/openai/live/OpenAILiveConfig.js';
import CoreTypes from '../../../core/infrastructure/di/types.js';
import { SharedTypes } from '../../../shared/di/types.js';
import { startVoiceMediaHost } from './VoiceMediaHost.js';
import type { VoiceRoomEngineFactory } from '../../../core/domain/ports/speech/VoiceRoomEngine.js';
import type { MediaRepository } from '../../../core/domain/ports/repositories/media/MediaRepository.js';
import type { ContentMediaService } from '../../../core/domain/ports/services/media/ContentMediaService.js';
import type { ObjectStorageService } from '../../../core/domain/ports/services/storage/ObjectStorageService.js';
import type { MediaReferenceRecorder } from '../../../core/infrastructure/persistence/repositories/media/KnexMediaReferenceRecorder.js';
import { KnexVoiceClipRepository } from '../../../core/infrastructure/persistence/repositories/voice/KnexVoiceClipRepository.js';
import { VoiceSpoolBudget } from '../../../core/infrastructure/services/voice/recordings/VoiceSpoolBudget.js';
import { DEFAULT_VOICE_SPOOL } from '../../../core/infrastructure/services/voice/recordings/VoiceRecordingFinalizer.js';
import { VoiceRecordingWriter } from '../../../core/infrastructure/services/voice/recordings/VoiceRecordingWriter.js';
import { VoiceRecordingState } from '../../../core/domain/services/voice/VoiceRecordingState.js';
import { TimedVoiceArchive } from '../../../core/infrastructure/services/voice/recordings/TimedVoiceArchive.js';
import { VoiceMessageClipExtractor } from '../../../core/infrastructure/services/voice/recordings/VoiceMessageClipExtractor.js';
import { VoiceMessageClipCoordinator } from '../../../core/application/services/voice/recordings/VoiceMessageClipCoordinator.js';
import { WorkerVoiceMediaConnection } from '../../../core/infrastructure/services/voice/media/WorkerVoiceMediaConnection.js';
import { LiveKitVoiceGrants } from '../../../core/infrastructure/services/voice/media/LiveKitVoiceGrants.js';
import { KnexVoiceMediaLease } from '../../../core/infrastructure/persistence/repositories/voice/KnexVoiceMediaLease.js';
import type { MetricsService } from '../../../core/domain/ports/metrics/MetricsService.js';
import { voiceConnectionObserver } from '../../../core/application/services/voice/session/VoiceConnectionDiagnostics.js';

import type { Container } from 'inversify';
import type { ConfigService } from '@gaia-framework/config';

/** Trusted process composition hook for additional providers and native media qualification. */
export type VoiceWorkerProviderFactory = (
  input: VoiceProviderStart,
  peer: VoiceMediaPeerFactory,
  receive: (event: VoiceProviderEvent) => void
) => VoiceProviderConnection;

/** Only the server-admitted session can disable worker capture. Legacy sessions retain their defaults. */
export function workerRecordingPolicy(
  scope: VoiceSessionRecord['assistantRecordingScope'],
  model: string,
  storageEnabled: boolean,
  fullCallEnabled: boolean,
) {
  const saveAssistant = storageEnabled && model !== FAMILIAR_LIVE_MODEL && scope !== 'off';
  return {
    saveAssistant,
    sessionAudio: saveAssistant && scope === 'session',
    fullCallAllowed: saveAssistant && fullCallEnabled,
  };
}

/** Borrows application services; only media sessions and recovery belong to this handle. */
export async function startVoiceMediaHostFromContainer(
  container: Container,
  config: ConfigService,
  secret: string,
  factory: VoiceMediaPeerFactory,
  roomFactory?: VoiceRoomEngineFactory,
  providerFactory?: VoiceWorkerProviderFactory,
  listener: { host?: string; port?: number; signal?: AbortSignal } = {}
): Promise<{ endpoint: string; stop(): Promise<void> }> {
  const db = container.get<Knex>(SharedTypes.KnexClient);
  const logger = container.get<LoggerService>(CoreTypes.LoggerService);
  const metrics = container.isBound(CoreTypes.MetricsService) ? container.get<MetricsService>(CoreTypes.MetricsService) : undefined;
  const sessions = container.get<VoiceSessionRepository>(CoreTypes.VoiceSessionRepository);

  // Schema changes belong to the migration owner. A media-only process must never migrate.
  const deadline = Date.now() + 30000;

  while (!await db.schema.hasColumn('voice_message_clips', 'retryAt')) {
    listener.signal?.throwIfAborted();

    if (Date.now() >= deadline)
      throw new Error('Voice media worker is waiting for the voice schema');

    await delay(250, undefined, { signal: listener.signal });
  }

  listener.signal?.throwIfAborted();

  const googleKey = googleLiveKey(config);
  const metaKey = metaLiveKey(config);
  const muse = metaLiveOptions(config);
  const openAIKey = config.getOptionalString('ai.llm.providers.openai.apiKey');
  const client = openAIKey ? new OpenAI({ apiKey: openAIKey, maxRetries: 0, timeout: 15000 }) : undefined;
  const azure = azureLiveConfig(config);
  const azureClient = azure && new OpenAI({
    baseURL: azure.baseURL, apiKey: azure.apiKey, maxRetries: 0, timeout: 15000,
    organization: null, project: null,
    defaultHeaders: { Authorization: null, 'api-key': azure.apiKey },
    fetchOptions: { redirect: 'error' }
  });
  const standbyTimeoutSeconds = config.getOptionalNumber('voiceMedia.standbyTimeoutSeconds');
  const familiarKey = familiarLiveEnabled(config)
    ? config.getOptionalString('ai.speech.live.familiar.apiKey')?.trim()
    : undefined;
  const familiarUrl = config.getOptionalString('ai.speech.live.familiar.apiUrl') ?? FAMILIAR_LIVE_BASE_URL;

  const connect: VoiceWorkerProviderFactory = providerFactory ?? ((input, peer, sink) => {
    if (input.model === META_LIVE_MODEL) {
      if (!metaKey || input.responsesBackend)
        throw new Error('Muse Realtime Voice is unavailable.');

      return new MetaLiveConnection({ ...muse, key: metaKey }, input, sink);
    }

    if (isGoogleLiveModel(input.model)) {
      if (!googleKey || input.responsesPlan || input.responsesBackend)
        throw new Error('Google Live is unavailable.');

      return new GoogleLiveConnection({
        key: googleKey,
        observe: voiceConnectionObserver(logger, input.session, metrics),
        video: googleVideoEnabled(config),
        thinking: config.getOptional('ai.speech.live.google.thinkingLevel'),
      }, input, sink);
    }

    if (input.model === FAMILIAR_LIVE_MODEL && familiarKey && !input.responsesPlan)
      return FamiliarLiveConnection.connect(familiarUrl, familiarKey, input, peer, sink);

    if (input.model === AZURE_LIVE_ID && azureClient && azure)
      return OpenAILiveRtcConnection.connect(azureClient, { ...input, model: OPENAI_LIVE_MODEL }, peer, sink, {
        azureDeployment: azure.deployment, receiptReadback: 'active_call',
        standbyTimeoutSeconds, observe: voiceConnectionObserver(logger, input.session, metrics)
      });

    if (client && (input.model === OPENAI_LIVE_MODEL || input.model === OPENAI_LIVE_VIDEO_MODEL))
      return OpenAILiveRtcConnection.connect(client, input, peer, sink, {
        video: input.model === OPENAI_LIVE_VIDEO_MODEL && (config.getOptionalBoolean('ai.speech.live.openai.videoEnabled') ?? true),
        includeInputAudio: config.getOptionalBoolean('ai.speech.live.openai.includeInputAudio') ?? false,
        standbyTimeoutSeconds, observe: voiceConnectionObserver(logger, input.session, metrics)
      });

    throw new Error('The selected voice provider is unavailable.');
  });

  const media = container.get<ContentMediaService>(CoreTypes.ContentMediaService);
  const clips = new KnexVoiceClipRepository(db, container.get<MediaReferenceRecorder>(CoreTypes.MediaReferenceRecorder));
  const spool = new VoiceSpoolBudget(
    config.getOptionalString('ai.speech.live.recordingSpoolDirectory') ?? DEFAULT_VOICE_SPOOL,
    config.getOptionalNumber('ai.speech.live.recordingTotalSpoolBytes') ?? 268435456
  );
  const extractor = new VoiceMessageClipExtractor(
    sessions,
    container.get<MediaRepository>(CoreTypes.MediaRepository),
    container.get<ObjectStorageService>(CoreTypes.ObjectStorageService),
    media,
    spool
  );
  const storageEnabled = config.getOptionalBoolean('objectStorage.enabled') ?? false;
  const ownership = new KnexVoiceMediaLease(db, randomUUID());
  const recordingOptions = {
    logger,
    assistantEnabled: false,
    fullCallAllowed: storageEnabled
      && config.getBoolean('ai.speech.live.fullCallRecordingEnabled'),
    segmentMs: config.getNumber('ai.speech.live.recordingSegmentMs'),
    maxPendingBytes: config.getNumber('ai.speech.live.recordingSpoolBytes'),
    spoolDirectory: spool.root,
    spoolBudget: spool,
    failed: (error: unknown) => logger.error('Voice media archival operation failed', {
      code: error && typeof error === 'object' && 'code' in error ? String(error.code) : undefined,
      name: error instanceof Error ? error.name : 'UnknownError',
      frames: error instanceof Error ? error.stack?.split('\n').filter(line => line.trimStart().startsWith('at ')) : undefined,
    })
  };
  const host = await startVoiceMediaHost({
    logger,
    metrics,
    sharedSecret: secret,
    maxSessions: config.getNumber('voiceMedia.worker.maxSessions'),
    port: listener.port ?? 0,
    host: listener.host ?? '127.0.0.1',
    failed: code => logger.warn('Voice media cleanup deferred to recovery', { code }),
    authorize: async identity => {
      if (identity.model === META_LIVE_MODEL) {
        return !!metaKey && META_LIVE_VOICES.some(voice => voice.id === identity.voice)
          && (!identity.responsesPlan || identity.responsesPlan.model === muse.responsesModel)
          && await ownership.admitOrRenew(identity);
      }

      if (isGoogleLiveModel(identity.model)) {
        return !!googleKey && !identity.responsesPlan && GOOGLE_LIVE_VOICES.some(voice => voice.id === identity.voice)
          && await ownership.admitOrRenew(identity);
      }

      const validVoice = identity.model === FAMILIAR_LIVE_MODEL
        ? !!familiarKey && !identity.responsesPlan && FAMILIAR_LIVE_VOICES.some(voice => voice === identity.voice)
        : OPENAI_LIVE_VOICES.some(voice => voice === identity.voice);

      return validVoice && await ownership.admitOrRenew(identity);
    },
    retired: identity => ownership.retire(identity),
    provider: async (input, receive, admission) => {
      const record = await sessions.find(admission.sessionId, admission.userId);

      if (!record || record.generation !== admission.generation || record.epoch !== admission.epoch)
        throw new Error('Voice ownership changed');

      record.clientTransport = admission.transport;
      record.mediaGeneration = admission.mediaGeneration;

      const recordingState = new VoiceRecordingState();
      const { saveAssistant, sessionAudio, fullCallAllowed } = workerRecordingPolicy(
        record.assistantRecordingScope, admission.model, storageEnabled, recordingOptions.fullCallAllowed,
      );
      // An untimed session uses only the primary output track. The microphone is
      // admitted exclusively to the independently enabled stereo recording.
      const fullCall = new VoiceRecordingWriter(
        record,
        {
          ...recordingOptions,
          assistantEnabled: sessionAudio,
          fullCallAllowed
        },
        media,
        sessions,
        update => receive({ type: 'recording', update: recordingState.update('full_call', update) })
      );
      const archive: TimedVoiceArchive | undefined = saveAssistant && !sessionAudio
        ? new TimedVoiceArchive(
          record, clips, media, sessions, recordingOptions,
          update => receive({ type: 'recording', update: recordingState.update('assistant', update) }),
          (start, end) => coordinator.reconsiderCoverage(start, end)
        )
        : undefined;

      const coordinator: VoiceMessageClipCoordinator = new VoiceMessageClipCoordinator(
        record, clips, sessions, extractor,
        () => archive?.seal() ?? Promise.resolve(),
        (entry, clip) => receive({ type: 'clip', entry, clip }),
        {
          logger, enabled: saveAssistant, groupingMs: config.getNumber('ai.speech.live.transcriptGroupingMs'),
          exactReplyBounds: admission.model === META_LIVE_MODEL,
        }
      );

      const recoverCaptions = async () => {
        for (const entry of await sessions.entries(record.sessionId, record.userId))
          if (entry.epoch === record.epoch)
            coordinator.projected(entry);
      };

      return new WorkerVoiceMediaConnection(record, { ...input, session: record }, {
        fullCall,
        archive,
        clips: coordinator,
        recoverCaptions,
        beginFinalization: () => ownership.finalizing(admission)
      },
        (start, sink) => connect(start, factory, sink), receive,
        admission.transport === 'webrtc' && roomFactory ? { grants: LiveKitVoiceGrants.fromConfig(config), room: roomFactory } : undefined, logger);
    }
  });
  const recovery = startVoiceMediaRecoveryHost(
    new GaiaVoiceRecordingService(config, media, sessions, spool),
    new VoiceMessageClipRecovery(clips, sessions, extractor, storageEnabled),
    logger
  );

  let stopping: Promise<void> | undefined;

  return {
    endpoint: host.endpoint,
    stop: () => stopping ??= (async () => {
      host.drain();

      try {
        await recovery.stop();
      } finally {
        await host.stop();
      }
    })()
  };
}
