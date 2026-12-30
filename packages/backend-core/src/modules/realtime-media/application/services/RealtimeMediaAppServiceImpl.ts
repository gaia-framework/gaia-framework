import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inject, injectable, optional } from "inversify";
import sharp from "sharp";
import { canonicalizeRealtimeMediaStart, type RealtimeMediaProfile, type RealtimeMediaSourceDescriptor } from "@gaia-framework/connected-device-protocol";
import { ConfigService } from "@gaia-framework/config";
import type { MediaAppService } from "../../../../core/application/services/media/MediaAppService.js";
import type { MetricsService } from "../../../../core/domain/ports/metrics/MetricsService.js";
import CoreTypes from "../../../../core/infrastructure/di/types.js";
import { AppError } from "../../../../shared/types/errorTypes.js";
import { RealtimeMediaTypes } from "../../infrastructure/di/types.js";
import type { ConnectedDeviceAppService } from "../../../devices/application/services/ConnectedDeviceAppService.js";
import { DeviceTypes } from "../../../devices/infrastructure/di/types.js";
import type { AuthenticatedRealtimeMediaUplink, RealtimeMediaControlIngress } from "../../../../shared/application/services/media/RealtimeMediaControlBridge.js";
import type { RealtimeMediaRuleEffectRequest } from "../../../../shared/application/services/media/RealtimeMediaRuleEffectBridge.js";
import { canAcceptRealtimeMediaDeviceState, isRealtimeMediaSessionTerminal, type RealtimeMediaAnalysis, type RealtimeMediaRecording, type RealtimeMediaSession, type RealtimeMediaSessionState, type RealtimeMediaSnapshotReceipt } from "../../domain/entities/RealtimeMedia.js";
import type { RealtimeMediaRepository } from "../../domain/ports/RealtimeMediaRepository.js";
import type { RealtimeMediaDeviceControl } from "../ports/RealtimeMediaDeviceControl.js";
import type { RealtimeMediaProvider } from "../ports/RealtimeMediaProvider.js";
import type { RealtimeMediaStagingStore } from "../ports/RealtimeMediaStagingStore.js";
import { RealtimeMediaVisionRunnerError, type RealtimeMediaVisionRunner } from "../ports/RealtimeMediaVisionRunner.js";
import type { RealtimeMediaAppService } from "./RealtimeMediaAppService.js";
import { RealtimeMediaRecordingFinalizer } from "./RealtimeMediaRecordingFinalizer.js";

@injectable()
export class RealtimeMediaAppServiceImpl implements RealtimeMediaAppService, RealtimeMediaControlIngress {
  constructor(
    @inject(RealtimeMediaTypes.Repository) private readonly repository: RealtimeMediaRepository,
    @inject(RealtimeMediaTypes.Provider) private readonly provider: RealtimeMediaProvider,
    @inject(RealtimeMediaTypes.DeviceControl) private readonly deviceControl: RealtimeMediaDeviceControl,
    @inject(DeviceTypes.ConnectedDeviceAppService) private readonly devices: ConnectedDeviceAppService,
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(RealtimeMediaTypes.RecordingFinalizer) private readonly recordingFinalizer: RealtimeMediaRecordingFinalizer,
    @inject(RealtimeMediaTypes.StagingStore) private readonly stagingStore: RealtimeMediaStagingStore,
    @inject(CoreTypes.MediaAppService) private readonly media: MediaAppService,
    @inject(RealtimeMediaTypes.VisionRunner) private readonly visionRunner: RealtimeMediaVisionRunner,
    @inject(CoreTypes.MetricsService) @optional() private readonly metrics?: MetricsService,
  ) {}

  async capabilities() {
    const enabled = this.config.getOptionalBoolean("realtimeMedia.enabled") ?? false;
    if (!enabled) return { enabled: false, ready: false, provider: "livekit" as const, visionEnabled: false, reason: "disabled" };
    const readiness = await this.provider.readiness();
    return { enabled: true, provider: "livekit" as const, visionEnabled: this.config.getOptionalBoolean("realtimeMedia.visionEnabled") ?? false, ...readiness };
  }

  async createSession(userId: string, input: { deviceId: string; sourceId: string; profileId: string; idempotencyKey: string; maximumSeconds?: number }): Promise<RealtimeMediaSession> {
    await this.assertAvailable();
    const existing = await this.repository.findSessionByIdempotency(userId, input.idempotencyKey);
    if (existing) {
      assertIdempotentSessionMatches(existing, input);
      return existing;
    }
    const activeSessionCount = await this.repository.countActiveSessionsForUser(userId);
    const maximumSessions = this.config.getOptionalNumber("realtimeMedia.maximumConcurrentSessionsPerUser") ?? 4;
    if (activeSessionCount >= maximumSessions) {
      throw new AppError(429, "Realtime media session limit reached", { code: "realtime_media_session_limit" });
    }
    const device = await this.devices.getDevice(userId, input.deviceId);
    const { source, profile } = resolveRealtimeMediaSource(device.realtimeMediaSources, input);
    if (device.status !== "online" || device.latestConnection?.status !== "connected") {
      throw new AppError(409, "Connected device is offline", { code: "realtime_media_device_offline" });
    }
    const now = new Date();
    const leaseSeconds = this.config.getOptionalNumber("realtimeMedia.sessionLeaseSeconds") ?? 60;
    const maximumSeconds = Math.min(
      input.maximumSeconds ?? this.config.getOptionalNumber("realtimeMedia.maximumSessionSeconds") ?? 1_800,
      this.config.getOptionalNumber("realtimeMedia.maximumSessionSeconds") ?? 1_800,
    );
    const session: RealtimeMediaSession = {
      id: randomUUID(), userId, deviceId: device.id, sourceId: source.sourceId, profileId: profile.id,
      transport: device.transport === "mqtt" ? "mqtt" : "local_agent_websocket",
      state: "provisioning", revision: 1, controlRevision: 1, provider: "livekit",
      activeSourceKey: `${device.id}:${source.sourceId}`, idempotencyKey: input.idempotencyKey,
      leaseExpiresAt: new Date(now.getTime() + leaseSeconds * 1_000),
      maximumEndsAt: new Date(now.getTime() + maximumSeconds * 1_000),
      createdAt: now, updatedAt: now,
    };
    try {
      await this.repository.createSession(session);
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      const concurrent = await this.repository.findSessionByIdempotency(userId, input.idempotencyKey);
      if (concurrent) {
        assertIdempotentSessionMatches(concurrent, input);
        return concurrent;
      }
      throw new AppError(409, "The requested realtime media source already has an active session", { code: "realtime_media_source_active" });
    }
    let current = session;
    try {
      const provisioned = await this.provider.provisionSession({ sessionId: session.id, deviceId: device.id, sourceId: source.sourceId, expiresAt: session.maximumEndsAt });
      const starting = { ...session, state: "starting" as const, revision: 2, controlRevision: 2, providerRoomId: provisioned.roomId, providerIngressId: provisioned.ingressId, providerParticipantId: provisioned.publisherParticipantId, updatedAt: new Date() };
      if (!await this.repository.updateSession(starting, 1)) throw new Error("Realtime media session changed during provisioning");
      current = starting;
      const grant = { mode: "whip" as const, endpoint: provisioned.whipUrl, bearerToken: provisioned.whipToken, expiresAt: provisioned.grantExpiresAt.toISOString() };
      const controlHash = hashControl(canonicalizeRealtimeMediaStart({
        sessionId: starting.id,
        revision: starting.controlRevision,
        sourceId: starting.sourceId,
        profileId: starting.profileId,
        leaseExpiresAt: starting.leaseExpiresAt.toISOString(),
        grant,
      }));
      await this.deviceControl.start({
        userId, deviceId: device.id, sessionId: starting.id, revision: starting.controlRevision, sourceId: source.sourceId,
        profile: profile as RealtimeMediaProfile, leaseExpiresAt: starting.leaseExpiresAt,
        grant,
        controlSha256: controlHash,
      });
      this.metrics?.incrementCounter("realtime_media_sessions_total", 1, { outcome: "starting", transport: session.transport });
      return starting;
    } catch (error) {
      const failed = { ...current, state: "failed" as const, revision: current.revision + 1, activeSourceKey: null, failureCode: "provisioning_failed", updatedAt: new Date() };
      await this.repository.updateSession(failed, current.revision).catch(() => false);
      if (failed.providerRoomId && failed.providerIngressId) await this.provider.deleteSession({ roomId: failed.providerRoomId, ingressId: failed.providerIngressId });
      this.metrics?.incrementCounter("realtime_media_sessions_total", 1, { outcome: "failed", transport: session.transport });
      throw error;
    }
  }

