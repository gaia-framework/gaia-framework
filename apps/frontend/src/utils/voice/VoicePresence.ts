import type { Activity, Direction } from './companionDirection';
import { voiceTiming } from './voiceTiming';
import type { VoiceDirector } from './VoiceDirector';

// The audio meter retains only short-lived levels. An attached director owns
// its separate, bounded caption window until cleared or detached.
type Cursor = { playedSamples: number; queuedSamples: number; receivedSequence: number };
type Envelope = { start: number; end: number; level: number };

export class VoicePresence {
  private listeners = 0;
  private heardUntil = 0;
  private overlapStart = -1;
  private lastInput = -Infinity;
  private yielding = false;
  private thinkingUntil = 0;
  private speakingUntil = 0;
  private readonly envelope: Envelope[] = [];
  private report?: () => Cursor | undefined;
  private sequence = -1;
  private lastPlayed = -1;
  private lastSampleAt = -Infinity;
  private level = 0;
  interrupt = 0;
  moodReset = 0;

  private director?: VoiceDirector;

  private warming?: AbortSignal;
  private pending?: { key: string; text: string; at: number; final: boolean; reply: boolean };

  // During an opted-in cold start, keep only the latest fresh caller line.
  // No model request or subscription to the audio meter until a frame draws.
  prepare(signal: AbortSignal) {
    this.pending = undefined;
    this.warming = signal;
    signal.addEventListener('abort', () => {
      if (this.warming === signal) {
        this.pending = undefined;
        this.warming = undefined;
      }
    }, { once: true });
  }

  private capture(key: string, speaker: string, text: string, partial: boolean, revision: boolean) {
    if (speaker === 'assistant' && this.pending) this.pending.reply = true;
    if (speaker !== 'user' || (revision && key !== this.pending?.key)) return;
    this.pending = {
      key, text: text.slice(-480), at: performance.now(), final: !partial,
      reply: this.pending?.key === key && this.pending.reply,
    };
  }

  attach(director?: VoiceDirector) {
    this.listeners++;
    if (director) {
      this.director = director;
      this.warming = undefined;
      const pending = this.pending;
      if (pending) queueMicrotask(() => {
        if (this.pending !== pending || this.director !== director) return;
        this.pending = undefined;
        const age = performance.now() - pending.at;
        const replay = !document.hidden && age < 2400;
        voiceTiming('companion.startup.caption', { ageMs: Math.round(age), replay });
        if (replay) {
          director.caption(pending.key, 'user', pending.text, false, pending.final);
          if (pending.reply) director.reply();
        }
      });
    }
    return () => {
      if (director && this.director === director) {
        this.director.reset();
        this.director = undefined;
      }
      if (!--this.listeners) this.clear();
    };
  }

  input(pcm: Uint8Array) {
    if (!this.listeners || pcm.length < 2) return;
    const data = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
    let energy = 0;
    for (let i = 0; i + 1 < data.byteLength; i += 16) energy += data.getInt16(i, true) ** 2;
    if (energy > 520 ** 2 * Math.ceil(pcm.length / 16)) this.hear();
  }

  private hear(partialCaption = false) {
    const now = performance.now();
    // The face can turn to the caller before a transcript is available.
    // This never changes the microphone, playback queue or live session.
    if (now >= this.heardUntil) this.yielding = false;
    // Keep the same onset check through brief pauses between words. With
    // 40 ms mic frames, allow one quiet frame but don't accumulate keyboard
    // clicks across gaps into a spurious listening or thinking pose.
    if (this.speakingUntil > 0 && now < this.speakingUntil + 600 && !this.yielding) {
      if (this.overlapStart < 0 || now - this.lastInput > 100) this.overlapStart = now;
      if (!partialCaption && now - this.overlapStart < 135) {
        this.lastInput = now;
        return;
      }
      this.yielding = true;
      this.interrupt++;
      this.director?.yieldFloor();
    } else this.overlapStart = -1;
    this.lastInput = now;
    this.heardUntil = now + 340;
    this.thinkingUntil = now + 2800;
  }

