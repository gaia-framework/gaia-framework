interface Preview {
  id: string;
  speaker: 'user' | 'assistant';
  text: string;
}

/** Display-only snapshots for this connection. They never become messages or tool inputs. */
export class VoiceCaptionPreviews {
  private readonly listeners = new Set<() => void>();
  private rows: readonly Preview[] = [];

  getSnapshot = () => this.rows;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  update({ id, speaker, text }: Record<string, unknown>): void {
    if (typeof id !== 'string' || !id || id.length > 128 || typeof text !== 'string' || text.length > 65_536
      || (speaker !== 'user' && speaker !== 'assistant')) return;

    const current = this.rows.find(row => row.speaker === speaker);
    if (!text.trim()) {
      // A delayed final for the previous turn must not erase a new turn.
      if (current?.id === id) this.clear(speaker);
      return;
    }

    if (current?.id === id && current.text === text) return;

    const next: Preview = { id, speaker, text };
    this.publish(current?.id === id
      ? this.rows.map(row => row === current ? next : row)
      : [...this.rows.filter(row => row !== current), next]);
  }

  clear(speaker?: Preview['speaker']): void {
    if (!this.rows.length) return;
    const remaining = speaker ? this.rows.filter(row => row.speaker !== speaker) : [];
    if (remaining.length !== this.rows.length) this.publish(remaining);
  }

  private publish(rows: readonly Preview[]): void {
    this.rows = rows;
    for (const listener of this.listeners) listener();
  }
}