  async execute(input: RealtimeMediaRuleEffectRequest): Promise<void> {
    const existing = (await this.listSessions(input.userId, 100)).find(session =>
      session.deviceId === input.deviceId
      && session.sourceId === input.sourceId
      && ["starting", "live", "reconnecting"].includes(session.state));
    const session = existing ?? await this.createSession(input.userId, {
      deviceId: input.deviceId,
      sourceId: input.sourceId,
      profileId: input.profileId,
      maximumSeconds: input.maximumSeconds,
      idempotencyKey: input.idempotencyKey,
    });
    if (input.operation === "start_recording") {
      await this.startRecording(input.userId, session.id, {
        durationSeconds: input.maximumSeconds,
        idempotencyKey: `${input.idempotencyKey}:recording`,
      });
    } else if (input.operation === "analyze_stream") {
      await this.requestAnalysis(input.userId, session.id, {
        prompt: input.prompt ?? "Describe relevant activity in these camera frames.",
        frameCount: input.frameCount,
        retainEvidence: input.retainEvidence,
        idempotencyKey: `${input.idempotencyKey}:analysis`,
      });
    }
  }

  listSessions(userId: string, limit = 50): Promise<RealtimeMediaSession[]> {
    return this.repository.listSessions(userId, Math.max(1, Math.min(limit, 100)));
  }

  async getSession(userId: string, sessionId: string): Promise<RealtimeMediaSession> {
    const session = await this.repository.findSessionForUser(sessionId, userId);
    if (!session) throw new AppError(404, "Realtime media session was not found", { code: "realtime_media_session_not_found" });
    return session;
  }

  async stopSession(userId: string, sessionId: string): Promise<RealtimeMediaSession> {
    const session = await this.getSession(userId, sessionId);
    if (isRealtimeMediaSessionTerminal(session.state)) return session;
    // Retain the publisher lease as the fallback deadline while awaiting Stop acknowledgment.
    const stopping = {
      ...session,
      state: "stopping" as const,
      revision: session.revision + 1,
      controlRevision: session.controlRevision + 1,
      updatedAt: new Date(),
    };
    if (!await this.repository.updateSession(stopping, session.revision)) return await this.getSession(userId, sessionId);
    const recordings = await this.repository.listActiveRecordingsForSession(session.id);
    await Promise.all(recordings.map(recording => this.requestRecordingFinalization(recording).catch(() => undefined)));
    await this.deviceControl.stop({ userId, deviceId: session.deviceId, sessionId, revision: stopping.controlRevision, reason: "user" }).catch(() => undefined);
    if (session.providerRoomId && session.providerIngressId) await this.provider.deleteSession({ roomId: session.providerRoomId, ingressId: session.providerIngressId });
    this.metrics?.incrementCounter("realtime_media_sessions_total", 1, { outcome: "stop_requested", transport: session.transport });
    return stopping;
  }

  async createViewerGrant(userId: string, sessionId: string) {
    const ttlSeconds = this.config.getOptionalNumber("realtimeMedia.viewerTokenTtlSeconds") ?? 120;
    const auditId = randomUUID();
    const session = await this.repository.transaction(async repository => {
      const current = await repository.findSessionForUser(sessionId, userId, true);
      if (!current) throw new AppError(404, "Realtime media session was not found", { code: "realtime_media_session_not_found" });
      if (!current.providerRoomId || !current.providerIngressId || !current.providerParticipantId
        || !["starting", "live", "reconnecting"].includes(current.state)) {
        throw new AppError(409, "Realtime media session is not viewable", { code: "realtime_media_not_viewable" });
      }
      const now = new Date();
      const maximumViewers = this.config.getOptionalNumber("realtimeMedia.maximumViewersPerSession") ?? 8;
      const activeGrants = await repository.countRecentAccessAudits(sessionId, "viewer_grant", new Date(now.getTime() - ttlSeconds * 1_000));
      if (activeGrants >= maximumViewers) {
        this.metrics?.incrementCounter("realtime_media_viewer_grants_total", 1, { outcome: "limited" });
        throw new AppError(429, "Realtime media viewer limit reached", { code: "realtime_media_viewer_limit" });
      }
      await repository.recordAccessAudit({ id: auditId, userId, sessionId, action: "viewer_grant", occurredAt: now });
      return current;
    });
    let publisherConnected: boolean;
    try {
      ({ publisherConnected } = await this.provider.reconcileSession({
        roomId: session.providerRoomId!,
        ingressId: session.providerIngressId!,
        participantId: session.providerParticipantId!,
      }));
    } catch {
      await this.repository.deleteAccessAudit(auditId).catch(() => undefined);
      await this.markSessionReconnecting(session);
      this.metrics?.incrementCounter("realtime_media_viewer_grants_total", 1, { outcome: "provider_failed" });
      throw new AppError(503, "Realtime media provider is unavailable", { code: "realtime_media_provider_unavailable" });
    }
    if (!publisherConnected) {
      await this.repository.deleteAccessAudit(auditId).catch(() => undefined);
      await this.markSessionReconnecting(session);
      this.metrics?.incrementCounter("realtime_media_viewer_grants_total", 1, { outcome: "publisher_reconnecting" });
      throw new AppError(409, "The device video publisher is reconnecting", { code: "realtime_media_publisher_reconnecting" });
    }
    try {
      const grant = await this.provider.createViewerGrant({ roomId: session.providerRoomId!, userId, sessionId, ttlSeconds });
      this.metrics?.incrementCounter("realtime_media_viewer_grants_total", 1, { outcome: "issued" });
      return grant;
    } catch (error) {
      await this.repository.deleteAccessAudit(auditId).catch(() => undefined);
      await this.markSessionReconnecting(session);
      this.metrics?.incrementCounter("realtime_media_viewer_grants_total", 1, { outcome: "provider_failed" });
      throw error;
    }
  }

