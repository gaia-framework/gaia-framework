import { Behavior, ThinkingLevel } from '@google/genai';
import type { RealtimeModelInfo } from '../../../../../../domain/models/speech/RealtimeProviderInfo.js';

export const GOOGLE_DEFAULT_REALTIME_MODEL = 'gemini-4-live';

export interface GoogleRealtimeModel extends RealtimeModelInfo {
  functionBehavior: Behavior;
  thinkingLevel?: ThinkingLevel;
  waitsForIdle: boolean;
}

export const googleRealtimeModels: readonly GoogleRealtimeModel[] = [
  {
    id: GOOGLE_DEFAULT_REALTIME_MODEL,
    displayName: 'Gemini 4 Live',
    functionBehavior: Behavior.BLOCKING,
    waitsForIdle: false,
  },
  {
    id: 'gemini-3.8-live',
    displayName: 'Gemini 3.8 Live',
    functionBehavior: Behavior.BLOCKING,
    waitsForIdle: false,
  },
  {
    id: 'gemini-3.8-live-extended-thinking',
    displayName: 'Gemini 3.8 Live Extended Thinking',
    functionBehavior: Behavior.NON_BLOCKING,
    thinkingLevel: ThinkingLevel.LOW,
    waitsForIdle: true,
  },
];

// Vertex publishes its own model versions and preview identifiers.
export const vertexRealtimeModels: readonly GoogleRealtimeModel[] = [
  { id: 'gemini-3.8-live', displayName: 'Gemini 3.8 Live', functionBehavior: Behavior.BLOCKING, waitsForIdle: false },
];

export const GOOGLE_REALTIME_VOICES = [
  { id: 'Zephyr', displayName: 'Zephyr', tone: 'Bright' },
  { id: 'Puck', displayName: 'Puck', tone: 'Upbeat' },
  { id: 'Charon', displayName: 'Charon', tone: 'Informative' },
  { id: 'Kore', displayName: 'Kore', tone: 'Firm' },
  { id: 'Fenrir', displayName: 'Fenrir', tone: 'Excitable' },
  { id: 'Leda', displayName: 'Leda', tone: 'Youthful' },
  { id: 'Orus', displayName: 'Orus', tone: 'Firm' },
  { id: 'Aoede', displayName: 'Aoede', tone: 'Breezy' },
  { id: 'Callirrhoe', displayName: 'Callirrhoe', tone: 'Easy-going' },
  { id: 'Autonoe', displayName: 'Autonoe', tone: 'Bright' },
  { id: 'Enceladus', displayName: 'Enceladus', tone: 'Breathy' },
  { id: 'Iapetus', displayName: 'Iapetus', tone: 'Clear' },
  { id: 'Umbriel', displayName: 'Umbriel', tone: 'Easy-going' },
  { id: 'Algieba', displayName: 'Algieba', tone: 'Smooth' },
  { id: 'Despina', displayName: 'Despina', tone: 'Smooth' },
  { id: 'Erinome', displayName: 'Erinome', tone: 'Clear' },
  { id: 'Algenib', displayName: 'Algenib', tone: 'Gravelly' },
  { id: 'Rasalgethi', displayName: 'Rasalgethi', tone: 'Informative' },
  { id: 'Laomedeia', displayName: 'Laomedeia', tone: 'Upbeat' },
  { id: 'Achernar', displayName: 'Achernar', tone: 'Soft' },
  { id: 'Alnilam', displayName: 'Alnilam', tone: 'Firm' },
  { id: 'Schedar', displayName: 'Schedar', tone: 'Even' },
  { id: 'Gacrux', displayName: 'Gacrux', tone: 'Mature' },
  { id: 'Pulcherrima', displayName: 'Pulcherrima', tone: 'Forward' },
  { id: 'Achird', displayName: 'Achird', tone: 'Friendly' },
  { id: 'Zubenelgenubi', displayName: 'Zubenelgenubi', tone: 'Casual' },
  { id: 'Vindemiatrix', displayName: 'Vindemiatrix', tone: 'Gentle' },
  { id: 'Sadachbia', displayName: 'Sadachbia', tone: 'Lively' },
  { id: 'Sadaltager', displayName: 'Sadaltager', tone: 'Knowledgeable' },
  { id: 'Sulafat', displayName: 'Sulafat', tone: 'Warm' },
] as const;
