import { defaultImageEditLimits, imageEditSizes } from '../../../../../../../domain/models/images/ImageEditing.js';

const time = '2026-10-23T12:00:00.000Z';
export const mediaExample = {
  id: 'media-example',
  type: 'image',
  mimeType: 'image/png',
  fileName: 'forest.png',
  signedUrl: 'https://gaia.example.test/api/v1/media/content/example-capability',
  signedUrlExpiresAt: '2026-10-23T13:00:00.000Z',
  fileSize: 2048,
  origin: 'generated',
  status: 'ready',
  createdAt: time,
  updatedAt: time,
};
const sessionExample = {
  sessionId: 'voice-example',
  conversationId: 'conversation-example',
  modelId: 'openai/realtime',
  voice: 'alloy',
  status: 'active',
  startedAt: 1792756800000,
  updatedAt: 1792756800000,
  recordingStatus: 'active',
};
const requestExample = {
  id: 'request-example',
  revision: 1,
  state: 'awaiting_clarification',
  summary: 'Choose the city.',
  question: { id: 'question-example', text: 'Which city?' },
};
export const mediaSuccessExamples: Record<string, unknown> = {
  listMedia: { items: [mediaExample], nextCursor: null },
  beginMediaUpload: { uploadId: 'a'.repeat(64), missingParts: [0] },
  completeMediaUpload: {
    ...mediaExample, type: 'audio', mimeType: 'audio/wav', fileName: 'harbor.wav', origin: 'uploaded', listedAt: time,
  },
  uploadMediaVideo: {
    ...mediaExample, type: 'video', mimeType: 'video/mp4', fileName: 'harbor.mp4',
    origin: 'uploaded', listedAt: time, fileSize: 27957705, duration: 1800,
    resolution: { width: 1280, height: 720 },
  },
  uploadMediaImage: { ...mediaExample, origin: 'uploaded', listedAt: time },
  getMedia: mediaExample,
  addMediaToLibrary: mediaExample,
  removeMediaFromLibrary: mediaExample,
  downloadMediaImage: 'PNG image bytes',
  downloadMediaAudio: 'RIFF audio bytes',
  getSignedMediaContent: 'Stored media bytes',
  synthesizeSpeech: 'RIFF audio bytes',
  getRealtimeTranslationCapabilities: {
    providers: [{
      id: 'google', configured: true, models: [{ id: 'gemini-4-live-translate', label: 'Gemini 4 Live Translate' }],
      targetLanguages: [{ code: 'es', label: 'Spanish' }], supportsNoiseReduction: false,
    }],
  },
  getTranscriptionCapabilities: {
    providers: [
      {
        id: 'openai',
        configured: true,
        access: 'unverified',
        models: [
          {
            id: 'openai/transcribe',
            providerModel: 'gpt-4o-transcribe',
            displayName: 'Transcribe',
            modes: ['file', 'file-stream'],
            settings: ['prompt', 'languages'],
            formats: ['audio/wav'],
          },
        ],
      },
    ],
    defaults: { file: 'openai/transcribe' },
    limits: { sessionMs: 900000, idleMs: 120000, finalizationMs: 30000, maxFrameBytes: 262144 },
  },
  recognizeSpeech: { text: 'Hello.' },
  listSpeechVoices: {
    platforms: [{
      name: 'google',
      voices: [{ name: 'Kore', gender: 'Unknown', language: 'Multilingual', metatadata: { multilingual: true } }],
    }],
  },
  getVoiceCloningCapabilities: { available: false, provider: 'elevenlabs', reason: 'Voice cloning is disabled on this server.' },
  listOwnedSpeechVoices: { voices: [{ id: 'voice-custom-example', userId: 'user-example', provider: 'elevenlabs',
    externalVoiceId: 'provider-voice-example', name: 'Narrator', createdAt: time }] },
  cloneSpeechVoice: {
    id: 'voice-custom-example',
    userId: 'user-example',
    provider: 'elevenlabs',
    externalVoiceId: 'provider-voice-example',
    name: 'Narrator',
    createdAt: time,
  },
  generateImages: { images: [mediaExample.signedUrl], media: [mediaExample] },
  createImageLayerDocument: {
    svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><g id="lamp"><circle cx="32" cy="32" r="12" fill="gold"/></g></svg>',
  },
  getImageEditCapabilities: {
    enabled: true,
    defaultModel: 'bfl/flux-3.1-image',
    models: [
      {
        id: 'bfl/flux-3.1-image',
        provider: 'bfl',
        displayName: 'FLUX 3.1 Image',
        sizes: imageEditSizes,
        sizeBehavior: 'dimensions',
        inputFormats: ['image/jpeg', 'image/png', 'image/webp'],
        maxInputImages: 4,
        maxOutputImages: 1,
        supportsMask: true,
        capabilities: { outputFormats: ['jpeg', 'png'], customSize: {
          multiple: 1, maxEdge: 11600, minPixels: 250000, maxPixels: 16822272, maxAspectRatio: 8,
        } },
      },
    ],
    limits: defaultImageEditLimits,
  },
  uploadImageEditMask: { mediaId: 'media-edit-mask-example' },
  editImages: {
    operationId: 'image-edit-example',
    model: 'bfl/flux-3.1-image',
    images: [{ type: 'image', mediaId: 'media-edited-example' }],
  },
  listMusicModels: {
    models: [{
      id: 'google/lyria-4', displayName: 'Lyria 4', type: 'music', provider: 'google', providerModel: 'lyria-4',
      capabilities: {
        formats: ['mp3', 'wav'], audioReference: true, editing: true,
        minReferenceSeconds: 3, maxReferenceSeconds: 307, maxReferenceBytes: 67108864, uploadPartBytes: 8388608,
      },
    }],
    defaultModel: 'google/lyria-4',
  },
  generateMusic: {
    media: [{
      ...mediaExample, id: 'media-song-example', type: 'audio', mimeType: 'audio/mpeg', fileName: 'waltz.mp3',
      generationModel: 'google/lyria-4', duration: 60, metadata: {
        music: true, editable: true, songTitle: 'Moonlit Waltz', songText: 'Intro [0:00]\nSoft piano over upright bass.',
      },
    }],
    completionNotified: true,
  },
  generateVideo: {
    videos: ['https://gaia.example.test/api/v1/media/content/video-capability'],
    media: [{ ...mediaExample, id: 'media-video-example', type: 'video', mimeType: 'video/mp4', fileName: 'sunrise.mp4', signedUrl: 'https://gaia.example.test/api/v1/media/content/video-capability' }],
  },
  listRealtimeProviders: {
    providers: [
      {
        name: 'openai',
        enabled: true,
        defaultModel: 'realtime',
        models: [{ id: 'realtime', displayName: 'Realtime' }],
        defaultVoice: 'alloy',
        voices: [{ id: 'alloy', displayName: 'Alloy' }],
      },
    ],
  },
  createRealtimeSession: 'example-ephemeral-secret',
  exchangeRealtimeSdp: 'v=0\r\ns=GAIA WebRTC answer\r\n',
  listVoiceModels: {
    protocolVersions: [1],
    models: [
      {
        id: 'openai:gpt-live-1.1',
        displayName: 'GPT-Live-1.1',
        provider: 'openai',
        providerModel: 'gpt-live-1.1',
        runtime: 'live',
        protocolVersion: 1,
        websocketRoute: '/live',
        voices: [{ id: 'marin', displayName: 'Marin' }, { id: 'compas', displayName: 'Compás' }],
        defaultVoice: 'marin',
        audio: { encoding: 'pcm16le', sampleRate: 24000, channels: 1 },
        capabilities: {
          continuousAudio: true,
          delegatedWork: true,
          textContext: true,
          assistantRecording: true,
          fullCallRecording: true,
        },
        availability: { configured: true, access: 'unverified' },
      },
    ],
  },
  listVoiceSessions: { sessions: [sessionExample] },
  getVoiceSession: {
    session: {
      ...sessionExample,
      epoch: 1,
      generation: 1,
      contextRevision: 0,
      leaseExpiresAt: 1792756830000,
      usageComplete: false,
      supportsSubagents: true,
    },
    entries: [{
      id: 'entry-example', messageId: 'message-example', messageSequence: 4,
      sessionId: sessionExample.sessionId, epoch: 1, speaker: 'assistant', index: 1,
      revision: 2, text: 'One taco.', startMs: 2400, endMs: 3100, partial: false,
    }],
    recordings: [],
    tasks: [{ taskId: 'cart-edit', runId: 'run-example', status: 'completed', contextRevision: 2 }],
    receipts: [{ resourceId: 'cart', revision: 2, confirmation: 'One taco.' }],
    pendingRequests: [requestExample],
  },
  getVoiceRecordings: { status: 'active', recordings: [] },
  getVoiceEntryReplay: {
    sessionId: 'voice-example',
    entryId: 'entry-example',
    scope: 'message',
    revision: 1,
    status: 'preparing',
  },
  exportVoiceRecordings: 'PK ZIP archive bytes',
  uploadVoiceImage: { mediaId: 'media-shared-example' },
  decideVoiceCompanion: { gesture: 'compare', face: 'Scanning', mood: 'curious', delivery: 'natural', style: 'balanced' },
  answerVoiceTaskClarification: { status: 'accepted' },
  answerVoiceRequestClarification: {
    status: 'accepted',
    request: { ...requestExample, state: 'collecting', revision: 2 },
  },
  cancelVoiceRequest: { status: 'accepted', request: { ...requestExample, state: 'cancelled', revision: 2 } },
};
export const mediaRequestExamples: Record<string, unknown> = {
  beginMediaUpload: { fileName: 'harbor.wav', mimeType: 'audio/wav', size: 144000, partHashes: ['b'.repeat(64)] },
  putMediaUploadPart: '(raw recording bytes)',
  uploadMediaVideo: { video: '(harbor.mp4 video file)' },
  uploadMediaImage: { image: '(forest.png image file)' },
  uploadImageEditMask: {
    maskSourceMediaId: 'media-one-pixel-example',
    dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAACklEQVQImWP4DwABAQEADeY2wwAAAABJRU5ErkJggg==',
  },
  recognizeSpeech: { file: '(WAV audio file)', languages: '["en"]', stream: 'false' },
  cloneSpeechVoice: {
    description: 'Warm narration voice',
    name: 'Narrator',
    files: ['(WAV audio sample)'],
    labels: '{"accent":"american"}',
    provider: 'elevenlabs',
  },
  createRealtimeSession: { model: 'realtime', voice: 'alloy', instructions: 'Answer concisely.' },
  exchangeRealtimeSdp: { offer: 'v=0\r\ns=GAIA WebRTC offer\r\n', voice: 'alloy' },
  answerVoiceTaskClarification: { holdId: 'hold-example', commandId: 'command-example', text: 'New York.' },
  answerVoiceRequestClarification: {
    commandId: 'command-example',
    expectedRevision: 1,
    questionId: 'question-example',
    text: 'New York.',
  },
  cancelVoiceRequest: { commandId: 'command-example', expectedRevision: 1 },
};