  async startRecording(userId: string, sessionId: string, input: { durationSeconds?: number; idempotencyKey?: string } = {}): Promise<RealtimeMediaRecording> {
    const session = await this.getSession(userId, sessionId);
    if (!session.providerRoomId || !session.providerParticipantId || !["starting", "live", "reconnecting"].includes(session.state)) {
      throw new AppError(409, "Realtime media session cannot be recorded", { code: "realtime_media_not_recordable" });
    }
    const now = new Date();
    assertRequestedRecordingDuration(input.durationSeconds);
    const existing = await this.findIdempotentRecording(userId, sessionId, input);
    if (existing) return existing;
    const durationSeconds = this.recordingDurationSeconds(session, input.durationSeconds, now);
    const recording: RealtimeMediaRecording = {
      id: randomUUID(), userId, sessionId, state: "starting", revision: 1, interrupted: false,
      providerCleanupPending: false,
      activeSessionKey: sessionId,
      idempotencyKey: input.idempotencyKey ?? null,
      requestedDurationSeconds: input.durationSeconds ?? durationSeconds,
      stagingObjectKey: `realtime/${userId}/${sessionId}/${randomUUID()}.mp4`,
      expiresAt: new Date(now.getTime() + durationSeconds * 1_000),
      createdAt: now, updatedAt: now,
    };
    try {
      await this.repository.createRecording(recording);
    } catch (error) {
      return await this.resolveRecordingCreateConflict(error, userId, sessionId, input);
    }
    try {
      const profile = await this.findSessionProfile(session);
      const result = await this.provider.startRecording({
        roomId: session.providerRoomId,
        participantId: session.providerParticipantId,
        recordingId: recording.id,
        objectKey: recording.stagingObjectKey!,
        sourceWidth: profile?.width,
        sourceHeight: profile?.height,
        framesPerSecond: profile?.framesPerSecond,
        bitrateBps: profile?.bitrateBps,
      });
      const active = { ...recording, state: "recording" as const, revision: 2, providerEgressId: result.egressId, providerCleanupPending: false, updatedAt: new Date() };
      await this.repository.updateRecording(active, 1);
      this.metrics?.incrementCounter("realtime_media_recordings_total", 1, { outcome: "recording" });
      return active;
    } catch (error) {
      const failed = { ...recording, state: "failed" as const, revision: 2, activeSessionKey: null, failureCode: "egress_start_failed", updatedAt: new Date() };
      await this.repository.updateRecording(failed, 1);
      this.metrics?.incrementCounter("realtime_media_recordings_total", 1, { outcome: "start_failed" });
      throw new AppError(503, "Realtime media provider is temporarily unavailable", {
        code: "realtime_media_provider_unavailable",
        cause: error instanceof Error ? error : undefined,
      });
    }
  }

  async listRecordings(userId: string, sessionId: string, limit = 50): Promise<RealtimeMediaRecording[]> {
    await this.getSession(userId, sessionId);
    return await this.repository.listRecordingsForSession(sessionId, Math.max(1, Math.min(limit, 100)));
  }

  async getRecording(userId: string, recordingId: string): Promise<RealtimeMediaRecording> {
    const recording = await this.repository.findRecordingForUser(recordingId, userId);
    if (!recording) throw new AppError(404, "Realtime media recording was not found", { code: "realtime_media_recording_not_found" });
    return recording;
  }

  async stopRecording(userId: string, recordingId: string): Promise<RealtimeMediaRecording> {
    const recording = await this.repository.findRecordingForUser(recordingId, userId);
    if (!recording) throw new AppError(404, "Realtime media recording was not found", { code: "realtime_media_recording_not_found" });
    if (!["starting", "recording"].includes(recording.state)) return recording;
    const finalizing = await this.requestRecordingFinalization(recording);
    this.metrics?.incrementCounter("realtime_media_recordings_total", 1, { outcome: "stop_requested" });
    return finalizing;
  }

  async requestAnalysis(userId: string, sessionId: string, input: { prompt: string; frameCount?: number; retainEvidence?: boolean; idempotencyKey?: string }): Promise<RealtimeMediaAnalysis> {
    if (!(this.config.getOptionalBoolean("realtimeMedia.visionEnabled") ?? false)) throw new AppError(409, "Realtime media vision is disabled", { code: "realtime_media_vision_disabled" });
    await this.getSession(userId, sessionId);
    const prompt = input.prompt.slice(0, 8_000);
    const frameCount = Math.max(1, Math.min(input.frameCount ?? 1, 5));
    const retainEvidence = input.retainEvidence === true;
    const existing = await this.findIdempotentAnalysis(userId, sessionId, input.idempotencyKey, prompt, frameCount, retainEvidence);
    if (existing) return existing;
    const hasActiveAnalysis = (await this.repository.listAnalysesForSession(sessionId, 100))
      .some(candidate => !["completed", "failed", "canceled"].includes(candidate.state));
    if (hasActiveAnalysis) {
      throw new AppError(409, "A realtime media analysis is already active for this session", { code: "realtime_media_analysis_active" });
    }
    const analysisId = randomUUID();
    const now = new Date();
    let analysis = await this.createAnalysis({
      id: analysisId, userId, sessionId, state: "queued", prompt, frameCount, retainEvidence,
      conversationId: null, idempotencyKey: input.idempotencyKey ?? null,
      ephemeralMediaIds: [], activeSessionKey: sessionId, createdAt: now, updatedAt: now,
    });
    try {
      analysis = await this.ensureAnalysisConversation(analysis);
    } catch (error) {
      await this.repository.updateAnalysis({
        ...analysis,
        state: "failed",
        activeSessionKey: null,
        failureCode: error instanceof RealtimeMediaVisionRunnerError ? error.code : "analysis_conversation_failed",
        updatedAt: new Date(),
      }, "queued").catch(() => false);
      throw error;
    }
    this.metrics?.incrementCounter("realtime_media_analyses_total", 1, { outcome: "queued" });
    return analysis;
  }

  private async findIdempotentRecording(
    userId: string,
    sessionId: string,
    input: { durationSeconds?: number; idempotencyKey?: string },
  ): Promise<RealtimeMediaRecording | undefined> {
    if (!input.idempotencyKey) return undefined;
    const existing = await this.repository.findRecordingByIdempotency(userId, input.idempotencyKey);
    if (!existing) return undefined;
    assertIdempotentRecordingMatches(existing, sessionId, input.durationSeconds);
    return existing;
  }

