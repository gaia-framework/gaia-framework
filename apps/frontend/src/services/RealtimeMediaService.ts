import type {
  GaiaFrameworkClient,
  RealtimeMediaAnalysis,
  RealtimeMediaCapabilities,
  RealtimeMediaRecording,
  RealtimeMediaSession,
  RealtimeMediaViewerGrant,
} from '@gaia-framework/browser-sdk';

export class RealtimeMediaService {
  constructor(private readonly client: GaiaFrameworkClient) {}

  capabilities(): Promise<RealtimeMediaCapabilities> { return this.client.realtimeMedia.capabilities(); }
  listSessions(): Promise<RealtimeMediaSession[]> { return this.client.realtimeMedia.listSessions(); }
  createSession(input: { deviceId: string; sourceId: string; profileId: string; idempotencyKey: string }): Promise<RealtimeMediaSession> { return this.client.realtimeMedia.createSession(input); }
  stopSession(id: string): Promise<RealtimeMediaSession> { return this.client.realtimeMedia.stopSession(id); }
  viewerGrant(id: string): Promise<RealtimeMediaViewerGrant> { return this.client.realtimeMedia.createViewerGrant(id); }
  startRecording(id: string): Promise<RealtimeMediaRecording> { return this.client.realtimeMedia.startRecording(id); }
  listRecordings(id: string): Promise<RealtimeMediaRecording[]> { return this.client.realtimeMedia.listRecordings(id); }
  getRecording(id: string): Promise<RealtimeMediaRecording> { return this.client.realtimeMedia.getRecording(id); }
  stopRecording(id: string): Promise<RealtimeMediaRecording> { return this.client.realtimeMedia.stopRecording(id); }
  captureSnapshot(id: string) { return this.client.realtimeMedia.captureSnapshot(id); }
  analyze(id: string, input: { prompt: string; frameCount?: number; retainEvidence?: boolean }): Promise<RealtimeMediaAnalysis> { return this.client.realtimeMedia.analyze(id, input); }
  listAnalyses(id: string): Promise<RealtimeMediaAnalysis[]> { return this.client.realtimeMedia.listAnalyses(id); }
  getAnalysis(id: string): Promise<RealtimeMediaAnalysis> { return this.client.realtimeMedia.getAnalysis(id); }
}
