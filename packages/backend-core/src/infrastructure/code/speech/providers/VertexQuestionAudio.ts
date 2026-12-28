/** A quiet-boundary hint for socket rotation and Vertex's short-answer detector. */
export function hasMicrophoneActivity(pcm: Buffer, threshold = 64) {
  let energy = 0;
  for (let i = 0; i + 1 < pcm.length; i += 2) energy += pcm.readInt16LE(i) ** 2;
  return energy > (pcm.length / 2) * threshold ** 2;
}

// An open microphone can keep Vertex's detector waiting through a short
// answer. Mark one input boundary after the caller goes quiet. This is
// independent of the pause allowed between "Code answer" and the choice.
export class VertexQuestionAudio {
  private voiced = false;
  private quietBytes = 0;
  private ended = false;

  constructor(private readonly endStream: () => void) {}

  // Only suppress digital silence after an explicit end. Always forward
  // the first nonzero sample, even if it is below the activity threshold.
  resume(pcm: Buffer) {
    if (this.ended && pcm.every((byte) => byte === 0)) return false;
    this.ended = false;
    return true;
  }

  observe(pcm: Buffer, question: boolean, active = hasMicrophoneActivity(pcm)) {
    if (!question) {
      this.reset();
      return;
    }
    if (active) {
      this.voiced = true;
      this.quietBytes = 0;
    } else if (this.voiced) {
      this.quietBytes += pcm.length;
      // 24 kHz, mono PCM16. Count samples, not network inter-arrival time.
      if (this.quietBytes >= 48 * 1100) this.finish();
    }
  }

  finish() {
    if (this.ended) return;
    this.reset();
    this.ended = true;
    this.endStream();
  }

  private reset() {
    this.quietBytes = 0;
    this.voiced = false;
  }
}
