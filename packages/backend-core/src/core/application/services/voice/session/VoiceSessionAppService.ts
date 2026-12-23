import type AssistantRepository from '../../../../domain/ports/repositories/assistants/AssistantRepository.js';
import type { Assistant } from '../../../../domain/models/assistants/Assistant.js';
import type { InstructionResolver } from '../../instructions/InstructionResolver.js';
import { voiceClipBoundaryKey } from '../../../../domain/services/voice/VoiceClipCoverage.js';
import type { MetricsService } from '../../../../domain/ports/metrics/MetricsService.js';
import { voiceConnectionObserver } from './VoiceConnectionDiagnostics.js';
import { measureLatency } from '../../../../../shared/utils/diagnostics/LatencyDiagnostics.js';
import { inject, injectable, optional } from 'inversify';
import type { VoiceClipRepository } from '../../../../domain/ports/repositories/voice/VoiceClipRepository.js';
import type { LoggerService } from '../../../../domain/ports/services/LoggerService.js';
import { randomUUID } from 'node:crypto';
import CoreTypes from '../../../../infrastructure/di/types.js';
import type { ConfigService } from '@gaia-framework/config';
import type { VoiceRecordingService } from '../../../../domain/ports/speech/VoiceRecordingService.js';
import type { VoiceSessionRepository } from '../../../../domain/ports/repositories/voice/VoiceSessionRepository.js';
import type { ToolInvocationService } from '../../../../domain/services/tools/ToolInvocationService.js';
import type { ContentMediaService } from '../../../../domain/ports/services/media/ContentMediaService.js';
import type { ConfigureVoiceSession, VoiceSessionCommand, VoiceSessionEvent } from './VoiceSessionContract.js';
import { VoiceModelCatalogService } from './VoiceModelCatalogService.js';
import { VoiceContextService } from './VoiceContextService.js';
import { VoiceTranscriptService } from '../intake/VoiceTranscriptService.js';
import { VoiceDelegationCoordinator } from '../tasks/VoiceDelegationCoordinator.js';
import { ActiveVoiceSession } from './ActiveVoiceSession.js';
import { VoiceInputService } from '../intake/VoiceInputService.js';
import { VoiceToolSelection } from '../review/VoiceToolSelection.js';
import { decodeVoiceAudioFrame } from '../../../../../shared/utils/voice/VoiceAudioFrame.js';
import { AppError } from '../../../../../shared/types/errorTypes.js';
import type { VoiceSessionRecord } from '../../../../domain/models/voice/VoiceSession.js';
import { publicRequest } from './VoiceRequestContext.js';
import type { VoiceRequestCommand } from '../../../../domain/models/voice/VoiceRequestContext.js';

@injectable()
export class VoiceSessionAppService {
  private readonly ownerId = randomUUID();
  private readonly active = new Map<string, ActiveVoiceSession>();
  private readonly startup = new Map<string, AbortController>();
  private readonly configurations = new Set<Promise<void>>();
  private readonly finalizations = new Set<Promise<void>>();
  private draining = false;

