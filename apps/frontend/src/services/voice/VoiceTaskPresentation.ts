/** A result shown in an open call's task card is not repeated in the conversation behind it. */
class VoiceTaskPresentation {
  private readonly owners = new Map<object, string>();
  private readonly listeners = new Set<() => void>();
  private ids: ReadonlySet<string> = new Set();

  getSnapshot = () => this.ids;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);

    return () => {
      this.listeners.delete(listener);
    };
  };

  present(owner: object, messageId: string): () => void {
    this.owners.set(owner, messageId);
    this.publish();

    return () => {
      if (this.owners.delete(owner))
        this.publish();
    };
  }

  private publish(): void {
    this.ids = new Set(this.owners.values());

    for (const listener of this.listeners)
      listener();
  }
}

export const voiceTaskPresentation = new VoiceTaskPresentation();
