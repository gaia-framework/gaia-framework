// Some providers send audio before response.created, or omit it entirely on
// a tool-only turn. Track each response independently for the connection.
export class RealtimeResponsePlayback {
  private readonly active = new Map<string, boolean>();
  private readonly finishing = new Set<string>();
  private readonly recent = new Set<string>();

  observe(id: string): boolean {
    if (!id) return true;
    if (this.finishing.has(id) || this.recent.has(id)) return false;
    if (!this.active.has(id)) this.active.set(id, true);
    return this.canContinue(id);
  }

  interrupt(): void {
    for (const id of this.active.keys()) this.active.set(id, false);
  }

  // Claim before emitting events or awaiting a tool. An interrupted response
  // may still have a valid result to save, but must not start another reply.
  beginCompletion(id: string): boolean {
    if (!id) return true;
    if (this.finishing.has(id) || this.recent.has(id)) return false;
    if (!this.active.has(id)) this.active.set(id, true);
    this.finishing.add(id);
    return true;
  }

  canContinue(id: string): boolean {
    return this.active.get(id) === true;
  }

  finish(id: string): void {
    if (!id) return;
    this.active.delete(id);
    this.finishing.delete(id);
    this.recent.add(id);
    // Bound the replay window on long calls without evicting in-flight tools.
    if (this.recent.size > 256) {
      const oldest = this.recent.values().next().value;
      if (oldest !== undefined) this.recent.delete(oldest);
    }
  }
}
