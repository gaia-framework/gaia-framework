import type { VoiceTranscriptEntry, VoiceTranscriptFragment } from '../../models/voice/VoiceSession.js';

/** Temporal grouping is presentation, never a provider turn or a task boundary. */
export class VoiceTranscriptProjection {
  private readonly fragments = new Map<string, VoiceTranscriptFragment[]>();
  private readonly seen = new Set<string>();
  private readonly entries: VoiceTranscriptEntry[] = [];
  private assistantMessageFloor = 0;

  constructor(private readonly createId: () => string, private readonly gapMs = 1_500, private readonly entryOffset = 0) {}

  append(fragment: VoiceTranscriptFragment): VoiceTranscriptEntry | undefined {
    const identity = `${fragment.epoch}:${fragment.id}`;

    if (this.seen.has(identity))
      return undefined;

    this.seen.add(identity);
    let entry = this.findEntry(fragment);

    if (!entry) {
      entry = {
        id: this.createId(),
        messageId: this.createId(),
        sessionId: fragment.sessionId,
        epoch: fragment.epoch,
        speaker: fragment.speaker,
        index: this.entryOffset + this.entries.length,
        revision: 0,
        text: '',
        startMs: fragment.startMs,
        endMs: fragment.endMs,
        partial: true
      };
      this.entries.push(entry);
      this.fragments.set(entry.id, []);
    }

    const parts = this.fragments.get(entry.id)!;
    parts.push(fragment);
    // Provider timestamps select the row; text must retain provider delivery order.
    parts.sort((a, b) => a.sequence - b.sequence);
    entry.text = parts.map(part => part.text).join('');
    entry.startMs = Math.min(entry.startMs, fragment.startMs);
    entry.endMs = Math.max(entry.endMs, fragment.endMs);
    entry.revision += 1;

    return { ...entry };
  }

  /** Keep later speech below a newly delivered task result without inventing a provider turn. */
  startAssistantMessage(): void {
    this.assistantMessageFloor = this.entryOffset + this.entries.length;
  }

  snapshot(): VoiceTranscriptEntry[] {
    return this.entries.map(entry => ({ ...entry }));
  }

  private findEntry(fragment: VoiceTranscriptFragment): VoiceTranscriptEntry | undefined {
    return this.entries.find(entry => entry.epoch === fragment.epoch && entry.speaker === fragment.speaker
      && (fragment.speaker !== 'assistant' || entry.index >= this.assistantMessageFloor)
      && fragment.startMs <= entry.endMs + this.gapMs && fragment.endMs >= entry.startMs - this.gapMs);
  }
}
