export interface VoiceCallInput {
  conversationId: string;
  sessionId?: string;
  ready: boolean;
  sendText(text: string, imageMediaIds?: string[]): Promise<void>;
}

/** One call (including startup) owns capture, playback and composer routing in this window. */
class VoiceCallCoordinator {
  private current?: { owner: object; stop: () => void; conversationId?: string };
  private replay?: { owner: object; stop: () => void };
  private input?: VoiceCallInput;
  private readonly listeners = new Set<() => void>();
  getInput = () => this.input;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);

    return () => {
      this.listeners.delete(listener);
    };
  };

  setInput(owner: object, input?: VoiceCallInput, conversationId = input?.conversationId): void {
    if (this.current?.owner !== owner)
      return;

    this.current.conversationId = conversationId;
    this.input = input;
    this.publish();
  }

  // An admitted voice-only call can belong to a conversation even if it
  // doesn't accept text. A deletion revokes ownership in either case.
  conversationDeleted(conversationId: string): void {
    if (this.current?.conversationId === conversationId) this.current.stop();
  }

  private publish(): void {
    for (const listener of this.listeners)
      listener();
  }

  acquire(owner: object, stop: () => void): void {
    if (this.current?.owner === owner)
      return;

    const previous = this.current;
    this.current = { owner, stop };
    this.input = undefined;
    this.publish();
    const replay = this.replay;
    this.replay = undefined;
    replay?.stop();
    previous?.stop();
  }

  release(owner: object): void {
    if (this.current?.owner === owner) {
      this.current = undefined;
      this.input = undefined;
      this.publish();
    }
  }

  playRecording(owner: object, stop: () => void): boolean {
    if (this.current)
      return false;

    const previous = this.replay;
    this.replay = { owner, stop };

    if (previous?.owner !== owner)
      previous?.stop();

    return true;
  }

  stopRecording(owner: object): void {
    if (this.replay?.owner === owner)
      this.replay = undefined;
  }
}

export const voiceCallCoordinator = new VoiceCallCoordinator();
