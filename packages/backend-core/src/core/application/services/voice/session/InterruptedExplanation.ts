import type { VoiceTranscriptEntry } from '../../../../domain/models/voice/VoiceSession.js';

type Caption = Pick<VoiceTranscriptEntry, 'id' | 'startMs' | 'endMs' | 'speaker' | 'text'>;

const lifetimeMs = 90_000;
const abandon =
  /^(?:stop(?: talking)?|never ?mind|forget it|drop it|change (?:the )?subject|let['’]s (?:move on|talk about something else))\b/i;
const resume =
  /^(?:(?:ok(?:ay)?|all right|alright)[,.]?\s+)?(?:please )?(?:continue(?: speaking| explaining)?|go on|where were (?:you|we)|finish explaining|pick up where you left off)[.!? ]*$/i;
const clarify =
  /^(?:wait|sorry|repeat|what (?:did|was|do|about)|which|did (?:you|that|the|it)|does that|can you clarify|say that again)\b/i;

/** Session-local references only. The provider already has the authorized speech.
 * A hint carries no transcript, task, tool parameters, or reusable authority. */
export class InterruptedExplanation {
  private last?: { id: string; start: number; end: number; at: number };
  private anchor?: { id: string; expires: number; caller?: string };
  private input?: { id: string; text: string; at: number };

  clear() {
    this.last = undefined;
    this.anchor = undefined;
    this.input = undefined;
  }

  taskBoundary(now: number) {
    // A clarification may delegate a read before its final caller caption
    // arrives. Keep the existing interrupted topic until that caption settles.
    // A different request still drops it in poll(). A new result must never
    // create an interruption from the previous assistant caption.
    this.last = undefined;
    if (!this.anchor || now >= this.anchor.expires) this.clear();
  }

  discarded(now: number) {
    const last = this.last;
    if (last && now - last.at <= 5_000 && !this.anchor)
      this.anchor = { id: last.id, expires: now + lifetimeMs };
  }

  observe(entry: Caption, now: number) {
    if (this.anchor && now >= this.anchor.expires) this.clear();
    const text = entry.text.trim();
    if (!text) return;
    if (entry.speaker === 'assistant') {
      this.last = { id: entry.id, start: entry.startMs, end: entry.endMs, at: now };
      return;
    }
    if (entry.speaker !== 'user') return;
    const last = this.last;
    if (last && entry.startMs >= last.start && entry.startMs < last.end) this.discarded(now);
    if (!this.anchor) return;
    this.input = { id: entry.id, text: text.slice(0, 192), at: now };
  }

  // Let a short caption settle. Never classify partial "continue ... the deployment"
  // as an instruction to execute work. A single clarification can precede a resume.
  poll(now: number) {
    const anchor = this.anchor;
    if (!anchor) return;
    if (now >= anchor.expires) return this.clear();
    const input = this.input;
    if (!input || now - input.at < 500) return;
    this.input = undefined;
    if (abandon.test(input.text)) return this.clear();
    if (resume.test(input.text)) {
      this.clear();
      return { id: anchor.id, clarification: !!anchor.caller };
    }
    if (clarify.test(input.text) && (!anchor.caller || anchor.caller === input.id)) {
      anchor.caller = input.id;
      return;
    }
    this.clear();
  }
}
