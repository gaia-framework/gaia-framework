import type { RealtimeModelInfo } from '../../../../../../domain/models/speech/RealtimeProviderInfo.js';

export const XAI_VOICE_3 = 'grok-voice-3.0';

export const xaiRealtimeModels: readonly RealtimeModelInfo[] = [
  { id: 'grok-voice-think-fast-1.0', displayName: 'Grok Voice Think Fast 1.0' },
  { id: 'grok-voice-fast-1.0', displayName: 'Grok Voice Fast 1.0' },
  { id: XAI_VOICE_3, displayName: 'Grok Voice 3.0' },
];

export const XAI_REALTIME_VOICES = [
  {
    id: 'eve',
    displayName: 'Eve',
    type: 'Female',
    tone: 'Energetic, upbeat',
    description: 'Default voice, engaging and enthusiastic',
  },
  {
    id: 'ara',
    displayName: 'Ara',
    type: 'Female',
    tone: 'Warm, friendly',
    description: 'Balanced and conversational',
  },
  {
    id: 'rex',
    displayName: 'Rex',
    type: 'Male',
    tone: 'Confident, clear',
    description: 'Professional and articulate, ideal for business applications',
  },
  {
    id: 'sal',
    displayName: 'Sal',
    type: 'Neutral',
    tone: 'Smooth, balanced',
    description: 'Versatile voice suitable for various contexts',
  },
  {
    id: 'leo',
    displayName: 'Leo',
    type: 'Male',
    tone: 'Authoritative, strong',
    description: 'Decisive and commanding, suitable for instructional content',
  },
] as const;
