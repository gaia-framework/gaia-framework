import type { RealtimeMediaAnalysis, RealtimeMediaRecording, RealtimeMediaSession } from "../../domain/entities/RealtimeMedia.js";
import type { RealtimeMediaViewerGrant } from "../ports/RealtimeMediaProvider.js";
import type { RealtimeMediaRuleEffectHandler } from "../../../../shared/application/services/media/RealtimeMediaRuleEffectBridge.js";

export interface RealtimeMediaAppService extends RealtimeMediaRuleEffectHandler {
  capabilities(): Promise<{ enabled: boolean; ready: boolean; provider: "livekit"; visionEnabled: boolean; reason?: string }>;
  createSession(userId: string, input: { deviceId: string; sourceId: string; profileId: string; idempotencyKey: string; maximumSeconds?: number }): Promise<RealtimeMediaSession>;
  listSessions(userId: string, limit?: number): Promise<RealtimeMediaSession[]>;
  getSession(userId: string, sessionId: string): Promise<RealtimeMediaSession>;
  stopSession(userId: string, sessionId: string): Promise<RealtimeMediaSession>;
  createViewerGrant(userId: string, sessionId: string): Promise<RealtimeMediaViewerGrant>;
  startRecording(userId: string, sessionId: string, input?: { durationSeconds?: number; idempotencyKey?: string }): Promise<RealtimeMediaRecording>;
  listRecordings(userId: string, sessionId: string, limit?: number): Promise<RealtimeMediaRecording[]>;
  getRecording(userId: string, recordingId: string): Promise<RealtimeMediaRecording>;
  stopRecording(userId: string, recordingId: string): Promise<RealtimeMediaRecording>;
  requestAnalysis(userId: string, sessionId: string, input: { prompt: string; frameCount?: number; retainEvidence?: boolean; idempotencyKey?: string }): Promise<RealtimeMediaAnalysis>;
  listAnalyses(userId: string, sessionId: string, limit?: number): Promise<RealtimeMediaAnalysis[]>;
  getAnalysis(userId: string, analysisId: string): Promise<RealtimeMediaAnalysis>;
  captureSnapshot(userId: string, sessionId: string, input?: { idempotencyKey?: string }): Promise<{ mediaId: string; mimeType: string; fileSize: number; width: number; height: number }>;
  processAnalyses(limit?: number): Promise<{ started: number; completed: number; failed: number }>;
  acceptWebhook(rawBody: string, authorization?: string): Promise<void>;
  expireSessions(now?: Date, limit?: number): Promise<number>;
  maintainSessionLeases(now?: Date, limit?: number): Promise<{ renewed: number; expired: number }>;
  maintainBackgroundWork(now?: Date, limit?: number): Promise<{ recordingsExpired: number; finalized: number; providerCleanups: number; analyses: { started: number; completed: number; failed: number } }>;
  maintainSessions(now?: Date, limit?: number): Promise<{ renewed: number; expired: number; recordingsExpired: number; finalized: number; providerCleanups: number; analyses: { started: number; completed: number; failed: number } }>;
}
