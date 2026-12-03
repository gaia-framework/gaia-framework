import type { FunctionDeclaration, LiveServerContent, ThinkingLevel } from '@google/genai';

export interface ToolResponses {
  functionResponses: FunctionToolResponse[];
}

export interface FunctionToolResponse {
  id: string;
  name: string;
  response: object;
}

export interface FunctionToolCall {
  id: string;
  name: string;
  args: object;
}

export type ClientEvent =
 | SetupEvent
 | ToolCallResponseEvent
 | { realtimeInput: { text?: string; audio?: { data: string; mimeType: string }; audioStreamEnd?: boolean } };

export interface SetupEvent {
  setup: {
    model: string;
    generationConfig?: {
      responseModalities: string[];
      thinkingConfig?: { thinkingLevel: ThinkingLevel };
      translationConfig?: { targetLanguageCode: string };
      speechConfig?: {
        voiceConfig: {
          prebuiltVoiceConfig: {
            voiceName: string;
          }
        }
      }
    },
    systemInstruction?: { parts: { text: string }[] };
    tools?: Array<{ googleSearch: Record<string, never> } | { functionDeclarations: Array<FunctionDeclaration & { name: string }> }>;
    inputAudioTranscription?: Record<string, never>;
    outputAudioTranscription?: Record<string, never>;
    sessionResumption?: { handle?: string };
    contextWindowCompression?: { slidingWindow: Record<string, never> };
  };
}
export interface ToolCallResponseEvent {
  toolResponse: ToolResponses;
}

export type ServerEvent =
  | SetupCompleteEvent
  | ServerContentEvent
  | ToolCallEvent
  | ToolCallCancellationEvent;

export interface SetupCompleteEvent {
  setupComplete: object;
}

export interface ServerContentEvent {
  serverContent: LiveServerContent;
}

// Extended Thinking can finish a spoken segment while still working on the same interaction.
export function isGoogleTurnComplete(content: LiveServerContent, waitsForIdle: boolean): boolean {
  return content.turnComplete === true && (!waitsForIdle || content.interactionStatus === 'IDLE');
}

export interface ToolCallEvent {
  toolCall: {
    functionCalls: FunctionToolCall[]
  }
}

export interface ToolCallCancellationEvent {
  toolCallCancellation: {
    ids: string[]
  }
}

export type GoogleServerEnvelope = Partial<SetupCompleteEvent & ServerContentEvent & ToolCallEvent & ToolCallCancellationEvent> & {
  sessionResumptionUpdate?: { resumable?: boolean; newHandle?: string };
  goAway?: { timeLeft?: string };
  error?: unknown;
};