  private async resolveRecordingCreateConflict(
    error: unknown,
    userId: string,
    sessionId: string,
    input: { durationSeconds?: number; idempotencyKey?: string },
  ): Promise<RealtimeMediaRecording> {
    if (!isUniqueViolation(error)) throw error;
    const concurrent = await this.findIdempotentRecording(userId, sessionId, input);
    if (concurrent) return concurrent;
    throw new AppError(409, "A recording is already active for this session", { code: "realtime_media_recording_active" });
  }

  private async findIdempotentAnalysis(
    userId: string,
    sessionId: string,
    idempotencyKey: string | undefined,
    prompt: string,
    frameCount: number,
    retainEvidence: boolean,
  ): Promise<RealtimeMediaAnalysis | undefined> {
    if (!idempotencyKey) return undefined;
    const existing = await this.repository.findAnalysisByIdempotency(userId, idempotencyKey);
    if (!existing) return undefined;
    assertIdempotentAnalysisMatches(existing, sessionId, prompt, frameCount, retainEvidence);
    return await this.ensureAnalysisConversation(existing);
  }

  private async createAnalysis(analysis: RealtimeMediaAnalysis): Promise<RealtimeMediaAnalysis> {
    try {
      return await this.repository.createAnalysis(analysis);
    } catch (error) {
      return await this.resolveAnalysisCreateConflict(
        error,
        analysis.userId,
        analysis.sessionId,
        analysis.idempotencyKey ?? undefined,
        analysis.prompt,
        analysis.frameCount,
        analysis.retainEvidence,
      );
    }
  }

  private async resolveAnalysisCreateConflict(
    error: unknown,
    userId: string,
    sessionId: string,
    idempotencyKey: string | undefined,
    prompt: string,
    frameCount: number,
    retainEvidence: boolean,
  ): Promise<RealtimeMediaAnalysis> {
    if (!isUniqueViolation(error)) throw error;
    if (idempotencyKey) {
      const concurrent = await this.repository.findAnalysisByIdempotency(userId, idempotencyKey);
      if (concurrent) {
        assertIdempotentAnalysisMatches(concurrent, sessionId, prompt, frameCount, retainEvidence);
        if (concurrent.conversationId) return concurrent;
        throw new AppError(409, "Realtime media operation is still in progress", {
          code: "realtime_media_operation_in_progress",
        });
      }
    }
    throw new AppError(409, "A realtime media analysis is already active for this session", { code: "realtime_media_analysis_active" });
  }

  async listAnalyses(userId: string, sessionId: string, limit = 50): Promise<RealtimeMediaAnalysis[]> {
    await this.getSession(userId, sessionId);
    return await this.repository.listAnalysesForSession(sessionId, Math.max(1, Math.min(limit, 100)));
  }

  async getAnalysis(userId: string, analysisId: string): Promise<RealtimeMediaAnalysis> {
    const analysis = await this.repository.findAnalysisForUser(analysisId, userId);
    if (!analysis) {
      throw new AppError(404, "Realtime media analysis was not found", { code: "realtime_media_analysis_not_found" });
    }
    return analysis;
  }

  async captureSnapshot(userId: string, sessionId: string, input: { idempotencyKey?: string } = {}): Promise<{ mediaId: string; mimeType: string; fileSize: number; width: number; height: number }> {
    const session = await this.getSession(userId, sessionId);
    if (!input.idempotencyKey) {
      const snapshot = await this.captureFrameMedia(session, true);
      this.recordSnapshotMetrics(snapshot);
      return snapshot;
    }
    const existing = await this.repository.findSnapshotReceiptByIdempotency(userId, input.idempotencyKey);
    if (existing) return snapshotResultFromReceipt(existing, sessionId);
    const now = new Date();
    const receipt: RealtimeMediaSnapshotReceipt = {
      id: randomUUID(), userId, sessionId, idempotencyKey: input.idempotencyKey,
      state: "capturing", createdAt: now, updatedAt: now,
    };
    try {
      await this.repository.createSnapshotReceipt(receipt);
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      const concurrent = await this.repository.findSnapshotReceiptByIdempotency(userId, input.idempotencyKey);
      if (concurrent) return snapshotResultFromReceipt(concurrent, sessionId);
      throw error;
    }
    try {
      const snapshot = await this.captureFrameMedia(session, true, receipt.id);
      const ready: RealtimeMediaSnapshotReceipt = { ...receipt, ...snapshot, state: "ready", updatedAt: new Date() };
      await this.repository.updateSnapshotReceipt(ready, "capturing");
      this.recordSnapshotMetrics(snapshot);
      return snapshot;
    } catch (error) {
      await this.repository.updateSnapshotReceipt({
        ...receipt,
        state: "failed",
        failureCode: "operation_outcome_unknown",
        updatedAt: new Date(),
      }, "capturing").catch(() => false);
      throw error;
    }
  }

  async processAnalyses(limit = 10): Promise<{ started: number; completed: number; failed: number }> {
    const analyses = await this.repository.listRunnableAnalyses(
      Math.max(1, Math.min(limit, 25)),
      new Date(Date.now() - 120_000),
    );
    const outcomes: Record<AnalysisProcessingOutcome, number> = { started: 0, completed: 0, failed: 0, unchanged: 0 };
    for (const analysis of analyses) {
      try {
        const outcome = await this.processAnalysis(analysis);
        outcomes[outcome] += 1;
      } catch (error) {
        if (await this.failAnalysis(analysis.id, error)) outcomes.failed += 1;
      }
    }
    this.recordAnalysisOutcomes(outcomes);
    return { started: outcomes.started, completed: outcomes.completed, failed: outcomes.failed };
  }

  private async processAnalysis(analysis: RealtimeMediaAnalysis): Promise<AnalysisProcessingOutcome> {
    if (analysis.state === "sampling") return await this.failInterruptedSampling(analysis);
    if (analysis.state === "queued") return await this.startQueuedAnalysis(analysis);
    if (analysis.state !== "running" || !analysis.runId) return "unchanged";
    return await this.pollRunningAnalysis(analysis, analysis.runId);
  }

  private async failInterruptedSampling(analysis: RealtimeMediaAnalysis): Promise<AnalysisProcessingOutcome> {
    await this.deleteEphemeralAnalysisMedia(analysis);
    await this.repository.updateAnalysis({ ...analysis, state: "failed", ephemeralMediaIds: [], activeSessionKey: null, failureCode: "sampling_interrupted", updatedAt: new Date() }, "sampling");
    return "failed";
  }

