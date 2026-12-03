import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { createReadStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { inject, injectable, optional } from "inversify";
import type { MediaAppService } from "../../../../core/application/services/media/MediaAppService.js";
import CoreTypes from "../../../../core/infrastructure/di/types.js";
import type { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";
import type { MetricsService } from "../../../../core/domain/ports/metrics/MetricsService.js";
import { ConfigService } from "@gaia-framework/config";
import type { RealtimeMediaRepository } from "../../domain/ports/RealtimeMediaRepository.js";
import type { RealtimeMediaStagingStore } from "../ports/RealtimeMediaStagingStore.js";
import type { RealtimeMediaProvider, RealtimeMediaProviderStopStatus } from "../ports/RealtimeMediaProvider.js";
import { RealtimeMediaTypes } from "../../infrastructure/di/types.js";

interface Mp4Metadata {
  durationSeconds: number;
  width: number;
  height: number;
}

const INTERRUPTED_RECORDING_STAGING_GRACE_MS = 15_000;

@injectable()
export class RealtimeMediaRecordingFinalizer {
  constructor(
    @inject(RealtimeMediaTypes.Repository) private readonly repository: RealtimeMediaRepository,
    @inject(RealtimeMediaTypes.Provider) private readonly provider: RealtimeMediaProvider,
    @inject(RealtimeMediaTypes.StagingStore) private readonly staging: RealtimeMediaStagingStore,
    @inject(CoreTypes.MediaAppService) private readonly media: MediaAppService,
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.LoggerService) private readonly logger: LoggerService,
    @inject(CoreTypes.MetricsService) @optional() private readonly metrics?: MetricsService,
  ) {}

  async finalizePending(limit = 10): Promise<number> {
    const recordings = await this.repository.listFinalizingRecordings(Math.max(1, Math.min(limit, 50)));
    let finalized = 0;
    for (const recording of recordings) {
      let providerTerminal = !recording.providerCleanupPending;
      if (recording.providerEgressId && recording.providerCleanupPending) {
        providerTerminal = await this.requestProviderStop(recording.id, recording.providerEgressId);
      }
      if (!providerTerminal) continue;
      try {
        if (await this.finalize(recording.id)) finalized += 1;
      } catch (error) {
        if (!await this.failUnrecoverableRecording(recording.id)) {
          this.logger.warn("Realtime media recording finalization was deferred", {
            recordingId: recording.id,
            ...safeErrorDiagnostic(error),
          });
        }
      }
    }
    return finalized;
  }

  async requestProviderStop(recordingId: string, providerEgressId: string): Promise<boolean> {
    try {
      const result = await this.provider.stopRecording(providerEgressId);
      const terminal = await this.markProviderCleanupComplete(recordingId, result.status);
      this.metrics?.incrementCounter("realtime_media_provider_cleanup_total", 1, { outcome: result.status });
      return terminal;
    } catch (error) {
      this.logger.warn("Realtime media provider stop was deferred", {
        recordingId,
        category: safeErrorDiagnostic(error).category,
      });
      this.metrics?.incrementCounter("realtime_media_provider_cleanup_total", 1, { outcome: "deferred" });
      return false;
    }
  }

  async cleanupProviderJobs(limit = 10): Promise<number> {
    const recordings = await this.repository.listRecordingsPendingProviderCleanup(Math.max(1, Math.min(limit, 50)));
    let completed = 0;
    for (const recording of recordings) {
      if (recording.providerEgressId && await this.requestProviderStop(recording.id, recording.providerEgressId)) completed += 1;
    }
    return completed;
  }

  private async markProviderCleanupComplete(recordingId: string, status: RealtimeMediaProviderStopStatus): Promise<boolean> {
    if (status === "stop_requested") return false;
    const current = await this.repository.findRecordingById(recordingId);
    if (!current?.providerCleanupPending) return true;
    const interrupted = isInterruptedStopStatus(status);
    await this.repository.updateRecording({
      ...current,
      providerCleanupPending: false,
      interrupted: current.interrupted || interrupted,
      failureCode: interrupted ? `provider_egress_${status}` : current.failureCode,
      revision: current.revision + 1,
      updatedAt: new Date(),
    }, current.revision);
    return true;
  }

  private async failUnrecoverableRecording(recordingId: string): Promise<boolean> {
    const current = await this.repository.findRecordingById(recordingId);
    if (current?.state !== "finalizing") return false;
    const now = new Date();
    const interruptedGraceElapsed = current.interrupted
      && now.getTime() - current.updatedAt.getTime() >= INTERRUPTED_RECORDING_STAGING_GRACE_MS;
    if (!interruptedGraceElapsed && current.expiresAt > now) return false;
    const failed = {
      ...current,
      state: "failed" as const,
      activeSessionKey: null,
      failureCode: current.failureCode ?? "recording_finalization_expired",
      revision: current.revision + 1,
      updatedAt: now,
    };
    if (!await this.repository.updateRecording(failed, current.revision)) return false;
    if (current.stagingObjectKey) await this.staging.delete(current.stagingObjectKey).catch(() => undefined);
    this.metrics?.incrementCounter("realtime_media_recordings_total", 1, { outcome: "failed" });
    return true;
  }

  async finalize(recordingId: string): Promise<boolean> {
    const recording = await this.repository.findRecordingById(recordingId);
    if (recording?.state !== "finalizing" || !recording.stagingObjectKey) return false;
    if (recording.mediaId) {
      await this.publishAndComplete(recording.id, recording.userId, recording.mediaId, recording.stagingObjectKey);
      return true;
    }
    const session = await this.repository.findSessionForUser(recording.sessionId, recording.userId);
    if (!session) throw new Error("realtime_media_recording_session_missing");
    const directory = await mkdtemp(path.join(os.tmpdir(), "gaia-realtime-media-"));
    const filePath = path.join(directory, "recording.mp4");
    try {
      const maximumBytes = this.config.getOptionalNumber("realtimeMedia.recordingMaximumBytes") ?? 1_073_741_824;
      const size = await withFinalizationStage(
        "realtime_media_recording_staging_download_failed",
        this.staging.downloadToFile(recording.stagingObjectKey, filePath, maximumBytes),
      );
      const [contentHash, metadata] = await Promise.all([
        sha256File(filePath),
        inspectMp4(filePath, this.config.getOptionalString("realtimeMedia.ffprobePath") || "ffprobe"),
      ]);
      const saved = await withFinalizationStage("realtime_media_recording_media_staging_failed", this.media.stageConnectedDeviceMediaFile({
        userId: recording.userId,
        deviceId: session.deviceId,
        sessionId: session.id,
        filePath,
        fileSize: size,
        contentHash,
        mimeType: "video/mp4",
        source: "realtime_recording",
        duration: metadata.durationSeconds,
        resolution: { width: metadata.width, height: metadata.height },
        metadata: { realtimeRecordingId: recording.id, realtimeSessionId: session.id },
      }));
      const current = await this.repository.findRecordingById(recording.id);
      if (current?.state !== "finalizing" || current.mediaId) {
        await this.media.discardStagedConnectedDeviceMedia(saved.mediaId, recording.userId);
        return false;
      }
      const fenced = await this.repository.updateRecording({
        ...current,
        mediaId: saved.mediaId,
        revision: current.revision + 1,
        updatedAt: new Date(),
      }, current.revision);
      if (!fenced) {
        await this.media.discardStagedConnectedDeviceMedia(saved.mediaId, recording.userId);
        return false;
      }
      this.metrics?.recordHistogram("realtime_media_recording_bytes", size);
      this.metrics?.recordHistogram("realtime_media_recording_finalization_latency_ms", Math.max(0, Date.now() - recording.updatedAt.getTime()));
      await this.publishAndComplete(recording.id, recording.userId, saved.mediaId, recording.stagingObjectKey);
      return true;
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }

  private async publishAndComplete(recordingId: string, userId: string, mediaId: string, objectKey: string): Promise<void> {
    await withFinalizationStage(
      "realtime_media_recording_media_publish_failed",
      this.media.publishStagedConnectedDeviceMedia(mediaId, userId),
    );
    const current = await this.repository.findRecordingById(recordingId);
    if (current?.state === "finalizing" && current.mediaId === mediaId) {
      await this.repository.updateRecording({ ...current, state: "ready", activeSessionKey: null, revision: current.revision + 1, updatedAt: new Date() }, current.revision);
      this.metrics?.incrementCounter("realtime_media_recordings_total", 1, { outcome: current.interrupted ? "ready_interrupted" : "ready" });
    }
    await this.staging.delete(objectKey).catch(() => undefined);
  }
}

async function sha256File(filePath: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

async function inspectMp4(filePath: string, ffprobePath: string): Promise<Mp4Metadata> {
  try {
    const { stdout } = await promisify(execFile)(ffprobePath, [
      "-v", "error",
      "-show_entries", "format=duration,format_name:stream=codec_type,width,height",
      "-of", "json",
      filePath,
    ], { encoding: "utf8", timeout: 15_000, maxBuffer: 64 * 1024, windowsHide: true });
    return parseFfprobeMp4Metadata(stdout);
  } catch {
    throw new Error("realtime_media_recording_mp4_invalid");
  }
}

export function parseFfprobeMp4Metadata(output: string): Mp4Metadata {
  const result = JSON.parse(output) as {
    format?: { duration?: string; format_name?: string };
    streams?: Array<{ codec_type?: string; width?: number; height?: number }>;
  };
  const video = result.streams?.find(stream => stream.codec_type === "video");
  const durationSeconds = Number(result.format?.duration);
  if (!result.format?.format_name?.split(",").includes("mp4")
    || !video
    || !Number.isFinite(durationSeconds)
    || durationSeconds <= 0
    || !Number.isInteger(video.width)
    || !Number.isInteger(video.height)
    || video.width! <= 0
    || video.height! <= 0) {
    throw new Error("realtime_media_recording_mp4_invalid");
  }
  return { durationSeconds, width: video.width!, height: video.height! };
}

function safeErrorDiagnostic(error: unknown): { category: string; causeType?: string; causeCode?: string } {
  const category = error instanceof Error && /^[A-Za-z0-9_.-]{1,80}$/.test(error.message)
    ? error.message
    : "finalization_failed";
  const cause = error instanceof Error ? error.cause : undefined;
  if (!cause || typeof cause !== "object") return { category };
  const candidate = cause as { name?: unknown; code?: unknown; details?: { code?: unknown } };
  const causeType = safeDiagnosticToken(candidate.name);
  const causeCode = safeDiagnosticToken(candidate.code) ?? safeDiagnosticToken(candidate.details?.code);
  return { category, ...(causeType ? { causeType } : {}), ...(causeCode ? { causeCode } : {}) };
}

async function withFinalizationStage<T>(category: string, operation: Promise<T>): Promise<T> {
  try {
    return await operation;
  } catch (cause) {
    throw new Error(category, { cause });
  }
}

function safeDiagnosticToken(value: unknown): string | undefined {
  return typeof value === "string" && /^[A-Za-z0-9_.-]{1,80}$/.test(value) ? value : undefined;
}

function isInterruptedStopStatus(status: RealtimeMediaProviderStopStatus): boolean {
  return status === "not_found" || status === "failed" || status === "aborted" || status === "limit_reached";
}
