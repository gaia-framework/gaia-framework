export interface RealtimeMediaProvisionedSession {
  roomId: string;
  ingressId: string;
  publisherParticipantId: string;
  whipUrl: string;
  whipToken: string;
  grantExpiresAt: Date;
}

export interface RealtimeMediaViewerGrant {
  websocketUrl: string;
  token: string;
  expiresAt: Date;
}

export interface RealtimeMediaProvisionSessionInput {
  sessionId: string;
  deviceId: string;
  sourceId: string;
  expiresAt: Date;
}

export interface RealtimeMediaDeleteSessionInput {
  roomId: string;
  ingressId: string;
}

export interface RealtimeMediaViewerGrantInput {
  roomId: string;
  userId: string;
  sessionId: string;
  ttlSeconds: number;
}

export interface RealtimeMediaStartRecordingInput {
  roomId: string;
  participantId: string;
  recordingId: string;
  objectKey: string;
  sourceWidth?: number;
  sourceHeight?: number;
  framesPerSecond?: number;
  bitrateBps?: number;
}

export interface RealtimeMediaCaptureFrameInput {
  roomId: string;
  participantId: string;
  captureId: string;
  sourceWidth?: number;
  sourceHeight?: number;
}

export interface RealtimeMediaReconcileSessionInput {
  roomId: string;
  ingressId: string;
  participantId: string;
}

export type RealtimeMediaProviderEgressStatus =
  | "complete"
  | "failed"
  | "aborted"
  | "limit_reached"
  | "other";

export type RealtimeMediaProviderStopStatus =
  | "stop_requested"
  | "not_found"
  | Exclude<RealtimeMediaProviderEgressStatus, "other">;

export interface RealtimeMediaProvider {
  readiness(): Promise<{ ready: boolean; reason?: string }>;
  provisionSession(input: RealtimeMediaProvisionSessionInput): Promise<RealtimeMediaProvisionedSession>;
  deleteSession(input: RealtimeMediaDeleteSessionInput): Promise<void>;
  createViewerGrant(input: RealtimeMediaViewerGrantInput): Promise<RealtimeMediaViewerGrant>;
  startRecording(input: RealtimeMediaStartRecordingInput): Promise<{ egressId: string }>;
  stopRecording(egressId: string): Promise<{ status: RealtimeMediaProviderStopStatus }>;
  stopEgress(egressId: string): Promise<void>;
  captureFrame(input: RealtimeMediaCaptureFrameInput): Promise<{ egressId: string; objectKey: string }>;
  reconcileSession(input: RealtimeMediaReconcileSessionInput): Promise<{ publisherConnected: boolean }>;
  verifyWebhook(rawBody: string, authorization?: string): Promise<{ id: string; type: string; occurredAt: Date; ingressId?: string; egressId?: string; roomId?: string; participantId?: string; status?: RealtimeMediaProviderEgressStatus }>;
}
