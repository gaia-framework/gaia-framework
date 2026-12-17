import type { VoiceProviderEvent } from '../../../../../../domain/ports/speech/VoiceProvider.js';
import { liveReadbackInstructions, readbackEnvelope } from './OpenAILiveTextEncoding.js';

type Caption = Extract<VoiceProviderEvent, { type: 'transcript' }>;

/** Only unwrap an exact echo of this call's own pending readback. A caller can
 * legitimately discuss markup. Never filter input or synthesize a missing caption. */
export class OpenAILiveReadbackCaptions {
  private expected?: { envelope: string; content: string };
  private pending: Caption[] = [];
  private text = '';

  constructor(private readonly emit: (event: Caption) => void) {}

  instructions(text: string): string {
    const instruction = liveReadbackInstructions(text);
    this.flush();
    this.expected = { envelope: readbackEnvelope(text), content: text };
    return instruction;
  }

  accept(event: Caption): void {
    if (!this.expected || event.speaker !== 'assistant') {
      if (this.expected) this.flush();
      this.emit(event);
      return;
    }

    // Some providers send a tag over several deltas. Pass ordinary speech
    // through immediately, and bound any interrupted or malformed prefix.
    this.pending.push(event);
    this.text += event.text;
    const value = this.text.trimStart();
    if (value.trimEnd() === this.expected.envelope) {
      const first = this.pending[0];
      const { content } = this.expected;
      this.reset();
      this.emit({ ...first, endMs: Math.max(first.endMs, event.endMs), text: content });
    } else if (!this.expected.envelope.startsWith(value) || this.pending.length >= 128 || this.text.length > 8192) {
      this.flush();
    }
  }

  flush(): void {
    const pending = this.pending;
    this.reset();
    for (const event of pending) this.emit(event);
  }

  private reset(): void {
    this.pending = [];
    this.text = '';
    this.expected = undefined;
  }
}