  private async startQueuedAnalysis(analysis: RealtimeMediaAnalysis): Promise<AnalysisProcessingOutcome> {
    analysis = await this.ensureAnalysisConversation(analysis);
    let sampling = { ...analysis, state: "sampling" as const, updatedAt: new Date() };
    if (!await this.repository.updateAnalysis(sampling, "queued")) return "unchanged";
    const session = await this.getSession(analysis.userId, analysis.sessionId);
    const frames: string[] = [];
    for (let index = 0; index < analysis.frameCount; index += 1) {
      const frame = await this.captureFrameMedia(session, analysis.retainEvidence);
      frames.push(frame.mediaId);
      if (!analysis.retainEvidence) {
        sampling = { ...sampling, ephemeralMediaIds: [...sampling.ephemeralMediaIds, frame.mediaId], updatedAt: new Date() };
        if (!await this.repository.updateAnalysis(sampling, "sampling")) throw new Error("realtime_media_analysis_sampling_changed");
      }
      if (index + 1 < analysis.frameCount) await delay(1_000);
    }
    const run = await this.visionRunner.start({
      userId: analysis.userId,
      sessionId: analysis.sessionId,
      conversationId: analysis.conversationId!,
      prompt: analysis.prompt,
      mediaIds: frames,
      retainEvidence: analysis.retainEvidence,
    });
    await this.repository.updateAnalysis({
      ...sampling,
      state: "running",
      conversationId: analysis.conversationId,
      runId: run.runId,
      updatedAt: new Date(),
    }, "sampling");
    return "started";
  }

  private async pollRunningAnalysis(analysis: RealtimeMediaAnalysis, runId: string): Promise<AnalysisProcessingOutcome> {
    const status = await this.visionRunner.status(analysis.userId, runId);
    if (status === "queued" || status === "running") {
      await this.handlePendingAnalysisRun(analysis, runId);
      return "unchanged";
    }
    await this.releaseEphemeralAnalysisMedia(analysis);
    const completed = status === "completed";
    await this.repository.updateAnalysis({
      ...analysis,
      state: completed ? "completed" : "failed",
      ephemeralMediaIds: [],
      activeSessionKey: null,
      failureCode: completed ? null : analysisRunFailureCode(analysis, status),
      updatedAt: new Date(),
    }, "running");
    return completed ? "completed" : "failed";
  }

  private async handlePendingAnalysisRun(analysis: RealtimeMediaAnalysis, runId: string): Promise<void> {
    if (analysis.failureCode === "run_timeout_canceling") {
      // Cancellation finalizers are process-local, so repeat the idempotent request
      // to restore the finalizer after a backend restart or interrupted attempt.
      await this.visionRunner.cancel(analysis.userId, runId).catch(() => undefined);
      return;
    }
    const maximumSeconds = this.config.getOptionalNumber("realtimeMedia.analysisMaximumSeconds") ?? 120;
    if (Date.now() - analysis.updatedAt.getTime() < maximumSeconds * 1_000) return;
    await this.visionRunner.cancel(analysis.userId, runId).catch(() => undefined);
    await this.repository.updateAnalysis({ ...analysis, failureCode: "run_timeout_canceling", updatedAt: new Date() }, "running");
  }

  private async failAnalysis(analysisId: string, error: unknown): Promise<boolean> {
    const current = await this.repository.findAnalysisById(analysisId);
    if (!current || ["completed", "failed", "canceled"].includes(current.state)) return true;
    if (current.state === "running" && current.runId) return false;
    await this.deleteEphemeralAnalysisMedia(current);
    await this.repository.updateAnalysis({
      ...current,
      state: "failed",
      ephemeralMediaIds: [],
      activeSessionKey: null,
      failureCode: error instanceof RealtimeMediaVisionRunnerError ? error.code : "analysis_failed",
      updatedAt: new Date(),
    }, current.state);
    return true;
  }

  private recordAnalysisOutcomes(outcomes: Record<AnalysisProcessingOutcome, number>): void {
    if (outcomes.started) this.metrics?.incrementCounter("realtime_media_analyses_total", outcomes.started, { outcome: "running" });
    if (outcomes.completed) this.metrics?.incrementCounter("realtime_media_analyses_total", outcomes.completed, { outcome: "completed" });
    if (outcomes.failed) this.metrics?.incrementCounter("realtime_media_analyses_total", outcomes.failed, { outcome: "failed" });
  }

  private async ensureAnalysisConversation(analysis: RealtimeMediaAnalysis): Promise<RealtimeMediaAnalysis> {
    if (analysis.conversationId || ["completed", "failed", "canceled"].includes(analysis.state)) return analysis;
    const prepared = await this.visionRunner.prepare({
      userId: analysis.userId,
      sessionId: analysis.sessionId,
      analysisId: analysis.id,
    });
    const preparedAnalysis = { ...analysis, conversationId: prepared.conversationId, updatedAt: new Date() };
    if (await this.repository.updateAnalysis(preparedAnalysis, analysis.state)) return preparedAnalysis;
    const current = await this.repository.findAnalysisForUser(analysis.id, analysis.userId);
    if (current?.conversationId) return current;
    throw new AppError(409, "Realtime media analysis preparation is already in progress", {
      code: "realtime_media_operation_in_progress",
    });
  }

  private recordSnapshotMetrics(snapshot: { fileSize: number }): void {
    this.metrics?.incrementCounter("realtime_media_snapshots_total", 1, { outcome: "ready" });
    this.metrics?.recordHistogram("realtime_media_snapshot_bytes", snapshot.fileSize);
  }

  private recordingDurationSeconds(session: RealtimeMediaSession, requested: number | undefined, now: Date): number {
    const configuredMaximum = Math.max(5, Math.floor(this.config.getOptionalNumber("realtimeMedia.recordingMaximumSeconds") ?? 1_800));
    const remainingSessionSeconds = Math.floor((session.maximumEndsAt.getTime() - now.getTime()) / 1_000);
    if (remainingSessionSeconds < 5) {
      throw new AppError(409, "Realtime media session does not have enough time remaining to record", { code: "realtime_media_not_recordable" });
    }
    return Math.min(requested ?? configuredMaximum, configuredMaximum, remainingSessionSeconds);
  }

  private async deleteEphemeralAnalysisMedia(analysis: RealtimeMediaAnalysis, copies: string[] = []): Promise<void> {
    const ids = new Set([...analysis.ephemeralMediaIds, ...copies]);
    await Promise.all([...ids].map(async id => {
      try {
        await this.media.deleteMedia(id, analysis.userId, { unlistedOnly: true });
      } catch (error) {
        // An earlier cleanup attempt may have deleted only part of the batch.
        if (!(error instanceof AppError && error.statusCode === 404 && error.code === "media_not_found")) throw error;
      }
    }));
  }

  private async releaseEphemeralAnalysisMedia(analysis: RealtimeMediaAnalysis): Promise<void> {
    const copies = analysis.runId && analysis.ephemeralMediaIds.length
      ? await this.visionRunner.releaseInputMedia(analysis.userId, analysis.runId, analysis.ephemeralMediaIds)
      : [];
    await this.deleteEphemeralAnalysisMedia(analysis, copies);
  }

