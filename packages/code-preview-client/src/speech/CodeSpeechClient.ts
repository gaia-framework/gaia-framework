export type VoiceOption = {
  provider: string;
  model: string;
  label: string;
  defaultVoice: string;
  textInput?: boolean;
  voices: { id: string; label: string }[];
};
export type VoiceChoice = { provider: string; model: string; voice: string };
export type SpeechOptions = { account?: string; tts: VoiceOption[]; calls: VoiceOption[] };
export type VoiceTarget = {
  targetId: string;
  model: string;
  reasoningEffort?: string | null;
  permissions?: { debug: boolean; autoApprove: boolean };
  expectedBase?: string;
  projectId?: string;
};
export type SpeechClip = { audio: string; mimeType: string; parts: number };
export type CallLine = {
  callId?: string;
  kind?: 'status' | 'speech';
  speaker: 'assistant' | 'user';
  text: string;
  id: string;
  clip?: boolean;
  at: string;
};
export type CallEvent =
  | ({ type: 'transcript' } & CallLine)
  | { type: 'audio'; pcm: string }
  | { type: 'interrupted' }
  | { type: 'error'; message: string };
type CallBatch = { ready: boolean; closed: boolean; events: CallEvent[]; sessionId?: string };
type Read = <T>(path: string, body?: object, options?: { signal?: AbortSignal }) => Promise<T>;

export class CodeSpeechClient {
  private readonly read: Read;

  constructor(read: Read) {
    this.read = read;
  }

  options(signal?: AbortSignal) {
    return this.read<SpeechOptions>('/code/speech', undefined, { signal });
  }

  synthesize(sessionId: string, turn: number, part: number, choice: VoiceChoice, signal: AbortSignal) {
    return this.read<SpeechClip>('/code/speech/read', { sessionId, turn, part, ...choice }, { signal });
  }

  start(target: { sessionId: string } | { newTask: VoiceTarget }, choice: VoiceChoice) {
    return this.read<{ id: string }>('/code/voice/start', { ...target, ...choice, delegate: true });
  }

  exchange(frame: { id: string; sequence: number; pcm?: string; text?: string }, signal: AbortSignal) {
    return this.read<CallBatch>('/code/voice/exchange', frame, { signal });
  }

  stop(id: string) {
    return this.read<{ closed: boolean }>('/code/voice/stop', { id });
  }

  history(session: string, signal: AbortSignal, position?: { before: string } | { after: string }) {
    const query = new URLSearchParams({ sessionId: session, limit: '80', ...position });
    return this.read<{ messages: CallLine[]; before?: string; after?: string }>(
      '/code/voice/history?' + query,
      undefined,
      { signal },
    );
  }

  replay(sessionId: string, id: string, signal: AbortSignal) {
    return this.read<SpeechClip>('/code/voice/replay', { sessionId, id }, { signal });
  }
}
