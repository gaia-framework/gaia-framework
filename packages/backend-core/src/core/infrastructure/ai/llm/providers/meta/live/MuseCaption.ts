import { randomUUID } from 'node:crypto';
import type { VoiceProviderEvent } from '../../../../../../domain/ports/speech/VoiceProvider.js';

const MAX_PREVIEW_LENGTH = 8192;
const UPDATE_INTERVAL_MS = 80;

/** A replaceable, display-only snapshot. The provider's final text is independent. */
export class MuseCaption {
  private readonly id = randomUUID();
  private text = '';
  private dirty = false;
  private nextUpdate = 0;

  constructor(
    private readonly speaker: 'user' | 'assistant',
    private readonly receive: (event: VoiceProviderEvent) => void,
  ) {}

  append(delta: unknown): void {
    if (typeof delta !== 'string' || !delta) return;

    this.text += delta;
    if (this.text.length > MAX_PREVIEW_LENGTH) {
      const tail = this.text.slice(1 - MAX_PREVIEW_LENGTH);
      this.text = '…' + tail.replace(/^[\uDC00-\uDFFF]/u, '');
    }
    this.dirty = true;
  }

  flush(elapsed: number): void {
    if (!this.dirty || elapsed < this.nextUpdate || !this.text.trim()) return;

    this.nextUpdate = elapsed + UPDATE_INTERVAL_MS;
    this.dirty = false;
    this.receive({ type: 'caption_preview', id: this.id, speaker: this.speaker, text: this.text });
  }

  clear(): void {
    this.text = '';
    this.dirty = false;
    if (!this.nextUpdate) return;

    this.nextUpdate = 0;
    this.receive({ type: 'caption_preview', id: this.id, speaker: this.speaker, text: '' });
  }
}