  private async captureFrameMedia(session: RealtimeMediaSession, listInLibrary: boolean, requestedCaptureId?: string): Promise<{ mediaId: string; mimeType: string; fileSize: number; width: number; height: number }> {
    if (!session.providerRoomId || !session.providerParticipantId || !["starting", "live", "reconnecting"].includes(session.state)) {
      throw new AppError(409, "Realtime media session cannot provide a frame", { code: "realtime_media_not_capturable" });
    }
    const profile = await this.findSessionProfile(session);
    const captureId = requestedCaptureId ?? randomUUID();
    const capture = await this.provider.captureFrame({
      roomId: session.providerRoomId,
      participantId: session.providerParticipantId,
      captureId,
      sourceWidth: profile?.width,
      sourceHeight: profile?.height,
    });
    const directory = await mkdtemp(join(tmpdir(), "gaia-realtime-frame-"));
    const filePath = join(directory, `${captureId}.jpg`);
    try {
      const fileSize = await this.downloadCapture(capture.objectKey, filePath);
      const metadata = await sharp(filePath).metadata();
      if (metadata.format !== "jpeg" || !metadata.width || !metadata.height) {
        throw new AppError(422, "Realtime media frame was invalid", { code: "realtime_media_frame_invalid" });
      }
      const contentHash = await hashFile(filePath);
      const staged = await this.media.stageConnectedDeviceMediaFile({
        userId: session.userId,
        deviceId: session.deviceId,
        sessionId: session.id,
        filePath,
        contentHash,
        mimeType: "image/jpeg",
        fileSize,
        source: "realtime_media",
        reason: "stream_snapshot",
        resolution: { width: metadata.width, height: metadata.height },
        metadata: { artifactTransferId: captureId, realtimeMediaSessionId: session.id, realtimeMediaSourceId: session.sourceId },
        origin: listInLibrary ? "connected_device" : "tool_output",
      });
      const published = await this.media.publishStagedConnectedDeviceMedia(staged.mediaId, session.userId, { listed: listInLibrary });
      await this.repository.recordAccessAudit({ id: randomUUID(), userId: session.userId, sessionId: session.id, action: "snapshot", occurredAt: new Date() });
      return { mediaId: published.mediaId, mimeType: published.mimeType, fileSize: published.fileSize, width: metadata.width, height: metadata.height };
    } finally {
      await this.provider.stopEgress(capture.egressId).catch(() => undefined);
      await this.stagingStore.delete(capture.objectKey).catch(() => undefined);
      await rm(directory, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private async findSessionProfile(session: RealtimeMediaSession): Promise<RealtimeMediaProfile | undefined> {
    const device = await this.devices.getDevice(session.userId, session.deviceId);
    const source = device.realtimeMediaSources?.find(candidate => candidate.sourceId === session.sourceId);
    return source?.profiles.find(candidate => candidate.id === session.profileId);
  }

  async accept(input: AuthenticatedRealtimeMediaUplink): Promise<void> {
    await this.repository.transaction(async repository => {
      const session = await repository.findSessionForUser(input.message.payload.sessionId, input.userId, true);
      if (session?.deviceId !== input.deviceId || session?.transport !== input.transport) throw new AppError(403, "Realtime media state does not match its authenticated device", { code: "realtime_media_device_mismatch" });
      if (input.message.payload.revision !== session.controlRevision) return;
      let state: RealtimeMediaSessionState = session.state;
      let failureCode = session.failureCode;
      if (input.message.type === "realtime_media_state") {
        state = input.message.payload.state;
        failureCode = input.message.payload.reason ?? null;
      } else if (input.message.type === "realtime_media_start_ack" && input.message.payload.status === "rejected") {
        state = "failed";
        failureCode = "runtime_rejected";
      } else if (input.message.type === "realtime_media_stop_ack" && ["accepted", "duplicate"].includes(input.message.payload.status)) {
        state = "stopped";
      }
      if (!canAcceptRealtimeMediaDeviceState(session.state, state)) return;
      if (state === session.state && failureCode === session.failureCode) return;
      await repository.updateSession({ ...session, state, failureCode, activeSourceKey: isRealtimeMediaSessionTerminal(state) ? null : session.activeSourceKey, revision: session.revision + 1, updatedAt: new Date() }, session.revision);
      this.metrics?.incrementCounter("realtime_media_session_state_total", 1, { state, transport: session.transport });
    });
  }

  async acceptWebhook(rawBody: string, authorization?: string): Promise<void> {
    await this.assertAvailable();
    const event = await this.provider.verifyWebhook(rawBody, authorization);
    if (!await this.repository.recordProviderEvent("livekit", event.id, event.type, event.occurredAt)) return;
    if (event.egressId && event.type === "egress_ended") {
      const recording = await this.repository.findRecordingByProviderEgressId(event.egressId);
      if (recording && ["starting", "recording", "finalizing"].includes(recording.state)) {
        const interrupted = event.status != null && event.status !== "complete";
        if (recording.state !== "finalizing" || recording.providerCleanupPending || (interrupted && !recording.interrupted)) {
          await this.repository.updateRecording({
            ...recording,
            state: "finalizing",
            providerCleanupPending: false,
            interrupted: recording.interrupted || interrupted,
            failureCode: interrupted ? `provider_egress_${event.status}` : recording.failureCode,
            revision: recording.revision + 1,
            updatedAt: new Date(),
          }, recording.revision);
        }
      }
    }
  }

  async expireSessions(now = new Date(), limit = 50): Promise<number> {
    const sessions = await this.repository.claimExpiredSessions(now, Math.max(1, Math.min(limit, 200)));
    for (const session of sessions) {
      const controlRevision = session.controlRevision + 1;
      const terminalReason = session.maximumEndsAt <= now ? "maximum_duration" : "lease_expired";
      const recordings = await this.repository.listActiveRecordingsForSession(session.id);
      await Promise.all(recordings.map(recording => this.requestRecordingFinalization(recording).catch(() => undefined)));
      await this.deviceControl.stop({ userId: session.userId, deviceId: session.deviceId, sessionId: session.id, revision: controlRevision, reason: terminalReason }).catch(() => undefined);
      if (session.providerRoomId && session.providerIngressId) await this.provider.deleteSession({ roomId: session.providerRoomId, ingressId: session.providerIngressId });
      await this.repository.updateSession({
        ...session,
        state: "expired",
        revision: session.revision + 1,
        controlRevision,
        activeSourceKey: null,
        failureCode: terminalReason,
        updatedAt: now,
      }, session.revision);
      this.metrics?.incrementCounter("realtime_media_sessions_total", 1, { outcome: "expired", transport: session.transport });
    }
    return sessions.length;
  }

  async maintainSessions(now = new Date(), limit = 50): Promise<{ renewed: number; expired: number; recordingsExpired: number; finalized: number; providerCleanups: number; analyses: { started: number; completed: number; failed: number } }> {
    if (!(this.config.getOptionalBoolean("realtimeMedia.enabled") ?? false)) {
      return { renewed: 0, expired: 0, recordingsExpired: 0, finalized: 0, providerCleanups: 0, analyses: emptyAnalysisOutcomes() };
    }
    const leases = await this.maintainSessionLeases(now, limit);
    const background = await this.maintainBackgroundWork(now, limit);
    return { ...leases, ...background };
  }

  async maintainSessionLeases(now = new Date(), limit = 50): Promise<{ renewed: number; expired: number }> {
    if (!(this.config.getOptionalBoolean("realtimeMedia.enabled") ?? false)) {
      return { renewed: 0, expired: 0 };
    }
    const leaseSeconds = this.config.getOptionalNumber("realtimeMedia.sessionLeaseSeconds") ?? 60;
    const renewalLeadMs = Math.floor(leaseSeconds * 750);
    const sessions = await this.repository.listMaintainableSessions(
      now,
      new Date(now.getTime() + renewalLeadMs),
      Math.max(1, Math.min(limit, 200)),
    );
    const renewalResults = await mapWithConcurrency(sessions, 4, session => this.renewSession(session, now, leaseSeconds));
    const renewed = renewalResults.filter(Boolean).length;
    const expired = await this.expireSessions(now, limit);
    return { renewed, expired };
  }

  async maintainBackgroundWork(now = new Date(), limit = 50): Promise<{ recordingsExpired: number; finalized: number; providerCleanups: number; analyses: { started: number; completed: number; failed: number } }> {
    if (!(this.config.getOptionalBoolean("realtimeMedia.enabled") ?? false)) {
      return { recordingsExpired: 0, finalized: 0, providerCleanups: 0, analyses: emptyAnalysisOutcomes() };
    }
    const recordingsExpired = await this.expireRecordings(now, limit);
    const finalized = await this.recordingFinalizer.finalizePending(Math.max(1, Math.min(limit, 50)));
    const providerCleanups = await this.recordingFinalizer.cleanupProviderJobs(Math.max(1, Math.min(limit, 50)));
    const analyses = await this.processAnalyses(Math.max(1, Math.min(limit, 25)));
    this.metrics?.setGauge("realtime_media_maintenance_provider_cleanups", providerCleanups);
    this.metrics?.setGauge("realtime_media_maintenance_finalized", finalized);
    return { recordingsExpired, finalized, providerCleanups, analyses };
  }

  private async renewSession(session: RealtimeMediaSession, now: Date, leaseSeconds: number): Promise<boolean> {
    if (!session.providerRoomId || !session.providerIngressId || !session.providerParticipantId || session.leaseExpiresAt <= now || session.maximumEndsAt <= now) return false;
    try {
      const device = await this.devices.getDevice(session.userId, session.deviceId);
      if (device.status !== "online" || device.latestConnection?.status !== "connected") {
        this.metrics?.incrementCounter("realtime_media_lease_renewals_total", 1, { outcome: "device_offline", transport: session.transport });
        return false;
      }
    } catch {
      this.metrics?.incrementCounter("realtime_media_lease_renewals_total", 1, { outcome: "device_unavailable", transport: session.transport });
      return false;
    }
    let publisherConnected: boolean | undefined;
    try {
      ({ publisherConnected } = await this.provider.reconcileSession({
        roomId: session.providerRoomId,
        ingressId: session.providerIngressId,
        participantId: session.providerParticipantId,
      }));
    } catch {
      this.metrics?.incrementCounter("realtime_media_provider_reconciliation_total", 1, { outcome: "unknown" });
    }
    const reconciliation = reconcilePublisherRecovery(session, publisherConnected);
    const leaseExpiresAt = reconciliation.restartPublisher
      ? session.leaseExpiresAt
      : new Date(Math.min(session.maximumEndsAt.getTime(), now.getTime() + leaseSeconds * 1_000));
    try {
      await this.deviceControl.renewLease({
        userId: session.userId,
        deviceId: session.deviceId,
        sessionId: session.id,
        revision: session.controlRevision,
        leaseExpiresAt,
        restartPublisher: reconciliation.restartPublisher,
      });
    } catch {
      this.metrics?.incrementCounter("realtime_media_lease_renewals_total", 1, { outcome: "delivery_failed", transport: session.transport });
      return false;
    }
    const next = {
      ...session,
      state: reconciliation.state,
      failureCode: reconciliation.failureCode,
      leaseExpiresAt,
      revision: session.revision + 1,
      updatedAt: now,
    };
    if (!await this.repository.updateSession(next, session.revision)) return false;
    this.metrics?.incrementCounter("realtime_media_lease_renewals_total", 1, {
      outcome: reconciliation.restartPublisher ? "recovery_requested" : "renewed",
      transport: session.transport,
    });
    return !reconciliation.restartPublisher;
  }

  private async markSessionReconnecting(session: RealtimeMediaSession): Promise<void> {
    if (!["starting", "live"].includes(session.state)) return;
    await this.repository.updateSession({
      ...session,
      state: "reconnecting",
      revision: session.revision + 1,
      updatedAt: new Date(),
    }, session.revision).catch(() => false);
  }

  private async expireRecordings(now: Date, limit: number): Promise<number> {
    const recordings = await this.repository.listExpiredRecordings(now, Math.max(1, Math.min(limit, 200)));
    for (const recording of recordings) {
      await this.requestRecordingFinalization(recording).catch(() => undefined);
    }
    return recordings.length;
  }

  private async requestRecordingFinalization(recording: RealtimeMediaRecording): Promise<RealtimeMediaRecording> {
    if (!["requested", "starting", "recording"].includes(recording.state)) return recording;
    if (!recording.providerEgressId) {
      const canceled = {
        ...recording,
        state: "canceled" as const,
        activeSessionKey: null,
        revision: recording.revision + 1,
        failureCode: "recording_stopped_before_egress",
        updatedAt: new Date(),
      };
      if (!await this.repository.updateRecording(canceled, recording.revision)) {
        return await this.repository.findRecordingById(recording.id) ?? recording;
      }
      if (recording.stagingObjectKey) await this.stagingStore.delete(recording.stagingObjectKey).catch(() => undefined);
      return canceled;
    }
    const now = new Date();
    const finalizationSeconds = this.config.getOptionalNumber("realtimeMedia.recordingFinalizationSeconds") ?? 120;
    const finalizing = {
      ...recording,
      state: "finalizing" as const,
      revision: recording.revision + 1,
      providerCleanupPending: true,
      expiresAt: new Date(now.getTime() + finalizationSeconds * 1_000),
      updatedAt: now,
    };
    if (!await this.repository.updateRecording(finalizing, recording.revision)) {
      return await this.repository.findRecordingById(recording.id) ?? recording;
    }
    await this.recordingFinalizer.requestProviderStop(recording.id, recording.providerEgressId);
    return finalizing;
  }

  private async assertAvailable(): Promise<void> {
    const capabilities = await this.capabilities();
    if (!capabilities.enabled) throw new AppError(409, "Realtime media is disabled", { code: "realtime_media_disabled" });
    if (!capabilities.ready) throw new AppError(503, "Realtime media provider is unavailable", { code: "realtime_media_provider_unavailable" });
  }

  private async downloadCapture(objectKey: string, filePath: string): Promise<number> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 8; attempt += 1) {
      try {
        return await this.stagingStore.downloadToFile(objectKey, filePath, 16 * 1024 * 1024);
      } catch (error) {
        lastError = error;
        await new Promise(resolve => setTimeout(resolve, Math.min(250 * (2 ** attempt), 2_000)));
      }
    }
    throw new AppError(503, "Realtime media frame was not available", {
      code: "realtime_media_frame_unavailable",
      cause: lastError instanceof Error ? lastError : undefined,
    });
  }
}

function hashControl(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

async function hashFile(filePath: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest("hex");
}

function isUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  if (typeof code !== "string") return false;
  return code === "23505" || code === "SQLITE_CONSTRAINT_UNIQUE" || code === "SQLITE_CONSTRAINT";
}

type SessionIdentityInput = { deviceId: string; sourceId: string; profileId: string };
type AnalysisProcessingOutcome = "started" | "completed" | "failed" | "unchanged";

function assertIdempotentSessionMatches(session: RealtimeMediaSession, input: SessionIdentityInput): void {
  if (session.deviceId === input.deviceId && session.sourceId === input.sourceId && session.profileId === input.profileId) return;
  throw new AppError(409, "Realtime media idempotency key conflicts with another request", { code: "realtime_media_idempotency_conflict" });
}

function assertRequestedRecordingDuration(requested: number | undefined): void {
  if (requested === undefined || (Number.isInteger(requested) && requested >= 5)) return;
  throw new AppError(400, "Recording duration must be an integer of at least 5 seconds", { code: "realtime_media_recording_duration_invalid" });
}

function assertIdempotentRecordingMatches(recording: RealtimeMediaRecording, sessionId: string, requestedDurationSeconds: number | undefined): void {
  if (recording.sessionId === sessionId
    && recording.requestedDurationSeconds === (requestedDurationSeconds ?? recording.requestedDurationSeconds)) return;
  throw new AppError(409, "Realtime media idempotency key conflicts with another request", { code: "realtime_media_idempotency_conflict" });
}

function assertIdempotentAnalysisMatches(
  analysis: RealtimeMediaAnalysis,
  sessionId: string,
  prompt: string,
  frameCount: number,
  retainEvidence: boolean,
): void {
  if (analysis.sessionId === sessionId
    && analysis.prompt === prompt
    && analysis.frameCount === frameCount
    && analysis.retainEvidence === retainEvidence) return;
  throw new AppError(409, "Realtime media idempotency key conflicts with another request", { code: "realtime_media_idempotency_conflict" });
}

function snapshotResultFromReceipt(
  receipt: RealtimeMediaSnapshotReceipt,
  sessionId: string,
): { mediaId: string; mimeType: string; fileSize: number; width: number; height: number } {
  if (receipt.sessionId !== sessionId) {
    throw new AppError(409, "Realtime media idempotency key conflicts with another request", { code: "realtime_media_idempotency_conflict" });
  }
  if (receipt.state === "ready" && receipt.mediaId && receipt.mimeType
    && receipt.fileSize !== null && receipt.fileSize !== undefined
    && receipt.width !== null && receipt.width !== undefined
    && receipt.height !== null && receipt.height !== undefined) {
    return {
      mediaId: receipt.mediaId,
      mimeType: receipt.mimeType,
      fileSize: receipt.fileSize,
      width: receipt.width,
      height: receipt.height,
    };
  }
  if (receipt.state === "capturing") {
    throw new AppError(409, "Realtime media operation is still in progress", { code: "realtime_media_operation_in_progress" });
  }
  throw new AppError(409, "Realtime media operation outcome is uncertain and will not be repeated", { code: "realtime_media_operation_outcome_unknown" });
}

function resolveRealtimeMediaSource(
  sources: RealtimeMediaSourceDescriptor[] | undefined,
  input: SessionIdentityInput,
): { source: RealtimeMediaSourceDescriptor; profile: RealtimeMediaProfile } {
  const source = sources?.find(candidate => candidate.sourceId === input.sourceId);
  const profile = source?.profiles.find(candidate => candidate.id === input.profileId);
  if (!source || !profile || !source.publisherModes.includes("whip")) {
    throw new AppError(409, "Connected device does not advertise the requested realtime media source", { code: "realtime_media_source_unavailable" });
  }
  return { source, profile };
}

function analysisRunFailureCode(analysis: RealtimeMediaAnalysis, status: string): string {
  return analysis.failureCode === "run_timeout_canceling" ? "run_timeout" : `run_${status}`;
}

function delay(milliseconds: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}

const PROVIDER_RECONCILIATION_UNKNOWN = "provider_reconciliation_unknown";
const PROVIDER_RECOVERY_PENDING = "provider_recovery_pending";
const DEVICE_PROVIDER_RECONCILIATION = "provider_reconciliation";

function reconcilePublisherRecovery(
  session: RealtimeMediaSession,
  publisherConnected: boolean | undefined,
): { state: RealtimeMediaSessionState; failureCode: string | null; restartPublisher: boolean } {
  if (publisherConnected === undefined) {
    return { state: "reconnecting", failureCode: PROVIDER_RECONCILIATION_UNKNOWN, restartPublisher: false };
  }
  if (!publisherConnected) {
    return { state: "reconnecting", failureCode: PROVIDER_RECOVERY_PENDING, restartPublisher: true };
  }
  if (session.state !== "reconnecting") {
    return {
      state: session.state === "starting" ? "live" : session.state,
      failureCode: session.state === "starting" ? null : session.failureCode ?? null,
      restartPublisher: false,
    };
  }
  if (session.failureCode === PROVIDER_RECONCILIATION_UNKNOWN) {
    return { state: "reconnecting", failureCode: PROVIDER_RECOVERY_PENDING, restartPublisher: true };
  }
  if (session.failureCode === PROVIDER_RECOVERY_PENDING) {
    return { state: "reconnecting", failureCode: PROVIDER_RECOVERY_PENDING, restartPublisher: true };
  }
  if (session.failureCode === DEVICE_PROVIDER_RECONCILIATION) {
    return { state: "reconnecting", failureCode: DEVICE_PROVIDER_RECONCILIATION, restartPublisher: false };
  }
  return { state: "live", failureCode: null, restartPublisher: false };
}

function emptyAnalysisOutcomes(): { started: number; completed: number; failed: number } {
  return { started: 0, completed: 0, failed: 0 };
}

async function mapWithConcurrency<T, R>(
  values: readonly T[],
  concurrency: number,
  operation: (value: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  for (let offset = 0; offset < values.length; offset += concurrency) {
    results.push(...await Promise.all(values.slice(offset, offset + concurrency).map(operation)));
  }
  return results;
}