  constructor(
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.VoiceModelCatalogService) private readonly catalog: VoiceModelCatalogService,
    @inject(CoreTypes.VoiceContextService) private readonly context: VoiceContextService,
    @inject(CoreTypes.VoiceSessionRepository) private readonly repository: VoiceSessionRepository,
    @inject(CoreTypes.VoiceTranscriptService) private readonly transcripts: VoiceTranscriptService,
    @inject(CoreTypes.VoiceRecordingService) private readonly recordings: VoiceRecordingService,
    @inject(CoreTypes.VoiceDelegationCoordinator) private readonly delegations: VoiceDelegationCoordinator,
    @inject(CoreTypes.ContentMediaService) private readonly media: ContentMediaService,
    @inject(CoreTypes.VoiceInputService) private readonly inputs: VoiceInputService,
    @inject(CoreTypes.VoiceToolSelection) private readonly toolSelection: VoiceToolSelection,
    @inject(CoreTypes.VoiceClipRepository) @optional() private readonly clips?: VoiceClipRepository,
    @inject(CoreTypes.LoggerService) @optional() private readonly logger?: LoggerService,
    @inject(CoreTypes.ToolInvocationService) @optional() private readonly invocations?: ToolInvocationService,
    @inject(CoreTypes.AssistantRepository) @optional() private readonly assistants?: AssistantRepository,
    @inject(CoreTypes.InstructionResolver) @optional() private readonly instructions?: InstructionResolver,
    @inject(CoreTypes.MetricsService) @optional() private readonly metrics?: MetricsService
  ) { }

  configure(
    connectionId: string,
    userId: string,
    command: ConfigureVoiceSession,
    sink: (event: VoiceSessionEvent) => void
  ): Promise<void> {
    if (this.draining)
      return Promise.reject(new AppError(503, 'Voice service is restarting.', { code: 'voice_service_draining' }));

    const pending = this.configureSession(connectionId, userId, command, sink);
    this.configurations.add(pending);
    void pending.then(() => this.configurations.delete(pending), () => this.configurations.delete(pending));

    return pending;
  }

  private async configureSession(
    connectionId: string,
    userId: string,
    command: ConfigureVoiceSession,
    sink: (event: VoiceSessionEvent) => void
  ): Promise<void> {
    return measureLatency(this.logger, 'voice.startup', { commandId: command.id }, async () => {
      if (this.startup.has(connectionId) || this.active.has(connectionId))
        throw new Error('Voice session is already configured');

      const controller = new AbortController();
      const startupDeadline = Date.now() + 25_000;

      this.startup.set(connectionId, controller);
      let record: VoiceSessionRecord | undefined;

      try {
        const selection = this.catalog.resolveLive(command.payload.modelId, command.payload.voice);

        const conversation = await measureLatency(this.logger, 'dependency.context.authorize', {}, () => this.context.authorize(userId, command.payload.conversationId));

        controller.signal.throwIfAborted();
        const assistant = conversation?.assistantId
          ? await this.assistants!.getAssistantForUser(conversation.assistantId, userId) : undefined;

        record = await this.admit(
          userId, command, selection.voice, controller.signal, startupDeadline, assistant,
          selection.model.capabilities.delegatedWork,
          selection.model.capabilities.delegationModes
        );

        const preferred = selection.model.appTransports?.preferred ?? 'websocket';
        const capabilities = command.payload.clientCapabilities;

        if (capabilities && preferred === 'webrtc' && !capabilities.transports.includes('webrtc')
          && !selection.model.appTransports?.websocketFallbackEnabled)
          throw new Error('This voice deployment requires app WebRTC');

        const { alignedAssistantRecording, assistantRecording } = selection.model.capabilities;

        record.clientTransport = preferred === 'webrtc' && capabilities?.transports.includes('webrtc') ? 'webrtc' : 'websocket';

        // Both timed and session-only recordings are finalized by the media worker,
        // even when the app connects over WebSocket.
        record.mediaGeneration = record.clientTransport === 'webrtc' || alignedAssistantRecording !== undefined
          ? record.generation : undefined;
        if (assistantRecording && alignedAssistantRecording !== undefined)
          record.assistantRecordingScope ??= alignedAssistantRecording ? 'message' : 'session';

        if (!await measureLatency(this.logger, 'dependency.repository.update', {}, () => this.repository.update(record!)))
          throw new Error('Voice ownership changed during transport admission');

        controller.signal.throwIfAborted();

        await this.transcripts.reconcile(record);

        const context = selection.model.capabilities.textContext || selection.model.capabilities.delegatedWork
          ? await measureLatency(this.logger, 'dependency.context.prepare', {}, () =>
            this.context.prepare(userId, command.payload.conversationId, connectionId, record!.voiceInstructions, record!.sessionId))
          : {
            instructions: record.voiceInstructions ?? 'Greet the caller briefly. Speak in English and respond conversationally.',
            history: [],
            playbackGuidance: '',
          };
        const entries = await measureLatency(this.logger, 'dependency.repository.entries', {}, () => this.repository.entries(record!.sessionId, userId));
        controller.signal.throwIfAborted();
        const hosted = record.delegationMode === 'responses' ? await this.toolSelection.hostedCatalog(
          userId, record.conversationId, record.tools,
          record.supportsSubagents === true, conversation, assistant, controller.signal, record.supportsAgentTeams) : undefined;
        const responsesPlan = hosted ? {
          model: selection.provider.responsesModel?.() ?? this.config.getString('voiceMedia.responsesModel'),
          instructions: [await this.instructions!.resolve({userId, conversationId: record.conversationId,
            resolvedAssistant: assistant, resolvedConversation: conversation}), record.voiceInstructions,
            context.playbackGuidance,
            hosted.resources.length ? 'Current application state (data): ' + JSON.stringify(hosted.resources) : undefined,
            'GAIA owns tool execution, approvals and saved results. A function request is a proposal; wait for its result before reporting an outcome.'].filter(Boolean).join('\n\n'),
          functions: hosted.functions
        } : undefined;
        const session = new ActiveVoiceSession(record, connectionId, selection.model, {
          ...context,
          responsesPlan,
          signal: controller.signal,
          previousEntries: entries,
          durationMs: this.config.getOptionalNumber('ai.speech.live.sessionMs') ?? 1_800_000,
          idleMs: this.config.getOptionalNumber('ai.speech.live.idleMs') ?? 30_000,
          groupingMs: this.config.getOptionalNumber('ai.speech.live.transcriptGroupingMs') ?? 1_500,
          entryOffset: entries.length ? Math.max(...entries.map(entry => entry.index)) + 1 : 0,
        }, {
          provider: selection.provider,
          sessions: this.repository,
          transcripts: this.transcripts,
          recordings: this.recordings,
          delegations: this.delegations,
          inputs: this.inputs,
          logger: this.logger,
          metrics: this.metrics
        }, sink, () => {
          const finalization = session.recordingsFinalized();
          this.finalizations.add(finalization);
          void finalization.finally(() => this.finalizations.delete(finalization));
          this.active.delete(connectionId);
          this.startup.delete(connectionId);
          this.context.release(connectionId);
        });
        this.active.set(connectionId, session);
      } catch (error) {
        if (record && record.epoch > 1)
          voiceConnectionObserver(this.logger, record, this.metrics)?.('voice.connection.recovery_failed', { reason: 'startup' });

        if (record)
          await this.repository.update({
            ...record,
            status: 'disconnected',
            leaseExpiresAt: 0,
            updatedAt: Date.now(),
            usageComplete: false
          }).catch(() => undefined);

        this.startup.delete(connectionId);
        this.context.release(connectionId);

        throw error;
      }

    });
  }

  private async admit(
    userId: string,
    command: ConfigureVoiceSession,
    voice: string,
    signal?: AbortSignal,
    startupDeadline = Date.now() + 25_000,
    assistant?: Pick<Assistant, 'voiceDelegationMode'> | null,
    delegatedWork = true,
    modes?: readonly ('client' | 'responses')[]
  ): Promise<VoiceSessionRecord> {
    if (modes && command.payload.delegationMode && !modes.includes(command.payload.delegationMode))
      throw new AppError(400, 'Unsupported delegation mode for this voice model.', { code: 'voice_delegation_invalid' });

    const now = Date.now();
    const tools = delegatedWork ? this.toolSelection.resolve(command.payload.tools) : [];
    const voiceInstructions = this.context.validateVoiceInstructions(command.payload.voiceInstructions);
    const supportsSubagents = delegatedWork && command.payload.clientCapabilities?.subagents === true;

    if (command.payload.recoverSessionId) {
      let previous = await measureLatency(this.logger, 'dependency.repository.find', {}, () => this.repository.find(command.payload.recoverSessionId!, userId));

      this.assertRecoveryIdentity(previous, command, voice, supportsSubagents);
      this.assertRecoverySettings(previous, tools, voiceInstructions, command.payload.voiceInstructions != null);

      if (await this.waitForLocalRetirement(previous, startupDeadline, signal)) {
        const retired = await measureLatency(this.logger, 'dependency.repository.find', {}, () => this.repository.find(command.payload.recoverSessionId!, userId));

        if (!retired || retired.status === 'closed' || !this.sameOwnerIdentity(previous, retired))
          throw this.recoveryConflict();

        previous = retired;
        this.assertRecoverySettings(previous, tools, voiceInstructions, command.payload.voiceInstructions != null);
      }

      signal?.throwIfAborted();

      const replacementAt = Date.now();

      if (replacementAt >= startupDeadline)
        throw this.recoveryConflict();

      const replaced = await measureLatency(this.logger, 'dependency.repository.replace', {}, () => this.repository.replace(previous.sessionId, userId, this.ownerId, replacementAt));

      if (!replaced)
        throw this.recoveryConflict();

      voiceConnectionObserver(this.logger, replaced, this.metrics)?.('voice.connection.replaced', {
        elapsedMs: Date.now() - now,
        previousLeaseReleased: previous.leaseExpiresAt === 0
      });
      return replaced;
    }

    const record: VoiceSessionRecord = {
      sessionId: randomUUID(),
      userId,
      conversationId: command.payload.conversationId,
      supportsSubagents,
      supportsAgentTeams: supportsSubagents && command.payload.clientCapabilities?.agentTeams === true,
      delegationMode: delegatedWork
        ? command.payload.delegationMode ?? (modes?.length === 1 ? modes[0] : undefined)
          ?? assistant?.voiceDelegationMode ?? this.config.getOptional<'client' | 'responses'>('voiceMedia.delegationMode') ?? 'client'
        : 'client',
      intentReviewProfile: this.config.get('voiceMedia.scopedIntentReview') === true ? 'scoped' : 'legacy',
      ...(this.config.getOptional('voiceMedia.backendModels') ? { backendModels: { ...this.config.get<NonNullable<VoiceSessionRecord['backendModels']>>('voiceMedia.backendModels') } } : {}),
      modelId: command.payload.modelId,
      voice,
      tools,
      voiceInstructions,
      epoch: 1,
      generation: 1,
      contextRevision: 0,
      ownerId: this.ownerId,
      leaseExpiresAt: now + 30_000,
      status: 'connecting',
      usageByEpoch: { '1': { seconds: 0, complete: false } },
      recordingStatus: 'off',
      startedAt: now,
      updatedAt: now,
      usageComplete: false
    };

    await measureLatency(this.logger, 'dependency.repository.create', {}, () => this.repository.create(record));

    return record;
  }

  private assertRecoveryIdentity(previous: VoiceSessionRecord | undefined, command: ConfigureVoiceSession,
    voice: string, supportsSubagents: boolean): asserts previous is VoiceSessionRecord {
    if (previous?.conversationId !== command.payload.conversationId
      || previous.modelId !== command.payload.modelId) {
      throw new AppError(404, 'Voice session not found.', { code: 'voice_session_not_found' });
    }

    if (command.payload.delegationMode && command.payload.delegationMode !== (previous.delegationMode ?? 'client'))
      throw new AppError(409, 'Tool handling cannot change during recovery.', { code: 'voice_configuration_changed' });

    if (previous.voice !== voice)
      throw new Error('Voice cannot change during session recovery');

    if (previous.supportsAgentTeams && !command.payload.clientCapabilities?.agentTeams)
      throw new AppError(409, 'This call needs a client with Agent Teams support.', { code: 'voice_configuration_changed' });
    if (previous.supportsSubagents === true && !supportsSubagents)
      throw new AppError(409, 'This call requires a client that can review subagent approvals.', { code: 'voice_configuration_changed' });

  }

  private assertRecoverySettings(previous: VoiceSessionRecord, tools: VoiceSessionRecord['tools'],
    voiceInstructions: VoiceSessionRecord['voiceInstructions'], explicitVoiceInstructions: boolean): void {
    this.toolSelection.assertRecovery(previous.tools, tools);

    if (explicitVoiceInstructions && previous.voiceInstructions !== voiceInstructions)
      throw new AppError(409, 'Voice instructions cannot change during recovery.', { code: 'voice_configuration_changed' });

  }

  private recoveryConflict(): AppError {
    return new AppError(409, 'The previous voice connection is still closing or has ended.', { code: 'voice_session_owned' });
  }

  private sameOwnerIdentity(previous: VoiceSessionRecord, current: VoiceSessionRecord): boolean {
    return previous.sessionId === current.sessionId && previous.userId === current.userId
      && previous.ownerId === current.ownerId && previous.epoch === current.epoch
      && previous.generation === current.generation && previous.conversationId === current.conversationId
      && previous.modelId === current.modelId && previous.voice === current.voice;
  }

  private async waitForLocalRetirement(previous: VoiceSessionRecord, startupDeadline: number, signal?: AbortSignal): Promise<boolean> {
    if (previous.ownerId !== this.ownerId)
      return false;

    const local = [...this.active.values()].find(session => session.identity.status === 'closing'
      && this.sameOwnerIdentity(previous, session.identity));
    const completion = local?.closingCompletion;

    if (!completion)
      return false;

    // Observe only an existing close. Never initiate teardown or steal a live lease for recovery.
    signal?.throwIfAborted();

    const remaining = startupDeadline - Date.now();

    if (remaining <= 0)
      throw this.recoveryConflict();

    let timer: ReturnType<typeof setTimeout> | undefined;
    let abort: (() => void) | undefined;
    const expired = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(this.recoveryConflict()), remaining);

      if (signal) {
        abort = () => reject(signal.reason);
        signal.addEventListener('abort', abort, { once: true });

        if (signal.aborted)
          abort();
      }
    });

    try {
      await Promise.race([completion, expired]);
      signal?.throwIfAborted();

      return true;
    }
    finally {
      clearTimeout(timer);

      if (abort)
        signal?.removeEventListener('abort', abort);
    }
  }

  audio(connectionId: string, userId: string, bytes: Uint8Array): void {
    this.require(connectionId, userId).audio(decodeVoiceAudioFrame(bytes));
  }

  async command(
    connectionId: string,
    userId: string,
    command: Exclude<VoiceSessionCommand, ConfigureVoiceSession>
  ): Promise<void> {
    await this.require(connectionId, userId).command(command);
  }

  async close(connectionId: string): Promise<void> {
    const session = this.active.get(connectionId);

    if (session)
      await session.close(true, 'connection_lost');
    else
      this.startup.get(connectionId)?.abort();
  }

  reportError(connectionId: string, payload: Record<string, unknown>, commandId?: string): boolean {
    const session = this.active.get(connectionId);

    if (!session)
      return false;

    session.emit('voice.error', payload, commandId);

    return true;
  }

  async get(sessionId: string, userId: string) {
    const session = await measureLatency(this.logger, 'dependency.repository.find', {}, () => this.repository.find(sessionId, userId));

    if (!session)
      throw new AppError(404, 'Voice session not found.', { code: 'voice_session_not_found' });

    const [entries, recordings, tasks] = await Promise.all([
      this.repository.entries(sessionId, userId, { includeMessageSequence: true }),
      this.repository.recordings(sessionId, userId),
      this.repository.delegations(sessionId, userId)
    ]);
    const { ownerId: _ownerId, userId: _userId, assistantRecordingScope: _scope, ...publicSession } = session;
    const authorizedTasks = await this.delegations.readTasks(tasks, userId);
    const receipts = await this.invocations?.recoverVoiceReceipts?.(session.conversationId, authorizedTasks.map(task => task.runId)) ?? [];

    return {
      session: publicSession,
      entries,
      recordings: recordings.filter(segment => !segment.sourceOnly),
      tasks: authorizedTasks,
      receipts,
      pendingRequests: tasks.filter(task => task.requestContext).map(publicRequest)
    };
  }

  async list(conversationId: string, userId: string, before?: string, pendingOnly?: boolean) {
    await measureLatency(this.logger, 'dependency.context.authorize', {}, () => this.context.authorize(userId, conversationId));

    const records = await measureLatency(this.logger, 'dependency.repository.listByConversation', {}, () => this.repository.listByConversation(conversationId, userId, before, pendingOnly));
    const sessions = records.slice(0, 25).map(record => ({
      sessionId: record.sessionId,
      conversationId: record.conversationId,
      modelId: record.modelId,
      voice: record.voice,
      status: record.status,
      startedAt: record.startedAt,
      updatedAt: record.updatedAt,
      recordingStatus: record.recordingStatus
    }));

    return { sessions, ...(records.length > 25 ? { nextCursor: sessions.at(-1)!.sessionId } : {}) };
  }

  async getRecordings(sessionId: string, userId: string) {
    const session = await measureLatency(this.logger, 'dependency.repository.find', {}, () => this.repository.find(sessionId, userId));

    if (!session)
      throw new AppError(404, 'Voice session not found.');

    const recordings = (await measureLatency(this.logger, 'dependency.repository.recordings', {}, () => this.repository.recordings(sessionId, userId)))
      .filter(segment => !segment.sourceOnly);
    const status = recordings.some(segment => segment.status === 'finalizing') ? 'finalizing' : session.recordingStatus;
    const resolved: Array<(typeof recordings)[number] & { media?: unknown }> = [];

    for (let index = 0;index < recordings.length;index += 8) {
      resolved.push(...await Promise.all(recordings.slice(index, index + 8).map(async segment => ({
        ...segment,
        media: segment.mediaId ? (await this.media.resolveContentMedia([{ type: 'audio', mediaId: segment.mediaId }], 'delivery', userId))[0] : undefined,
      }))));
    }

    return { status, recordings: resolved };
  }

  async uploadImage(sessionId: string, userId: string, dataUrl: string) {
    const session = await measureLatency(this.logger, 'dependency.repository.find', {}, () => this.repository.find(sessionId, userId));

    if (!session)
      throw new AppError(404, 'Voice session not found.');
    if (session.status !== 'active')
      throw new AppError(409, 'Connect the call before sharing an image.');

    return this.inputs.uploadImage(session, dataUrl);
  }

  async answerTaskClarification(
    sessionId: string,
    userId: string,
    taskId: string,
    input: { holdId: string; text: string; commandId: string }
  ): Promise<void> {
    const session = await measureLatency(this.logger, 'dependency.repository.find', {}, () => this.repository.find(sessionId, userId));

    if (!session)
      throw new AppError(404, 'Voice task not found.');

    const task = await measureLatency(this.logger, 'dependency.repository.taskControl', {}, () => this.repository.taskControl(sessionId, userId, taskId));

    if (!task?.hold || task.hold.id !== input.holdId || task.state !== 'active')
      throw new AppError(409, 'This question changed. Review the current task.');

    const message = await this.inputs.persist(session, input.text, input.commandId);

    await this.delegations.enqueueTaskClarification(session, message, { taskId, holdId: input.holdId }, input.commandId);
  }

  async requestCommand(sessionId: string, userId: string, requestId: string, command: VoiceRequestCommand) {
    const session = await measureLatency(this.logger, 'dependency.repository.find', {}, () => this.repository.find(sessionId, userId));

    if (!session)
      throw new AppError(404, 'Voice request not found.');

    await measureLatency(this.logger, 'dependency.context.authorize', {}, () => this.context.authorize(userId, session.conversationId));

    return this.delegations.requestCommand(session, requestId, command);
  }

  /** Only provider-timed audio can be attributed to an individual caption. */
  async getEntryReplay(sessionId: string, entryId: string, userId: string) {
    return measureLatency(this.logger, 'voice.replay.lookup', { sessionId }, async () => {
      const session = await measureLatency(this.logger, 'dependency.repository.find', {}, () => this.repository.find(sessionId, userId));

      if (!session)
        throw new AppError(404, 'Voice session not found.');

      const sessionOnly = session.assistantRecordingScope === 'session';
      const managedClips = !sessionOnly && session.mediaGeneration !== undefined;
      const [entries, finalizing] = await Promise.all([
        measureLatency(this.logger, 'dependency.repository.entries', {}, () => this.repository.entries(sessionId, userId)),
        managedClips && this.repository.mediaFinalizationOwned(sessionId, session.generation, Date.now())
      ]);
      const entry = entries.find(item => item.id === entryId);

      if (!entry || entry.speaker !== 'assistant')
        throw new AppError(404, 'Recorded assistant caption not found.');

      // Read ownership before the association so a released finalizer cannot expose an older WAV.
      const clip = sessionOnly ? undefined : await this.clips?.current(sessionId, userId, entryId);
      const finalized = !!clip && clip.revision === entry.revision && clip.epoch === entry.epoch
        && clip.finalized?.generation === session.generation
        && clip.finalized.mediaGeneration === session.mediaGeneration
        && clip.finalized.boundaryKey === voiceClipBoundaryKey(entry, entries)
        && !!clip.mediaId && (clip.status === 'available' || clip.status === 'partial');

      if (finalizing && !finalized) {
        return {
          sessionId,
          entryId,
          scope: 'message' as const,
          revision: entry.revision,
          status: 'preparing' as const
        };
      }

      if (clip || managedClips) {
        return {
          sessionId,
          entryId,
          scope: 'message' as const,
          revision: entry.revision,
          status: clip?.status ?? 'preparing',
          reason: clip?.reason,
          mediaId: clip?.mediaId,
          media: clip?.mediaId ? (await this.media.resolveContentMedia([{ type: 'audio', mediaId: clip.mediaId }], 'delivery', userId))[0] : undefined,
          coverage: clip ? {
            startSample: clip.startSample,
            endSample: clip.endSample,
            gaps: clip.gaps,
            sampleRate: 24000
          } : undefined
        };
      }

      const { recordings } = await this.getRecordings(sessionId, userId);

      return {
        sessionId,
        entryId,
        scope: 'session' as const,
        reason: 'message_timing_unavailable' as const,
        recordings: recordings.filter(item => item.kind === 'assistant' && item.media
          && (item.status === 'available' || item.status === 'partial'))
          .sort((a, b) => a.epoch - b.epoch || a.index - b.index)
      };
    });
  }

  async drain(): Promise<void> {
    this.draining = true;

    for (const [id, controller] of this.startup)
      if (!this.active.has(id))
        controller.abort();

    const deadline = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        deadline.abort();
        reject(new Error('Voice drain deadline'));
      }, 20_000);
    });

    const complete = async () => {
      await Promise.allSettled([...this.configurations]);
      await Promise.allSettled([...this.active.values()].map(session => session.close(true, 'service_restart')));
      await this.recordings.drain(deadline.signal);
      await Promise.allSettled([...this.finalizations]);
    };

    try {
      await Promise.race([complete(), expired]);
    }
    finally {
      clearTimeout(timer);
    }
  }

  private require(connectionId: string, userId: string): ActiveVoiceSession {
    const session = this.active.get(connectionId);

    if (!session || session.identity.userId !== userId)
      throw new Error('Voice session is not configured');

    return session;
  }
}
