const time = '2026-10-23T12:00:00.000Z';
export const realtimeMediaSessionExample = {
  id: 'media-session-example',
  userId: 'user-example',
  deviceId: 'device-example',
  sourceId: 'camera',
  profileId: '720p15',
  transport: 'mqtt',
  state: 'live',
  revision: 1,
  provider: 'livekit',
  leaseExpiresAt: '2026-10-23T12:01:00.000Z',
  maximumEndsAt: '2026-10-23T12:30:00.000Z',
  createdAt: time,
  updatedAt: time,
};
const recording = {
  id: 'recording-example',
  userId: 'user-example',
  sessionId: 'media-session-example',
  state: 'recording',
  revision: 1,
  interrupted: false,
  expiresAt: '2026-10-24T12:00:00.000Z',
  createdAt: time,
  updatedAt: time,
};
const analysis = {
  id: 'analysis-example',
  userId: 'user-example',
  sessionId: 'media-session-example',
  state: 'queued',
  prompt: 'Describe the activity.',
  frameCount: 1,
  retainEvidence: false,
  createdAt: time,
  updatedAt: time,
};
export const realtimeMediaSuccessExamples: Record<string, unknown> = {
  acceptLivekitWebhook: { accepted: true },
  getRealtimeMediaCapabilities: { enabled: true, ready: true, provider: 'livekit', visionEnabled: true },
  listRealtimeMediaSessions: { sessions: [realtimeMediaSessionExample] },
  createRealtimeMediaSession: realtimeMediaSessionExample,
  getRealtimeMediaSession: realtimeMediaSessionExample,
  stopRealtimeMediaSession: { ...realtimeMediaSessionExample, state: 'stopping', revision: 2 },
  createRealtimeMediaViewerGrant: {
    websocketUrl: 'wss://media.example.test',
    token: 'example-viewer-token-not-valid',
    expiresAt: '2026-10-23T12:02:00.000Z',
  },
  listRealtimeMediaRecordings: { recordings: [recording] },
  startRealtimeMediaRecording: recording,
  getRealtimeMediaRecording: recording,
  stopRealtimeMediaRecording: { ...recording, state: 'finalizing', revision: 2 },
  captureRealtimeMediaSnapshot: {
    mediaId: 'snapshot-example',
    mimeType: 'image/jpeg',
    fileSize: 2048,
    width: 1280,
    height: 720,
  },
  listRealtimeMediaAnalyses: { analyses: [analysis] },
  analyzeRealtimeMediaSession: analysis,
  getRealtimeMediaAnalysis: analysis,
};
export const realtimeMediaRequestExamples: Record<string, unknown> = {
  startRealtimeMediaRecording: { durationSeconds: 60 },
};