  caption(speaker: string, text: string, partial: boolean, rtc: boolean, key = speaker, revision = false) {
    if (this.warming && !document.hidden && text.trim()) this.capture(key, speaker, text, partial, revision);
    if (!this.listeners || !text.trim()) return;
    if (this.director && speaker === 'user') this.pending = undefined;
    if (this.director && !document.hidden) this.director.caption(key, speaker, text, revision, !partial);
    if (speaker === 'user') {
      if (rtc && partial) this.hear(!revision);
      if (!partial && this.speakingUntil < performance.now()) this.thinkingUntil = performance.now() + 2700;
    } else if (speaker === 'assistant') {
      // RTC media bypasses the PCM player. Use brief caption cues in that case.
      if (rtc) this.speakingUntil = performance.now() + (partial ? 1100 : 650);
    }
  }

  settle(direction: Direction) {
    this.director?.settle(direction);
  }

  activity(runId: string, activity: Activity) {
    if (!document.hidden) this.director?.activity(runId, activity);
  }

  task(started: boolean) {
    if (this.listeners) this.thinkingUntil = started ? performance.now() + 4800 : 0;
  }

  output(encoded: string, sequence: number, report: () => Cursor | undefined) {
    if (!this.listeners || sequence <= this.sequence) return;
    const cursor = report();
    if (!cursor || cursor.receivedSequence !== sequence || !cursor.queuedSamples) return;
    // The voice player has already validated this 24 kHz signed PCM frame.
    // Use 40 ms windows, sampled at 3 kHz. Index by actual playout, so network
    // bursts or a suspended AudioContext don't animate the entire reply early.
    const data = atob(encoded);
    this.report = report;
    this.sequence = sequence;
    const base = cursor.playedSamples + cursor.queuedSamples - data.length / 2;
    for (let i = 0; i < data.length; i += 1920) {
      const end = Math.min(i + 1920, data.length);
      let energy = 0;
      for (let j = i; j < end; j += 16) {
        const value = data.charCodeAt(j) | (data.charCodeAt(j + 1) << 8);
        energy += ((value << 16) >> 16) ** 2;
      }
      const level = Math.min(1, Math.sqrt(energy / Math.ceil((end - i) / 16)) / 4100);
      this.envelope.push({ start: base + i / 2, end: base + end / 2, level });
    }
    // A hidden or scrolled-away canvas won't read the queue.
    while (this.envelope.length && this.envelope[0].end <= cursor.playedSamples) this.envelope.shift();
  }

  read() {
    const now = performance.now();
    if (now >= this.heardUntil) this.yielding = false;
    const played = this.report?.()?.playedSamples;
    if (played !== undefined && played !== this.lastPlayed) {
      this.lastPlayed = played;
      this.lastSampleAt = now;
      while (this.envelope.length && this.envelope[0].end < played) this.envelope.shift();
      const part = this.envelope[0];
      this.level = part && played > part.start ? part.level : 0;
      if (this.level > 0.035) {
        // Some providers start audio before the first reply caption.
        if (!this.yielding && now >= this.speakingUntil) this.director?.reply();
        this.speakingUntil = now + 270;
        this.thinkingUntil = 0;
      }
    }
    // Keep the turn through a breath, but never hold the last vowel's
    // energy during a stalled player or a gap between chunks.
    if (now - this.lastSampleAt > 85) this.level = 0;
    const phase: 'attend' | 'speaking' | 'busy' | 'idle' = this.yielding ? 'attend' : now < this.speakingUntil ? 'speaking' : now < this.heardUntil ? 'attend'
      : now < this.thinkingUntil ? 'busy' : 'idle';
    return { phase, level: phase === 'speaking' ? this.level : 0, tone: this.director?.tone ?? 'explain' as const };
  }

  clear(keepMood = false) {
    this.pending = undefined;
    if (!keepMood) this.moodReset++;
    this.director?.reset(keepMood);
    this.envelope.length = 0;
    this.report = undefined;
    this.lastPlayed = this.sequence = this.overlapStart = -1;
    this.lastSampleAt = this.lastInput = -Infinity;
    this.yielding = false;
    this.speakingUntil = this.thinkingUntil = this.heardUntil = this.level = 0;
    this.interrupt++;
  }
}
