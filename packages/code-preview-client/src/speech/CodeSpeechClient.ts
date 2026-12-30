export type VoiceOption = {
  provider: string;
  model: string;
  label: string;
  defaultVoice: string;
  textInput?: boolean;
  voices: { id: string; label: string }[];
};
export type VoiceChoice = { provider: string; model: string; voice: string };
export type SpeechOptions = {
  account?: string;
  tts: VoiceOption[];
  calls: VoiceOption[];
  historyEnabled?: boolean;
};

export type VoiceTarget = {
  delegation?: 'standard' | 'team';
  agentEdits?: boolean;
  agentWorkspace?: 'shared' | 'isolated';
  targetId: string;
  model: string;
  reasoningEffort?: string | null;
  permissions?: { debug: boolean; autoApprove: boolean };
  expectedBase?: string;
  branchName?: string;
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
  private transition: Promise<void> = Promise.resolve();

  constructor(read: Read) {
    this.read = read;
  }

  options(signal?: AbortSignal) {
    return this.read<SpeechOptions>('/code/speech', undefined, { signal });
  }

  synthesize(sessionId: string, turn: number, part: number, choice: VoiceChoice, signal: AbortSignal) {
    return this.read<SpeechClip>('/code/speech/read', { sessionId, turn, part, ...choice }, { signal });
  }

  // A paired client owns one call. Only setup and teardown share this queue.
  // Microphone frames and playback must never wait behind a history request.
  private serialize<T>(run: () => Promise<T>) {
    const result = this.transition.then(run);
    this.transition = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  start(target: { sessionId: string } | { newTask: VoiceTarget }, choice: VoiceChoice, signal?: AbortSignal) {
    return this.serialize(async () => {
      signal?.throwIfAborted();
      // Let a dispatched start return its handle even if the caller hangs up.
      // Otherwise the abandoned call can block a rapid redial.
      const result = await this.read<{ id: string }>(
        '/code/voice/start',
        { ...target, ...choice, delegate: true },
        { signal: AbortSignal.timeout(30_000) },
      );
      if (signal?.aborted) {
        await this.end(result.id).catch(() => undefined);
        signal.throwIfAborted();
      }
      return result;
    });
  }

  exchange(frame: { id: string; sequence: number; pcm?: string; text?: string }, signal: AbortSignal) {
    return this.read<CallBatch>('/code/voice/exchange', frame, { signal });
  }

  stop(id: string) {
    return this.serialize(() => this.end(id));
  }

  private end(id: string) {
    return this.read<{ closed: boolean }>(
      '/code/voice/stop',
      { id },
      { signal: AbortSignal.timeout(10_000) },
    );
  }

  async history(session: string, signal: AbortSignal, position?: { before: string } | { after: string }) {
    // The server can save the final transcript and recording during stop.
    await this.transition;
    signal.throwIfAborted();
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
